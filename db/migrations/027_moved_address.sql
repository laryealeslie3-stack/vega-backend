-- A saved address that is changed to another place must not keep the map position of the old one.
SET search_path TO vega, public;

CREATE OR REPLACE FUNCTION fn_address_update(
    p_user_id uuid, p_id uuid, p_label text, p_address text, p_landmark text, p_city text, p_state text, p_pincode text,
    p_latitude numeric, p_longitude numeric, p_is_default boolean
) RETURNS SETOF v_addresses LANGUAGE plpgsql AS $$
DECLARE
    a        addresses;
    v_moved  boolean;
BEGIN
    SELECT * INTO a FROM addresses WHERE id = p_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Address not found' USING ERRCODE = 'VG404';
    END IF;
    IF p_is_default IS TRUE THEN
        UPDATE addresses SET is_default = false WHERE user_id = p_user_id AND is_default AND id <> p_id;
    END IF;
    v_moved := (COALESCE(p_address, a.line), COALESCE(p_city, a.city, ''), COALESCE(p_state, a.state, ''), COALESCE(p_pincode, a.pincode, ''))
        IS DISTINCT FROM (a.line, COALESCE(a.city, ''), COALESCE(a.state, ''), COALESCE(a.pincode, ''));
    UPDATE addresses SET
        label = COALESCE(NULLIF(trim(p_label), ''), label), line = COALESCE(p_address, line), landmark = COALESCE(p_landmark, landmark),
        city = COALESCE(p_city, city), state = COALESCE(p_state, state), pincode = COALESCE(p_pincode, pincode),
        latitude = CASE WHEN p_latitude IS NULL AND v_moved THEN NULL ELSE COALESCE(p_latitude, latitude) END,
        longitude = CASE WHEN p_longitude IS NULL AND v_moved THEN NULL ELSE COALESCE(p_longitude, longitude) END,
        is_default = COALESCE(p_is_default, is_default)
     WHERE id = p_id;
    RETURN QUERY SELECT * FROM v_addresses WHERE id = p_id;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('027_moved_address') ON CONFLICT DO NOTHING;
