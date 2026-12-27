-- 021: the service boy app is a record of the work done, and "offline" really means no new jobs.
--   * An offline service boy cannot be given a job by the vendor or an admin; jobs they already have stay with them.
--   * Amounts shown to a service boy are the service price of the jobs they finished. The vendor pays them
--     personally, outside the app, so nothing here is a payout. (The share in earnings.service_boy_amount
--     still counts in the vendor's figures when an admin sets one.)
--   * The history lists the newest job first, and the list of finished jobs follows the chosen period.

CREATE OR REPLACE FUNCTION fn_vendor_booking_assign(p_vendor_id uuid, p_id uuid, p_actor uuid, p_service_boy_id uuid)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE b bookings; v_user uuid; v_ustatus text;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status <> 'confirmed' THEN RAISE EXCEPTION 'Accept the booking before assigning a service boy (this one is %)', b.status USING ERRCODE = 'VG409'; END IF;

    SELECT sb.user_id, u.status INTO v_user, v_ustatus FROM service_boys sb JOIN users u ON u.id = sb.user_id
     WHERE sb.id = p_service_boy_id AND sb.vendor_id = p_vendor_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Service boy not found' USING ERRCODE = 'VG404'; END IF;
    IF v_ustatus <> 'active' THEN RAISE EXCEPTION 'This service boy is not active' USING ERRCODE = 'VG409'; END IF;
    -- offline = no new jobs
    IF NOT EXISTS (SELECT 1 FROM service_boys WHERE id = p_service_boy_id AND is_online) THEN
        RAISE EXCEPTION 'This service boy is offline and cannot get new jobs. Choose someone who is online.' USING ERRCODE = 'VG409';
    END IF;
    IF EXISTS (SELECT 1 FROM bookings k WHERE k.service_boy_id = p_service_boy_id AND k.scheduled_at = b.scheduled_at AND k.id <> b.id
                AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress')) THEN
        RAISE EXCEPTION 'This service boy is busy at that time' USING ERRCODE = 'VG409';
    END IF;

    UPDATE bookings SET status = 'assigned', service_boy_id = p_service_boy_id, service_boy_accepted_at = NULL WHERE id = b.id;
    PERFORM fn_booking_event(b.id, 'confirmed', 'assigned', p_actor, 'Service boy assigned');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$function$
;

CREATE OR REPLACE FUNCTION fn_admin_booking_reassign(p_admin_id uuid, p_id uuid, p_vendor_id uuid, p_service_boy_id uuid, p_notes text)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE b bookings; v_user uuid; v_ustatus text; v_vstatus text; v_open boolean;
BEGIN
    IF p_vendor_id IS NULL AND p_service_boy_id IS NULL THEN
        RAISE EXCEPTION 'Choose a vendor or a service boy to reassign to' USING ERRCODE = 'VG400';
    END IF;
    SELECT * INTO b FROM bookings WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;

    IF p_vendor_id IS NOT NULL AND p_vendor_id <> b.vendor_id THEN
        -- another vendor takes over: back to pending for the new vendor to accept
        IF b.status NOT IN ('pending', 'confirmed', 'assigned') THEN
            RAISE EXCEPTION 'A % booking cannot move to another vendor', b.status USING ERRCODE = 'VG409';
        END IF;
        SELECT status, is_open INTO v_vstatus, v_open FROM vendors WHERE id = p_vendor_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404'; END IF;
        IF v_vstatus <> 'approved' OR NOT v_open THEN RAISE EXCEPTION 'This vendor is not available' USING ERRCODE = 'VG409'; END IF;
        IF NOT EXISTS (SELECT 1 FROM vendor_categories WHERE vendor_id = p_vendor_id AND category_id = b.category_id) THEN
            RAISE EXCEPTION 'This vendor does not offer the booked service' USING ERRCODE = 'VG409';
        END IF;
        UPDATE bookings SET vendor_id = p_vendor_id, service_boy_id = NULL, service_boy_accepted_at = NULL, status = 'pending' WHERE id = b.id;
        PERFORM fn_booking_event(b.id, b.status, 'pending', p_admin_id, 'Reassigned to another vendor by admin' || COALESCE(': ' || NULLIF(trim(p_notes), ''), ''));
    ELSE
        -- another service boy of the same vendor
        IF p_service_boy_id IS NULL THEN RAISE EXCEPTION 'Choose a service boy' USING ERRCODE = 'VG400'; END IF;
        IF b.status NOT IN ('confirmed', 'assigned') THEN
            RAISE EXCEPTION 'A % booking cannot get another service boy', b.status USING ERRCODE = 'VG409';
        END IF;
        SELECT sb.user_id, u.status INTO v_user, v_ustatus FROM service_boys sb JOIN users u ON u.id = sb.user_id
         WHERE sb.id = p_service_boy_id AND sb.vendor_id = b.vendor_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Service boy not found for this vendor' USING ERRCODE = 'VG404'; END IF;
        IF v_ustatus <> 'active' THEN RAISE EXCEPTION 'This service boy is not active' USING ERRCODE = 'VG409'; END IF;
        -- offline = no new jobs
        IF NOT EXISTS (SELECT 1 FROM service_boys WHERE id = p_service_boy_id AND is_online) THEN
            RAISE EXCEPTION 'This service boy is offline and cannot get new jobs. Choose someone who is online.' USING ERRCODE = 'VG409';
        END IF;
        IF EXISTS (SELECT 1 FROM bookings k WHERE k.service_boy_id = p_service_boy_id AND k.scheduled_at = b.scheduled_at AND k.id <> b.id
                    AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress')) THEN
            RAISE EXCEPTION 'This service boy is busy at that time' USING ERRCODE = 'VG409';
        END IF;
        UPDATE bookings SET service_boy_id = p_service_boy_id, service_boy_accepted_at = NULL, status = 'assigned' WHERE id = b.id;
        PERFORM fn_booking_event(b.id, b.status, 'assigned', p_admin_id, 'Service boy reassigned by admin' || COALESCE(': ' || NULLIF(trim(p_notes), ''), ''));
    END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'booking.reassign', 'booking', b.id::text,
            jsonb_build_object('vendorId', p_vendor_id, 'serviceBoyId', p_service_boy_id, 'notes', p_notes));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$function$
;

CREATE OR REPLACE FUNCTION fn_service_boy_jobs(p_user_id uuid, p_scope text, p_limit integer, p_offset integer)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE b.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_user_id)
       AND ((p_scope = 'history' AND b.status IN ('completed', 'cancelled'))
         OR (p_scope <> 'history' AND b.status IN ('assigned', 'on_way', 'arrived', 'in_progress')))
     ORDER BY CASE WHEN p_scope = 'history' THEN COALESCE(b.completed_at, b.cancelled_at, b.scheduled_at) END DESC, b.scheduled_at ASC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

DROP FUNCTION IF EXISTS fn_service_boy_earnings(uuid, text, text);
CREATE FUNCTION fn_service_boy_earnings(p_user_id uuid, p_period text, p_tz text)
RETURNS TABLE (total numeric, jobs int) LANGUAGE sql STABLE AS $$
    SELECT COALESCE(sum(e.gross), 0), count(*)::int
      FROM earnings e JOIN service_boys sb ON sb.id = e.service_boy_id
     WHERE sb.user_id = p_user_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz));
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_earnings_days(p_user_id uuid, p_period text, p_tz text)
RETURNS TABLE (day date, jobs int, amount numeric) LANGUAGE sql STABLE AS $$
    SELECT (e.created_at AT TIME ZONE p_tz)::date, count(*)::int, sum(e.gross)
      FROM earnings e JOIN service_boys sb ON sb.id = e.service_boy_id
     WHERE sb.user_id = p_user_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz))
     GROUP BY 1 ORDER BY 1 DESC;
$$;

DROP FUNCTION IF EXISTS fn_service_boy_earnings_recent(uuid, integer);
CREATE OR REPLACE FUNCTION fn_service_boy_earnings_recent(p_user_id uuid, p_period text, p_tz text, p_limit integer)
RETURNS TABLE (booking_id uuid, booking_code text, service_name text, amount numeric, completed_at timestamptz) LANGUAGE sql STABLE AS $$
    SELECT b.id, b.code, b.service_name, e.gross, b.completed_at
      FROM earnings e JOIN service_boys sb ON sb.id = e.service_boy_id JOIN bookings b ON b.id = e.booking_id
     WHERE sb.user_id = p_user_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz))
     ORDER BY e.created_at DESC LIMIT COALESCE(p_limit, 100);
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_extra_stats(p_user_id uuid, p_tz text)
 RETURNS TABLE(today_completed integer, week_jobs integer, month_jobs integer, today_earnings numeric, week_earnings numeric, month_earnings numeric)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT count(*) FILTER (WHERE b.status = 'completed' AND (b.completed_at AT TIME ZONE p_tz)::date = (now() AT TIME ZONE p_tz)::date)::int,
           count(*) FILTER (WHERE b.status = 'completed' AND b.completed_at >= now() - interval '7 days')::int,
           count(*) FILTER (WHERE b.status = 'completed' AND b.completed_at >= date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz)::int,
           COALESCE(sum(e.gross) FILTER (WHERE e.created_at >= fn_period_start('today', p_tz)), 0),
           COALESCE(sum(e.gross) FILTER (WHERE e.created_at >= fn_period_start('week', p_tz)), 0),
           COALESCE(sum(e.gross) FILTER (WHERE e.created_at >= fn_period_start('month', p_tz)), 0)
      FROM bookings b
      JOIN service_boys sb ON sb.id = b.service_boy_id
      LEFT JOIN earnings e ON e.booking_id = b.id
     WHERE sb.user_id = p_user_id;
$function$
;

INSERT INTO schema_migrations (version) VALUES ('021_service_boy_record') ON CONFLICT DO NOTHING;
