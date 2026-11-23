-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 008: Customer extras, from the customer screens and userSlice:
--   * Location screen   : after the permission, the device coordinates are stored (the app only logs them today)
--   * Office flow       : "Request a Quote" for enterprise offices (square footage, floors, restrooms,
--                         special requirements, preferred contact method phone/email -> "within 24 hours")
--   * Profile           : "Saved Addresses" (userSlice SavedAddress: label, address, landmark, coordinates, isDefault)
-- Run after 007. Idempotent.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Location
-- ---------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_latitude        numeric(9, 6);
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_longitude       numeric(9, 6);
ALTER TABLE users ADD COLUMN IF NOT EXISTS location_updated_at  timestamptz;

CREATE OR REPLACE FUNCTION fn_distance_km(lat1 numeric, lon1 numeric, lat2 numeric, lon2 numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
    SELECT (6371 * 2 * asin(sqrt(
        power(sin(radians((lat2 - lat1)::float8) / 2), 2) +
        cos(radians(lat1::float8)) * cos(radians(lat2::float8)) * power(sin(radians((lon2 - lon1)::float8) / 2), 2)
    )))::numeric;
$$;

-- The nearest active service area whose own radius covers the point (areas without coordinates or radius never match)
CREATE OR REPLACE FUNCTION fn_area_for_point(p_latitude numeric, p_longitude numeric)
RETURNS TABLE (area_id uuid, area_name text, city text, state text, distance_km numeric) LANGUAGE sql STABLE AS $$
    SELECT a.id, a.name, a.city, a.state, round(fn_distance_km(p_latitude, p_longitude, a.latitude, a.longitude), 2)
      FROM service_areas a
     WHERE a.is_active AND a.latitude IS NOT NULL AND a.longitude IS NOT NULL AND a.radius_km IS NOT NULL
       AND fn_distance_km(p_latitude, p_longitude, a.latitude, a.longitude) <= a.radius_km
     ORDER BY fn_distance_km(p_latitude, p_longitude, a.latitude, a.longitude)
     LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION fn_user_set_location(p_user_id uuid, p_latitude numeric, p_longitude numeric)
RETURNS TABLE (latitude numeric, longitude numeric, updated_at timestamptz) LANGUAGE plpgsql AS $$
#variable_conflict use_column
BEGIN
    IF p_latitude IS NULL OR p_longitude IS NULL OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180 THEN
        RAISE EXCEPTION 'Invalid coordinates' USING ERRCODE = 'VG400';
    END IF;
    UPDATE users SET last_latitude = p_latitude, last_longitude = p_longitude, location_updated_at = now() WHERE id = p_user_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'User not found' USING ERRCODE = 'VG404'; END IF;
    RETURN QUERY SELECT u.last_latitude, u.last_longitude, u.location_updated_at FROM users u WHERE u.id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_user_get_location(p_user_id uuid)
RETURNS TABLE (latitude numeric, longitude numeric, updated_at timestamptz) LANGUAGE sql STABLE AS $$
    SELECT u.last_latitude, u.last_longitude, u.location_updated_at FROM users u
     WHERE u.id = p_user_id AND u.last_latitude IS NOT NULL;
$$;

-- ---------------------------------------------------------------------
-- Saved addresses
-- ---------------------------------------------------------------------
ALTER TABLE addresses ADD COLUMN IF NOT EXISTS landmark text;

CREATE OR REPLACE VIEW v_addresses AS
SELECT a.id, a.user_id, a.label, a.line AS address, a.landmark, a.city, a.state, a.pincode,
       a.latitude, a.longitude, a.is_default, a.created_at
FROM addresses a;

CREATE OR REPLACE FUNCTION fn_addresses(p_user_id uuid)
RETURNS SETOF v_addresses LANGUAGE sql STABLE AS $$
    SELECT * FROM v_addresses WHERE user_id = p_user_id ORDER BY is_default DESC, created_at;
$$;

-- The first address becomes the default; choosing a default clears the others (userSlice rule)
CREATE OR REPLACE FUNCTION fn_address_create(
    p_user_id uuid, p_label text, p_address text, p_landmark text, p_city text, p_state text, p_pincode text,
    p_latitude numeric, p_longitude numeric, p_is_default boolean
) RETURNS SETOF v_addresses LANGUAGE plpgsql AS $$
DECLARE v_id uuid; v_default boolean;
BEGIN
    v_default := COALESCE(p_is_default, false) OR NOT EXISTS (SELECT 1 FROM addresses WHERE user_id = p_user_id);
    IF v_default THEN
        UPDATE addresses SET is_default = false WHERE user_id = p_user_id AND is_default;
    END IF;
    INSERT INTO addresses (user_id, label, line, landmark, city, state, pincode, latitude, longitude, is_default)
    VALUES (p_user_id, COALESCE(NULLIF(trim(p_label), ''), 'Home'), p_address, p_landmark, p_city, p_state, p_pincode, p_latitude, p_longitude, v_default)
    RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_addresses WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_address_update(
    p_user_id uuid, p_id uuid, p_label text, p_address text, p_landmark text, p_city text, p_state text, p_pincode text,
    p_latitude numeric, p_longitude numeric, p_is_default boolean
) RETURNS SETOF v_addresses LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM addresses WHERE id = p_id AND user_id = p_user_id) THEN
        RAISE EXCEPTION 'Address not found' USING ERRCODE = 'VG404';
    END IF;
    IF p_is_default IS TRUE THEN
        UPDATE addresses SET is_default = false WHERE user_id = p_user_id AND is_default AND id <> p_id;
    END IF;
    UPDATE addresses SET
        label = COALESCE(NULLIF(trim(p_label), ''), label), line = COALESCE(p_address, line), landmark = COALESCE(p_landmark, landmark),
        city = COALESCE(p_city, city), state = COALESCE(p_state, state), pincode = COALESCE(p_pincode, pincode),
        latitude = COALESCE(p_latitude, latitude), longitude = COALESCE(p_longitude, longitude),
        is_default = COALESCE(p_is_default, is_default)
     WHERE id = p_id;
    RETURN QUERY SELECT * FROM v_addresses WHERE id = p_id;
END;
$$;

-- Deleting the default promotes the most recent remaining address
CREATE OR REPLACE FUNCTION fn_address_delete(p_user_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_was_default boolean;
BEGIN
    DELETE FROM addresses WHERE id = p_id AND user_id = p_user_id RETURNING is_default INTO v_was_default;
    IF NOT FOUND THEN RAISE EXCEPTION 'Address not found' USING ERRCODE = 'VG404'; END IF;
    IF v_was_default THEN
        UPDATE addresses SET is_default = true
         WHERE id = (SELECT id FROM addresses WHERE user_id = p_user_id ORDER BY created_at DESC LIMIT 1);
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Enterprise office quote requests ("Request a Quote" modal)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quote_requests (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    category_id           uuid        REFERENCES categories (id),
    approx_square_footage text,                                        -- free text in the app ("e.g., 25,000 sq ft")
    floors                integer     CHECK (floors IS NULL OR floors > 0),
    restrooms             integer     CHECK (restrooms IS NULL OR restrooms >= 0),
    special_requirements  text,
    contact_method        text        NOT NULL DEFAULT 'phone' CHECK (contact_method IN ('phone', 'email')),
    status                text        NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'closed')),
    created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_quote_requests_user   ON quote_requests (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_quote_requests_status ON quote_requests (status, created_at DESC);

CREATE OR REPLACE VIEW v_quote_requests AS
SELECT q.id, q.user_id, u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
       c.name AS category_name, q.approx_square_footage, q.floors, q.restrooms, q.special_requirements,
       q.contact_method, q.status, q.created_at
FROM quote_requests q
JOIN users u ON u.id = q.user_id
LEFT JOIN categories c ON c.id = q.category_id;

CREATE OR REPLACE FUNCTION fn_quote_request_create(
    p_user_id uuid, p_square_footage text, p_floors int, p_restrooms int, p_special text, p_contact_method text
) RETURNS SETOF v_quote_requests LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    INSERT INTO quote_requests (user_id, category_id, approx_square_footage, floors, restrooms, special_requirements, contact_method)
    VALUES (p_user_id, (SELECT id FROM categories WHERE slug = 'office'), NULLIF(trim(p_square_footage), ''), p_floors, p_restrooms,
            NULLIF(trim(p_special), ''), COALESCE(p_contact_method, 'phone'))
    RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_quote_requests WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_user_quote_requests(p_user_id uuid)
RETURNS SETOF v_quote_requests LANGUAGE sql STABLE AS $$
    SELECT * FROM v_quote_requests WHERE user_id = p_user_id ORDER BY created_at DESC;
$$;

CREATE OR REPLACE FUNCTION fn_admin_quote_requests(p_status text, p_limit int, p_offset int)
RETURNS SETOF v_quote_requests LANGUAGE sql STABLE AS $$
    SELECT * FROM v_quote_requests WHERE p_status IS NULL OR status = p_status
     ORDER BY created_at DESC LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

INSERT INTO schema_migrations (version) VALUES ('008_customer_extras') ON CONFLICT DO NOTHING;
