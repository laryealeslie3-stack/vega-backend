-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- Vendors, catalog, service areas, services, service boys, admin user mgmt
-- Run after 002_auth_functions.sql. Idempotent. Convention: see header of 002.
-- Views give functions a stable typed row shape (column names map 1:1 to the app's camelCase fields).
-- =====================================================================

-- ---------------------------------------------------------------------
-- VIEWS
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW v_vendors_admin AS
SELECT v.id,
       v.user_id,
       v.business_name,
       u.name                      AS owner_name,
       u.email,
       u.phone,
       v.alternate_phone,
       v.business_type,
       v.registration_number,
       v.gst_number,
       concat_ws(', ', v.address, v.city, v.state, v.pincode) AS address,
       v.address                   AS street,
       v.city,
       v.state,
       v.pincode,
       v.logo_url                  AS logo,
       COALESCE((SELECT jsonb_agg(d.url ORDER BY d.created_at) FROM vendor_documents d WHERE d.vendor_id = v.id),
                '[]'::jsonb)       AS documents,
       v.status,
       v.rejection_reason,
       v.reviewed_at,
       v.rating_avg                AS rating,
       v.rating_count              AS total_reviews,
       (SELECT count(*) FROM services s WHERE s.vendor_id = v.id)::int       AS total_services,
       (SELECT count(*) FROM service_boys b WHERE b.vendor_id = v.id)::int   AS total_service_boys,
       (SELECT count(*) FROM bookings k WHERE k.vendor_id = v.id)::int       AS total_bookings,
       COALESCE((SELECT sum(k.total) FROM bookings k WHERE k.vendor_id = v.id AND k.status = 'completed'), 0) AS total_revenue,
       v.created_at
FROM vendors v
JOIN users u ON u.id = v.user_id;

CREATE OR REPLACE VIEW v_vendors_public AS
SELECT v.id,
       v.business_name,
       v.logo_url                  AS logo,
       v.rating_avg                AS rating,
       v.rating_count              AS total_reviews,
       (SELECT count(*) FROM bookings k WHERE k.vendor_id = v.id AND k.status = 'completed')::int AS total_bookings,
       (SELECT count(*) FROM services s WHERE s.vendor_id = v.id AND s.status = 'approved')::int   AS services_count,
       true                        AS is_verified,
       v.created_at                AS joined_at
FROM vendors v
WHERE v.status = 'approved';

CREATE OR REPLACE VIEW v_vendor_locations AS
SELECT va.vendor_id,
       a.id,
       a.name,
       a.city,
       a.state,
       a.pincode,
       concat_ws(', ', a.name, a.city, a.state, a.pincode) AS address,
       a.latitude,
       a.longitude,
       COALESCE(va.radius_km, a.radius_km)                  AS service_radius,
       va.is_active,
       va.created_at
FROM vendor_areas va
JOIN service_areas a ON a.id = va.area_id;

CREATE OR REPLACE VIEW v_categories AS
SELECT c.id, c.name, c.description, c.icon, c.color, c.sort_order, c.is_active,
       (SELECT count(*) FROM services s WHERE s.category_id = c.id AND s.status = 'approved')::int AS services_count,
       c.created_at
FROM categories c;

CREATE OR REPLACE VIEW v_areas AS
SELECT a.id, a.name, a.city, a.state, a.pincode, a.latitude, a.longitude,
       a.radius_km AS radius, a.is_active,
       (SELECT count(*) FROM vendor_areas va JOIN vendors v ON v.id = va.vendor_id
         WHERE va.area_id = a.id AND va.is_active AND v.status = 'approved')::int AS vendors_count,
       a.created_at
FROM service_areas a;

CREATE OR REPLACE VIEW v_services_full AS
SELECT s.id,
       s.vendor_id,
       v.business_name AS vendor_name,
       v.logo_url      AS vendor_logo,
       v.rating_avg    AS vendor_rating,
       v.status        AS vendor_status,
       s.category_id,
       c.name          AS category_name,
       s.name,
       s.description,
       s.base_price    AS price,
       s.duration_min  AS duration,
       s.images,
       s.status,
       (s.status = 'approved') AS is_active,
       s.rejection_reason,
       s.total_bookings,
       s.rating_avg    AS rating,
       s.rating_count  AS total_reviews,
       COALESCE((SELECT jsonb_agg(m.area_id) FROM service_area_map m WHERE m.service_id = s.id), '[]'::jsonb) AS area_ids,
       s.created_at
FROM services s
JOIN vendors v    ON v.id = s.vendor_id
JOIN categories c ON c.id = s.category_id;

CREATE OR REPLACE VIEW v_service_boys AS
SELECT sb.id,
       sb.user_id,
       sb.vendor_id,
       v.business_name AS vendor_name,
       u.name,
       u.email,
       u.phone,
       u.avatar_url    AS avatar,
       u.status,
       sb.is_online,
       sb.rating_avg   AS rating,
       sb.rating_count AS total_reviews,
       sb.completed_jobs,
       (SELECT count(*) FROM bookings k WHERE k.service_boy_id = sb.id
           AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress'))::int AS assigned_jobs,
       sb.created_at,
       sb.created_at   AS joined_at
FROM service_boys sb
JOIN users u   ON u.id = sb.user_id
JOIN vendors v ON v.id = sb.vendor_id;

CREATE OR REPLACE VIEW v_users_admin AS
SELECT u.id, u.name, u.email, u.phone, u.avatar_url AS avatar, u.status,
       (SELECT count(*) FROM bookings b WHERE b.user_id = u.id)::int AS total_bookings,
       u.created_at AS joined_at
FROM users u
WHERE u.role = 'user';

-- ---------------------------------------------------------------------
-- VENDOR REGISTRATION / REVIEW
-- ---------------------------------------------------------------------
-- Creates the vendor login (role 'vendor'), the vendor row (status 'pending'), documents,
-- requested areas (inactive until approval) and requested services (pending until approval).
-- p_areas:    [{name, city, state, pincode, latitude, longitude, radius}]
-- p_services: [{categoryId, serviceName, description, price, duration, images[]}]
CREATE OR REPLACE FUNCTION fn_vendor_register(
    p_email text, p_password_hash text, p_owner_name text, p_phone text, p_alternate_phone text,
    p_business_name text, p_business_type text, p_registration_number text, p_gst_number text,
    p_address text, p_city text, p_state text, p_pincode text, p_logo_url text,
    p_documents text[], p_areas jsonb, p_services jsonb
) RETURNS TABLE (user_id uuid, vendor_id uuid) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
    v_user    users;
    v_vendor  uuid;
    a         jsonb;
    s         jsonb;
    v_area    uuid;
    v_service uuid;
    v_areas   uuid[] := '{}';
BEGIN
    INSERT INTO users (email, password_hash, name, phone, role)
    VALUES (lower(trim(p_email)), p_password_hash, p_owner_name, p_phone, 'vendor')
    RETURNING * INTO v_user;                                       -- duplicate email -> 23505 -> HTTP 409

    INSERT INTO vendors (user_id, business_name, business_type, registration_number, gst_number,
                         alternate_phone, address, city, state, pincode, logo_url)
    VALUES (v_user.id, p_business_name, COALESCE(p_business_type, 'individual'), p_registration_number, p_gst_number,
            p_alternate_phone, p_address, p_city, p_state, p_pincode, p_logo_url)
    RETURNING id INTO v_vendor;

    INSERT INTO vendor_documents (vendor_id, url)
    SELECT v_vendor, d FROM unnest(COALESCE(p_documents, '{}')) AS d;

    FOR a IN SELECT value FROM jsonb_array_elements(COALESCE(p_areas, '[]'::jsonb)) LOOP
        INSERT INTO service_areas (name, city, state, pincode, latitude, longitude, radius_km)
        VALUES (a->>'name', a->>'city', a->>'state', a->>'pincode',
                (a->>'latitude')::numeric, (a->>'longitude')::numeric, (a->>'radius')::numeric)
        ON CONFLICT (name, city, state) DO UPDATE SET name = EXCLUDED.name
        RETURNING id INTO v_area;
        INSERT INTO vendor_areas (vendor_id, area_id, radius_km, is_active)
        VALUES (v_vendor, v_area, (a->>'radius')::numeric, false)
        ON CONFLICT DO NOTHING;
        v_areas := v_areas || v_area;
    END LOOP;

    FOR s IN SELECT value FROM jsonb_array_elements(COALESCE(p_services, '[]'::jsonb)) LOOP
        INSERT INTO services (vendor_id, category_id, name, description, base_price, duration_min, images)
        VALUES (v_vendor, (s->>'categoryId')::uuid, s->>'serviceName', s->>'description',
                (s->>'price')::numeric, COALESCE((s->>'duration')::int, 60),
                ARRAY(SELECT jsonb_array_elements_text(COALESCE(s->'images', '[]'::jsonb))))
        RETURNING id INTO v_service;
        INSERT INTO service_area_map (service_id, area_id) SELECT v_service, unnest(v_areas);
    END LOOP;

    RETURN QUERY SELECT v_user.id, v_vendor;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_get_by_id(p_vendor_id uuid)
RETURNS SETOF v_vendors_admin LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_admin WHERE id = p_vendor_id;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_get_by_user(p_user_id uuid)
RETURNS SETOF v_vendors_admin LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_admin WHERE user_id = p_user_id;
$$;

-- p_status 'pending' also matches 'under_review'
CREATE OR REPLACE FUNCTION fn_vendors_admin(p_status text, p_search text, p_limit int, p_offset int)
RETURNS SETOF v_vendors_admin LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_admin v
     WHERE (p_status IS NULL OR v.status = p_status OR (p_status = 'pending' AND v.status = 'under_review'))
       AND (p_search IS NULL OR v.business_name ILIKE '%' || p_search || '%'
                             OR v.owner_name    ILIKE '%' || p_search || '%'
                             OR v.email         ILIKE '%' || p_search || '%')
     ORDER BY v.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

-- p_action: approve | reject | suspend | reactivate
CREATE OR REPLACE FUNCTION fn_vendor_review(p_vendor_id uuid, p_admin_id uuid, p_action text, p_reason text)
RETURNS SETOF v_vendors_admin LANGUAGE plpgsql AS $$
DECLARE v vendors;
BEGIN
    SELECT * INTO v FROM vendors WHERE id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;

    IF p_action = 'approve' THEN
        IF v.status NOT IN ('pending', 'under_review', 'rejected') THEN
            RAISE EXCEPTION 'Cannot approve a vendor that is %', v.status USING ERRCODE = 'VG409';
        END IF;
        UPDATE vendors SET status = 'approved', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = NULL
         WHERE id = v.id;
        UPDATE vendor_areas SET is_active = true WHERE vendor_id = v.id;
        UPDATE services SET status = 'approved', approved_at = now() WHERE vendor_id = v.id AND status = 'pending';
        UPDATE users SET status = 'active' WHERE id = v.user_id;
    ELSIF p_action = 'reject' THEN
        IF v.status NOT IN ('pending', 'under_review') THEN
            RAISE EXCEPTION 'Cannot reject a vendor that is %', v.status USING ERRCODE = 'VG409';
        END IF;
        IF COALESCE(trim(p_reason), '') = '' THEN
            RAISE EXCEPTION 'A rejection reason is required' USING ERRCODE = 'VG400';
        END IF;
        UPDATE vendors SET status = 'rejected', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = p_reason
         WHERE id = v.id;
    ELSIF p_action = 'suspend' THEN
        IF v.status <> 'approved' THEN
            RAISE EXCEPTION 'Only approved vendors can be suspended' USING ERRCODE = 'VG409';
        END IF;
        UPDATE vendors SET status = 'suspended', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = p_reason
         WHERE id = v.id;
        UPDATE users SET status = 'suspended' WHERE id = v.user_id;
    ELSIF p_action = 'reactivate' THEN
        IF v.status <> 'suspended' THEN
            RAISE EXCEPTION 'Only suspended vendors can be reactivated' USING ERRCODE = 'VG409';
        END IF;
        UPDATE vendors SET status = 'approved', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = NULL
         WHERE id = v.id;
        UPDATE users SET status = 'active' WHERE id = v.user_id;
    ELSE
        RAISE EXCEPTION 'Unknown action %', p_action USING ERRCODE = 'VG400';
    END IF;

    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'vendor.' || p_action, 'vendor', v.id::text, jsonb_build_object('reason', p_reason));

    RETURN QUERY SELECT * FROM v_vendors_admin WHERE id = v.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_update_profile(
    p_vendor_id uuid, p_business_name text, p_owner_name text, p_phone text, p_alternate_phone text,
    p_address text, p_city text, p_state text, p_pincode text, p_logo_url text
) RETURNS SETOF v_vendors_admin LANGUAGE plpgsql AS $$
DECLARE v vendors;
BEGIN
    UPDATE vendors SET
        business_name   = COALESCE(p_business_name, business_name),
        alternate_phone = COALESCE(p_alternate_phone, alternate_phone),
        address         = COALESCE(p_address, address),
        city            = COALESCE(p_city, city),
        state           = COALESCE(p_state, state),
        pincode         = COALESCE(p_pincode, pincode),
        logo_url        = COALESCE(p_logo_url, logo_url)
     WHERE id = p_vendor_id
    RETURNING * INTO v;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    UPDATE users SET name = COALESCE(p_owner_name, name), phone = COALESCE(p_phone, phone) WHERE id = v.user_id;
    RETURN QUERY SELECT * FROM v_vendors_admin WHERE id = v.id;
END;
$$;

-- Vendor (re)submits for review, optionally adding documents.
CREATE OR REPLACE FUNCTION fn_vendor_submit_approval(p_vendor_id uuid, p_documents text[])
RETURNS SETOF v_vendors_admin LANGUAGE plpgsql AS $$
DECLARE v vendors;
BEGIN
    SELECT * INTO v FROM vendors WHERE id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    IF v.status NOT IN ('pending', 'rejected') THEN
        RAISE EXCEPTION 'Vendor is already %', v.status USING ERRCODE = 'VG409';
    END IF;
    IF p_documents IS NOT NULL THEN
        INSERT INTO vendor_documents (vendor_id, url) SELECT v.id, d FROM unnest(p_documents) AS d;
    END IF;
    UPDATE vendors SET status = 'under_review', rejection_reason = NULL WHERE id = v.id;
    RETURN QUERY SELECT * FROM v_vendors_admin WHERE id = v.id;
END;
$$;

-- ---------------------------------------------------------------------
-- VENDOR LOCATIONS (areas a vendor serves)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_vendor_locations(p_vendor_id uuid)
RETURNS SETOF v_vendor_locations LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendor_locations WHERE vendor_id = p_vendor_id ORDER BY name;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_location_add(
    p_vendor_id uuid, p_name text, p_city text, p_state text, p_pincode text,
    p_latitude numeric, p_longitude numeric, p_radius numeric
) RETURNS SETOF v_vendor_locations LANGUAGE plpgsql AS $$
DECLARE v_area uuid; v_status text;
BEGIN
    SELECT status INTO v_status FROM vendors WHERE id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    INSERT INTO service_areas (name, city, state, pincode, latitude, longitude, radius_km)
    VALUES (p_name, p_city, p_state, p_pincode, p_latitude, p_longitude, p_radius)
    ON CONFLICT (name, city, state) DO UPDATE SET name = EXCLUDED.name
    RETURNING id INTO v_area;
    INSERT INTO vendor_areas (vendor_id, area_id, radius_km, is_active)
    VALUES (p_vendor_id, v_area, p_radius, v_status = 'approved')
    ON CONFLICT (vendor_id, area_id) DO UPDATE SET radius_km = EXCLUDED.radius_km;
    RETURN QUERY SELECT * FROM v_vendor_locations WHERE vendor_id = p_vendor_id AND id = v_area;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_location_update(p_vendor_id uuid, p_area_id uuid, p_radius numeric)
RETURNS SETOF v_vendor_locations LANGUAGE plpgsql AS $$
BEGIN
    UPDATE vendor_areas SET radius_km = COALESCE(p_radius, radius_km)
     WHERE vendor_id = p_vendor_id AND area_id = p_area_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Location not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_vendor_locations WHERE vendor_id = p_vendor_id AND id = p_area_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_location_toggle(p_vendor_id uuid, p_area_id uuid)
RETURNS SETOF v_vendor_locations LANGUAGE plpgsql AS $$
BEGIN
    UPDATE vendor_areas SET is_active = NOT is_active WHERE vendor_id = p_vendor_id AND area_id = p_area_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Location not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_vendor_locations WHERE vendor_id = p_vendor_id AND id = p_area_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_location_delete(p_vendor_id uuid, p_area_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM service_area_map m USING services s
     WHERE m.service_id = s.id AND s.vendor_id = p_vendor_id AND m.area_id = p_area_id;
    DELETE FROM vendor_areas WHERE vendor_id = p_vendor_id AND area_id = p_area_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Location not found' USING ERRCODE = 'VG404';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- CATEGORIES (admin-managed)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_categories(p_only_active boolean)
RETURNS SETOF v_categories LANGUAGE sql STABLE AS $$
    SELECT * FROM v_categories WHERE (NOT COALESCE(p_only_active, false) OR is_active) ORDER BY sort_order, name;
$$;

CREATE OR REPLACE FUNCTION fn_category_create(p_name text, p_description text, p_icon text, p_color text, p_sort_order int)
RETURNS SETOF v_categories LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    INSERT INTO categories (name, description, icon, color, sort_order)
    VALUES (p_name, p_description, p_icon, p_color, COALESCE(p_sort_order, 0))
    RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_categories WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_category_update(
    p_id uuid, p_name text, p_description text, p_icon text, p_color text, p_sort_order int, p_is_active boolean
) RETURNS SETOF v_categories LANGUAGE plpgsql AS $$
BEGIN
    UPDATE categories SET
        name = COALESCE(p_name, name), description = COALESCE(p_description, description),
        icon = COALESCE(p_icon, icon), color = COALESCE(p_color, color),
        sort_order = COALESCE(p_sort_order, sort_order), is_active = COALESCE(p_is_active, is_active)
     WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_categories WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_category_delete(p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM services WHERE category_id = p_id) THEN
        RAISE EXCEPTION 'Category has services; deactivate it instead' USING ERRCODE = 'VG409';
    END IF;
    DELETE FROM categories WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- SERVICE AREAS (admin-managed directory)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_areas(p_only_active boolean, p_search text)
RETURNS SETOF v_areas LANGUAGE sql STABLE AS $$
    SELECT * FROM v_areas
     WHERE (NOT COALESCE(p_only_active, false) OR is_active)
       AND (p_search IS NULL OR name ILIKE '%' || p_search || '%' OR city ILIKE '%' || p_search || '%')
     ORDER BY city, name;
$$;

CREATE OR REPLACE FUNCTION fn_area_create(
    p_name text, p_city text, p_state text, p_pincode text, p_latitude numeric, p_longitude numeric, p_radius numeric
) RETURNS SETOF v_areas LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    INSERT INTO service_areas (name, city, state, pincode, latitude, longitude, radius_km)
    VALUES (p_name, p_city, p_state, p_pincode, p_latitude, p_longitude, p_radius)
    RETURNING id INTO v_id;                                        -- duplicate (name, city, state) -> 409
    RETURN QUERY SELECT * FROM v_areas WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_area_update(
    p_id uuid, p_name text, p_city text, p_state text, p_pincode text,
    p_latitude numeric, p_longitude numeric, p_radius numeric
) RETURNS SETOF v_areas LANGUAGE plpgsql AS $$
BEGIN
    UPDATE service_areas SET
        name = COALESCE(p_name, name), city = COALESCE(p_city, city), state = COALESCE(p_state, state),
        pincode = COALESCE(p_pincode, pincode), latitude = COALESCE(p_latitude, latitude),
        longitude = COALESCE(p_longitude, longitude), radius_km = COALESCE(p_radius, radius_km)
     WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Area not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_areas WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_area_toggle(p_id uuid)
RETURNS SETOF v_areas LANGUAGE plpgsql AS $$
BEGIN
    UPDATE service_areas SET is_active = NOT is_active WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Area not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_areas WHERE id = p_id;
END;
$$;

-- ---------------------------------------------------------------------
-- SERVICES (vendor-managed, admin-approved)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_vendor_services(p_vendor_id uuid)
RETURNS SETOF v_services_full LANGUAGE sql STABLE AS $$
    SELECT * FROM v_services_full WHERE vendor_id = p_vendor_id ORDER BY created_at DESC;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_service_create(
    p_vendor_id uuid, p_category_id uuid, p_name text, p_description text, p_price numeric,
    p_duration int, p_images text[], p_area_ids uuid[]
) RETURNS SETOF v_services_full LANGUAGE plpgsql AS $$
DECLARE v_status text; v_id uuid;
BEGIN
    SELECT status INTO v_status FROM vendors WHERE id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    IF v_status <> 'approved' THEN
        RAISE EXCEPTION 'Your vendor account must be approved before adding services' USING ERRCODE = 'VG403';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM categories WHERE id = p_category_id AND is_active) THEN
        RAISE EXCEPTION 'Category is not available' USING ERRCODE = 'VG400';
    END IF;
    INSERT INTO services (vendor_id, category_id, name, description, base_price, duration_min, images)
    VALUES (p_vendor_id, p_category_id, p_name, p_description, p_price, COALESCE(p_duration, 60), COALESCE(p_images, '{}'))
    RETURNING id INTO v_id;
    INSERT INTO service_area_map (service_id, area_id)
    SELECT v_id, va.area_id FROM vendor_areas va
     WHERE va.vendor_id = p_vendor_id AND va.area_id = ANY (COALESCE(p_area_ids, '{}'));
    RETURN QUERY SELECT * FROM v_services_full WHERE id = v_id;
END;
$$;

-- Editing an approved service sends it back to 'pending' for admin re-approval.
CREATE OR REPLACE FUNCTION fn_vendor_service_update(
    p_vendor_id uuid, p_service_id uuid, p_category_id uuid, p_name text, p_description text,
    p_price numeric, p_duration int, p_images text[], p_area_ids uuid[]
) RETURNS SETOF v_services_full LANGUAGE plpgsql AS $$
DECLARE s services;
BEGIN
    SELECT * INTO s FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404';
    END IF;
    UPDATE services SET
        category_id  = COALESCE(p_category_id, category_id),
        name         = COALESCE(p_name, name),
        description  = COALESCE(p_description, description),
        base_price   = COALESCE(p_price, base_price),
        duration_min = COALESCE(p_duration, duration_min),
        images       = COALESCE(p_images, images),
        status       = CASE WHEN status IN ('approved', 'rejected') THEN 'pending' ELSE status END,
        rejection_reason = NULL
     WHERE id = s.id;
    IF p_area_ids IS NOT NULL THEN
        DELETE FROM service_area_map WHERE service_id = s.id;
        INSERT INTO service_area_map (service_id, area_id)
        SELECT s.id, va.area_id FROM vendor_areas va
         WHERE va.vendor_id = p_vendor_id AND va.area_id = ANY (p_area_ids);
    END IF;
    RETURN QUERY SELECT * FROM v_services_full WHERE id = s.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_service_toggle(p_vendor_id uuid, p_service_id uuid)
RETURNS SETOF v_services_full LANGUAGE plpgsql AS $$
DECLARE s services;
BEGIN
    SELECT * INTO s FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404';
    END IF;
    IF s.status = 'approved' THEN
        UPDATE services SET status = 'inactive' WHERE id = s.id;
    ELSIF s.status = 'inactive' AND s.approved_at IS NOT NULL THEN
        UPDATE services SET status = 'approved' WHERE id = s.id;
    ELSE
        RAISE EXCEPTION 'Service is %; it cannot be toggled', s.status USING ERRCODE = 'VG409';
    END IF;
    RETURN QUERY SELECT * FROM v_services_full WHERE id = s.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_service_delete(p_vendor_id uuid, p_service_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM bookings WHERE service_id = p_service_id) THEN
        RAISE EXCEPTION 'Service has bookings; deactivate it instead' USING ERRCODE = 'VG409';
    END IF;
    DELETE FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_services(
    p_category_id uuid, p_vendor_id uuid, p_status text, p_search text, p_limit int, p_offset int
) RETURNS SETOF v_services_full LANGUAGE sql STABLE AS $$
    SELECT * FROM v_services_full s
     WHERE (p_category_id IS NULL OR s.category_id = p_category_id)
       AND (p_vendor_id   IS NULL OR s.vendor_id   = p_vendor_id)
       AND (p_status      IS NULL OR s.status      = p_status)
       AND (p_search      IS NULL OR s.name ILIKE '%' || p_search || '%' OR s.vendor_name ILIKE '%' || p_search || '%')
     ORDER BY s.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_admin_service_review(p_service_id uuid, p_admin_id uuid, p_approve boolean, p_reason text)
RETURNS SETOF v_services_full LANGUAGE plpgsql AS $$
DECLARE s services;
BEGIN
    SELECT * INTO s FROM services WHERE id = p_service_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404';
    END IF;
    IF s.status <> 'pending' THEN
        RAISE EXCEPTION 'Service is %, not pending', s.status USING ERRCODE = 'VG409';
    END IF;
    IF p_approve THEN
        UPDATE services SET status = 'approved', approved_at = now(), rejection_reason = NULL WHERE id = s.id;
    ELSE
        IF COALESCE(trim(p_reason), '') = '' THEN
            RAISE EXCEPTION 'A rejection reason is required' USING ERRCODE = 'VG400';
        END IF;
        UPDATE services SET status = 'rejected', rejection_reason = p_reason WHERE id = s.id;
    END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, CASE WHEN p_approve THEN 'service.approve' ELSE 'service.reject' END,
            'service', s.id::text, jsonb_build_object('reason', p_reason));
    RETURN QUERY SELECT * FROM v_services_full WHERE id = s.id;
END;
$$;

-- ---------------------------------------------------------------------
-- PUBLIC CATALOG (customers)
-- ---------------------------------------------------------------------
-- p_sort: price_asc | price_desc | rating | popular (default)
CREATE OR REPLACE FUNCTION fn_catalog_services(
    p_category_id uuid, p_search text, p_area_id uuid, p_sort text, p_limit int, p_offset int
) RETURNS SETOF v_services_full LANGUAGE sql STABLE AS $$
    SELECT * FROM v_services_full s
     WHERE s.status = 'approved' AND s.vendor_status = 'approved'
       AND (p_category_id IS NULL OR s.category_id = p_category_id)
       AND (p_search IS NULL OR s.name ILIKE '%' || p_search || '%' OR s.description ILIKE '%' || p_search || '%'
                             OR s.vendor_name ILIKE '%' || p_search || '%')
       AND (p_area_id IS NULL OR EXISTS (
              SELECT 1 FROM service_area_map m
                JOIN vendor_areas va ON va.area_id = m.area_id AND va.vendor_id = s.vendor_id AND va.is_active
                JOIN service_areas a ON a.id = m.area_id AND a.is_active
               WHERE m.service_id = s.id AND m.area_id = p_area_id))
     ORDER BY CASE WHEN p_sort = 'price_asc'  THEN s.price  END ASC,
              CASE WHEN p_sort = 'price_desc' THEN s.price  END DESC,
              CASE WHEN p_sort = 'rating'     THEN s.rating END DESC,
              s.total_bookings DESC, s.created_at DESC
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_catalog_service(p_service_id uuid)
RETURNS SETOF v_services_full LANGUAGE sql STABLE AS $$
    SELECT * FROM v_services_full WHERE id = p_service_id AND status = 'approved' AND vendor_status = 'approved';
$$;

CREATE OR REPLACE FUNCTION fn_catalog_vendors(p_area_id uuid, p_limit int, p_offset int)
RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_public v
     WHERE p_area_id IS NULL OR EXISTS (
              SELECT 1 FROM vendor_areas va JOIN service_areas a ON a.id = va.area_id AND a.is_active
               WHERE va.vendor_id = v.id AND va.is_active AND va.area_id = p_area_id)
     ORDER BY v.rating DESC, v.total_bookings DESC
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

-- ---------------------------------------------------------------------
-- SERVICE BOYS (created by vendors)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_service_boy_create(
    p_vendor_id uuid, p_email text, p_password_hash text, p_name text, p_phone text
) RETURNS SETOF v_service_boys LANGUAGE plpgsql AS $$
DECLARE v_status text; v_user users; v_id uuid;
BEGIN
    SELECT status INTO v_status FROM vendors WHERE id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    IF v_status <> 'approved' THEN
        RAISE EXCEPTION 'Your vendor account must be approved before adding service boys' USING ERRCODE = 'VG403';
    END IF;
    INSERT INTO users (email, password_hash, name, phone, role, must_change_password)
    VALUES (lower(trim(p_email)), p_password_hash, p_name, p_phone, 'serviceBoy', true)
    RETURNING * INTO v_user;                                       -- duplicate email -> 409
    INSERT INTO service_boys (user_id, vendor_id) VALUES (v_user.id, p_vendor_id) RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_service_boys WHERE id = v_id;
END;
$$;

-- p_vendor_id NULL = all vendors (admin)
CREATE OR REPLACE FUNCTION fn_service_boys(p_vendor_id uuid, p_status text, p_search text, p_limit int, p_offset int)
RETURNS SETOF v_service_boys LANGUAGE sql STABLE AS $$
    SELECT * FROM v_service_boys b
     WHERE (p_vendor_id IS NULL OR b.vendor_id = p_vendor_id)
       AND (p_status IS NULL OR b.status = p_status)
       AND (p_search IS NULL OR b.name ILIKE '%' || p_search || '%' OR b.email ILIKE '%' || p_search || '%')
     ORDER BY b.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_get(p_id uuid, p_vendor_id uuid)
RETURNS SETOF v_service_boys LANGUAGE sql STABLE AS $$
    SELECT * FROM v_service_boys WHERE id = p_id AND (p_vendor_id IS NULL OR vendor_id = p_vendor_id);
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_get_by_user(p_user_id uuid)
RETURNS SETOF v_service_boys LANGUAGE sql STABLE AS $$
    SELECT * FROM v_service_boys WHERE user_id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_update(p_vendor_id uuid, p_id uuid, p_name text, p_phone text, p_status text)
RETURNS SETOF v_service_boys LANGUAGE plpgsql AS $$
DECLARE v_user uuid;
BEGIN
    IF p_status IS NOT NULL AND p_status NOT IN ('active', 'inactive') THEN
        RAISE EXCEPTION 'Status must be active or inactive' USING ERRCODE = 'VG400';
    END IF;
    SELECT user_id INTO v_user FROM service_boys WHERE id = p_id AND vendor_id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy not found' USING ERRCODE = 'VG404';
    END IF;
    UPDATE users SET name = COALESCE(p_name, name), phone = COALESCE(p_phone, phone),
                      status = COALESCE(p_status, status)
     WHERE id = v_user;
    RETURN QUERY SELECT * FROM v_service_boys WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_delete(p_vendor_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_user uuid;
BEGIN
    SELECT user_id INTO v_user FROM service_boys WHERE id = p_id AND vendor_id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy not found' USING ERRCODE = 'VG404';
    END IF;
    IF EXISTS (SELECT 1 FROM bookings WHERE service_boy_id = p_id) THEN
        RAISE EXCEPTION 'Service boy has job history; deactivate instead' USING ERRCODE = 'VG409';
    END IF;
    DELETE FROM users WHERE id = v_user;                            -- cascades to service_boys
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_service_boy_set_status(p_id uuid, p_admin_id uuid, p_status text)
RETURNS SETOF v_service_boys LANGUAGE plpgsql AS $$
DECLARE v_user uuid;
BEGIN
    IF p_status NOT IN ('active', 'inactive', 'suspended') THEN
        RAISE EXCEPTION 'Invalid status' USING ERRCODE = 'VG400';
    END IF;
    SELECT user_id INTO v_user FROM service_boys WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy not found' USING ERRCODE = 'VG404';
    END IF;
    UPDATE users SET status = p_status WHERE id = v_user;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'service_boy.status', 'service_boy', p_id::text, jsonb_build_object('status', p_status));
    RETURN QUERY SELECT * FROM v_service_boys WHERE id = p_id;
END;
$$;

-- ---------------------------------------------------------------------
-- ADMIN: customers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_admin_users(p_search text, p_status text, p_limit int, p_offset int)
RETURNS SETOF v_users_admin LANGUAGE sql STABLE AS $$
    SELECT * FROM v_users_admin u
     WHERE (p_status IS NULL OR u.status = p_status)
       AND (p_search IS NULL OR u.name ILIKE '%' || p_search || '%' OR u.email ILIKE '%' || p_search || '%')
     ORDER BY u.joined_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_admin_user_get(p_id uuid)
RETURNS SETOF v_users_admin LANGUAGE sql STABLE AS $$
    SELECT * FROM v_users_admin WHERE id = p_id;
$$;

CREATE OR REPLACE FUNCTION fn_admin_user_set_status(p_id uuid, p_admin_id uuid, p_status text)
RETURNS SETOF v_users_admin LANGUAGE plpgsql AS $$
BEGIN
    IF p_status NOT IN ('active', 'inactive', 'suspended') THEN
        RAISE EXCEPTION 'Invalid status' USING ERRCODE = 'VG400';
    END IF;
    UPDATE users SET status = p_status WHERE id = p_id AND role = 'user';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found' USING ERRCODE = 'VG404';
    END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'user.status', 'user', p_id::text, jsonb_build_object('status', p_status));
    RETURN QUERY SELECT * FROM v_users_admin WHERE id = p_id;
END;
$$;

-- ---------------------------------------------------------------------
-- SEED: default categories (matches the app's Home / Office / Car services)
-- ---------------------------------------------------------------------
INSERT INTO categories (name, description, icon, color, sort_order) VALUES
    ('Home Cleaning',   'Regular, deep and move-in/move-out cleaning for homes', 'home-outline',     '#0891B2', 1),
    ('Office Cleaning', 'Full office, carpet, sanitization and post-event cleaning', 'business-outline', '#3B82F6', 2),
    ('Car Cleaning',    'Exterior wash, interior detailing and full detailing', 'car-outline',      '#F97316', 3)
ON CONFLICT (name) DO NOTHING;

INSERT INTO schema_migrations (version) VALUES ('003_vendor_catalog') ON CONFLICT DO NOTHING;
