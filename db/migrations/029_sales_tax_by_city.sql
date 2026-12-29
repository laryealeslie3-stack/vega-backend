-- 029: the sales tax of each city, and no platform fee any more.
--   * The admin sets the rate of a city. It counts for every service area of that city, also for the ones vendors add.
--   * Cities without a rate of their own have the setting `tax_rate`.
--   * The address decides (fn_tax_rate): its own city, else (a suburb without a service area) the city whose service area it lies in.
--   * A booking keeps the rate it was made with. Bookings made before keep their platform fee, so their lines still add up.
SET search_path TO vega, public;

-- "TX" and "Texas" are the same state: phones and the address search give the name, people type the code
CREATE OR REPLACE FUNCTION fn_state_code(p_state text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE((SELECT s.code FROM (VALUES
        ('AL', 'ALABAMA'), ('AK', 'ALASKA'), ('AZ', 'ARIZONA'), ('AR', 'ARKANSAS'), ('CA', 'CALIFORNIA'), ('CO', 'COLORADO'),
        ('CT', 'CONNECTICUT'), ('DE', 'DELAWARE'), ('DC', 'DISTRICT OF COLUMBIA'), ('FL', 'FLORIDA'), ('GA', 'GEORGIA'), ('HI', 'HAWAII'),
        ('ID', 'IDAHO'), ('IL', 'ILLINOIS'), ('IN', 'INDIANA'), ('IA', 'IOWA'), ('KS', 'KANSAS'), ('KY', 'KENTUCKY'), ('LA', 'LOUISIANA'),
        ('ME', 'MAINE'), ('MD', 'MARYLAND'), ('MA', 'MASSACHUSETTS'), ('MI', 'MICHIGAN'), ('MN', 'MINNESOTA'), ('MS', 'MISSISSIPPI'),
        ('MO', 'MISSOURI'), ('MT', 'MONTANA'), ('NE', 'NEBRASKA'), ('NV', 'NEVADA'), ('NH', 'NEW HAMPSHIRE'), ('NJ', 'NEW JERSEY'),
        ('NM', 'NEW MEXICO'), ('NY', 'NEW YORK'), ('NC', 'NORTH CAROLINA'), ('ND', 'NORTH DAKOTA'), ('OH', 'OHIO'), ('OK', 'OKLAHOMA'),
        ('OR', 'OREGON'), ('PA', 'PENNSYLVANIA'), ('PR', 'PUERTO RICO'), ('RI', 'RHODE ISLAND'), ('SC', 'SOUTH CAROLINA'),
        ('SD', 'SOUTH DAKOTA'), ('TN', 'TENNESSEE'), ('TX', 'TEXAS'), ('UT', 'UTAH'), ('VT', 'VERMONT'), ('VA', 'VIRGINIA'),
        ('WA', 'WASHINGTON'), ('WV', 'WEST VIRGINIA'), ('WI', 'WISCONSIN'), ('WY', 'WYOMING')) AS s (code, name)
      WHERE s.name = upper(trim(p_state))), upper(trim(replace(p_state, '.', ''))));
$$;

-- One text for one city, however it is typed: "St. Louis, mo" and "St Louis, Missouri". NULL when the city or the state is not known.
CREATE OR REPLACE FUNCTION fn_city_key(p_city text, p_state text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT NULLIF(trim(regexp_replace(lower(replace(p_city, '.', '')), '[^[:alnum:]]+', ' ', 'g')), '') || ', ' || NULLIF(fn_state_code(p_state), '');
$$;

CREATE TABLE IF NOT EXISTS city_taxes (
    city_key    text PRIMARY KEY,                                  -- fn_city_key(city, state)
    city        text          NOT NULL,
    state       text          NOT NULL,
    rate        numeric(7, 6) NOT NULL CHECK (rate BETWEEN 0 AND 0.5),  -- 0.0825 = 8.25 %
    updated_at  timestamptz   NOT NULL DEFAULT now()
);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS tax_rate numeric(7, 6);   -- NULL: made before 029
DELETE FROM platform_settings WHERE key = 'platform_fee';

-- The rate of every city that has none of its own
CREATE OR REPLACE FUNCTION fn_tax_default() RETURNS numeric LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT (s.value #>> '{}')::numeric FROM platform_settings s WHERE s.key = 'tax_rate'), 0.08);
$$;

-- The rate at an address: of its own city, as the admin sees it in the list (fn_tax_cities); for a city that is not in the list,
-- of the city whose service area the address lies in (the nearest one); else, when its position is not known, of the city the vendor works in.
CREATE OR REPLACE FUNCTION fn_tax_rate(p_city text, p_state text, p_latitude numeric, p_longitude numeric, p_vendor_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE v_key text; v_rate numeric;
BEGIN
    SELECT t.rate INTO v_rate FROM city_taxes t WHERE t.city_key = fn_city_key(p_city, p_state);
    IF FOUND THEN RETURN v_rate; END IF;
    -- in the list, but "as all others": the area of a neighbour city can be nearer, and its rate does not count here
    IF EXISTS (SELECT 1 FROM service_areas a WHERE fn_city_key(a.city, a.state) = fn_city_key(p_city, p_state)) THEN
        RETURN fn_tax_default();
    END IF;

    IF p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN
        SELECT fn_city_key(a.city, a.state) INTO v_key
          FROM service_areas a
         CROSS JOIN LATERAL (SELECT fn_distance_miles(p_latitude, p_longitude, a.latitude, a.longitude) AS miles) d
         -- a vendor may come farther than the area reaches
         WHERE a.is_active AND d.miles <= GREATEST(a.radius_km, (SELECT max(va.radius_km) FROM vendor_areas va WHERE va.area_id = a.id AND va.is_active))
         ORDER BY d.miles, a.id LIMIT 1;
    ELSE
        SELECT fn_city_key(a.city, a.state) INTO v_key
          FROM vendor_areas va JOIN service_areas a ON a.id = va.area_id
         WHERE va.vendor_id = p_vendor_id AND va.is_active AND a.is_active
         ORDER BY va.created_at, a.id LIMIT 1;
    END IF;
    RETURN COALESCE((SELECT t.rate FROM city_taxes t WHERE t.city_key = v_key), fn_tax_default());
END;
$$;

-- For the admin: the cities with service areas and the ones with a rate of their own (rate NULL = the default)
CREATE OR REPLACE FUNCTION fn_tax_cities()
RETURNS TABLE (city text, state text, rate numeric, areas integer) LANGUAGE sql STABLE AS $$
    SELECT COALESCE(a.city, t.city), COALESCE(a.state, t.state), t.rate, COALESCE(a.areas, 0)
      -- written as in the oldest service area
      FROM (SELECT fn_city_key(s.city, s.state) AS city_key, count(*)::int AS areas,
                   (array_agg(s.city ORDER BY s.created_at, s.id))[1] AS city, (array_agg(s.state ORDER BY s.created_at, s.id))[1] AS state
              FROM service_areas s GROUP BY 1) a
      FULL JOIN city_taxes t ON t.city_key = a.city_key
     ORDER BY lower(COALESCE(a.city, t.city)), lower(COALESCE(a.state, t.state));
$$;

-- p_rate NULL = back to the default
CREATE OR REPLACE FUNCTION fn_city_tax_set(p_admin_id uuid, p_city text, p_state text, p_rate numeric)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_key text := fn_city_key(p_city, p_state);
BEGIN
    IF v_key IS NULL THEN RAISE EXCEPTION 'Please enter the city and the state' USING ERRCODE = 'VG400'; END IF;
    IF p_rate IS NULL THEN
        DELETE FROM city_taxes WHERE city_key = v_key;
    ELSE
        INSERT INTO city_taxes (city_key, city, state, rate) VALUES (v_key, trim(p_city), trim(p_state), p_rate)
        ON CONFLICT (city_key) DO UPDATE SET rate = EXCLUDED.rate, updated_at = now();
    END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'tax.update', 'city', v_key, jsonb_build_object('rate', p_rate));
END;
$$;

-- As in 003, with the tax customers pay there
CREATE OR REPLACE VIEW v_areas AS
SELECT a.id, a.name, a.city, a.state, a.pincode, a.latitude, a.longitude,
       a.radius_km AS radius, a.is_active,
       (SELECT count(*) FROM vendor_areas va JOIN vendors v ON v.id = va.vendor_id
         WHERE va.area_id = a.id AND va.is_active AND v.status = 'approved')::int AS vendors_count,
       a.created_at,
       COALESCE(t.rate, fn_tax_default()) AS tax_rate,
       t.rate IS NULL AS tax_is_default
FROM service_areas a
LEFT JOIN city_taxes t ON t.city_key = fn_city_key(a.city, a.state);

-- As in 024, with the tax rate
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
    ( SELECT p.method FROM payments p WHERE p.booking_id = b.id AND p.status = 'succeeded' ORDER BY p.created_at LIMIT 1) AS paid_with,
    b.coupon_code,
    b.tax_rate
   FROM (((((bookings b
     JOIN users cu ON ((cu.id = b.user_id)))
     JOIN vendors v ON ((v.id = b.vendor_id)))
     LEFT JOIN categories c ON ((c.id = b.category_id)))
     LEFT JOIN service_boys sb ON ((sb.id = b.service_boy_id)))
     LEFT JOIN users su ON ((su.id = sb.user_id)));

-- As in 024, with two more values at the end. `p_platform_fee` is 0 since 029; it stays, so a backend from before still works with this database.
DROP FUNCTION IF EXISTS fn_booking_create(uuid, uuid, uuid, text, text, timestamptz, jsonb, numeric, numeric, text, jsonb, numeric, numeric, numeric, numeric, integer, jsonb, text, uuid, text, uuid, numeric);
CREATE OR REPLACE FUNCTION fn_booking_create(p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text, p_scheduled_at timestamp with time zone, p_address jsonb, p_latitude numeric, p_longitude numeric, p_instructions text, p_selections jsonb, p_subtotal numeric, p_platform_fee numeric, p_tax numeric, p_total numeric, p_pricing_version integer, p_items jsonb, p_idempotency_key text, p_service_id uuid DEFAULT NULL::uuid, p_payment_method text DEFAULT 'after_service'::text, p_promotion_id uuid DEFAULT NULL::uuid, p_discount numeric DEFAULT 0, p_tax_rate numeric DEFAULT NULL, p_shown_total numeric DEFAULT NULL)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE tz text; slots jsonb; local_ts timestamp; cap int; taken int; v_id uuid; v_status text; v_open boolean; v_existing uuid; c record;
BEGIN
    IF p_idempotency_key IS NOT NULL THEN
        SELECT id INTO v_existing FROM bookings WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
        IF FOUND THEN
            RETURN QUERY SELECT * FROM v_bookings WHERE id = v_existing;
            RETURN;
        END IF;
    END IF;

    -- a vendor, the admin or the tax can change the price while the customer looks at it: nobody pays another amount than the one on the button
    IF p_shown_total <> p_total THEN
        RAISE EXCEPTION 'The price has changed. It is now $%. Please go back and check your booking again.', to_char(p_total, 'FM999,999,990.00') USING ERRCODE = 'VG409';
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

    IF p_promotion_id IS NOT NULL THEN
        -- one booking at a time per coupon, so its limits hold when several people book at once
        PERFORM 1 FROM promotions WHERE id = p_promotion_id FOR UPDATE;
        SELECT * INTO c FROM fn_coupon_check((SELECT p.code FROM promotions p WHERE p.id = p_promotion_id), p_user_id, p_category_id, p_subtotal, p_platform_fee);
        IF c.promotion_id IS DISTINCT FROM p_promotion_id OR c.discount <> p_discount THEN
            RAISE EXCEPTION 'This coupon has just changed. Please apply it again.' USING ERRCODE = 'VG409';
        END IF;
    ELSIF p_discount <> 0 THEN
        RAISE EXCEPTION 'A discount needs a coupon' USING ERRCODE = 'VG400';
    END IF;

    INSERT INTO bookings (code, user_id, vendor_id, category_id, service_name, service_details, address, latitude, longitude,
                          scheduled_at, instructions, selections, subtotal, platform_fee, tax, tax_rate, discount, total,
                          pricing_version, status, idempotency_key, service_id, payment_method, promotion_id, coupon_code)
    VALUES ('VOP' || lpad(nextval('booking_code_seq')::text, 8, '0'), p_user_id, p_vendor_id, p_category_id, p_service_name,
            p_service_details, p_address, p_latitude, p_longitude, p_scheduled_at, p_instructions, COALESCE(p_selections, '{}'::jsonb),
            p_subtotal, p_platform_fee, p_tax, p_tax_rate, p_discount, p_total, p_pricing_version, CASE WHEN p_payment_method = 'card' THEN 'payment_pending' ELSE 'pending' END, p_idempotency_key, p_service_id, p_payment_method, p_promotion_id, (SELECT p.code FROM promotions p WHERE p.id = p_promotion_id))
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

INSERT INTO schema_migrations (version) VALUES ('029_sales_tax_by_city') ON CONFLICT DO NOTHING;
