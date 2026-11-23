-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 014: Earnings, in-app notifications, booking chat, favourite vendors, file uploads, small profile extras.
--
--   PROVISIONAL RULES (the owner can change them; all money rules live here and in platform_settings):
--     * When a booking is completed an `earnings` row is written:
--         gross           = the service price (booking.subtotal; platform fee and tax are not vendor revenue)
--         platform_cut    = gross x commission %   (vendor.commission_rate, else platform_settings.commission_pct = 15)
--         service_boy_amt = (gross - cut) x platform_settings.service_boy_share_pct / 100   (default 0 = not paid by the platform)
--         vendor_amount   = gross - cut - service_boy_amt
--       Nothing is paid out automatically: rows stay `pending` until a payout flow exists (payments are decision D4).
--     * Notifications are written by triggers on bookings, vendors, service requests, reviews and chat messages.
--       Push delivery is not part of this migration (device tokens are stored, nothing sends yet).
--     * Chat is one thread per booking, open to the customer, the vendor, the assigned service boy and admins.
--     * Uploads are stored in the database (no disk on Render): images and PDFs up to 3 MB.
-- Run after 013. Idempotent.
-- =====================================================================

INSERT INTO platform_settings (key, value) VALUES ('service_boy_share_pct', '0') ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------
-- Earnings
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_earning_insert(b bookings)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_rate numeric; v_share numeric; v_cut numeric; v_net numeric; v_boy numeric;
BEGIN
    SELECT COALESCE(v.commission_rate, (SELECT (value #>> '{}')::numeric FROM platform_settings WHERE key = 'commission_pct'), 15)
      INTO v_rate FROM vendors v WHERE v.id = b.vendor_id;
    v_share := COALESCE((SELECT (value #>> '{}')::numeric FROM platform_settings WHERE key = 'service_boy_share_pct'), 0);
    v_cut := round(b.subtotal * v_rate / 100, 2);
    v_net := b.subtotal - v_cut;
    v_boy := CASE WHEN b.service_boy_id IS NULL THEN 0 ELSE round(v_net * v_share / 100, 2) END;
    INSERT INTO earnings (booking_id, vendor_id, service_boy_id, gross, platform_cut, vendor_amount, service_boy_amount)
    VALUES (b.id, b.vendor_id, b.service_boy_id, b.subtotal, v_cut, v_net - v_boy, v_boy)
    ON CONFLICT (booking_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION fn_booking_earning_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM fn_booking_earning_insert(NEW);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_earning ON bookings;
CREATE TRIGGER trg_bookings_earning AFTER UPDATE OF status ON bookings
    FOR EACH ROW WHEN (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed')
    EXECUTE FUNCTION fn_booking_earning_trigger();

-- bookings completed before this migration
DO $$
DECLARE r bookings;
BEGIN
    FOR r IN SELECT b.* FROM bookings b WHERE b.status = 'completed' AND NOT EXISTS (SELECT 1 FROM earnings e WHERE e.booking_id = b.id) LOOP
        PERFORM fn_booking_earning_insert(r);
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION fn_period_start(p_period text, p_tz text)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
    SELECT CASE p_period
             WHEN 'today' THEN date_trunc('day', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz
             WHEN 'week'  THEN now() - interval '7 days'
             WHEN 'month' THEN date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz
           END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_earnings(p_vendor_id uuid, p_period text, p_tz text)
RETURNS TABLE (gross numeric, platform_cut numeric, service_boy_amount numeric, net numeric, jobs int, pending numeric)
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(sum(e.gross), 0), COALESCE(sum(e.platform_cut), 0), COALESCE(sum(e.service_boy_amount), 0),
           COALESCE(sum(e.vendor_amount), 0), count(*)::int,
           COALESCE(sum(e.vendor_amount) FILTER (WHERE e.status = 'pending'), 0)
      FROM earnings e
     WHERE e.vendor_id = p_vendor_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz));
$$;

CREATE OR REPLACE FUNCTION fn_vendor_earnings_days(p_vendor_id uuid, p_period text, p_tz text)
RETURNS TABLE (day date, jobs int, amount numeric) LANGUAGE sql STABLE AS $$
    SELECT (e.created_at AT TIME ZONE p_tz)::date, count(*)::int, sum(e.vendor_amount)
      FROM earnings e
     WHERE e.vendor_id = p_vendor_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz))
     GROUP BY 1 ORDER BY 1 DESC;
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_earnings(p_user_id uuid, p_period text, p_tz text)
RETURNS TABLE (total numeric, jobs int, pending numeric) LANGUAGE sql STABLE AS $$
    SELECT COALESCE(sum(e.service_boy_amount), 0), count(*)::int,
           COALESCE(sum(e.service_boy_amount) FILTER (WHERE e.status = 'pending'), 0)
      FROM earnings e JOIN service_boys sb ON sb.id = e.service_boy_id
     WHERE sb.user_id = p_user_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz));
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_earnings_days(p_user_id uuid, p_period text, p_tz text)
RETURNS TABLE (day date, jobs int, amount numeric) LANGUAGE sql STABLE AS $$
    SELECT (e.created_at AT TIME ZONE p_tz)::date, count(*)::int, sum(e.service_boy_amount)
      FROM earnings e JOIN service_boys sb ON sb.id = e.service_boy_id
     WHERE sb.user_id = p_user_id AND (fn_period_start(p_period, p_tz) IS NULL OR e.created_at >= fn_period_start(p_period, p_tz))
     GROUP BY 1 ORDER BY 1 DESC;
$$;

CREATE OR REPLACE FUNCTION fn_service_boy_earnings_recent(p_user_id uuid, p_limit int)
RETURNS TABLE (booking_id uuid, booking_code text, service_name text, amount numeric, completed_at timestamptz, status text)
LANGUAGE sql STABLE AS $$
    SELECT b.id, b.code, b.service_name, e.service_boy_amount, b.completed_at, e.status
      FROM earnings e JOIN service_boys sb ON sb.id = e.service_boy_id JOIN bookings b ON b.id = e.booking_id
     WHERE sb.user_id = p_user_id
     ORDER BY e.created_at DESC LIMIT COALESCE(p_limit, 10);
$$;

-- service-boy Home / Earnings stats: completed today, jobs this week / month, earnings
DROP FUNCTION IF EXISTS fn_service_boy_extra_stats(uuid, text);
CREATE OR REPLACE FUNCTION fn_service_boy_extra_stats(p_user_id uuid, p_tz text)
RETURNS TABLE (today_completed int, week_jobs int, month_jobs int, today_earnings numeric, week_earnings numeric, month_earnings numeric)
LANGUAGE sql STABLE AS $$
    SELECT count(*) FILTER (WHERE b.status = 'completed' AND (b.completed_at AT TIME ZONE p_tz)::date = (now() AT TIME ZONE p_tz)::date)::int,
           count(*) FILTER (WHERE b.status = 'completed' AND b.completed_at >= now() - interval '7 days')::int,
           count(*) FILTER (WHERE b.status = 'completed' AND b.completed_at >= date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz)::int,
           COALESCE(sum(e.service_boy_amount) FILTER (WHERE e.created_at >= fn_period_start('today', p_tz)), 0),
           COALESCE(sum(e.service_boy_amount) FILTER (WHERE e.created_at >= fn_period_start('week', p_tz)), 0),
           COALESCE(sum(e.service_boy_amount) FILTER (WHERE e.created_at >= fn_period_start('month', p_tz)), 0)
      FROM bookings b
      JOIN service_boys sb ON sb.id = b.service_boy_id
      LEFT JOIN earnings e ON e.booking_id = b.id
     WHERE sb.user_id = p_user_id;
$$;

-- ---------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_notify(p_user_id uuid, p_type text, p_title text, p_body text, p_data jsonb)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO notifications (user_id, type, title, body, data)
    SELECT p_user_id, p_type, p_title, p_body, COALESCE(p_data, '{}'::jsonb) WHERE p_user_id IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION fn_notify_admins(p_type text, p_title text, p_body text, p_data jsonb)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO notifications (user_id, type, title, body, data)
    SELECT u.id, p_type, p_title, p_body, COALESCE(p_data, '{}'::jsonb) FROM users u WHERE u.role = 'admin' AND u.status = 'active';
$$;

CREATE OR REPLACE FUNCTION fn_notify_booking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_vendor_user uuid; v_boy_user uuid; v_data jsonb; v_label text;
BEGIN
    v_data := jsonb_build_object('bookingId', NEW.id, 'code', NEW.code);
    v_label := NEW.code || COALESCE(' · ' || NEW.service_name, '');
    SELECT user_id INTO v_vendor_user FROM vendors WHERE id = NEW.vendor_id;

    IF TG_OP = 'INSERT' THEN
        PERFORM fn_notify(v_vendor_user, 'booking_new', 'New booking request', v_label, v_data);
        RETURN NEW;
    END IF;

    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN                     -- moved to another vendor by an admin
        PERFORM fn_notify(v_vendor_user, 'booking_new', 'New booking request', v_label, v_data);
        PERFORM fn_notify(NEW.user_id, 'booking_update', 'Your booking was moved to another vendor', v_label, v_data);
        RETURN NEW;
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NEW.status = 'confirmed' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_confirmed', 'Booking confirmed', v_label, v_data);
        ELSIF NEW.status = 'assigned' THEN
            SELECT user_id INTO v_boy_user FROM service_boys WHERE id = NEW.service_boy_id;
            PERFORM fn_notify(NEW.user_id, 'booking_assigned', 'A service boy was assigned', v_label, v_data);
            PERFORM fn_notify(v_boy_user, 'job_assigned', 'New job assigned', v_label, v_data);
        ELSIF NEW.status = 'on_way' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_on_way', 'Your service boy is on the way', v_label, v_data);
        ELSIF NEW.status = 'arrived' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_arrived', 'Your service boy has arrived', v_label, v_data);
        ELSIF NEW.status = 'in_progress' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_started', 'Your service has started', v_label, v_data);
        ELSIF NEW.status = 'completed' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_completed', 'Booking completed - please rate your service', v_label, v_data);
            PERFORM fn_notify(v_vendor_user, 'booking_completed', 'Booking completed', v_label, v_data);
        ELSIF NEW.status = 'cancelled' THEN
            IF NEW.cancelled_by_role = 'user' THEN
                PERFORM fn_notify(v_vendor_user, 'booking_cancelled', 'Booking cancelled by the customer', v_label, v_data);
            ELSE
                PERFORM fn_notify(NEW.user_id, 'booking_cancelled', 'Your booking was cancelled', v_label || COALESCE(' · ' || NEW.cancel_reason, ''), v_data);
            END IF;
            IF OLD.service_boy_id IS NOT NULL THEN
                SELECT user_id INTO v_boy_user FROM service_boys WHERE id = OLD.service_boy_id;
                PERFORM fn_notify(v_boy_user, 'job_cancelled', 'A job was cancelled', v_label, v_data);
            END IF;
        ELSIF NEW.status = 'pending' AND OLD.status = 'confirmed' THEN
            PERFORM fn_notify(v_vendor_user, 'booking_rescheduled', 'Booking time changed - please accept again', v_label, v_data);
        END IF;
    ELSIF NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at THEN
        PERFORM fn_notify(v_vendor_user, 'booking_rescheduled', 'Booking time changed', v_label, v_data);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_notify ON bookings;
CREATE TRIGGER trg_bookings_notify AFTER INSERT OR UPDATE OF status, scheduled_at, vendor_id ON bookings
    FOR EACH ROW EXECUTE FUNCTION fn_notify_booking();

CREATE OR REPLACE FUNCTION fn_notify_vendor_application() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('pending', 'under_review') THEN
        PERFORM fn_notify_admins('vendor_application', 'New vendor application', NEW.business_name, jsonb_build_object('vendorId', NEW.id));
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_vendors_notify ON vendors;
CREATE TRIGGER trg_vendors_notify AFTER INSERT ON vendors FOR EACH ROW EXECUTE FUNCTION fn_notify_vendor_application();

CREATE OR REPLACE FUNCTION fn_notify_service_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_user uuid; v_name text;
BEGIN
    SELECT user_id, business_name INTO v_user, v_name FROM vendors WHERE id = NEW.vendor_id;
    IF TG_OP = 'INSERT' THEN
        PERFORM fn_notify_admins('service_request', 'New service request', COALESCE(NEW.service_name, '') || ' · ' || v_name, jsonb_build_object('serviceRequestId', NEW.id));
    ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved', 'rejected') THEN
        PERFORM fn_notify(v_user, 'service_request_' || NEW.status,
                          CASE WHEN NEW.status = 'approved' THEN 'Service approved' ELSE 'Service request rejected' END,
                          NEW.service_name, jsonb_build_object('serviceRequestId', NEW.id));
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_service_requests_notify ON service_requests;
CREATE TRIGGER trg_service_requests_notify AFTER INSERT OR UPDATE OF status ON service_requests
    FOR EACH ROW EXECUTE FUNCTION fn_notify_service_request();

CREATE OR REPLACE FUNCTION fn_notify_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM fn_notify((SELECT user_id FROM vendors WHERE id = NEW.vendor_id), 'review_new', 'New review', NEW.rating || ' / 5', jsonb_build_object('bookingId', NEW.booking_id));
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_reviews_notify ON reviews;
CREATE TRIGGER trg_reviews_notify AFTER INSERT ON reviews FOR EACH ROW EXECUTE FUNCTION fn_notify_review();

CREATE OR REPLACE FUNCTION fn_notifications(p_user_id uuid, p_only_unread boolean, p_limit int, p_offset int)
RETURNS SETOF notifications LANGUAGE sql STABLE AS $$
    SELECT * FROM notifications n
     WHERE n.user_id = p_user_id AND (NOT COALESCE(p_only_unread, false) OR n.read_at IS NULL)
     ORDER BY n.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_notifications_unread_count(p_user_id uuid)
RETURNS int LANGUAGE sql STABLE AS $$
    SELECT count(*)::int FROM notifications WHERE user_id = p_user_id AND read_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION fn_notification_read(p_user_id uuid, p_id uuid)
RETURNS SETOF notifications LANGUAGE plpgsql AS $$
BEGIN
    UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = p_id AND user_id = p_user_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Notification not found' USING ERRCODE = 'VG404'; END IF;
    RETURN QUERY SELECT * FROM notifications WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_notifications_read_all(p_user_id uuid)
RETURNS int LANGUAGE sql AS $$
    WITH u AS (UPDATE notifications SET read_at = now() WHERE user_id = p_user_id AND read_at IS NULL RETURNING 1)
    SELECT count(*)::int FROM u;
$$;

-- ---------------------------------------------------------------------
-- Chat (one thread per booking)
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW v_chat_messages AS
SELECT m.id, c.booking_id, m.sender_id, u.name AS sender_name, u.role AS sender_role, u.avatar_url AS sender_avatar,
       m.body, m.read_at, m.created_at
FROM messages m
JOIN conversations c ON c.id = m.conversation_id
JOIN users u ON u.id = m.sender_id;

-- Booking the user may chat in (customer, the vendor, the assigned service boy, any admin); anything else looks like "not found"
CREATE OR REPLACE FUNCTION fn_chat_access(p_user_id uuid, p_booking_id uuid)
RETURNS bookings LANGUAGE plpgsql STABLE AS $$
DECLARE b bookings;
BEGIN
    SELECT * INTO b FROM bookings WHERE id = p_booking_id;
    IF NOT FOUND
       OR NOT (b.user_id = p_user_id
               OR EXISTS (SELECT 1 FROM vendors v WHERE v.id = b.vendor_id AND v.user_id = p_user_id)
               OR EXISTS (SELECT 1 FROM service_boys sb WHERE sb.id = b.service_boy_id AND sb.user_id = p_user_id)
               OR EXISTS (SELECT 1 FROM users u WHERE u.id = p_user_id AND u.role = 'admin')) THEN
        RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404';
    END IF;
    RETURN b;
END;
$$;

CREATE OR REPLACE FUNCTION fn_chat_messages(p_user_id uuid, p_booking_id uuid, p_after timestamptz, p_limit int)
RETURNS SETOF v_chat_messages LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
    b := fn_chat_access(p_user_id, p_booking_id);
    UPDATE messages SET read_at = now()
     WHERE conversation_id = (SELECT id FROM conversations WHERE booking_id = b.id) AND sender_id <> p_user_id AND read_at IS NULL;
    RETURN QUERY SELECT * FROM (
        SELECT * FROM v_chat_messages m WHERE m.booking_id = b.id AND (p_after IS NULL OR date_trunc('milliseconds', m.created_at) > p_after)   -- clients only see milliseconds
         ORDER BY m.created_at DESC LIMIT COALESCE(p_limit, 100)) x
     ORDER BY x.created_at ASC;
END;
$$;

CREATE OR REPLACE FUNCTION fn_chat_send(p_user_id uuid, p_booking_id uuid, p_body text)
RETURNS SETOF v_chat_messages LANGUAGE plpgsql AS $$
DECLARE b bookings; v_conv uuid; v_id uuid;
BEGIN
    b := fn_chat_access(p_user_id, p_booking_id);
    IF COALESCE(trim(p_body), '') = '' THEN RAISE EXCEPTION 'Please type a message' USING ERRCODE = 'VG400'; END IF;
    INSERT INTO conversations (booking_id) VALUES (b.id) ON CONFLICT (booking_id) DO NOTHING;
    SELECT id INTO v_conv FROM conversations WHERE booking_id = b.id;
    INSERT INTO messages (conversation_id, sender_id, body) VALUES (v_conv, p_user_id, trim(p_body)) RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_chat_messages WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_notify_chat_message() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bookings; v_sender text; r uuid;
BEGIN
    SELECT bk.* INTO b FROM bookings bk JOIN conversations c ON c.booking_id = bk.id WHERE c.id = NEW.conversation_id;
    SELECT name INTO v_sender FROM users WHERE id = NEW.sender_id;
    FOR r IN
        SELECT DISTINCT x FROM unnest(ARRAY[
            b.user_id,
            (SELECT user_id FROM vendors WHERE id = b.vendor_id),
            (SELECT user_id FROM service_boys WHERE id = b.service_boy_id)]) AS x
         WHERE x IS NOT NULL AND x <> NEW.sender_id
    LOOP
        PERFORM fn_notify(r, 'chat_message', 'New message from ' || COALESCE(v_sender, 'someone'), left(NEW.body, 120),
                          jsonb_build_object('bookingId', b.id, 'code', b.code));
    END LOOP;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_messages_notify ON messages;
CREATE TRIGGER trg_messages_notify AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION fn_notify_chat_message();

-- ---------------------------------------------------------------------
-- Favourite vendors + customer stats
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS favorite_vendors (
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    vendor_id   uuid        NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, vendor_id)
);

CREATE OR REPLACE FUNCTION fn_favorite_vendors(p_user_id uuid, p_limit int, p_offset int)
RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    SELECT v.* FROM v_vendors_public v JOIN favorite_vendors f ON f.vendor_id = v.id
     WHERE f.user_id = p_user_id ORDER BY f.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_favorite_add(p_user_id uuid, p_vendor_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = p_vendor_id AND status = 'approved') THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    INSERT INTO favorite_vendors (user_id, vendor_id) VALUES (p_user_id, p_vendor_id) ON CONFLICT DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION fn_favorite_remove(p_user_id uuid, p_vendor_id uuid)
RETURNS void LANGUAGE sql AS $$
    DELETE FROM favorite_vendors WHERE user_id = p_user_id AND vendor_id = p_vendor_id;
$$;

CREATE OR REPLACE FUNCTION fn_customer_stats(p_user_id uuid)
RETURNS TABLE (total_bookings int, active_bookings int, completed_bookings int, cancelled_bookings int, favorite_vendors int, reviews_given int)
LANGUAGE sql STABLE AS $$
    SELECT (SELECT count(*)::int FROM bookings WHERE user_id = p_user_id),
           (SELECT count(*)::int FROM bookings WHERE user_id = p_user_id AND status NOT IN ('completed', 'cancelled')),
           (SELECT count(*)::int FROM bookings WHERE user_id = p_user_id AND status = 'completed'),
           (SELECT count(*)::int FROM bookings WHERE user_id = p_user_id AND status = 'cancelled'),
           (SELECT count(*)::int FROM favorite_vendors WHERE user_id = p_user_id),
           (SELECT count(*)::int FROM reviews WHERE user_id = p_user_id);
$$;

-- ---------------------------------------------------------------------
-- Uploads (stored in the database; Render has no disk)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS uploads (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    file_name     text        NOT NULL,
    content_type  text        NOT NULL,
    size          integer     NOT NULL,
    data          bytea       NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_uploads_owner ON uploads (owner_id);

CREATE OR REPLACE FUNCTION fn_upload_create(p_owner_id uuid, p_file_name text, p_content_type text, p_data bytea)
RETURNS TABLE (id uuid, file_name text, content_type text, size int) LANGUAGE sql AS $$
    INSERT INTO uploads (owner_id, file_name, content_type, size, data)
    VALUES (p_owner_id, p_file_name, p_content_type, octet_length(p_data), p_data)
    RETURNING uploads.id, uploads.file_name, uploads.content_type, uploads.size;
$$;

CREATE OR REPLACE FUNCTION fn_upload_get(p_id uuid)
RETURNS TABLE (content_type text, file_name text, data bytea) LANGUAGE sql STABLE AS $$
    SELECT u.content_type, u.file_name, u.data FROM uploads u WHERE u.id = p_id;
$$;

CREATE OR REPLACE FUNCTION fn_upload_delete(p_owner_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM uploads WHERE id = p_id AND owner_id = p_owner_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'File not found' USING ERRCODE = 'VG404'; END IF;
END;
$$;

-- vendor documents (licence, insurance ...) shown to admins on the application
CREATE OR REPLACE FUNCTION fn_vendor_documents(p_vendor_id uuid)
RETURNS SETOF vendor_documents LANGUAGE sql STABLE AS $$
    SELECT * FROM vendor_documents WHERE vendor_id = p_vendor_id ORDER BY created_at DESC;
$$;
CREATE OR REPLACE FUNCTION fn_vendor_document_add(p_vendor_id uuid, p_url text, p_doc_type text)
RETURNS SETOF vendor_documents LANGUAGE sql AS $$
    INSERT INTO vendor_documents (vendor_id, url, doc_type) VALUES (p_vendor_id, p_url, NULLIF(trim(p_doc_type), '')) RETURNING *;
$$;
CREATE OR REPLACE FUNCTION fn_vendor_document_delete(p_vendor_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM vendor_documents WHERE id = p_id AND vendor_id = p_vendor_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Document not found' USING ERRCODE = 'VG404'; END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Service boy profile extras: service area and working hours (free text, like the profile screen)
-- ---------------------------------------------------------------------
ALTER TABLE service_boys ADD COLUMN IF NOT EXISTS service_area  text;
ALTER TABLE service_boys ADD COLUMN IF NOT EXISTS working_hours  text;

CREATE OR REPLACE VIEW v_service_boys AS
SELECT sb.id,
       sb.user_id,
       sb.vendor_id,
       v.business_name AS vendor_name,
       u.name,
       u.email,
       u.phone,
       u.avatar_url    AS avatar,
       u.status,
       sb.is_online,
       sb.rating_avg   AS rating,
       sb.rating_count AS total_reviews,
       sb.completed_jobs,
       (SELECT count(*) FROM bookings k WHERE k.service_boy_id = sb.id
           AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress'))::int AS assigned_jobs,
       sb.created_at,
       sb.created_at   AS joined_at,
       (SELECT count(*) FROM bookings k WHERE k.service_boy_id = sb.id
           AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress'))::int AS active_jobs_count,
       sb.completed_jobs AS completed_jobs_count,
       -- appended in 014
       sb.service_area,
       sb.working_hours
FROM service_boys sb
JOIN users u   ON u.id = sb.user_id
JOIN vendors v ON v.id = sb.vendor_id;

CREATE OR REPLACE FUNCTION fn_service_boy_set_extra(p_user_id uuid, p_service_area text, p_working_hours text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    UPDATE service_boys SET service_area = COALESCE(NULLIF(trim(p_service_area), ''), service_area),
                            working_hours = COALESCE(NULLIF(trim(p_working_hours), ''), working_hours)
     WHERE user_id = p_user_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Service boy profile not found' USING ERRCODE = 'VG404'; END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Vendor sign-up when the area list has no match: the vendor proposes an area.
-- The area is created INACTIVE (an admin activates it), so nothing public appears from an unauthenticated form.
-- ---------------------------------------------------------------------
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
    IF v_new THEN UPDATE service_areas SET is_active = false WHERE id = v_area; END IF;   -- same transaction: never visible
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('014_earnings_notifications_chat') ON CONFLICT DO NOTHING;
