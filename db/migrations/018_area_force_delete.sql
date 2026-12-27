-- 018: an admin can delete a service area that is still in use, after confirming it.
-- Without p_force the area is kept when anything uses it (409), as before.
CREATE OR REPLACE FUNCTION fn_area_delete(p_id uuid, p_admin_id uuid, p_force boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_name text;
BEGIN
    SELECT name INTO v_name FROM service_areas WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Area not found' USING ERRCODE = 'VG404';
    END IF;
    IF NOT COALESCE(p_force, false) AND (
          EXISTS (SELECT 1 FROM vendor_areas WHERE area_id = p_id)
       OR EXISTS (SELECT 1 FROM service_area_map WHERE area_id = p_id)
       OR EXISTS (SELECT 1 FROM service_requests WHERE p_id = ANY (area_ids))) THEN
        RAISE EXCEPTION 'This area is used by vendors or services. Deactivate it instead.' USING ERRCODE = 'VG409';
    END IF;

    PERFORM fn_notify(v.user_id, 'area_removed', 'Service area removed',
                      v_name || ' is no longer served by Vega. Check the areas of your services.', jsonb_build_object('areaId', p_id))
       FROM vendor_areas va JOIN vendors v ON v.id = va.vendor_id WHERE va.area_id = p_id;
    -- Requests keep plain ids, so a later approval must not point to an area that is gone
    UPDATE service_requests SET area_ids = array_remove(area_ids, p_id) WHERE p_id = ANY (area_ids);
    -- vendor_areas and service_area_map follow by ON DELETE CASCADE; bookings keep their own address
    DELETE FROM service_areas WHERE id = p_id;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id) VALUES (p_admin_id, 'area.delete', 'service_area', p_id::text);
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('018_area_force_delete') ON CONFLICT DO NOTHING;
