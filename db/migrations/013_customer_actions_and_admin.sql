-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 013: Customer cancel / reschedule / rate, vendor reviews, admin dashboard + booking actions,
--      vendor service edit / delete, vendor view of a service boy's last location, admin settings.
--
--   Rules chosen (change them here if the owner decides otherwise):
--     * Customer cancel     : only pending or confirmed bookings (no fee yet: cancellation policy D5 is open)
--     * Customer reschedule : only pending or confirmed; same slot rules as a new booking; a confirmed booking goes
--                             back to pending so the vendor re-accepts the new time
--     * Review              : completed bookings only, by the customer, once per booking; rating 1-5 + optional comment;
--                             vendor, service-boy and service ratings are recomputed from the reviews table
--     * Admin cancel        : any booking that is not completed / cancelled
--     * Admin complete      : confirmed / assigned / on_way / arrived / in_progress
--     * Admin reassign      : another service boy of the same vendor (confirmed / assigned), or another vendor
--                             (the booking returns to pending for the new vendor to accept)
--     * Admin restart       : cancelled or in-flight bookings go back to pending (service boy cleared); completed ones cannot
-- Run after 012. Idempotent.
-- =====================================================================

-- reviews view + booking rating --------------------------------------
CREATE OR REPLACE VIEW v_reviews AS
SELECT r.id,
       r.booking_id,
       b.code               AS booking_code,
       r.user_id,
       -- privacy: "Cathy C."
       split_part(u.name, ' ', 1) || CASE WHEN position(' ' IN u.name) > 0
            THEN ' ' || left(split_part(u.name, ' ', 2), 1) || '.' ELSE '' END AS customer_name,
       r.vendor_id,
       r.service_boy_id,
       b.service_name,
       r.rating::int        AS rating,
       r.comment,
       r.comment            AS review,
       r.created_at
FROM reviews r
JOIN bookings b ON b.id = r.booking_id
JOIN users u    ON u.id = r.user_id;

CREATE OR REPLACE VIEW v_bookings AS
SELECT b.id,
       b.code,
       b.user_id,
       cu.name           AS customer_name,
       cu.phone          AS customer_phone,
       cu.email          AS customer_email,
       b.vendor_id,
       v.business_name   AS vendor_name,
       b.category_id,
       c.name            AS category_name,
       c.slug            AS category_slug,
       b.service_id,
       b.service_name,
       b.service_details,
       b.service_boy_id,
       su.name           AS service_boy_name,
       su.phone          AS service_boy_phone,
       sb.latitude       AS service_boy_latitude,
       sb.longitude      AS service_boy_longitude,
       b.status,
       CASE WHEN b.status = 'assigned' AND b.service_boy_accepted_at IS NOT NULL THEN 'accepted' ELSE b.status END AS job_status,
       b.service_boy_accepted_at,
       b.scheduled_at,
       b.address,
       b.address ->> 'line' AS address_line,
       b.latitude,
       b.longitude,
       b.instructions,
       b.selections,
       b.subtotal,
       b.platform_fee,
       b.tax,
       b.discount,
       b.total,
       b.payment_status,
       b.cancel_reason,
       b.cancelled_by_role,
       b.started_at,
       b.completed_at,
       b.customer_signature,
       b.created_at,
       (SELECT max(e.created_at) FROM booking_events e WHERE e.booking_id = b.id AND e.to_status = 'confirmed') AS confirmed_at,
       (SELECT max(e.created_at) FROM booking_events e WHERE e.booking_id = b.id AND e.to_status = 'assigned')  AS assigned_at,
       (SELECT max(e.created_at) FROM booking_events e WHERE e.booking_id = b.id AND e.to_status = 'cancelled') AS cancelled_at,
       -- appended in 013
       (SELECT r.rating FROM reviews r WHERE r.booking_id = b.id)  AS rating,
       (SELECT r.comment FROM reviews r WHERE r.booking_id = b.id) AS review
FROM bookings b
JOIN users cu          ON cu.id = b.user_id
JOIN vendors v         ON v.id = b.vendor_id
LEFT JOIN categories c ON c.id = b.category_id
LEFT JOIN service_boys sb ON sb.id = b.service_boy_id
LEFT JOIN users su     ON su.id = sb.user_id;

-- ---------------------------------------------------------------------
-- Customer: cancel
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_customer_cancel(p_user_id uuid, p_id uuid, p_reason text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status NOT IN ('pending', 'confirmed') THEN
        RAISE EXCEPTION 'This booking can no longer be cancelled (it is %)', b.status USING ERRCODE = 'VG409';
    END IF;
    UPDATE bookings SET status = 'cancelled', cancelled_by = p_user_id, cancelled_by_role = 'user', cancel_reason = NULLIF(trim(p_reason), '')
     WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, 'cancelled', p_user_id, COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled by customer'));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Customer: reschedule
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_reschedule(p_user_id uuid, p_id uuid, p_scheduled_at timestamptz)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings; tz text; slots jsonb; local_ts timestamp; cap int; taken int; v_open boolean;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status NOT IN ('pending', 'confirmed') THEN
        RAISE EXCEPTION 'This booking can no longer be rescheduled (it is %)', b.status USING ERRCODE = 'VG409';
    END IF;
    SELECT is_open INTO v_open FROM vendors WHERE id = b.vendor_id FOR UPDATE;   -- serialises bookings per vendor
    IF NOT v_open THEN RAISE EXCEPTION 'This vendor is not accepting bookings right now' USING ERRCODE = 'VG409'; END IF;

    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    SELECT COALESCE((SELECT value FROM platform_settings WHERE key = 'booking_slots'), '[]'::jsonb) INTO slots;
    IF p_scheduled_at <= now() THEN RAISE EXCEPTION 'Please choose a future time slot' USING ERRCODE = 'VG400'; END IF;
    local_ts := p_scheduled_at AT TIME ZONE tz;
    IF NOT (to_char(local_ts, 'HH24:MI') = ANY (ARRAY(SELECT jsonb_array_elements_text(slots))))
       OR date_trunc('minute', local_ts) <> local_ts THEN
        RAISE EXCEPTION 'Please choose one of the available time slots' USING ERRCODE = 'VG400';
    END IF;

    SELECT count(*) INTO cap FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = b.vendor_id AND u.status = 'active';
    SELECT count(*) INTO taken FROM bookings
     WHERE vendor_id = b.vendor_id AND scheduled_at = p_scheduled_at AND id <> b.id
       AND status IN ('pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress');
    IF cap = 0 OR taken >= cap THEN RAISE EXCEPTION 'That time slot is no longer available' USING ERRCODE = 'VG409'; END IF;

    UPDATE bookings SET scheduled_at = p_scheduled_at, status = 'pending' WHERE id = b.id;   -- the vendor accepts the new time
    PERFORM fn_booking_event(b.id, b.status, 'pending', p_user_id, 'Rescheduled by customer');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Reviews
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_review_create(p_user_id uuid, p_id uuid, p_rating int, p_comment text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 THEN
        RAISE EXCEPTION 'Please choose a rating from 1 to 5' USING ERRCODE = 'VG400';
    END IF;
    SELECT * INTO b FROM bookings WHERE id = p_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status <> 'completed' THEN
        RAISE EXCEPTION 'You can rate a booking after it is completed' USING ERRCODE = 'VG409';
    END IF;
    IF EXISTS (SELECT 1 FROM reviews WHERE booking_id = b.id) THEN
        RAISE EXCEPTION 'You have already rated this booking' USING ERRCODE = 'VG409';
    END IF;

    INSERT INTO reviews (booking_id, user_id, vendor_id, service_id, service_boy_id, rating, comment)
    VALUES (b.id, p_user_id, b.vendor_id, b.service_id, b.service_boy_id, p_rating, NULLIF(trim(p_comment), ''));

    UPDATE vendors SET rating_avg = COALESCE((SELECT round(avg(rating)::numeric, 2) FROM reviews WHERE vendor_id = b.vendor_id), 0),
                       rating_count = (SELECT count(*) FROM reviews WHERE vendor_id = b.vendor_id)
     WHERE id = b.vendor_id;
    IF b.service_boy_id IS NOT NULL THEN
        UPDATE service_boys SET rating_avg = COALESCE((SELECT round(avg(rating)::numeric, 2) FROM reviews WHERE service_boy_id = b.service_boy_id), 0),
                                rating_count = (SELECT count(*) FROM reviews WHERE service_boy_id = b.service_boy_id)
         WHERE id = b.service_boy_id;
    END IF;
    IF b.service_id IS NOT NULL THEN
        UPDATE services SET rating_avg = COALESCE((SELECT round(avg(rating)::numeric, 2) FROM reviews WHERE service_id = b.service_id), 0),
                            rating_count = (SELECT count(*) FROM reviews WHERE service_id = b.service_id)
         WHERE id = b.service_id;
    END IF;
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_reviews(p_vendor_id uuid, p_sort text, p_limit int, p_offset int)
RETURNS SETOF v_reviews LANGUAGE sql STABLE AS $$
    SELECT * FROM v_reviews r WHERE r.vendor_id = p_vendor_id
     ORDER BY CASE WHEN p_sort = 'highest' THEN r.rating END DESC,
              CASE WHEN p_sort = 'lowest'  THEN r.rating END ASC,
              r.created_at DESC
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_reviews(p_user_id uuid, p_limit int, p_offset int)
RETURNS SETOF v_reviews LANGUAGE sql STABLE AS $$
    SELECT * FROM v_reviews r WHERE r.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_user_id)
     ORDER BY r.created_at DESC
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_vendor_review_summary(p_vendor_id uuid)
RETURNS TABLE (average_rating numeric, total_reviews int, five int, four int, three int, two int, one int) LANGUAGE sql STABLE AS $$
    SELECT COALESCE(round(avg(rating)::numeric, 2), 0), count(*)::int,
           count(*) FILTER (WHERE rating = 5)::int, count(*) FILTER (WHERE rating = 4)::int, count(*) FILTER (WHERE rating = 3)::int,
           count(*) FILTER (WHERE rating = 2)::int, count(*) FILTER (WHERE rating = 1)::int
      FROM reviews WHERE vendor_id = p_vendor_id;
$$;

-- ---------------------------------------------------------------------
-- Admin: dashboard figures (one row). Revenue = gross total of COMPLETED bookings (same rule as the vendor dashboard).
-- "Week" = the last 7 days; growth compares them with the 7 days before (NULL when there is nothing to compare).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_admin_dashboard_stats(p_tz text)
RETURNS TABLE (
    total_vendors int, pending_vendors int, active_vendors int, total_customers int, total_service_boys int,
    total_services int, pending_service_requests int,
    total_bookings int, pending_bookings int, completed_bookings int, today_bookings int, week_bookings int,
    total_revenue numeric, today_revenue numeric, week_revenue numeric, monthly_revenue numeric,
    revenue_growth_week numeric, bookings_growth_week numeric
) LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
DECLARE day_start timestamptz; wk_start timestamptz; prev_wk_start timestamptz; month_start timestamptz;
        rev_week numeric; rev_prev numeric; bk_week int; bk_prev int;
BEGIN
    day_start := date_trunc('day', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz;
    wk_start := now() - interval '7 days';
    prev_wk_start := now() - interval '14 days';
    month_start := date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz;

    SELECT COALESCE(sum(total), 0) INTO rev_prev FROM bookings WHERE completed_at >= prev_wk_start AND completed_at < wk_start AND status = 'completed';
    SELECT count(*)::int INTO bk_week FROM bookings WHERE created_at >= wk_start;
    SELECT count(*)::int INTO bk_prev FROM bookings WHERE created_at >= prev_wk_start AND created_at < wk_start;
    SELECT COALESCE(sum(total), 0) INTO rev_week FROM bookings WHERE completed_at >= wk_start AND status = 'completed';

    RETURN QUERY
    SELECT (SELECT count(*)::int FROM vendors),
           (SELECT count(*)::int FROM vendors WHERE status IN ('pending', 'under_review')),
           (SELECT count(*)::int FROM vendors WHERE status = 'approved'),
           (SELECT count(*)::int FROM users WHERE role = 'user'),
           (SELECT count(*)::int FROM service_boys),
           (SELECT count(*)::int FROM services WHERE status = 'approved'),
           (SELECT count(*)::int FROM service_requests WHERE status = 'pending'),
           (SELECT count(*)::int FROM bookings),
           (SELECT count(*)::int FROM bookings WHERE status = 'pending'),
           (SELECT count(*)::int FROM bookings WHERE status = 'completed'),
           (SELECT count(*)::int FROM bookings WHERE created_at >= day_start),
           bk_week,
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed'),
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed' AND completed_at >= day_start),
           rev_week,
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed' AND completed_at >= month_start),
           CASE WHEN rev_prev > 0 THEN round((rev_week - rev_prev) / rev_prev * 100, 1) END,
           CASE WHEN bk_prev > 0 THEN round((bk_week - bk_prev)::numeric / bk_prev * 100, 1) END;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_booking_counts()
RETURNS TABLE (status text, total int) LANGUAGE sql STABLE AS $$
    SELECT s.status, count(b.id)::int
      FROM (VALUES ('pending'), ('confirmed'), ('assigned'), ('on_way'), ('arrived'), ('in_progress'), ('completed'), ('cancelled')) AS s (status)
      LEFT JOIN bookings b ON b.status = s.status
     GROUP BY s.status;
$$;

-- ---------------------------------------------------------------------
-- Admin: booking controls
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_admin_booking_cancel(p_admin_id uuid, p_id uuid, p_reason text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    IF COALESCE(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'A cancellation reason is required' USING ERRCODE = 'VG400'; END IF;
    SELECT * INTO b FROM bookings WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status IN ('completed', 'cancelled') THEN RAISE EXCEPTION 'This booking is already %', b.status USING ERRCODE = 'VG409'; END IF;
    UPDATE bookings SET status = 'cancelled', cancelled_by = p_admin_id, cancelled_by_role = 'admin', cancel_reason = trim(p_reason) WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, 'cancelled', p_admin_id, 'Cancelled by admin: ' || trim(p_reason));
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'booking.cancel', 'booking', b.id::text, jsonb_build_object('reason', p_reason, 'from', b.status));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_booking_complete(p_admin_id uuid, p_id uuid, p_notes text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status NOT IN ('confirmed', 'assigned', 'on_way', 'arrived', 'in_progress') THEN
        RAISE EXCEPTION 'A % booking cannot be marked completed', b.status USING ERRCODE = 'VG409';
    END IF;
    UPDATE bookings SET status = 'completed', started_at = COALESCE(started_at, now()), completed_at = now() WHERE id = b.id;
    IF b.service_boy_id IS NOT NULL THEN
        UPDATE service_boys SET completed_jobs = completed_jobs + 1 WHERE id = b.service_boy_id;
    END IF;
    PERFORM fn_booking_event(b.id, b.status, 'completed', p_admin_id, 'Completed by admin' || COALESCE(': ' || NULLIF(trim(p_notes), ''), ''));
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'booking.complete', 'booking', b.id::text, jsonb_build_object('notes', p_notes, 'from', b.status));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_booking_reassign(p_admin_id uuid, p_id uuid, p_vendor_id uuid, p_service_boy_id uuid, p_notes text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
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
$$;

CREATE OR REPLACE FUNCTION fn_admin_booking_restart(p_admin_id uuid, p_id uuid, p_notes text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status IN ('pending', 'completed') THEN
        RAISE EXCEPTION 'A % booking cannot be restarted', b.status USING ERRCODE = 'VG409';
    END IF;
    IF b.scheduled_at <= now() THEN
        RAISE EXCEPTION 'The scheduled time has passed; reschedule the booking first' USING ERRCODE = 'VG409';
    END IF;
    UPDATE bookings SET status = 'pending', service_boy_id = NULL, service_boy_accepted_at = NULL, started_at = NULL,
                        cancelled_by = NULL, cancelled_by_role = NULL, cancel_reason = NULL
     WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, 'pending', p_admin_id, 'Restarted by admin' || COALESCE(': ' || NULLIF(trim(p_notes), ''), ''));
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'booking.restart', 'booking', b.id::text, jsonb_build_object('notes', p_notes, 'from', b.status));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Vendor: edit / delete a live service, see a service boy's last location
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_vendor_service_update(
    p_vendor_id uuid, p_service_id uuid, p_name text, p_description text, p_price numeric, p_duration int, p_area_ids uuid[]
) RETURNS SETOF v_services_full LANGUAGE plpgsql AS $$
DECLARE s services;
BEGIN
    SELECT * INTO s FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404'; END IF;
    IF s.status NOT IN ('approved', 'inactive') THEN
        RAISE EXCEPTION 'A % service cannot be edited', s.status USING ERRCODE = 'VG409';
    END IF;
    IF p_area_ids IS NOT NULL THEN
        IF cardinality(p_area_ids) = 0 THEN RAISE EXCEPTION 'Please select at least one service area.' USING ERRCODE = 'VG400'; END IF;
        IF (SELECT count(*) FROM vendor_areas WHERE vendor_id = p_vendor_id AND area_id = ANY (p_area_ids))
             <> (SELECT count(DISTINCT x) FROM unnest(p_area_ids) AS x) THEN
            RAISE EXCEPTION 'Choose only areas you serve' USING ERRCODE = 'VG400';
        END IF;
        DELETE FROM service_area_map WHERE service_id = s.id;
        INSERT INTO service_area_map (service_id, area_id) SELECT s.id, x FROM (SELECT DISTINCT unnest(p_area_ids) AS x) d;
    END IF;
    UPDATE services SET name = COALESCE(NULLIF(trim(p_name), ''), name), description = COALESCE(NULLIF(trim(p_description), ''), description),
                        base_price = COALESCE(p_price, base_price), duration_min = COALESCE(p_duration, duration_min), updated_at = now()
     WHERE id = s.id;
    RETURN QUERY SELECT * FROM v_services_full WHERE id = s.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_service_delete(p_vendor_id uuid, p_service_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id) THEN
        RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404';
    END IF;
    IF EXISTS (SELECT 1 FROM bookings WHERE service_id = p_service_id) THEN
        RAISE EXCEPTION 'This service has bookings. Switch it off instead of deleting it.' USING ERRCODE = 'VG409';
    END IF;
    UPDATE service_requests SET service_id = NULL WHERE service_id = p_service_id;   -- the request stays as history
    DELETE FROM services WHERE id = p_service_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_service_boy_location(p_vendor_id uuid, p_service_boy_id uuid)
RETURNS TABLE (latitude numeric, longitude numeric, updated_at timestamptz, is_online boolean) LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
BEGIN
    RETURN QUERY SELECT sb.latitude, sb.longitude, sb.last_seen_at, sb.is_online
                   FROM service_boys sb WHERE sb.id = p_service_boy_id AND sb.vendor_id = p_vendor_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Service boy not found' USING ERRCODE = 'VG404'; END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Admin settings (platform_settings rows; the API only writes known keys)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_platform_setting_set(p_admin_id uuid, p_key text, p_value jsonb)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO platform_settings (key, value) VALUES (p_key, p_value)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'settings.update', 'platform_setting', p_key, jsonb_build_object('value', p_value));
END;
$$;

-- ---------------------------------------------------------------------
-- Public vendor detail (customer "Vendors" screen)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_catalog_vendor_get(p_id uuid)
RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_public WHERE id = p_id;
$$;

CREATE OR REPLACE FUNCTION fn_catalog_vendor_extras(p_id uuid)
RETURNS TABLE (phone text, categories jsonb, service_areas jsonb, services jsonb) LANGUAGE sql STABLE AS $$
    SELECT u.phone,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon) ORDER BY c.sort_order, c.name)
                       FROM vendor_categories vc JOIN categories c ON c.id = vc.category_id WHERE vc.vendor_id = v.id AND c.is_active), '[]'::jsonb),
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'city', a.city, 'state', a.state) ORDER BY a.name)
                       FROM vendor_areas va JOIN service_areas a ON a.id = va.area_id WHERE va.vendor_id = v.id AND va.is_active AND a.is_active), '[]'::jsonb),
           COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'price', s.base_price, 'duration', s.duration_min,
                                                        'categoryName', c.name) ORDER BY s.name)
                       FROM services s JOIN categories c ON c.id = s.category_id WHERE s.vendor_id = v.id AND s.status = 'approved'), '[]'::jsonb)
      FROM vendors v JOIN users u ON u.id = v.user_id
     WHERE v.id = p_id AND v.status = 'approved';
$$;

INSERT INTO schema_migrations (version) VALUES ('013_customer_actions_and_admin') ON CONFLICT DO NOTHING;
