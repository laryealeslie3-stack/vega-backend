-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 007: Vendor dashboard + store open/closed switch + service-boy home stats.
--   * vendor Home: switch "Accepting Bookings / Not Accepting", stat cards, recent bookings
--       (api.ts: GET /vendor/dashboard, GET /vendor/stats; the switch had no endpoint)
--   * service-boy Home: stats (jobs done, pending, rating, ...)  (api.ts: GET /service-boy/stats)
-- Definitions (the app does not define them; D8/D17 in docs/UI_REQUIREMENTS.md — change here if you decide otherwise):
--   "today" = the platform time zone's calendar day; "week" = the last 7 days including today
--   revenue  = sum of booking totals of COMPLETED bookings (gross; commission is not modelled yet)
--   todayBookings = bookings scheduled today that are not cancelled;  todayRevenue = completed today
-- Run after 006. Idempotent.
-- =====================================================================

ALTER TABLE vendors ADD COLUMN IF NOT EXISTS is_open boolean NOT NULL DEFAULT true;   -- store open for new bookings

-- Switch the store. A closed store is hidden from booking quotes and cannot receive new bookings.
CREATE OR REPLACE FUNCTION fn_vendor_set_store_open(p_vendor_id uuid, p_is_open boolean)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    UPDATE vendors SET is_open = COALESCE(p_is_open, true) WHERE id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN COALESCE(p_is_open, true);
END;
$$;

-- Closed stores are not offered to customers
CREATE OR REPLACE FUNCTION fn_vendors_for_booking(p_category_id uuid, p_area_id uuid)
RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    SELECT v.* FROM v_vendors_public v
     WHERE EXISTS (SELECT 1 FROM vendors vv WHERE vv.id = v.id AND vv.is_open)
       AND EXISTS (SELECT 1 FROM vendor_categories vc WHERE vc.vendor_id = v.id AND vc.category_id = p_category_id)
       AND EXISTS (SELECT 1 FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = v.id AND u.status = 'active')
       AND (p_area_id IS NULL OR EXISTS (SELECT 1 FROM vendor_areas va WHERE va.vendor_id = v.id AND va.area_id = p_area_id AND va.is_active))
     ORDER BY v.rating DESC, v.total_bookings DESC;
$$;

-- fn_booking_create: refuse closed stores (same body as 006 plus one check)
CREATE OR REPLACE FUNCTION fn_booking_create(
    p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text,
    p_scheduled_at timestamptz, p_address jsonb, p_latitude numeric, p_longitude numeric, p_instructions text,
    p_selections jsonb, p_subtotal numeric, p_platform_fee numeric, p_tax numeric, p_total numeric,
    p_pricing_version int, p_items jsonb, p_idempotency_key text
) RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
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
       AND status IN ('pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress');
    IF cap = 0 OR taken >= cap THEN
        RAISE EXCEPTION 'That time slot is no longer available' USING ERRCODE = 'VG409';
    END IF;

    INSERT INTO bookings (code, user_id, vendor_id, category_id, service_name, service_details, address, latitude, longitude,
                          scheduled_at, instructions, selections, subtotal, platform_fee, tax, discount, total,
                          pricing_version, status, idempotency_key)
    VALUES ('VOP' || lpad(nextval('booking_code_seq')::text, 8, '0'), p_user_id, p_vendor_id, p_category_id, p_service_name,
            p_service_details, p_address, p_latitude, p_longitude, p_scheduled_at, p_instructions, COALESCE(p_selections, '{}'::jsonb),
            p_subtotal, p_platform_fee, p_tax, 0, p_total, p_pricing_version, 'pending', p_idempotency_key)
    RETURNING id INTO v_id;

    INSERT INTO booking_items (booking_id, kind, label, amount)
    SELECT v_id, i ->> 'kind', i ->> 'label', (i ->> 'amount')::numeric FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) AS i;
    PERFORM fn_booking_event(v_id, NULL, 'pending', p_user_id, 'Booking placed');

    RETURN QUERY SELECT * FROM v_bookings WHERE id = v_id;
END;
$$;

-- Vendor Home stat cards (single row)
CREATE OR REPLACE FUNCTION fn_vendor_dashboard(p_vendor_id uuid)
RETURNS TABLE (
    is_store_open boolean, total_services int, total_locations int, total_service_boys int,
    total_bookings int, pending_bookings int, completed_bookings int,
    today_bookings int, today_revenue numeric, week_bookings int, week_revenue numeric,
    total_revenue numeric, average_rating numeric, total_reviews int
) LANGUAGE plpgsql STABLE AS $$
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
           (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = v.id),
           (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = v.id AND b.status = 'pending'),
           (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = v.id AND b.status = 'completed'),
           (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = v.id AND b.status <> 'cancelled' AND b.scheduled_at >= day_start AND b.scheduled_at < day_end),
           COALESCE((SELECT sum(b.total) FROM bookings b WHERE b.vendor_id = v.id AND b.status = 'completed' AND b.completed_at >= day_start AND b.completed_at < day_end), 0),
           (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = v.id AND b.status <> 'cancelled' AND b.scheduled_at >= wk_start AND b.scheduled_at < day_end),
           COALESCE((SELECT sum(b.total) FROM bookings b WHERE b.vendor_id = v.id AND b.status = 'completed' AND b.completed_at >= wk_start AND b.completed_at < day_end), 0),
           COALESCE((SELECT sum(b.total) FROM bookings b WHERE b.vendor_id = v.id AND b.status = 'completed'), 0),
           v.rating_avg,
           v.rating_count
      FROM vendors v WHERE v.id = p_vendor_id;
END;
$$;

-- "Recent Bookings" on the vendor Home: newest first
CREATE OR REPLACE FUNCTION fn_vendor_recent_bookings(p_vendor_id uuid, p_limit int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b WHERE b.vendor_id = p_vendor_id ORDER BY b.created_at DESC LIMIT COALESCE(p_limit, 5);
$$;

-- Service-boy Home stats (single row). pendingJobs = new jobs waiting to be accepted.
-- onTimeRate is not defined by the app (D17) so it is not computed yet.
CREATE OR REPLACE FUNCTION fn_service_boy_stats(p_user_id uuid)
RETURNS TABLE (total_jobs int, completed_jobs int, pending_jobs int, today_jobs int, average_rating numeric, total_reviews int)
LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
DECLARE tz text; day_start timestamptz; day_end timestamptz; v_sb uuid;
BEGIN
    SELECT id INTO v_sb FROM service_boys WHERE user_id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy profile not found' USING ERRCODE = 'VG404';
    END IF;
    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    day_start := date_trunc('day', now() AT TIME ZONE tz) AT TIME ZONE tz;
    day_end   := (date_trunc('day', now() AT TIME ZONE tz) + interval '1 day') AT TIME ZONE tz;

    RETURN QUERY
    SELECT (SELECT count(*)::int FROM bookings b WHERE b.service_boy_id = v_sb AND b.status <> 'cancelled'),
           sb.completed_jobs,
           (SELECT count(*)::int FROM bookings b WHERE b.service_boy_id = v_sb AND b.status = 'assigned' AND b.service_boy_accepted_at IS NULL),
           (SELECT count(*)::int FROM bookings b WHERE b.service_boy_id = v_sb AND b.status <> 'cancelled' AND b.scheduled_at >= day_start AND b.scheduled_at < day_end),
           sb.rating_avg,
           sb.rating_count
      FROM service_boys sb WHERE sb.id = v_sb;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('007_dashboards_store') ON CONFLICT DO NOTHING;
