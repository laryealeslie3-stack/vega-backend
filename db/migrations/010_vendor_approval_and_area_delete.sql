-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 010: (a) commission rate + notes recorded when an admin approves a vendor
--      (b) safe delete of a service area (refused while anything uses it)
--   commission_rate is a PERCENT per vendor; NULL means "use the platform default" (platform_settings.commission_pct).
--   Commission is only recorded for now; it is not applied to payouts yet (open decision D9).
-- =====================================================================
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS commission_rate numeric(5, 2)
    CHECK (commission_rate IS NULL OR (commission_rate >= 0 AND commission_rate <= 100));

-- Vendor view: appended columns only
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
       v.description,
       v.years_in_business,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon) ORDER BY c.sort_order, c.name)
                   FROM vendor_categories vc JOIN categories c ON c.id = vc.category_id
                  WHERE vc.vendor_id = v.id), '[]'::jsonb) AS categories,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'city', a.city, 'state', a.state,
                                                     'pincode', a.pincode, 'zipCode', a.pincode) ORDER BY a.name)
                   FROM vendor_areas va JOIN service_areas a ON a.id = va.area_id
                  WHERE va.vendor_id = v.id), '[]'::jsonb) AS service_areas_list,
       (SELECT r.name FROM users r WHERE r.id = v.reviewed_by) AS reviewed_by_name,
       -- appended in 010
       v.commission_rate,
       v.admin_notes
FROM vendors v
JOIN users u ON u.id = v.user_id;

-- fn_vendor_review gets two optional inputs (used by 'approve'): the old 4-argument version is replaced
DROP FUNCTION IF EXISTS fn_vendor_review(uuid, uuid, text, text);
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

-- Delete a service area, only when nothing refers to it.
CREATE OR REPLACE FUNCTION fn_area_delete(p_id uuid, p_admin_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM service_areas WHERE id = p_id) THEN
        RAISE EXCEPTION 'Area not found' USING ERRCODE = 'VG404';
    END IF;
    IF EXISTS (SELECT 1 FROM vendor_areas WHERE area_id = p_id)
       OR EXISTS (SELECT 1 FROM service_area_map WHERE area_id = p_id)
       OR EXISTS (SELECT 1 FROM service_requests WHERE p_id = ANY (area_ids)) THEN
        RAISE EXCEPTION 'This area is used by vendors or services. Deactivate it instead.' USING ERRCODE = 'VG409';
    END IF;
    DELETE FROM service_areas WHERE id = p_id;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id) VALUES (p_admin_id, 'area.delete', 'service_area', p_id::text);
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('010_vendor_approval_and_area_delete') ON CONFLICT DO NOTHING;
