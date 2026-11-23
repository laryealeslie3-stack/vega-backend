-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- Auth & user functions (PostgreSQL 14+). Run after 001_schema.sql. Idempotent.
--
-- Convention for ALL functions in this project:
--   * reads/writes are functions returning typed rows (SETOF <table|view> or RETURNS TABLE)
--   * "not found" = zero rows
--   * business-rule failures RAISE EXCEPTION ... USING ERRCODE = 'VGnnn' where nnn is the HTTP status
--       VG400 bad request | VG403 forbidden | VG404 not found | VG409 conflict
--     The API maps these to { message, code } responses automatically.
--   * unique violations (23505) are mapped to 409 by the API
-- =====================================================================

CREATE OR REPLACE FUNCTION fn_user_create(
    p_email                text,
    p_password_hash        text,
    p_name                 text,
    p_phone                text,
    p_role                 text,
    p_google_id            text,
    p_avatar_url           text,
    p_email_verified       boolean,
    p_must_change_password boolean
) RETURNS SETOF users LANGUAGE sql AS $$
    INSERT INTO users (email, password_hash, name, phone, role, google_id, avatar_url,
                       email_verified_at, must_change_password)
    VALUES (lower(trim(p_email)), p_password_hash, p_name, p_phone, COALESCE(p_role, 'user'),
            p_google_id, p_avatar_url,
            CASE WHEN COALESCE(p_email_verified, false) THEN now() END,
            COALESCE(p_must_change_password, false))
    RETURNING *;
$$;

CREATE OR REPLACE FUNCTION fn_user_get_by_email(p_email text)
RETURNS SETOF users LANGUAGE sql STABLE AS $$
    SELECT * FROM users WHERE lower(email) = lower(trim(p_email));
$$;

CREATE OR REPLACE FUNCTION fn_user_get_by_id(p_user_id uuid)
RETURNS SETOF users LANGUAGE sql STABLE AS $$
    SELECT * FROM users WHERE id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION fn_user_get_by_google_id(p_google_id text)
RETURNS SETOF users LANGUAGE sql STABLE AS $$
    SELECT * FROM users WHERE google_id = p_google_id;
$$;

-- Links Google to an existing CUSTOMER account only (never vendor/serviceBoy/admin).
CREATE OR REPLACE FUNCTION fn_user_link_google(p_user_id uuid, p_google_id text, p_avatar_url text)
RETURNS SETOF users LANGUAGE sql AS $$
    UPDATE users
       SET google_id = p_google_id,
           email_verified_at = COALESCE(email_verified_at, now()),
           avatar_url = COALESCE(avatar_url, p_avatar_url)
     WHERE id = p_user_id AND role = 'user'
    RETURNING *;
$$;

CREATE OR REPLACE FUNCTION fn_user_update_profile(p_user_id uuid, p_name text, p_phone text, p_avatar_url text)
RETURNS SETOF users LANGUAGE sql AS $$
    UPDATE users
       SET name = COALESCE(p_name, name),
           phone = COALESCE(p_phone, phone),
           avatar_url = COALESCE(p_avatar_url, avatar_url)
     WHERE id = p_user_id
    RETURNING *;
$$;

CREATE OR REPLACE FUNCTION fn_user_update_preferences(p_user_id uuid, p_preferences jsonb)
RETURNS SETOF users LANGUAGE sql AS $$
    UPDATE users SET preferences = preferences || COALESCE(p_preferences, '{}'::jsonb)
     WHERE id = p_user_id
    RETURNING *;
$$;

-- Sets a new password; optionally signs the user out everywhere. Raises VG404 if the user does not exist.
CREATE OR REPLACE FUNCTION fn_user_set_password(p_user_id uuid, p_password_hash text, p_revoke_sessions boolean)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    UPDATE users SET password_hash = p_password_hash, must_change_password = false WHERE id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found' USING ERRCODE = 'VG404';
    END IF;
    IF COALESCE(p_revoke_sessions, false) THEN
        UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = p_user_id AND revoked_at IS NULL;
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Refresh tokens (backend stores only SHA-256 hashes)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_refresh_token_create(p_user_id uuid, p_token_hash text, p_family_id uuid, p_expires_at timestamptz)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
    VALUES (p_user_id, p_token_hash, p_family_id, p_expires_at);
$$;

-- Atomic rotation with reuse detection.
-- status: ok | invalid | reused (whole family revoked) | expired | disabled. user_id set when status = ok.
CREATE OR REPLACE FUNCTION fn_refresh_token_rotate(p_old_hash text, p_new_hash text, p_expires_at timestamptz)
RETURNS TABLE (status text, user_id uuid) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
    rt refresh_tokens;
    u  users;
BEGIN
    SELECT * INTO rt FROM refresh_tokens WHERE token_hash = p_old_hash FOR UPDATE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
        RETURN;
    END IF;
    IF rt.revoked_at IS NOT NULL THEN
        UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = rt.family_id AND revoked_at IS NULL;
        RETURN QUERY SELECT 'reused'::text, NULL::uuid;
        RETURN;
    END IF;
    IF rt.expires_at < now() THEN
        RETURN QUERY SELECT 'expired'::text, NULL::uuid;
        RETURN;
    END IF;
    SELECT * INTO u FROM users WHERE id = rt.user_id;
    IF NOT FOUND OR u.status <> 'active' THEN
        RETURN QUERY SELECT 'disabled'::text, NULL::uuid;
        RETURN;
    END IF;
    UPDATE refresh_tokens SET revoked_at = now() WHERE id = rt.id;
    INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
    VALUES (rt.user_id, p_new_hash, rt.family_id, p_expires_at);
    RETURN QUERY SELECT 'ok'::text, u.id;
END;
$$;

-- Logout: revokes the whole token family (no error for unknown tokens).
CREATE OR REPLACE FUNCTION fn_refresh_token_revoke(p_token_hash text)
RETURNS void LANGUAGE sql AS $$
    UPDATE refresh_tokens SET revoked_at = now()
     WHERE revoked_at IS NULL
       AND family_id IN (SELECT family_id FROM refresh_tokens WHERE token_hash = p_token_hash);
$$;

-- ---------------------------------------------------------------------
-- Password reset
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_password_reset_create(p_user_id uuid, p_token_hash text, p_expires_at timestamptz)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (p_user_id, p_token_hash, p_expires_at);
$$;

-- Validates the token, sets the password, marks it used, revokes all sessions. Returns false if invalid/expired/used.
CREATE OR REPLACE FUNCTION fn_password_reset_complete(p_token_hash text, p_password_hash text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE pr password_resets;
BEGIN
    SELECT * INTO pr FROM password_resets WHERE token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND OR pr.used_at IS NOT NULL OR pr.expires_at < now() THEN
        RETURN false;
    END IF;
    UPDATE users SET password_hash = p_password_hash, must_change_password = false WHERE id = pr.user_id;
    UPDATE password_resets SET used_at = now() WHERE id = pr.id;
    UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = pr.user_id AND revoked_at IS NULL;
    RETURN true;
END;
$$;

-- ---------------------------------------------------------------------
-- Device tokens (push)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_device_token_upsert(p_user_id uuid, p_token text, p_platform text)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO device_tokens (user_id, token, platform) VALUES (p_user_id, p_token, p_platform)
    ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform;
$$;

INSERT INTO schema_migrations (version) VALUES ('002_auth_functions') ON CONFLICT DO NOTHING;
