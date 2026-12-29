-- Phones that lose an answer stay logged in; admins can mark quote requests as contacted or closed.
SET search_path TO vega, public;

-- ---------------------------------------------------------------------
-- Renewing a login
-- ---------------------------------------------------------------------
-- The token that was given out in exchange for this one
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS replaced_by uuid;

-- status: ok | invalid | reused (whole family revoked) | expired | disabled. user_id set when status = ok.
-- A phone can lose the answer (bad signal, or the app was closed at that moment) and then only has the old token.
-- It may use that one again as long as nobody used the new one, which stops working. Any other reuse ends the session.
CREATE OR REPLACE FUNCTION fn_refresh_token_rotate(p_old_hash text, p_new_hash text, p_expires_at timestamptz)
RETURNS TABLE (status text, user_id uuid) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
    rt    refresh_tokens;
    u     users;
    v_id  uuid := gen_random_uuid();
BEGIN
    SELECT * INTO rt FROM refresh_tokens WHERE token_hash = p_old_hash FOR UPDATE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
        RETURN;
    END IF;
    IF rt.revoked_at IS NOT NULL THEN
        UPDATE refresh_tokens SET revoked_at = now() WHERE id = rt.replaced_by AND revoked_at IS NULL;
        IF NOT FOUND THEN
            UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = rt.family_id AND revoked_at IS NULL;
            RETURN QUERY SELECT 'reused'::text, NULL::uuid;
            RETURN;
        END IF;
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
    UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()), replaced_by = v_id WHERE id = rt.id;
    INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at)
    VALUES (v_id, rt.user_id, p_new_hash, rt.family_id, p_expires_at);
    RETURN QUERY SELECT 'ok'::text, u.id;
END;
$$;

-- ---------------------------------------------------------------------
-- Quote requests: what the team has done with them
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_admin_quote_request_set_status(p_id uuid, p_admin_id uuid, p_status text)
RETURNS SETOF v_quote_requests LANGUAGE plpgsql AS $$
BEGIN
    UPDATE quote_requests SET status = p_status WHERE id = p_id;
    IF NOT FOUND THEN RETURN; END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'quote_request.status', 'quote_request', p_id::text, jsonb_build_object('status', p_status));
    RETURN QUERY SELECT * FROM v_quote_requests WHERE id = p_id;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('026_lost_answers_and_quotes') ON CONFLICT DO NOTHING;
