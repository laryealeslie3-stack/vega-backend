-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 006: Bookings core (customer -> vendor -> service boy), USD.
--
-- Decisions (owner answers + my calls, listed in docs/UI_REQUIREMENTS.md section 9):
--   * Prices come from pricing.ts, stored as editable rows in pricing_rules (versioned). Currency is USD.
--   * The customer picks a VENDOR; the vendor assigns a service boy.
--   * One status vocabulary, the customer app's:
--       pending -> confirmed -> assigned -> on_way -> arrived -> in_progress -> completed        (+ cancelled)
--     - vendor Accept   : pending   -> confirmed
--     - vendor Reject   : pending   -> cancelled   (cancelled_by_role = 'vendor', optional reason)
--     - vendor Assign   : confirmed -> assigned
--     - service boy Accept (job "accepted"): booking stays 'assigned', service_boy_accepted_at is set
--     - service boy Decline: assigned -> confirmed, service boy removed (vendor can assign someone else)
--     - service boy On way / Arrived / Start / Complete: on_way -> arrived -> in_progress -> completed
--   * Payment and cancellation-by-customer are intentionally NOT here yet (owner: "later").
-- Run after 005. Idempotent.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Schema changes
-- ---------------------------------------------------------------------
ALTER TABLE bookings ALTER COLUMN service_id   DROP NOT NULL;          -- bookings come from the parametric flow, not a vendor service row
ALTER TABLE bookings ALTER COLUMN duration_min DROP NOT NULL;
ALTER TABLE bookings ALTER COLUMN status       SET DEFAULT 'pending';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS category_id              uuid REFERENCES categories (id);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_name             text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_details          text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_boy_accepted_at  timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancelled_by_role        text;

ALTER TABLE categories    ADD COLUMN IF NOT EXISTS slug text;           -- 'home' | 'car' | 'office' = bookable parametric flows
CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_slug ON categories (slug) WHERE slug IS NOT NULL;
UPDATE categories SET slug = 'home'   WHERE name = 'Home Cleaning'   AND slug IS NULL;
UPDATE categories SET slug = 'office' WHERE name = 'Office Cleaning' AND slug IS NULL;
UPDATE categories SET slug = 'car'    WHERE name = 'Car Cleaning'    AND slug IS NULL;

ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS requires_quote boolean NOT NULL DEFAULT false;

-- Settings used by bookings (timezone for slot times; the slot list; fee/tax already exist from 001)
INSERT INTO platform_settings (key, value) VALUES
    ('timezone',      '"UTC"'),
    ('booking_slots', '["09:00","10:00","11:00","12:00","14:00","15:00","16:00","17:00"]')   -- the schedule screen's time slots (no 1 PM)
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------
-- Pricing rules, seeded from src/config/pricing.ts ("CENTRALIZED PRICING CONFIGURATION"). Edit rows to change prices.
--   rule_type: fixed (service base) | multiplier (applied to base) | surcharge (added) ; extras are surcharges 'extra.*'
--   price = round(base * multiplier + surcharges + extras); then + platform fee, + tax on (price + fee)
-- ---------------------------------------------------------------------
INSERT INTO pricing_rules (category_id, rule_key, label, rule_type, value, requires_quote)
SELECT c.id, v.rule_key, v.label, v.rule_type, v.value, v.requires_quote
FROM categories c
JOIN (VALUES
    -- HOME
    ('home', 'base',                      'Service base',                 'fixed',      190,  false),
    ('home', 'cleaning_type.standard',    'Standard Cleaning',            'multiplier', 1.0,  false),
    ('home', 'cleaning_type.deep',        'Deep Cleaning',                'multiplier', 1.75, false),
    ('home', 'cleaning_type.moveinout',   'Move-In/Move-Out',             'multiplier', 2.0,  false),
    ('home', 'bedrooms.studio',           'Studio',                       'surcharge',  0,    false),
    ('home', 'bedrooms.1',                '1 Bedroom',                    'surcharge',  0,    false),
    ('home', 'bedrooms.2',                '2 Bedrooms',                   'surcharge',  20,   false),
    ('home', 'bedrooms.3',                '3 Bedrooms',                   'surcharge',  40,   false),
    ('home', 'bedrooms.4',                '4 Bedrooms',                   'surcharge',  60,   false),
    ('home', 'bedrooms.5+',               '5+ Bedrooms',                  'surcharge',  80,   false),
    ('home', 'bathrooms.1',               '1 Bathroom',                   'surcharge',  0,    false),
    ('home', 'bathrooms.2',               '2 Bathrooms',                  'surcharge',  15,   false),
    ('home', 'bathrooms.3',               '3 Bathrooms',                  'surcharge',  30,   false),
    ('home', 'bathrooms.4',               '4 Bathrooms',                  'surcharge',  45,   false),
    ('home', 'bathrooms.5+',              '5+ Bathrooms',                 'surcharge',  60,   false),
    ('home', 'footage.standard',          'Standard (Under 2,500 sq. ft.)',           'surcharge', 0,   false),
    ('home', 'footage.large',             'Large (2,500 - 4,000 sq. ft.)',            'surcharge', 50,  false),
    ('home', 'footage.verylarge',         'Very Large (4,001 - 6,000 sq. ft.)',       'surcharge', 100, false),
    ('home', 'footage.estate',            'Estate (6,001 - 10,000 sq. ft.)',          'surcharge', 175, false),
    ('home', 'extra.oven',                'Inside Oven',                  'surcharge',  20,   false),
    ('home', 'extra.refrigerator',        'Inside Refrigerator',          'surcharge',  20,   false),
    ('home', 'extra.windows',             'Interior Windows',             'surcharge',  30,   false),
    ('home', 'extra.laundry',             'Laundry',                      'surcharge',  25,   false),
    ('home', 'extra.cabinets',            'Inside Cabinets',              'surcharge',  35,   false),
    ('home', 'extra.garage',              'Garage Cleaning',              'surcharge',  40,   false),
    -- CAR
    ('car',  'base',                      'Service base',                 'fixed',      85,   false),
    ('car',  'car_type.sedan',            'Sedan/Hatchback',              'surcharge',  0,    false),
    ('car',  'car_type.suv',              'SUV/Crossover',                'surcharge',  20,   false),
    ('car',  'car_type.truck',            'Pickup Truck',                 'surcharge',  25,   false),
    ('car',  'car_type.van',              'Minivan/Van',                  'surcharge',  30,   false),
    ('car',  'car_type.luxury',           'Luxury Vehicle',               'surcharge',  40,   false),
    ('car',  'service_type.exterior',     'Exterior Wash',                'multiplier', 1.0,  false),
    ('car',  'service_type.interior',     'Interior Clean',               'multiplier', 1.2,  false),
    ('car',  'service_type.full',         'Full Detail',                  'multiplier', 1.8,  false),
    ('car',  'service_type.premium',      'Premium Detail',               'multiplier', 2.5,  false),
    ('car',  'extra.wax',                 'Hand Wax',                     'surcharge',  25,   false),
    ('car',  'extra.engine',              'Engine Bay Clean',             'surcharge',  30,   false),
    ('car',  'extra.headlights',          'Headlight Restoration',        'surcharge',  20,   false),
    ('car',  'extra.odor',                'Odor Removal',                 'surcharge',  25,   false),
    -- OFFICE
    ('office','base',                     'Service base',                 'fixed',      170,  false),
    ('office','size.small',               'Small (Up to 1,000 sq. ft.)',  'surcharge',  0,    false),
    ('office','size.medium',              'Medium (1,001 - 3,000 sq. ft.)','surcharge', 50,   false),
    ('office','size.large',               'Large (3,001 - 5,000 sq. ft.)', 'surcharge', 100,  false),
    ('office','size.enterprise',          'Enterprise (5,000+ sq. ft.)',  'surcharge',  200,  true),   -- the app sends these to "Request a Quote"
    ('office','service_type.standard',    'Standard Cleaning',            'multiplier', 1.0,  false),
    ('office','service_type.deep',        'Deep Cleaning',                'multiplier', 1.5,  false),
    ('office','service_type.sanitization','Sanitization Service',         'multiplier', 1.75, false),
    ('office','extra.carpets',            'Carpet Shampooing',            'surcharge',  50,   false),
    ('office','extra.windows',            'Window Cleaning',              'surcharge',  40,   false),
    ('office','extra.kitchen',            'Kitchen Deep Clean',           'surcharge',  30,   false),
    ('office','extra.restrooms',          'Restroom Sanitization',        'surcharge',  35,   false)
) AS v (slug, rule_key, label, rule_type, value, requires_quote) ON v.slug = c.slug
ON CONFLICT (category_id, rule_key, version) DO NOTHING;

-- ---------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------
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
       b.created_at
FROM bookings b
JOIN users cu          ON cu.id = b.user_id
JOIN vendors v         ON v.id = b.vendor_id
LEFT JOIN categories c ON c.id = b.category_id
LEFT JOIN service_boys sb ON sb.id = b.service_boy_id
LEFT JOIN users su     ON su.id = sb.user_id;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_platform_settings()
RETURNS TABLE (key text, value jsonb) LANGUAGE sql STABLE AS $$
    SELECT s.key, s.value FROM platform_settings s;
$$;

-- Active pricing rules of a bookable category (home | car | office), latest version
CREATE OR REPLACE FUNCTION fn_pricing_for_slug(p_slug text)
RETURNS TABLE (category_id uuid, category_name text, rule_key text, label text, rule_type text, value numeric, requires_quote boolean, version int)
LANGUAGE sql STABLE AS $$
    SELECT c.id, c.name, r.rule_key, r.label, r.rule_type, r.value, r.requires_quote, r.version
      FROM categories c
      JOIN pricing_rules r ON r.category_id = c.id AND r.is_active
     WHERE c.slug = p_slug AND c.is_active
       AND r.version = (SELECT max(r2.version) FROM pricing_rules r2 WHERE r2.category_id = c.id AND r2.is_active)
     ORDER BY r.rule_key;
$$;

CREATE OR REPLACE FUNCTION fn_booking_event(p_booking_id uuid, p_from text, p_to text, p_actor uuid, p_note text)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO booking_events (booking_id, from_status, to_status, actor_id, note) VALUES (p_booking_id, p_from, p_to, p_actor, p_note);
$$;

-- Approved vendors that offer the category and have at least one active service boy (optionally active in an area)
CREATE OR REPLACE FUNCTION fn_vendors_for_booking(p_category_id uuid, p_area_id uuid)
RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    SELECT v.* FROM v_vendors_public v
     WHERE EXISTS (SELECT 1 FROM vendor_categories vc WHERE vc.vendor_id = v.id AND vc.category_id = p_category_id)
       AND EXISTS (SELECT 1 FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = v.id AND u.status = 'active')
       AND (p_area_id IS NULL OR EXISTS (SELECT 1 FROM vendor_areas va WHERE va.vendor_id = v.id AND va.area_id = p_area_id AND va.is_active))
     ORDER BY v.rating DESC, v.total_bookings DESC;
$$;

-- Time slots of a day for a vendor. A slot is free while the bookings in it are fewer than the vendor's active service boys.
CREATE OR REPLACE FUNCTION fn_vendor_availability(p_vendor_id uuid, p_date date)
RETURNS TABLE (slot text, starts_at timestamptz, available boolean) LANGUAGE plpgsql STABLE AS $$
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
                                AND b.status IN ('pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress')) < cap);
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- Customer: create / list / get
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_create(
    p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text,
    p_scheduled_at timestamptz, p_address jsonb, p_latitude numeric, p_longitude numeric, p_instructions text,
    p_selections jsonb, p_subtotal numeric, p_platform_fee numeric, p_tax numeric, p_total numeric,
    p_pricing_version int, p_items jsonb, p_idempotency_key text
) RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE tz text; slots jsonb; local_ts timestamp; cap int; taken int; v_id uuid; v_status text; v_existing uuid;
BEGIN
    IF p_idempotency_key IS NOT NULL THEN
        SELECT id INTO v_existing FROM bookings WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
        IF FOUND THEN
            RETURN QUERY SELECT * FROM v_bookings WHERE id = v_existing;
            RETURN;
        END IF;
    END IF;

    SELECT status INTO v_status FROM vendors WHERE id = p_vendor_id FOR UPDATE;   -- serialises bookings per vendor (no double-booking races)
    IF NOT FOUND OR v_status <> 'approved' THEN
        RAISE EXCEPTION 'This vendor is not available' USING ERRCODE = 'VG400';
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

-- p_tab: 'upcoming' (not completed/cancelled) | 'previous' (completed/cancelled)
CREATE OR REPLACE FUNCTION fn_user_bookings(p_user_id uuid, p_tab text, p_limit int, p_offset int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE b.user_id = p_user_id
       AND (p_tab IS NULL
            OR (p_tab = 'upcoming' AND b.status NOT IN ('completed', 'cancelled'))
            OR (p_tab = 'previous' AND b.status IN ('completed', 'cancelled')))
     ORDER BY CASE WHEN p_tab = 'previous' THEN NULL ELSE b.scheduled_at END ASC, b.scheduled_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

-- One booking, scoped to whoever is asking. Pass exactly one scope (customer / vendor / service-boy user); all NULL = admin.
CREATE OR REPLACE FUNCTION fn_booking_get(p_id uuid, p_user_id uuid, p_vendor_id uuid, p_service_boy_user_id uuid)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE b.id = p_id
       AND (p_user_id IS NULL OR b.user_id = p_user_id)
       AND (p_vendor_id IS NULL OR b.vendor_id = p_vendor_id)
       AND (p_service_boy_user_id IS NULL OR b.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_service_boy_user_id));
$$;

-- ---------------------------------------------------------------------
-- Vendor: list / counts / accept / reject / assign
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_vendor_bookings(p_vendor_id uuid, p_status text, p_limit int, p_offset int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE b.vendor_id = p_vendor_id AND (p_status IS NULL OR b.status = p_status)
     ORDER BY b.scheduled_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_vendor_booking_counts(p_vendor_id uuid)
RETURNS TABLE (status text, total int) LANGUAGE sql STABLE AS $$
    SELECT b.status, count(*)::int FROM bookings b WHERE b.vendor_id = p_vendor_id GROUP BY b.status;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_booking_accept(p_vendor_id uuid, p_id uuid, p_actor uuid)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status <> 'pending' THEN RAISE EXCEPTION 'Only pending bookings can be accepted (this one is %)', b.status USING ERRCODE = 'VG409'; END IF;
    UPDATE bookings SET status = 'confirmed' WHERE id = b.id;
    PERFORM fn_booking_event(b.id, 'pending', 'confirmed', p_actor, 'Accepted by vendor');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- Reject = the booking is cancelled by the vendor (the app has no "rejected" status)
CREATE OR REPLACE FUNCTION fn_vendor_booking_reject(p_vendor_id uuid, p_id uuid, p_actor uuid, p_reason text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status <> 'pending' THEN RAISE EXCEPTION 'Only pending bookings can be rejected (this one is %)', b.status USING ERRCODE = 'VG409'; END IF;
    UPDATE bookings SET status = 'cancelled', cancelled_by = p_actor, cancelled_by_role = 'vendor', cancel_reason = NULLIF(trim(p_reason), '') WHERE id = b.id;
    PERFORM fn_booking_event(b.id, 'pending', 'cancelled', p_actor, COALESCE(NULLIF(trim(p_reason), ''), 'Rejected by vendor'));
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- Service boys of the vendor for the assign dialog: available | busy (busy = already on an active job at that time)
CREATE OR REPLACE FUNCTION fn_vendor_assignable_boys(p_vendor_id uuid, p_booking_id uuid)
RETURNS TABLE (id uuid, name text, phone text, avatar text, is_online boolean, rating numeric, availability text)
LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
DECLARE v_at timestamptz;
BEGIN
    SELECT scheduled_at INTO v_at FROM bookings WHERE bookings.id = p_booking_id AND vendor_id = p_vendor_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    RETURN QUERY
    SELECT sb.id, u.name, u.phone, u.avatar_url, sb.is_online, sb.rating_avg,
           CASE WHEN EXISTS (SELECT 1 FROM bookings k WHERE k.service_boy_id = sb.id AND k.scheduled_at = v_at AND k.id <> p_booking_id
                              AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress'))
                THEN 'busy' ELSE 'available' END
      FROM service_boys sb JOIN users u ON u.id = sb.user_id
     WHERE sb.vendor_id = p_vendor_id AND u.status = 'active'
     ORDER BY u.name;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_booking_assign(p_vendor_id uuid, p_id uuid, p_actor uuid, p_service_boy_id uuid)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings; v_user uuid; v_ustatus text;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
    IF b.status <> 'confirmed' THEN RAISE EXCEPTION 'Accept the booking before assigning a service boy (this one is %)', b.status USING ERRCODE = 'VG409'; END IF;

    SELECT sb.user_id, u.status INTO v_user, v_ustatus FROM service_boys sb JOIN users u ON u.id = sb.user_id
     WHERE sb.id = p_service_boy_id AND sb.vendor_id = p_vendor_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Service boy not found' USING ERRCODE = 'VG404'; END IF;
    IF v_ustatus <> 'active' THEN RAISE EXCEPTION 'This service boy is not active' USING ERRCODE = 'VG409'; END IF;
    IF EXISTS (SELECT 1 FROM bookings k WHERE k.service_boy_id = p_service_boy_id AND k.scheduled_at = b.scheduled_at AND k.id <> b.id
                AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress')) THEN
        RAISE EXCEPTION 'This service boy is busy at that time' USING ERRCODE = 'VG409';
    END IF;

    UPDATE bookings SET status = 'assigned', service_boy_id = p_service_boy_id, service_boy_accepted_at = NULL WHERE id = b.id;
    PERFORM fn_booking_event(b.id, 'confirmed', 'assigned', p_actor, 'Service boy assigned');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Service boy: jobs
-- ---------------------------------------------------------------------
-- p_scope: 'active' (assigned, on_way, arrived, in_progress) | 'history' (completed, cancelled)
CREATE OR REPLACE FUNCTION fn_service_boy_jobs(p_user_id uuid, p_scope text, p_limit int, p_offset int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE b.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_user_id)
       AND ((p_scope = 'history' AND b.status IN ('completed', 'cancelled'))
         OR (p_scope <> 'history' AND b.status IN ('assigned', 'on_way', 'arrived', 'in_progress')))
     ORDER BY b.scheduled_at ASC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

-- Internal: lock the job of this service boy
CREATE OR REPLACE FUNCTION fn_lock_job(p_user_id uuid, p_id uuid)
RETURNS bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    SELECT k.* INTO b FROM bookings k
     WHERE k.id = p_id AND k.service_boy_id = (SELECT id FROM service_boys WHERE user_id = p_user_id) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Job not found' USING ERRCODE = 'VG404'; END IF;
    RETURN b;
END;
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_job_accept(p_user_id uuid, p_id uuid)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    b := fn_lock_job(p_user_id, p_id);
    IF b.status <> 'assigned' OR b.service_boy_accepted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Only a new job can be accepted' USING ERRCODE = 'VG409';
    END IF;
    UPDATE bookings SET service_boy_accepted_at = now() WHERE id = b.id;
    PERFORM fn_booking_event(b.id, 'assigned', 'assigned', p_user_id, 'Accepted by service boy');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- Decline = back to the vendor: booking returns to 'confirmed' so it can be assigned to someone else
CREATE OR REPLACE FUNCTION fn_service_boy_job_decline(p_user_id uuid, p_id uuid)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    b := fn_lock_job(p_user_id, p_id);
    IF b.status <> 'assigned' OR b.service_boy_accepted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Only a new job can be declined' USING ERRCODE = 'VG409';
    END IF;
    UPDATE bookings SET status = 'confirmed', service_boy_id = NULL, service_boy_accepted_at = NULL WHERE id = b.id;
    PERFORM fn_booking_event(b.id, 'assigned', 'confirmed', p_user_id, 'Declined by service boy');
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- on_way (after accepting) -> arrived -> in_progress
CREATE OR REPLACE FUNCTION fn_service_boy_job_status(p_user_id uuid, p_id uuid, p_status text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    b := fn_lock_job(p_user_id, p_id);
    IF p_status = 'on_way' THEN
        IF b.status <> 'assigned' OR b.service_boy_accepted_at IS NULL THEN
            RAISE EXCEPTION 'Accept the job before starting navigation' USING ERRCODE = 'VG409';
        END IF;
    ELSIF p_status = 'arrived' THEN
        IF b.status <> 'on_way' THEN RAISE EXCEPTION 'You can only mark arrived after being on the way' USING ERRCODE = 'VG409'; END IF;
    ELSIF p_status = 'in_progress' THEN
        IF b.status <> 'arrived' THEN RAISE EXCEPTION 'You can only start the job after arriving' USING ERRCODE = 'VG409'; END IF;
    ELSE
        RAISE EXCEPTION 'Unsupported status %', p_status USING ERRCODE = 'VG400';
    END IF;
    UPDATE bookings SET status = p_status, started_at = CASE WHEN p_status = 'in_progress' THEN now() ELSE started_at END WHERE id = b.id;
    PERFORM fn_booking_event(b.id, b.status, p_status, p_user_id, NULL);
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_job_complete(p_user_id uuid, p_id uuid, p_signature text, p_notes text)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    b := fn_lock_job(p_user_id, p_id);
    IF b.status <> 'in_progress' THEN RAISE EXCEPTION 'Start the job before completing it' USING ERRCODE = 'VG409'; END IF;
    UPDATE bookings SET status = 'completed', completed_at = now(), customer_signature = COALESCE(p_signature, customer_signature) WHERE id = b.id;
    IF NULLIF(trim(p_notes), '') IS NOT NULL THEN
        INSERT INTO job_notes (booking_id, author_id, body) VALUES (b.id, p_user_id, trim(p_notes));
    END IF;
    UPDATE service_boys SET completed_jobs = completed_jobs + 1 WHERE id = b.service_boy_id;
    PERFORM fn_booking_event(b.id, 'in_progress', 'completed', p_user_id, NULL);
    RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Admin: list (the Bookings screen searches service name and customer name)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_admin_bookings(p_status text, p_search text, p_vendor_id uuid, p_limit int, p_offset int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE (p_status IS NULL OR b.status = p_status)
       AND (p_vendor_id IS NULL OR b.vendor_id = p_vendor_id)
       AND (p_search IS NULL OR b.service_name ILIKE '%' || p_search || '%' OR b.customer_name ILIKE '%' || p_search || '%'
                             OR b.code ILIKE '%' || p_search || '%')
     ORDER BY b.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

INSERT INTO schema_migrations (version) VALUES ('006_bookings_core') ON CONFLICT DO NOTHING;
