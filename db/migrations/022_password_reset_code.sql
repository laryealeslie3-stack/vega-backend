-- 022: customers reset a forgotten password with a 6-digit code sent by email (it was a link to a web page).
--   * token_hash now holds a keyed hash of the code. Two resets can have the same code, so it is no longer unique.
--   * A code works once, until it expires, and for at most 5 tries. A new code replaces the earlier one.
--   * At most one code a minute and five an hour for one account.

ALTER TABLE password_resets ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE password_resets DROP CONSTRAINT IF EXISTS password_resets_token_hash_key;

DROP FUNCTION IF EXISTS fn_password_reset_create(uuid, text, timestamptz);
DROP FUNCTION IF EXISTS fn_password_reset_complete(text, text);

-- Returns false when the account asked too often; then no email must be sent.
CREATE OR REPLACE FUNCTION fn_password_reset_start(p_user_id uuid, p_code_hash text, p_expires_at timestamptz)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM users WHERE id = p_user_id FOR UPDATE; -- two requests at once: one after the other
    IF EXISTS (SELECT 1 FROM password_resets WHERE user_id = p_user_id AND created_at > now() - interval '55 seconds')
       OR (SELECT count(*) FROM password_resets WHERE user_id = p_user_id AND created_at > now() - interval '1 hour') >= 5 THEN
        RETURN false;
    END IF;
    UPDATE password_resets SET used_at = now() WHERE user_id = p_user_id AND used_at IS NULL;
    INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (p_user_id, p_code_hash, p_expires_at);
    RETURN true;
END;
$$;

-- Checks the code, sets the password and signs out all sessions. A wrong code counts as a try. Returns false if refused.
CREATE OR REPLACE FUNCTION fn_password_reset_finish(p_user_id uuid, p_code_hash text, p_password_hash text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE pr password_resets;
BEGIN
    SELECT * INTO pr FROM password_resets
     WHERE user_id = p_user_id AND used_at IS NULL AND expires_at > now() AND attempts < 5
     ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF pr.token_hash <> p_code_hash THEN
        UPDATE password_resets SET attempts = attempts + 1 WHERE id = pr.id;
        RETURN false;
    END IF;
    UPDATE users SET password_hash = p_password_hash, must_change_password = false WHERE id = p_user_id;
    UPDATE password_resets SET used_at = now() WHERE id = pr.id;
    UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = p_user_id AND revoked_at IS NULL;
    RETURN true;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('022_password_reset_code') ON CONFLICT DO NOTHING;
