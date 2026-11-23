-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 005: Service-boy basics, from the service-boy screens and src/services/api.ts (serviceBoyApi):
--   * Home "Go Online / Go Offline" switch  -> PATCH /service-boy/status {isOnline}
--   * Device location (distance badges)     -> POST  /service-boy/location {latitude, longitude}
--   * Profile                               -> GET/PUT /service-boy/profile
-- Run after 004. Idempotent.
-- =====================================================================

-- Switch availability. Returns the updated profile row.
CREATE OR REPLACE FUNCTION fn_service_boy_set_online(p_user_id uuid, p_is_online boolean)
RETURNS SETOF v_service_boys LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    UPDATE service_boys SET is_online = COALESCE(p_is_online, false), last_seen_at = now()
     WHERE user_id = p_user_id
    RETURNING id INTO v_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy profile not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN QUERY SELECT * FROM v_service_boys WHERE id = v_id;
END;
$$;

-- Stores the latest device location (also refreshes last_seen_at).
CREATE OR REPLACE FUNCTION fn_service_boy_update_location(p_user_id uuid, p_latitude numeric, p_longitude numeric)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF p_latitude IS NULL OR p_longitude IS NULL
       OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180 THEN
        RAISE EXCEPTION 'Invalid coordinates' USING ERRCODE = 'VG400';
    END IF;
    UPDATE service_boys SET latitude = p_latitude, longitude = p_longitude, last_seen_at = now()
     WHERE user_id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy profile not found' USING ERRCODE = 'VG404';
    END IF;
END;
$$;

-- Own profile edit (name, phone, avatar). Returns the updated profile row.
CREATE OR REPLACE FUNCTION fn_service_boy_update_profile(p_user_id uuid, p_name text, p_phone text, p_avatar_url text)
RETURNS SETOF v_service_boys LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    SELECT id INTO v_id FROM service_boys WHERE user_id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service boy profile not found' USING ERRCODE = 'VG404';
    END IF;
    UPDATE users SET name = COALESCE(p_name, name), phone = COALESCE(p_phone, phone),
                      avatar_url = COALESCE(p_avatar_url, avatar_url)
     WHERE id = p_user_id;
    RETURN QUERY SELECT * FROM v_service_boys WHERE id = v_id;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('005_service_boy_basics') ON CONFLICT DO NOTHING;
