-- Push notifications: every row in `notifications` that matters is also sent to the phones of its user.
-- The rows are the queue. The server claims them (fn_push_claim), sends them to Expo and marks them (fn_push_done).

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_state text NOT NULL DEFAULT 'none';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_attempts int NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_after timestamptz NOT NULL DEFAULT now();
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_push_state_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_push_state_check CHECK (push_state IN ('none', 'waiting', 'done'));
CREATE INDEX IF NOT EXISTS ix_notif_push ON notifications (push_after) WHERE push_state = 'waiting';

-- What Expo answered for a sent message; about 15 minutes later it tells whether the phone still exists
CREATE TABLE IF NOT EXISTS push_receipts (
    id         text        PRIMARY KEY,
    token      text        NOT NULL,
    check_at   timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_push_receipts_check ON push_receipts (check_at);

-- Not on the phone: what the person just did themselves, and reviews. They stay in the list in the app.
CREATE OR REPLACE FUNCTION fn_notification_push_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.push_state := CASE
        WHEN NEW.type NOT IN ('booking_placed', 'review_new')
         AND EXISTS (SELECT 1 FROM device_tokens d JOIN users u ON u.id = d.user_id
                      WHERE d.user_id = NEW.user_id AND COALESCE((u.preferences->>'push')::boolean, true)) THEN 'waiting' ELSE 'none' END;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notifications_push ON notifications;
CREATE TRIGGER trg_notifications_push BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fn_notification_push_state();

-- One row per phone. A claimed notification comes back later unless fn_push_done marks it, five times at most.
-- Older than an hour (the server was down): not sent any more, "is on the way" would be wrong by then.
CREATE OR REPLACE FUNCTION fn_push_claim(p_limit int)
RETURNS TABLE (notification_id uuid, user_id uuid, type text, title text, body text, data jsonb, token text, unread bigint)
LANGUAGE sql AS $$
    WITH due AS (
        SELECT n.id FROM notifications n
         WHERE n.push_state = 'waiting' AND n.push_after <= now() AND n.push_attempts < 5 AND n.created_at > now() - interval '1 hour'
         ORDER BY n.created_at
         LIMIT p_limit
         FOR UPDATE SKIP LOCKED
    ), claimed AS (
        UPDATE notifications n
           SET push_attempts = n.push_attempts + 1, push_after = now() + (n.push_attempts + 1) * interval '1 minute'
          FROM due WHERE n.id = due.id
        RETURNING n.*
    )
    SELECT c.id, c.user_id, c.type, c.title, c.body, c.data, d.token,
           (SELECT count(*) FROM notifications x WHERE x.user_id = c.user_id AND x.read_at IS NULL)
      FROM claimed c
      JOIN users u ON u.id = c.user_id AND u.status = 'active' AND COALESCE((u.preferences->>'push')::boolean, true)
      JOIN device_tokens d ON d.user_id = c.user_id
     WHERE c.read_at IS NULL
     ORDER BY c.created_at;
$$;

CREATE OR REPLACE FUNCTION fn_push_done(p_ids uuid[]) RETURNS void LANGUAGE sql AS $$
    UPDATE notifications SET push_state = 'done' WHERE id = ANY (p_ids);
$$;

CREATE OR REPLACE FUNCTION fn_push_receipts_add(p_ids text[], p_tokens text[]) RETURNS void LANGUAGE sql AS $$
    INSERT INTO push_receipts (id, token) SELECT * FROM unnest(p_ids, p_tokens) ON CONFLICT DO NOTHING;
$$;

-- Also clears what is too old: receipts (Expo keeps them for a day) and notifications that were never sent
CREATE OR REPLACE FUNCTION fn_push_receipts_due(p_limit int) RETURNS TABLE (id text, token text) LANGUAGE sql AS $$
    UPDATE notifications SET push_state = 'done' WHERE push_state = 'waiting' AND created_at < now() - interval '1 hour';
    DELETE FROM push_receipts WHERE created_at < now() - interval '23 hours';
    UPDATE push_receipts r SET check_at = now() + interval '15 minutes'
     WHERE r.id IN (SELECT x.id FROM push_receipts x WHERE x.check_at <= now() ORDER BY x.check_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    RETURNING r.id, r.token;
$$;

CREATE OR REPLACE FUNCTION fn_push_receipts_checked(p_ids text[]) RETURNS void LANGUAGE sql AS $$
    DELETE FROM push_receipts WHERE id = ANY (p_ids);
$$;

-- The app was removed from these phones
CREATE OR REPLACE FUNCTION fn_device_tokens_gone(p_tokens text[]) RETURNS void LANGUAGE sql AS $$
    DELETE FROM device_tokens WHERE token = ANY (p_tokens);
$$;

-- Logging out: this phone gets nothing for this account any more
CREATE OR REPLACE FUNCTION fn_device_token_remove(p_user_id uuid, p_token text) RETURNS void LANGUAGE sql AS $$
    DELETE FROM device_tokens WHERE user_id = p_user_id AND token = p_token;
$$;

-- A new password ends the sessions on other phones, so their notifications end too. The phone in use registers again.
CREATE OR REPLACE FUNCTION fn_users_password_devices() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM device_tokens WHERE user_id = NEW.id;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_users_password_devices ON users;
CREATE TRIGGER trg_users_password_devices AFTER UPDATE OF password_hash ON users FOR EACH ROW
    WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash) EXECUTE FUNCTION fn_users_password_devices();

INSERT INTO schema_migrations (version) VALUES ('025_push') ON CONFLICT DO NOTHING;
