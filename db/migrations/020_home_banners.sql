-- 020: the banners on the customer home page, chosen by an admin: at most 4, and never back to none once there is one.
-- Only the pictures in use are kept: replacing a banner overwrites its picture and deleting it removes the row.
CREATE TABLE IF NOT EXISTS banners (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    position      integer     NOT NULL,
    content_type  text        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    data          bytea       NOT NULL,
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION fn_banners()
RETURNS TABLE (id uuid) LANGUAGE sql STABLE AS $$
    SELECT b.id FROM banners b ORDER BY b.position, b.id;
$$;

CREATE OR REPLACE FUNCTION fn_banner_image(p_id uuid)
RETURNS TABLE (content_type text, data bytea) LANGUAGE sql STABLE AS $$
    SELECT b.content_type, b.data FROM banners b WHERE b.id = p_id;
$$;

CREATE OR REPLACE FUNCTION fn_banner_add(p_admin_id uuid, p_content_type text, p_data bytea)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    LOCK TABLE banners IN SHARE ROW EXCLUSIVE MODE; -- two admins at once must not get past the limit
    IF (SELECT count(*) FROM banners) >= 4 THEN
        RAISE EXCEPTION 'You can have at most 4 banners. Change or delete one first.' USING ERRCODE = 'VG409';
    END IF;
    INSERT INTO banners (position, content_type, data)
    VALUES ((SELECT COALESCE(max(b.position), 0) + 1 FROM banners b), p_content_type, p_data)
    RETURNING banners.id INTO v_id;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id) VALUES (p_admin_id, 'banner.add', 'banner', v_id::text);
    RETURN v_id;
END;
$$;

-- The id changes with the picture, so phones that kept the old picture fetch the new one
CREATE OR REPLACE FUNCTION fn_banner_replace(p_admin_id uuid, p_id uuid, p_content_type text, p_data bytea)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    UPDATE banners SET id = gen_random_uuid(), content_type = p_content_type, data = p_data, updated_at = now()
     WHERE id = p_id RETURNING banners.id INTO v_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Banner not found' USING ERRCODE = 'VG404';
    END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id) VALUES (p_admin_id, 'banner.replace', 'banner', v_id::text);
    RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_banner_delete(p_admin_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    LOCK TABLE banners IN SHARE ROW EXCLUSIVE MODE;
    IF NOT EXISTS (SELECT 1 FROM banners WHERE id = p_id) THEN
        RAISE EXCEPTION 'Banner not found' USING ERRCODE = 'VG404';
    END IF;
    IF (SELECT count(*) FROM banners) <= 1 THEN
        RAISE EXCEPTION 'At least one banner is needed. Change this one instead.' USING ERRCODE = 'VG409';
    END IF;
    DELETE FROM banners WHERE id = p_id;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id) VALUES (p_admin_id, 'banner.delete', 'banner', p_id::text);
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('020_home_banners') ON CONFLICT DO NOTHING;
