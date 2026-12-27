-- 023: payments. A customer pays by card when booking (Stripe), or after the job by card or in cash.
--   * A card booking waits as 'payment_pending' (it holds the time slot) and reaches the vendor only once it is paid.
--     Not paid within booking_expiry_min minutes: it is cancelled and the time is free again.
--   * is_placed = false for bookings that were never paid and so never placed; vendors and admins do not see those.
--   * Money comes to Vega for card payments and to the vendor for cash. fn_admin_vendor_balances says who owes whom.
--   Stripe itself is called by the backend (src/modules/payments); these functions keep the books and are safe to repeat.

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'after_service' CHECK (payment_method IN ('card', 'after_service'));
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS is_placed boolean GENERATED ALWAYS AS (
    NOT (payment_method = 'card' AND payment_status IN ('unpaid', 'failed') AND status IN ('payment_pending', 'cancelled'))) STORED;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_error text;
CREATE INDEX IF NOT EXISTS ix_payments_open ON payments (created_at) WHERE status IN ('pending', 'succeeded');

CREATE OR REPLACE VIEW v_bookings AS
 SELECT b.id,
    b.code,
    b.user_id,
    cu.name AS customer_name,
    cu.phone AS customer_phone,
    cu.email AS customer_email,
    b.vendor_id,
    v.business_name AS vendor_name,
    b.category_id,
    c.name AS category_name,
    c.slug AS category_slug,
    b.service_id,
    b.service_name,
    b.service_details,
    b.service_boy_id,
    su.name AS service_boy_name,
    su.phone AS service_boy_phone,
    sb.latitude AS service_boy_latitude,
    sb.longitude AS service_boy_longitude,
    b.status,
        CASE
            WHEN ((b.status = 'assigned'::text) AND (b.service_boy_accepted_at IS NOT NULL)) THEN 'accepted'::text
            ELSE b.status
        END AS job_status,
    b.service_boy_accepted_at,
    b.scheduled_at,
    b.address,
    (b.address ->> 'line'::text) AS address_line,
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
    ( SELECT max(e.created_at) AS max
           FROM booking_events e
          WHERE ((e.booking_id = b.id) AND (e.to_status = 'confirmed'::text))) AS confirmed_at,
    ( SELECT max(e.created_at) AS max
           FROM booking_events e
          WHERE ((e.booking_id = b.id) AND (e.to_status = 'assigned'::text))) AS assigned_at,
    ( SELECT max(e.created_at) AS max
           FROM booking_events e
          WHERE ((e.booking_id = b.id) AND (e.to_status = 'cancelled'::text))) AS cancelled_at,
    ( SELECT r.rating
           FROM reviews r
          WHERE (r.booking_id = b.id)) AS rating,
    ( SELECT r.comment
           FROM reviews r
          WHERE (r.booking_id = b.id)) AS review,
    b.payment_method,
    b.is_placed,
    ( SELECT p.method FROM payments p WHERE p.booking_id = b.id AND p.status = 'succeeded' ORDER BY p.created_at LIMIT 1) AS paid_with
   FROM (((((bookings b
     JOIN users cu ON ((cu.id = b.user_id)))
     JOIN vendors v ON ((v.id = b.vendor_id)))
     LEFT JOIN categories c ON ((c.id = b.category_id)))
     LEFT JOIN service_boys sb ON ((sb.id = b.service_boy_id)))
     LEFT JOIN users su ON ((su.id = sb.user_id)));

-- ---------------------------------------------------------------------
-- Existing functions, with the new waiting status and without unplaced bookings
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS fn_booking_create(uuid, uuid, uuid, text, text, timestamptz, jsonb, numeric, numeric, text, jsonb, numeric, numeric, numeric, numeric, integer, jsonb, text, uuid);
CREATE OR REPLACE FUNCTION fn_booking_create(p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text, p_scheduled_at timestamp with time zone, p_address jsonb, p_latitude numeric, p_longitude numeric, p_instructions text, p_selections jsonb, p_subtotal numeric, p_platform_fee numeric, p_tax numeric, p_total numeric, p_pricing_version integer, p_items jsonb, p_idempotency_key text, p_service_id uuid DEFAULT NULL::uuid, p_payment_method text DEFAULT 'after_service'::text)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE tz text; slots jsonb; local_ts timestamp; cap int; taken int; v_id uuid; v_status text; v_open boolean; v_existing uuid;
BEGIN
    IF p_idempotency_key IS NOT NULL THEN
        SELECT id INTO v_existing FROM bookings WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
        IF FOUND THEN
            RETURN QUERY SELECT * FROM v_bookings WHERE id = v_existing;
            RETURN;
        END IF;
    END IF;

    SELECT status, is_open INTO v_status, v_open FROM vendors WHERE id = p_vendor_id FOR UPDATE;   -- serialises bookings per vendor
    IF NOT FOUND OR v_status <> 'approved' THEN
        RAISE EXCEPTION 'This vendor is not available' USING ERRCODE = 'VG400';
    END IF;
    IF NOT v_open THEN
        RAISE EXCEPTION 'This vendor is not accepting bookings right now' USING ERRCODE = 'VG409';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM vendor_categories WHERE vendor_id = p_vendor_id AND category_id = p_category_id) THEN
        RAISE EXCEPTION 'This vendor does not offer the selected service' USING ERRCODE = 'VG400';
    END IF;

    IF p_service_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id AND category_id = p_category_id AND status = 'approved') THEN
        RAISE EXCEPTION 'This service is no longer available' USING ERRCODE = 'VG409';
    END IF;

    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    SELECT COALESCE((SELECT value FROM platform_settings WHERE key = 'booking_slots'), '[]'::jsonb) INTO slots;
    IF p_scheduled_at <= now() THEN
        RAISE EXCEPTION 'Please choose a future time slot' USING ERRCODE = 'VG400';
    END IF;
    local_ts := p_scheduled_at AT TIME ZONE tz;
    IF NOT (to_char(local_ts, 'HH24:MI') = ANY (ARRAY(SELECT jsonb_array_elements_text(slots))))
       OR date_trunc('minute', local_ts) <> local_ts THEN
        RAISE EXCEPTION 'Please choose one of the available time slots' USING ERRCODE = 'VG400';
    END IF;

    SELECT count(*) INTO cap FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = p_vendor_id AND u.status = 'active';
    SELECT count(*) INTO taken FROM bookings
     WHERE vendor_id = p_vendor_id AND scheduled_at = p_scheduled_at
       AND status IN ('payment_pending', 'pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress');
    IF cap = 0 OR taken >= cap THEN
        RAISE EXCEPTION 'That time slot is no longer available' USING ERRCODE = 'VG409';
    END IF;

    INSERT INTO bookings (code, user_id, vendor_id, category_id, service_name, service_details, address, latitude, longitude,
                          scheduled_at, instructions, selections, subtotal, platform_fee, tax, discount, total,
                          pricing_version, status, idempotency_key, service_id, payment_method)
    VALUES ('VOP' || lpad(nextval('booking_code_seq')::text, 8, '0'), p_user_id, p_vendor_id, p_category_id, p_service_name,
            p_service_details, p_address, p_latitude, p_longitude, p_scheduled_at, p_instructions, COALESCE(p_selections, '{}'::jsonb),
            p_subtotal, p_platform_fee, p_tax, 0, p_total, p_pricing_version, CASE WHEN p_payment_method = 'card' THEN 'payment_pending' ELSE 'pending' END, p_idempotency_key, p_service_id, p_payment_method)
    RETURNING id INTO v_id;

    INSERT INTO booking_items (booking_id, kind, label, amount)
    SELECT v_id, i ->> 'kind', i ->> 'label', (i ->> 'amount')::numeric FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) AS i;
    IF p_payment_method = 'card' THEN
        PERFORM fn_booking_event(v_id, NULL, 'payment_pending', p_user_id, 'Waiting for the card payment');
    ELSE
        PERFORM fn_booking_event(v_id, NULL, 'pending', p_user_id, 'Booking placed');
    END IF;

    RETURN QUERY SELECT * FROM v_bookings WHERE id = v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_vendor_availability(p_vendor_id uuid, p_date date)
 RETURNS TABLE(slot text, starts_at timestamp with time zone, available boolean)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE tz text; slots jsonb; cap int; s text; ts timestamptz;
BEGIN
    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    SELECT COALESCE((SELECT value FROM platform_settings WHERE key = 'booking_slots'), '[]'::jsonb) INTO slots;
    SELECT count(*) INTO cap FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = p_vendor_id AND u.status = 'active';
    FOR s IN SELECT jsonb_array_elements_text(slots) LOOP
        ts := (p_date + s::time) AT TIME ZONE tz;
        RETURN QUERY SELECT s, ts,
            (ts > now() AND (SELECT count(*) FROM bookings b
                              WHERE b.vendor_id = p_vendor_id AND b.scheduled_at = ts
                                AND b.status IN ('payment_pending', 'pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress')) < cap);
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_booking_reschedule(p_user_id uuid, p_id uuid, p_scheduled_at timestamp with time zone)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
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
       AND status IN ('payment_pending', 'pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress');
    IF cap = 0 OR taken >= cap THEN RAISE EXCEPTION 'That time slot is no longer available' USING ERRCODE = 'VG409'; END IF;

    UPDATE bookings SET scheduled_at = p_scheduled_at, status = 'pending' WHERE id = b.id;   -- the vendor accepts the new time
    PERFORM fn_booking_event(b.id, b.status, 'pending', p_user_id, 'Rescheduled by customer');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_booking_customer_cancel(p_user_id uuid, p_id uuid, p_reason text)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status NOT IN ('payment_pending', 'pending', 'confirmed') THEN
        RAISE EXCEPTION 'This booking can no longer be cancelled (it is %)', b.status USING ERRCODE = 'VG409';
    END IF;
    UPDATE bookings SET status = 'cancelled', cancelled_by = p_user_id, cancelled_by_role = 'user', cancel_reason = NULLIF(trim(p_reason), ''),
                        idempotency_key = CASE WHEN b.status = 'payment_pending' THEN NULL ELSE idempotency_key END   -- the same order can be tried again
     WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, 'cancelled', p_user_id, COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled by customer'));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_admin_booking_restart(p_admin_id uuid, p_id uuid, p_notes text)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status IN ('payment_pending', 'pending', 'completed') THEN
        RAISE EXCEPTION 'A % booking cannot be restarted', b.status USING ERRCODE = 'VG409';
    END IF;
    IF b.scheduled_at <= now() THEN
        RAISE EXCEPTION 'The scheduled time has passed; reschedule the booking first' USING ERRCODE = 'VG409';
    END IF;
    IF b.status = 'cancelled' AND EXISTS (SELECT 1 FROM payments WHERE booking_id = b.id AND status = 'succeeded') THEN
        RAISE EXCEPTION 'The refund of this booking is not finished yet. Please try again shortly.' USING ERRCODE = 'VG409';
    END IF;
    -- the card payment went back to the customer: from now on they pay after the service
    IF b.payment_status <> 'paid' THEN
        UPDATE bookings SET payment_method = 'after_service', payment_status = 'unpaid' WHERE id = b.id;
    END IF;
    UPDATE bookings SET status = 'pending', service_boy_id = NULL, service_boy_accepted_at = NULL, started_at = NULL,
                        cancelled_by = NULL, cancelled_by_role = NULL, cancel_reason = NULL
     WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, 'pending', p_admin_id, 'Restarted by admin' || COALESCE(': ' || NULLIF(trim(p_notes), ''), ''));
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'booking.restart', 'booking', b.id::text, jsonb_build_object('notes', p_notes, 'from', b.status));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_user_bookings(p_user_id uuid, p_tab text, p_limit integer, p_offset integer)
 RETURNS SETOF v_bookings
 LANGUAGE sql
 STABLE
AS $function$
    SELECT * FROM v_bookings b
     WHERE b.user_id = p_user_id AND (b.is_placed OR b.status = 'payment_pending')
       AND (p_tab IS NULL
            OR (p_tab = 'upcoming' AND b.status NOT IN ('completed', 'cancelled'))
            OR (p_tab = 'previous' AND b.status IN ('completed', 'cancelled')))
     ORDER BY CASE WHEN p_tab = 'previous' THEN NULL ELSE b.scheduled_at END ASC, b.scheduled_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION fn_booking_get(p_id uuid, p_user_id uuid, p_vendor_id uuid, p_service_boy_user_id uuid)
 RETURNS SETOF v_bookings
 LANGUAGE sql
 STABLE
AS $function$
    SELECT * FROM v_bookings b
     WHERE b.id = p_id
       AND (p_user_id IS NULL OR b.user_id = p_user_id)
       AND (p_vendor_id IS NULL OR (b.vendor_id = p_vendor_id AND b.is_placed))
       AND (p_service_boy_user_id IS NULL OR b.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_service_boy_user_id));
$function$;

CREATE OR REPLACE FUNCTION fn_vendor_bookings(p_vendor_id uuid, p_status text, p_limit integer, p_offset integer)
 RETURNS SETOF v_bookings
 LANGUAGE sql
 STABLE
AS $function$
    SELECT * FROM v_bookings b
     WHERE b.vendor_id = p_vendor_id AND b.is_placed AND (p_status IS NULL OR b.status = ANY (fn_status_list(p_status)))
     ORDER BY b.scheduled_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION fn_vendor_recent_bookings(p_vendor_id uuid, p_limit integer)
 RETURNS SETOF v_bookings
 LANGUAGE sql
 STABLE
AS $function$
    SELECT * FROM v_bookings b WHERE b.vendor_id = p_vendor_id AND b.is_placed ORDER BY b.created_at DESC LIMIT COALESCE(p_limit, 5);
$function$;

CREATE OR REPLACE FUNCTION fn_vendor_booking_counts(p_vendor_id uuid)
 RETURNS TABLE(status text, total integer)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT b.status, count(*)::int FROM bookings b WHERE b.vendor_id = p_vendor_id AND b.is_placed GROUP BY b.status;
$function$;

CREATE OR REPLACE FUNCTION fn_vendor_dashboard(p_vendor_id uuid)
 RETURNS TABLE(is_store_open boolean, total_services integer, total_locations integer, total_service_boys integer, total_bookings integer, pending_bookings integer, completed_bookings integer, today_bookings integer, today_revenue numeric, week_bookings integer, week_revenue numeric, total_revenue numeric, average_rating numeric, total_reviews integer)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE tz text; day_start timestamptz; day_end timestamptz; wk_start timestamptz;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = p_vendor_id) THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    day_start := date_trunc('day', now() AT TIME ZONE tz) AT TIME ZONE tz;
    day_end   := (date_trunc('day', now() AT TIME ZONE tz) + interval '1 day') AT TIME ZONE tz;
    wk_start  := (date_trunc('day', now() AT TIME ZONE tz) - interval '6 days') AT TIME ZONE tz;

    RETURN QUERY
    SELECT v.is_open,
           (SELECT count(*)::int FROM services s WHERE s.vendor_id = v.id AND s.status = 'approved'),
           (SELECT count(*)::int FROM vendor_areas va WHERE va.vendor_id = v.id),
           (SELECT count(*)::int FROM service_boys sb WHERE sb.vendor_id = v.id),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'pending'),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'completed'),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status <> 'cancelled' AND b.scheduled_at >= day_start AND b.scheduled_at < day_end),
           COALESCE((SELECT sum(b.total) FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'completed' AND b.completed_at >= day_start AND b.completed_at < day_end), 0),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status <> 'cancelled' AND b.scheduled_at >= wk_start AND b.scheduled_at < day_end),
           COALESCE((SELECT sum(b.total) FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'completed' AND b.completed_at >= wk_start AND b.completed_at < day_end), 0),
           COALESCE((SELECT sum(b.total) FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'completed'), 0),
           v.rating_avg,
           v.rating_count
      FROM vendors v WHERE v.id = p_vendor_id;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_admin_bookings(p_status text, p_search text, p_vendor_id uuid, p_limit integer, p_offset integer)
 RETURNS SETOF v_bookings
 LANGUAGE sql
 STABLE
AS $function$
    SELECT * FROM v_bookings b
     WHERE b.is_placed AND (p_status IS NULL OR b.status = ANY (fn_status_list(p_status)))
       AND (p_vendor_id IS NULL OR b.vendor_id = p_vendor_id)
       AND (p_search IS NULL OR b.service_name ILIKE '%' || p_search || '%' OR b.customer_name ILIKE '%' || p_search || '%'
                             OR b.code ILIKE '%' || p_search || '%')
     ORDER BY b.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION fn_admin_booking_counts()
 RETURNS TABLE(status text, total integer)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT s.status, count(b.id)::int
      FROM (VALUES ('pending'), ('confirmed'), ('assigned'), ('on_way'), ('arrived'), ('in_progress'), ('completed'), ('cancelled')) AS s (status)
      LEFT JOIN bookings b ON b.status = s.status AND b.is_placed
     GROUP BY s.status;
$function$;

CREATE OR REPLACE FUNCTION fn_customer_stats(p_user_id uuid)
 RETURNS TABLE(total_bookings integer, active_bookings integer, completed_bookings integer, cancelled_bookings integer, favorite_vendors integer, reviews_given integer)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT (SELECT count(*)::int FROM bookings WHERE is_placed AND user_id = p_user_id),
           (SELECT count(*)::int FROM bookings WHERE is_placed AND user_id = p_user_id AND status NOT IN ('completed', 'cancelled')),
           (SELECT count(*)::int FROM bookings WHERE is_placed AND user_id = p_user_id AND status = 'completed'),
           (SELECT count(*)::int FROM bookings WHERE is_placed AND user_id = p_user_id AND status = 'cancelled'),
           (SELECT count(*)::int FROM favorite_vendors WHERE user_id = p_user_id),
           (SELECT count(*)::int FROM reviews WHERE user_id = p_user_id);
$function$;

CREATE OR REPLACE FUNCTION fn_admin_dashboard_stats(p_tz text)
 RETURNS TABLE(total_vendors integer, pending_vendors integer, active_vendors integer, total_customers integer, total_service_boys integer, total_services integer, pending_service_requests integer, total_bookings integer, pending_bookings integer, completed_bookings integer, today_bookings integer, week_bookings integer, total_revenue numeric, today_revenue numeric, week_revenue numeric, monthly_revenue numeric, revenue_growth_week numeric, bookings_growth_week numeric)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE day_start timestamptz; wk_start timestamptz; prev_wk_start timestamptz; month_start timestamptz;
        rev_week numeric; rev_prev numeric; bk_week int; bk_prev int;
BEGIN
    day_start := date_trunc('day', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz;
    wk_start := now() - interval '7 days';
    prev_wk_start := now() - interval '14 days';
    month_start := date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz;

    SELECT COALESCE(sum(total), 0) INTO rev_prev FROM bookings WHERE completed_at >= prev_wk_start AND completed_at < wk_start AND status = 'completed';
    SELECT count(*)::int INTO bk_week FROM bookings WHERE is_placed AND created_at >= wk_start;
    SELECT count(*)::int INTO bk_prev FROM bookings WHERE is_placed AND created_at >= prev_wk_start AND created_at < wk_start;
    SELECT COALESCE(sum(total), 0) INTO rev_week FROM bookings WHERE completed_at >= wk_start AND status = 'completed';

    RETURN QUERY
    SELECT (SELECT count(*)::int FROM vendors),
           (SELECT count(*)::int FROM vendors WHERE status IN ('pending', 'under_review')),
           (SELECT count(*)::int FROM vendors WHERE status = 'approved'),
           (SELECT count(*)::int FROM users WHERE role = 'user'),
           (SELECT count(*)::int FROM service_boys),
           (SELECT count(*)::int FROM services WHERE status = 'approved'),
           (SELECT count(*)::int FROM service_requests WHERE status = 'pending'),
           (SELECT count(*)::int FROM bookings WHERE is_placed),
           (SELECT count(*)::int FROM bookings WHERE status = 'pending'),
           (SELECT count(*)::int FROM bookings WHERE status = 'completed'),
           (SELECT count(*)::int FROM bookings WHERE is_placed AND created_at >= day_start),
           bk_week,
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed'),
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed' AND completed_at >= day_start),
           rev_week,
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed' AND completed_at >= month_start),
           CASE WHEN rev_prev > 0 THEN round((rev_week - rev_prev) / rev_prev * 100, 1) END,
           CASE WHEN bk_prev > 0 THEN round((bk_week - bk_prev)::numeric / bk_prev * 100, 1) END;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_notify_booking()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE v_vendor_user uuid; v_boy_user uuid; v_data jsonb; v_label text;
BEGIN
    v_data := jsonb_build_object('bookingId', NEW.id, 'code', NEW.code);
    v_label := NEW.code || COALESCE(' · ' || NEW.service_name, '');
    SELECT user_id INTO v_vendor_user FROM vendors WHERE id = NEW.vendor_id;

    -- not paid yet: the vendor hears of it once it is
    IF NEW.status = 'payment_pending' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'payment_pending' AND NEW.status = 'cancelled' THEN
        IF NEW.cancelled_by_role = 'system' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_cancelled', 'Your booking was not placed: it was not paid in time', v_label, v_data);
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' OR OLD.status = 'payment_pending' THEN
        PERFORM fn_notify(v_vendor_user, 'booking_new', 'New booking request', v_label, v_data);
        PERFORM fn_notify(NEW.user_id, 'booking_placed', 'Booking placed - waiting for the vendor to confirm', v_label, v_data);
        RETURN NEW;
    END IF;

    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN                     -- moved to another vendor by an admin
        PERFORM fn_notify(v_vendor_user, 'booking_new', 'New booking request', v_label, v_data);
        PERFORM fn_notify(NEW.user_id, 'booking_update', 'Your booking was moved to another vendor', v_label, v_data);
        RETURN NEW;
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NEW.status = 'confirmed' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_confirmed', 'Booking confirmed', v_label, v_data);
        ELSIF NEW.status = 'assigned' THEN
            SELECT user_id INTO v_boy_user FROM service_boys WHERE id = NEW.service_boy_id;
            PERFORM fn_notify(NEW.user_id, 'booking_assigned', 'A service boy was assigned', v_label, v_data);
            PERFORM fn_notify(v_boy_user, 'job_assigned', 'New job assigned', v_label, v_data);
        ELSIF NEW.status = 'on_way' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_on_way', 'Your service boy is on the way', v_label, v_data);
        ELSIF NEW.status = 'arrived' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_arrived', 'Your service boy has arrived', v_label, v_data);
        ELSIF NEW.status = 'in_progress' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_started', 'Your service has started', v_label, v_data);
        ELSIF NEW.status = 'completed' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_completed', 'Booking completed - please rate your service', v_label, v_data);
            PERFORM fn_notify(v_vendor_user, 'booking_completed', 'Booking completed', v_label, v_data);
        ELSIF NEW.status = 'cancelled' THEN
            IF NEW.cancelled_by_role = 'user' THEN
                PERFORM fn_notify(v_vendor_user, 'booking_cancelled', 'Booking cancelled by the customer', v_label, v_data);
            ELSE
                PERFORM fn_notify(NEW.user_id, 'booking_cancelled', 'Your booking was cancelled', v_label || COALESCE(' · ' || NEW.cancel_reason, ''), v_data);
            END IF;
            IF OLD.service_boy_id IS NOT NULL THEN
                SELECT user_id INTO v_boy_user FROM service_boys WHERE id = OLD.service_boy_id;
                PERFORM fn_notify(v_boy_user, 'job_cancelled', 'A job was cancelled', v_label, v_data);
            END IF;
        ELSIF NEW.status = 'pending' AND OLD.status = 'confirmed' THEN
            PERFORM fn_notify(v_vendor_user, 'booking_rescheduled', 'Booking time changed - please accept again', v_label, v_data);
        END IF;
    ELSIF NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at THEN
        PERFORM fn_notify(v_vendor_user, 'booking_rescheduled', 'Booking time changed', v_label, v_data);
    END IF;
    RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------
-- Card payments. provider_ref = the Stripe PaymentIntent.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_pay_until(p_created_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
    SELECT p_created_at + make_interval(mins => COALESCE((SELECT (value #>> '{}')::int FROM platform_settings WHERE key = 'booking_expiry_min'), 30));
$$;

-- May this booking be paid by card now? Returns what is needed to do it.
CREATE OR REPLACE FUNCTION fn_payment_start(p_user_id uuid, p_booking_id uuid)
RETURNS TABLE (total numeric, code text, open_ref text, attempt integer) LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_booking_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.payment_status = 'paid' THEN RAISE EXCEPTION 'This booking is already paid' USING ERRCODE = 'VG409'; END IF;
    IF b.status NOT IN ('payment_pending', 'completed') THEN
        RAISE EXCEPTION 'This booking cannot be paid now. Bookings with payment after the service are paid when the job is done.' USING ERRCODE = 'VG409';
    END IF;
    IF b.payment_status = 'refunded' THEN RAISE EXCEPTION 'This booking was refunded' USING ERRCODE = 'VG409'; END IF;
    IF b.status = 'payment_pending' AND now() > fn_booking_pay_until(b.created_at) THEN
        RAISE EXCEPTION 'The time to pay for this booking has passed. Please book again.' USING ERRCODE = 'VG409';
    END IF;
    RETURN QUERY SELECT b.total, b.code,
        (SELECT p.provider_ref FROM payments p WHERE p.booking_id = b.id AND p.provider = 'stripe' AND p.status = 'pending' ORDER BY p.created_at DESC LIMIT 1),
        (SELECT count(*)::int FROM payments p WHERE p.booking_id = b.id);
END;
$$;

CREATE OR REPLACE FUNCTION fn_payment_add(p_booking_id uuid, p_ref text, p_amount numeric)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO payments (booking_id, user_id, provider, provider_ref, amount, method)
    SELECT b.id, b.user_id, 'stripe', p_ref, p_amount, 'card' FROM bookings b WHERE b.id = p_booking_id
    ON CONFLICT (provider_ref) DO NOTHING;
$$;

-- Another payment already covers this booking (cash was taken while a card payment was open)
CREATE OR REPLACE FUNCTION fn_payment_is_double(p payments)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM payments o WHERE o.booking_id = p.booking_id AND o.id <> p.id AND o.status = 'succeeded'
                                             AND (o.provider = 'cash' OR o.created_at < p.created_at));
$$;

-- Stripe confirmed the money. Returns no row for an unknown payment or a wrong amount; refund = the money must go back.
CREATE OR REPLACE FUNCTION fn_payment_succeeded(p_ref text, p_amount numeric)
RETURNS TABLE (booking_id uuid, refund boolean) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE p payments; b bookings; v_double boolean;
BEGIN
    SELECT k.* INTO b FROM bookings k WHERE k.id = (SELECT x.booking_id FROM payments x WHERE x.provider_ref = p_ref) FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT x.* INTO p FROM payments x WHERE x.provider_ref = p_ref FOR UPDATE;
    IF p.amount <> p_amount THEN RETURN; END IF;
    v_double := fn_payment_is_double(p);
    IF p.status IN ('pending', 'failed') THEN
        UPDATE payments SET status = 'succeeded' WHERE id = p.id;
        IF b.status <> 'cancelled' AND NOT v_double THEN
            UPDATE bookings SET payment_status = 'paid', status = CASE WHEN status = 'payment_pending' THEN 'pending' ELSE status END WHERE id = b.id;
            IF b.status = 'payment_pending' THEN
                PERFORM fn_booking_event(b.id, 'payment_pending', 'pending', b.user_id, 'Booking placed, paid by card');
            ELSE
                PERFORM fn_notify((SELECT user_id FROM vendors WHERE id = b.vendor_id), 'payment_received', 'The customer paid by card', b.code, jsonb_build_object('bookingId', b.id, 'code', b.code));
            END IF;
            PERFORM fn_notify(b.user_id, 'payment_received', 'Payment received: $' || to_char(p.amount, 'FM999999990.00'), b.code, jsonb_build_object('bookingId', b.id, 'code', b.code));
        END IF;
        p.status := 'succeeded';
    END IF;
    RETURN QUERY SELECT b.id, p.status = 'succeeded' AND p.refund_error IS NULL AND (b.status = 'cancelled' OR v_double);
END;
$$;

-- The payment can no longer be completed
CREATE OR REPLACE FUNCTION fn_payment_closed(p_ref text)
RETURNS void LANGUAGE sql AS $$
    UPDATE payments SET status = 'failed' WHERE provider_ref = p_ref AND status = 'pending';
$$;

CREATE OR REPLACE FUNCTION fn_payment_refunded(p_ref text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE p payments; b bookings;
BEGIN
    SELECT k.* INTO b FROM bookings k WHERE k.id = (SELECT x.booking_id FROM payments x WHERE x.provider_ref = p_ref) FOR UPDATE;
    SELECT x.* INTO p FROM payments x WHERE x.provider_ref = p_ref FOR UPDATE;
    IF NOT FOUND OR p.status <> 'succeeded' THEN RETURN; END IF;
    UPDATE payments SET status = 'refunded', refunded_at = now(), refund_error = NULL WHERE id = p.id;
    IF b.payment_status = 'paid' AND NOT EXISTS (SELECT 1 FROM payments o WHERE o.booking_id = b.id AND o.status = 'succeeded') THEN
        UPDATE bookings SET payment_status = 'refunded' WHERE id = b.id;
    END IF;
    PERFORM fn_notify(b.user_id, 'payment_refunded', 'Refund sent: $' || to_char(p.amount, 'FM999999990.00'),
                      b.code || ' · it can take 5 to 10 days to show on your card', jsonb_build_object('bookingId', b.id, 'code', b.code));
END;
$$;

-- Stripe refused the refund or it bounced: not tried again by itself, the admins must look at it in Stripe
CREATE OR REPLACE FUNCTION fn_payment_refund_failed(p_ref text, p_error text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE p payments; v_code text;
BEGIN
    UPDATE payments SET refund_error = p_error, status = 'succeeded' WHERE provider_ref = p_ref AND refund_error IS NULL AND status IN ('succeeded', 'refunded') RETURNING * INTO p;
    IF NOT FOUND THEN RETURN; END IF;
    UPDATE bookings SET payment_status = 'paid' WHERE id = p.booking_id AND payment_status = 'refunded';
    SELECT code INTO v_code FROM bookings WHERE id = p.booking_id;
    PERFORM fn_notify(u.id, 'payment_problem', 'A refund failed: check it in Stripe', v_code || ' · ' || p_ref, jsonb_build_object('bookingId', p.booking_id, 'code', v_code))
       FROM users u WHERE u.role = 'admin';
END;
$$;

-- Card payments that need something from Stripe: of one booking, or all that were left open.
--   close = give up on it when Stripe says it is not paid
CREATE OR REPLACE FUNCTION fn_payments_to_settle(p_booking_id uuid)
RETURNS TABLE (ref text, status text, close boolean) LANGUAGE sql STABLE AS $$
    SELECT p.provider_ref, p.status,
           b.status = 'cancelled' OR b.payment_status = 'paid' OR p.created_at < now() - interval '1 day'
           OR (b.status = 'payment_pending' AND now() > fn_booking_pay_until(b.created_at))
      FROM payments p JOIN bookings b ON b.id = p.booking_id
     WHERE p.provider = 'stripe' AND (p_booking_id IS NULL OR b.id = p_booking_id)
       AND ((p.status = 'pending' AND (p_booking_id IS NOT NULL OR p.created_at < now() - interval '1 minute'))
            OR (p.status = 'succeeded' AND p.refund_error IS NULL AND (b.status = 'cancelled' OR fn_payment_is_double(p))))
     ORDER BY p.created_at LIMIT 100;
$$;

-- Card bookings nobody paid: cancelled, so the time is free again. Open payments are closed at Stripe first.
CREATE OR REPLACE FUNCTION fn_bookings_expire_unpaid()
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE r record; n integer := 0;
BEGIN
    FOR r IN SELECT b.id FROM bookings b
              WHERE b.status = 'payment_pending' AND now() > fn_booking_pay_until(b.created_at)
                AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.id AND p.status IN ('pending', 'succeeded'))
              FOR UPDATE SKIP LOCKED LOOP
        UPDATE bookings SET status = 'cancelled', cancelled_by_role = 'system', cancel_reason = 'Not paid in time', idempotency_key = NULL WHERE id = r.id;
        PERFORM fn_booking_event(r.id, 'payment_pending', 'cancelled', NULL, 'Not paid in time');
        n := n + 1;
    END LOOP;
    RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION fn_stripe_event_seen(p_id text, p_type text)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO stripe_events (event_id, type) VALUES (p_id, p_type) ON CONFLICT DO NOTHING;
$$;

-- ---------------------------------------------------------------------
-- Cash, recorded by the vendor or by the service boy who did the job
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_cash_received(p_actor uuid, p_id uuid, p_vendor_id uuid)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings k WHERE k.id = p_id AND k.is_placed
       AND (k.vendor_id = p_vendor_id OR k.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_actor)) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.payment_status = 'paid' THEN RAISE EXCEPTION 'This booking is already paid' USING ERRCODE = 'VG409'; END IF;
    IF b.status <> 'completed' OR b.payment_status = 'refunded' THEN
        RAISE EXCEPTION 'Cash can be recorded once the job is completed' USING ERRCODE = 'VG409';
    END IF;
    INSERT INTO payments (booking_id, user_id, provider, amount, status, method) VALUES (b.id, b.user_id, 'cash', b.total, 'succeeded', 'cash');
    UPDATE bookings SET payment_status = 'paid' WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, b.status, p_actor, 'Paid in cash');
    PERFORM fn_notify(b.user_id, 'payment_received', 'Cash payment recorded: $' || to_char(b.total, 'FM999999990.00'), b.code, jsonb_build_object('bookingId', b.id, 'code', b.code));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Vega and the vendors. Counts completed, paid bookings that were not settled yet:
--   card: Vega has the money and owes the vendor its share; cash: the vendor has it and owes Vega commission, fee and tax.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_vendor_balances(p_vendor_id uuid)
RETURNS TABLE (vendor_id uuid, vendor_name text, card_jobs integer, card_amount numeric, cash_jobs integer, cash_amount numeric,
               balance numeric, unpaid_jobs integer, unpaid_amount numeric, last_settled_at timestamptz) LANGUAGE sql STABLE AS $$
    SELECT v.id, v.business_name,
           count(*) FILTER (WHERE x.how = 'card')::int, COALESCE(sum(x.share) FILTER (WHERE x.how = 'card'), 0),
           count(*) FILTER (WHERE x.how = 'cash')::int, COALESCE(sum(x.total - x.share) FILTER (WHERE x.how = 'cash'), 0),
           COALESCE(sum(CASE x.how WHEN 'card' THEN x.share WHEN 'cash' THEN x.share - x.total END), 0),
           count(*) FILTER (WHERE x.how = 'unpaid')::int, COALESCE(sum(x.total) FILTER (WHERE x.how = 'unpaid'), 0),
           (SELECT max(p.paid_at) FROM payouts p WHERE p.recipient_id = v.user_id)
      FROM vendors v
      LEFT JOIN (SELECT e.vendor_id, b.total, e.gross - e.platform_cut AS share,
                        CASE WHEN b.payment_status = 'paid' THEN b.paid_with WHEN b.payment_status IN ('unpaid', 'failed') THEN 'unpaid' END AS how
                   FROM earnings e JOIN v_bookings b ON b.id = e.booking_id WHERE e.status = 'pending') x ON x.vendor_id = v.id
     WHERE (p_vendor_id IS NULL OR v.id = p_vendor_id)
     GROUP BY v.id
    HAVING p_vendor_id IS NOT NULL OR count(x.how) > 0 OR EXISTS (SELECT 1 FROM payouts p WHERE p.recipient_id = v.user_id)
     ORDER BY 7 DESC, 2;
$$;

-- The admin paid the vendor (or got the money from the vendor) outside the app. p_amount = the balance the admin saw.
CREATE OR REPLACE FUNCTION fn_admin_vendor_settle(p_admin_id uuid, p_vendor_id uuid, p_amount numeric)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_user uuid; v_balance numeric; v_payout uuid; v_ids uuid[];
BEGIN
    SELECT user_id INTO v_user FROM vendors WHERE id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404'; END IF;
    SELECT array_agg(e.id), COALESCE(sum(CASE b.paid_with WHEN 'cash' THEN e.gross - e.platform_cut - b.total ELSE e.gross - e.platform_cut END), 0)
      INTO v_ids, v_balance
      FROM earnings e JOIN v_bookings b ON b.id = e.booking_id
     WHERE e.vendor_id = p_vendor_id AND e.status = 'pending' AND b.payment_status = 'paid';
    IF v_ids IS NULL THEN RAISE EXCEPTION 'There is nothing to settle with this vendor' USING ERRCODE = 'VG409'; END IF;
    IF v_balance <> p_amount THEN RAISE EXCEPTION 'The amount has changed. Please check it again.' USING ERRCODE = 'VG409'; END IF;
    INSERT INTO payouts (recipient_id, amount, status, paid_at) VALUES (v_user, v_balance, 'paid', now()) RETURNING id INTO v_payout;
    UPDATE earnings SET status = 'paid', payout_id = v_payout WHERE id = ANY (v_ids);
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'vendor.settle', 'vendor', p_vendor_id::text, jsonb_build_object('amount', v_balance, 'jobs', cardinality(v_ids)));
    PERFORM fn_notify(v_user, 'payment_settled',
        CASE WHEN v_balance >= 0 THEN 'Vega paid you $' || to_char(v_balance, 'FM999999990.00') ELSE 'Vega received $' || to_char(-v_balance, 'FM999999990.00') || ' from you' END,
        cardinality(v_ids) || ' completed jobs', '{}'::jsonb);
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('023_payments') ON CONFLICT DO NOTHING;
