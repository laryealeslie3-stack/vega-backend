-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 004: Align the vendor domain with the actual app screens (no guessed fields).
--   * Vendor self-registration (auth/vendor-register.tsx): ownerName, email, phone, password,
--     businessName, businessDescription (20-500 chars), yearsInBusiness?, licenseNumber?,
--     categories (>=1), areas (>=1).  -> fn_vendor_apply
--   * Admin "Add New Vendor" (admin/add-vendor.tsx): ownerName, email, phone, businessName,
--     businessDescription?, categories (>=1), areas (>=1), temporary password. -> fn_admin_vendor_create
--   * Vendors do NOT create services directly: "Add New Service" (vendor/add-service-request.tsx) submits a
--     request (category, name, description, price, duration, areas) that an admin approves; rejected requests
--     can be resubmitted. -> service request functions
-- Run after 003. Idempotent.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Schema additions
-- ---------------------------------------------------------------------
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS description       text;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS years_in_business integer CHECK (years_in_business IS NULL OR years_in_business >= 0);

CREATE TABLE IF NOT EXISTS vendor_categories (                   -- categories a vendor said it offers
    vendor_id   uuid NOT NULL REFERENCES vendors (id)    ON DELETE CASCADE,
    category_id uuid NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
    PRIMARY KEY (vendor_id, category_id)
);

-- ---------------------------------------------------------------------
-- Remove functions the screens do not use (vendors cannot create/edit/delete services themselves)
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS fn_vendor_register(text, text, text, text, text, text, text, text, text, text, text, text, text, text, text[], jsonb, jsonb);
DROP FUNCTION IF EXISTS fn_vendor_service_create(uuid, uuid, text, text, numeric, int, text[], uuid[]);
DROP FUNCTION IF EXISTS fn_vendor_service_update(uuid, uuid, uuid, text, text, numeric, int, text[], uuid[]);
DROP FUNCTION IF EXISTS fn_vendor_service_delete(uuid, uuid);
DROP FUNCTION IF EXISTS fn_admin_service_review(uuid, uuid, boolean, text);
DROP FUNCTION IF EXISTS fn_vendor_submit_approval(uuid, text[]);
DROP FUNCTION IF EXISTS fn_vendor_update_profile(uuid, text, text, text, text, text, text, text, text, text);

-- ---------------------------------------------------------------------
-- Vendor view: add the UI fields (appended columns only)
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
       v.created_at,
       -- appended in 004
       v.description,
       v.years_in_business,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon) ORDER BY c.sort_order, c.name)
                   FROM vendor_categories vc JOIN categories c ON c.id = vc.category_id
                  WHERE vc.vendor_id = v.id), '[]'::jsonb) AS categories,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'city', a.city, 'state', a.state,
                                                     'pincode', a.pincode, 'zipCode', a.pincode) ORDER BY a.name)
                   FROM vendor_areas va JOIN service_areas a ON a.id = va.area_id
                  WHERE va.vendor_id = v.id), '[]'::jsonb) AS service_areas_list,
       (SELECT r.name FROM users r WHERE r.id = v.reviewed_by) AS reviewed_by_name
FROM vendors v
JOIN users u ON u.id = v.user_id;

-- Filter: 'pending' also matches under_review; 'active' means approved (the vendors list screen calls approved vendors "active")
CREATE OR REPLACE FUNCTION fn_vendors_admin(p_status text, p_search text, p_limit int, p_offset int)
RETURNS SETOF v_vendors_admin LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_admin v
     WHERE (p_status IS NULL OR v.status = p_status
            OR (p_status = 'pending' AND v.status = 'under_review')
            OR (p_status = 'active'  AND v.status = 'approved'))
       AND (p_search IS NULL OR v.business_name ILIKE '%' || p_search || '%'
                             OR v.owner_name    ILIKE '%' || p_search || '%'
                             OR v.email         ILIKE '%' || p_search || '%')
     ORDER BY v.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

-- ---------------------------------------------------------------------
-- Validation helper shared by vendor apply / admin create
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_assert_vendor_selection(p_category_ids uuid[], p_area_ids uuid[])
RETURNS void LANGUAGE plpgsql STABLE AS $$
BEGIN
    IF COALESCE(cardinality(p_category_ids), 0) = 0 THEN
        RAISE EXCEPTION 'Please select at least one service category' USING ERRCODE = 'VG400';
    END IF;
    IF COALESCE(cardinality(p_area_ids), 0) = 0 THEN
        RAISE EXCEPTION 'Please select at least one serviceable area' USING ERRCODE = 'VG400';
    END IF;
    IF (SELECT count(*) FROM categories WHERE id = ANY (p_category_ids) AND is_active)
         <> (SELECT count(DISTINCT x) FROM unnest(p_category_ids) AS x) THEN
        RAISE EXCEPTION 'One or more selected categories are not available' USING ERRCODE = 'VG400';
    END IF;
    IF (SELECT count(*) FROM service_areas WHERE id = ANY (p_area_ids) AND is_active)
         <> (SELECT count(DISTINCT x) FROM unnest(p_area_ids) AS x) THEN
        RAISE EXCEPTION 'One or more selected areas are not available' USING ERRCODE = 'VG400';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Vendor self-registration -> pending application. The login stays inactive until an admin approves.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_vendor_apply(
    p_email text, p_password_hash text, p_owner_name text, p_phone text,
    p_business_name text, p_description text, p_years_in_business int, p_license_number text,
    p_category_ids uuid[], p_area_ids uuid[]
) RETURNS TABLE (user_id uuid, vendor_id uuid) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE v_user users; v_vendor uuid;
BEGIN
    PERFORM fn_assert_vendor_selection(p_category_ids, p_area_ids);

    INSERT INTO users (email, password_hash, name, phone, role, status)
    VALUES (lower(trim(p_email)), p_password_hash, p_owner_name, p_phone, 'vendor', 'inactive')
    RETURNING * INTO v_user;                                       -- duplicate email -> 23505 -> HTTP 409

    INSERT INTO vendors (user_id, business_name, description, years_in_business, registration_number)
    VALUES (v_user.id, p_business_name, p_description, p_years_in_business, NULLIF(trim(p_license_number), ''))
    RETURNING id INTO v_vendor;

    INSERT INTO vendor_categories (vendor_id, category_id) SELECT DISTINCT v_vendor, c FROM unnest(p_category_ids) AS c;
    INSERT INTO vendor_areas (vendor_id, area_id, is_active) SELECT DISTINCT v_vendor, a, false FROM unnest(p_area_ids) AS a;

    RETURN QUERY SELECT v_user.id, v_vendor;
END;
$$;

-- ---------------------------------------------------------------------
-- Admin "Add New Vendor": creates an approved vendor with a temporary password (must change on first login)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_admin_vendor_create(
    p_admin_id uuid, p_email text, p_password_hash text, p_owner_name text, p_phone text,
    p_business_name text, p_description text, p_category_ids uuid[], p_area_ids uuid[]
) RETURNS TABLE (user_id uuid, vendor_id uuid) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE v_user users; v_vendor uuid;
BEGIN
    PERFORM fn_assert_vendor_selection(p_category_ids, p_area_ids);

    INSERT INTO users (email, password_hash, name, phone, role, status, must_change_password)
    VALUES (lower(trim(p_email)), p_password_hash, p_owner_name, p_phone, 'vendor', 'active', true)
    RETURNING * INTO v_user;

    INSERT INTO vendors (user_id, business_name, description, status, reviewed_by, reviewed_at)
    VALUES (v_user.id, p_business_name, p_description, 'approved', p_admin_id, now())
    RETURNING id INTO v_vendor;

    INSERT INTO vendor_categories (vendor_id, category_id) SELECT DISTINCT v_vendor, c FROM unnest(p_category_ids) AS c;
    INSERT INTO vendor_areas (vendor_id, area_id, is_active) SELECT DISTINCT v_vendor, a, true FROM unnest(p_area_ids) AS a;

    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'vendor.create', 'vendor', v_vendor::text, jsonb_build_object('email', lower(trim(p_email))));

    RETURN QUERY SELECT v_user.id, v_vendor;
END;
$$;

-- Vendor profile edit (only fields that exist in the app: business name, owner name, phone, description, years)
CREATE OR REPLACE FUNCTION fn_vendor_update_profile(
    p_vendor_id uuid, p_business_name text, p_owner_name text, p_phone text, p_description text, p_years_in_business int
) RETURNS SETOF v_vendors_admin LANGUAGE plpgsql AS $$
DECLARE v vendors;
BEGIN
    UPDATE vendors SET
        business_name     = COALESCE(p_business_name, business_name),
        description       = COALESCE(p_description, description),
        years_in_business = COALESCE(p_years_in_business, years_in_business)
     WHERE id = p_vendor_id
    RETURNING * INTO v;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    UPDATE users SET name = COALESCE(p_owner_name, name), phone = COALESCE(p_phone, phone) WHERE id = v.user_id;
    RETURN QUERY SELECT * FROM v_vendors_admin WHERE id = v.id;
END;
$$;

-- ---------------------------------------------------------------------
-- SERVICE REQUESTS (vendor "Add New Service" -> admin approval -> becomes a live service)
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW v_service_requests AS
SELECT r.id,
       r.vendor_id,
       v.business_name AS vendor_name,
       r.category_id,
       c.name          AS category_name,
       r.service_name,
       r.description,
       r.price,
       r.duration_min  AS duration,
       to_jsonb(r.area_ids) AS serviceable_area_ids,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'city', a.city, 'state', a.state) ORDER BY a.name)
                   FROM service_areas a WHERE a.id = ANY (r.area_ids)), '[]'::jsonb) AS serviceable_areas,
       r.status,
       r.created_at    AS submitted_at,
       r.reviewed_at,
       ru.name         AS reviewed_by,
       r.rejection_reason,
       r.notes,
       r.service_id
FROM service_requests r
JOIN vendors v    ON v.id = r.vendor_id
JOIN categories c ON c.id = r.category_id
LEFT JOIN users ru ON ru.id = r.reviewed_by;

CREATE OR REPLACE FUNCTION fn_service_request_create(
    p_vendor_id uuid, p_category_id uuid, p_service_name text, p_description text,
    p_price numeric, p_duration int, p_area_ids uuid[]
) RETURNS SETOF v_service_requests LANGUAGE plpgsql AS $$
DECLARE v_status text; v_id uuid;
BEGIN
    SELECT status INTO v_status FROM vendors WHERE id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    IF v_status <> 'approved' THEN
        RAISE EXCEPTION 'Your vendor account must be approved before requesting services' USING ERRCODE = 'VG403';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM categories WHERE id = p_category_id AND is_active) THEN
        RAISE EXCEPTION 'Please select a valid service category' USING ERRCODE = 'VG400';
    END IF;
    IF COALESCE(cardinality(p_area_ids), 0) = 0 THEN
        RAISE EXCEPTION 'Please select at least one service area' USING ERRCODE = 'VG400';
    END IF;
    -- areas must be among the vendor's own areas
    IF (SELECT count(*) FROM vendor_areas WHERE vendor_id = p_vendor_id AND area_id = ANY (p_area_ids) AND is_active)
         <> (SELECT count(DISTINCT x) FROM unnest(p_area_ids) AS x) THEN
        RAISE EXCEPTION 'You can only choose areas you are approved to serve' USING ERRCODE = 'VG400';
    END IF;
    INSERT INTO service_requests (vendor_id, category_id, service_name, description, price, duration_min, area_ids)
    VALUES (p_vendor_id, p_category_id, p_service_name, p_description, p_price, p_duration,
            ARRAY(SELECT DISTINCT unnest(p_area_ids)))
    RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_service_requests WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_service_requests(p_vendor_id uuid, p_status text)
RETURNS SETOF v_service_requests LANGUAGE sql STABLE AS $$
    SELECT * FROM v_service_requests WHERE vendor_id = p_vendor_id AND (p_status IS NULL OR status = p_status)
     ORDER BY submitted_at DESC;
$$;

-- p_vendor_id NULL = admin view
CREATE OR REPLACE FUNCTION fn_service_request_get(p_id uuid, p_vendor_id uuid)
RETURNS SETOF v_service_requests LANGUAGE sql STABLE AS $$
    SELECT * FROM v_service_requests WHERE id = p_id AND (p_vendor_id IS NULL OR vendor_id = p_vendor_id);
$$;

-- "Resubmit Request" on a rejected request
CREATE OR REPLACE FUNCTION fn_service_request_resubmit(p_vendor_id uuid, p_id uuid)
RETURNS SETOF v_service_requests LANGUAGE plpgsql AS $$
DECLARE r service_requests;
BEGIN
    SELECT * INTO r FROM service_requests WHERE id = p_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service request not found' USING ERRCODE = 'VG404';
    END IF;
    IF r.status <> 'rejected' THEN
        RAISE EXCEPTION 'Only rejected requests can be resubmitted' USING ERRCODE = 'VG409';
    END IF;
    UPDATE service_requests
       SET status = 'pending', rejection_reason = NULL, reviewed_by = NULL, reviewed_at = NULL, notes = NULL
     WHERE id = r.id;
    RETURN QUERY SELECT * FROM v_service_requests WHERE id = r.id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_service_requests(p_status text, p_search text, p_limit int, p_offset int)
RETURNS SETOF v_service_requests LANGUAGE sql STABLE AS $$
    SELECT * FROM v_service_requests r
     WHERE (p_status IS NULL OR r.status = p_status)
       AND (p_search IS NULL OR r.service_name  ILIKE '%' || p_search || '%'
                             OR r.vendor_name   ILIKE '%' || p_search || '%'
                             OR r.category_name ILIKE '%' || p_search || '%')
     ORDER BY r.submitted_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

-- Approve -> creates the live service (approved) for the requested areas. Reject -> reason required.
CREATE OR REPLACE FUNCTION fn_admin_service_request_review(p_id uuid, p_admin_id uuid, p_approve boolean, p_reason text)
RETURNS SETOF v_service_requests LANGUAGE plpgsql AS $$
DECLARE r service_requests; v_service uuid;
BEGIN
    SELECT * INTO r FROM service_requests WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service request not found' USING ERRCODE = 'VG404';
    END IF;
    IF r.status <> 'pending' THEN
        RAISE EXCEPTION 'Request is already %', r.status USING ERRCODE = 'VG409';
    END IF;

    IF p_approve THEN
        INSERT INTO services (vendor_id, category_id, name, description, base_price, duration_min, status, approved_at)
        VALUES (r.vendor_id, r.category_id, r.service_name, r.description, r.price, r.duration_min, 'approved', now())
        RETURNING id INTO v_service;
        INSERT INTO service_area_map (service_id, area_id) SELECT v_service, a FROM unnest(r.area_ids) AS a;
        UPDATE service_requests
           SET status = 'approved', service_id = v_service, reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = NULL
         WHERE id = r.id;
    ELSE
        IF COALESCE(trim(p_reason), '') = '' THEN
            RAISE EXCEPTION 'Please provide a reason for rejection' USING ERRCODE = 'VG400';
        END IF;
        UPDATE service_requests
           SET status = 'rejected', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = p_reason
         WHERE id = r.id;
    END IF;

    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, CASE WHEN p_approve THEN 'service_request.approve' ELSE 'service_request.reject' END,
            'service_request', r.id::text, jsonb_build_object('reason', p_reason));

    RETURN QUERY SELECT * FROM v_service_requests WHERE id = r.id;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('004_ui_alignment') ON CONFLICT DO NOTHING;
