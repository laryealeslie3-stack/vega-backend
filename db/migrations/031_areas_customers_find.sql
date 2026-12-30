-- Customers find the services of a vendor by the area, so an area must be on, on the map, and up to date.
SET search_path TO vega, public;

-- ==== An area that a vendor proposed at sign-up ===============================
-- It was created switched off, and stayed off after the vendor was approved: customers never saw its services.
ALTER TABLE service_areas ADD COLUMN IF NOT EXISTS proposed_by uuid REFERENCES vendors (id) ON DELETE SET NULL;
COMMENT ON COLUMN service_areas.proposed_by IS 'Proposed at sign-up and not decided yet: approving a vendor there switches it on. NULL once decided';

-- Areas made together with a vendor (same transaction) and never touched since
UPDATE service_areas a SET proposed_by = v.id
  FROM vendor_areas va JOIN vendors v ON v.id = va.vendor_id
 WHERE va.area_id = a.id AND v.created_at = a.created_at AND NOT a.is_active AND a.updated_at = a.created_at;
UPDATE service_areas a SET is_active = true, radius_km = COALESCE(a.radius_km, 10), proposed_by = NULL
 WHERE a.proposed_by IS NOT NULL
   AND EXISTS (SELECT 1 FROM vendor_areas va JOIN vendors v ON v.id = va.vendor_id WHERE va.area_id = a.id AND v.status = 'approved');

CREATE OR REPLACE FUNCTION fn_vendor_apply_with_area(
    p_email text, p_password_hash text, p_owner_name text, p_phone text,
    p_business_name text, p_description text, p_years_in_business int, p_license_number text,
    p_category_ids uuid[], p_area_name text, p_area_city text, p_area_state text, p_area_pincode text,
    p_latitude numeric, p_longitude numeric, p_radius numeric
) RETURNS TABLE (user_id uuid, vendor_id uuid) LANGUAGE plpgsql AS $$
DECLARE v_area uuid; v_new boolean := false;
BEGIN
    SELECT id INTO v_area FROM service_areas WHERE lower(name) = lower(p_area_name) AND lower(city) = lower(p_area_city) AND lower(state) = lower(p_area_state);
    IF v_area IS NULL THEN
        INSERT INTO service_areas (name, city, state, pincode, latitude, longitude, radius_km)
        VALUES (p_area_name, p_area_city, p_area_state, p_area_pincode, p_latitude, p_longitude, p_radius) RETURNING id INTO v_area;
        v_new := true;
    END IF;
    RETURN QUERY SELECT * FROM fn_vendor_apply(p_email, p_password_hash, p_owner_name, p_phone, p_business_name, p_description,
                                               p_years_in_business, p_license_number, p_category_ids, ARRAY[v_area]);
    IF v_new THEN                                                   -- same transaction: never visible
        UPDATE service_areas SET is_active = false, proposed_by = (SELECT v.id FROM vendors v JOIN vendor_areas va ON va.vendor_id = v.id WHERE va.area_id = v_area)
         WHERE id = v_area;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_review(
    p_vendor_id uuid, p_admin_id uuid, p_action text, p_reason text,
    p_commission_rate numeric DEFAULT NULL, p_notes text DEFAULT NULL
) RETURNS SETOF v_vendors_admin LANGUAGE plpgsql AS $$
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
        IF p_commission_rate IS NOT NULL AND (p_commission_rate < 0 OR p_commission_rate > 100) THEN
            RAISE EXCEPTION 'Commission rate must be between 0 and 100' USING ERRCODE = 'VG400';
        END IF;
        UPDATE vendors SET status = 'approved', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = NULL,
                           commission_rate = COALESCE(p_commission_rate, commission_rate),
                           admin_notes = COALESCE(NULLIF(trim(p_notes), ''), admin_notes)
         WHERE id = v.id;
        UPDATE vendor_areas SET is_active = true WHERE vendor_id = v.id;
        UPDATE service_areas SET is_active = true, radius_km = COALESCE(radius_km, 10), proposed_by = NULL
         WHERE proposed_by IS NOT NULL AND id IN (SELECT area_id FROM vendor_areas WHERE vendor_id = v.id);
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
    VALUES (p_admin_id, 'vendor.' || p_action, 'vendor', v.id::text,
            jsonb_build_object('reason', p_reason, 'commissionRate', p_commission_rate, 'notes', p_notes));

    RETURN QUERY SELECT * FROM v_vendors_admin WHERE id = v.id;
END;
$$;

-- The admin decided: a later approval does not change it any more
CREATE OR REPLACE FUNCTION fn_area_toggle(p_id uuid)
RETURNS SETOF v_areas LANGUAGE plpgsql AS $$
BEGIN
    UPDATE service_areas SET is_active = NOT is_active, proposed_by = NULL WHERE id = p_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Area not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_areas WHERE id = p_id;
END;
$$;

-- ==== The radius of an area ===================================================
-- Vendors got a copy of it, so a new radius set by the admin did not count for them. Now only a different one is kept.
UPDATE vendor_areas va SET radius_km = NULL FROM service_areas a WHERE a.id = va.area_id AND va.radius_km = a.radius_km;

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
    VALUES (p_vendor_id, v_area, (SELECT p_radius FROM service_areas a WHERE a.id = v_area AND a.radius_km IS DISTINCT FROM p_radius), v_status = 'approved')
    ON CONFLICT (vendor_id, area_id) DO UPDATE SET radius_km = EXCLUDED.radius_km;
    RETURN QUERY SELECT * FROM v_vendor_locations WHERE vendor_id = p_vendor_id AND id = v_area;
END;
$$;

-- As in 003, with the switch of the admin: a vendor sees why customers do not find them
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
       va.created_at,
       a.is_active                                          AS area_is_active
FROM vendor_areas va
JOIN service_areas a ON a.id = va.area_id;

INSERT INTO schema_migrations (version) VALUES ('031_areas_customers_find') ON CONFLICT DO NOTHING;
