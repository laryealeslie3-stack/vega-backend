-- What Apple and Google ask of an app with accounts, a chat and reviews:
-- people can delete their account themselves, report what is wrong, and block each other.
SET search_path TO vega, public;

-- ==== Delete account =========================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- Nobody brings a deleted account back, not even an admin
CREATE OR REPLACE FUNCTION fn_users_stay_deleted() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
    IF OLD.deleted_at IS NOT NULL AND NEW.status = 'active' THEN
        RAISE EXCEPTION 'This account was deleted by its owner' USING ERRCODE = 'VG409';
    END IF;
    RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_users_stay_deleted ON users;
CREATE TRIGGER trg_users_stay_deleted BEFORE UPDATE OF status ON users FOR EACH ROW EXECUTE FUNCTION fn_users_stay_deleted();

-- Deleted people are in no list and no count any more. Same views and functions as before, with that added.
CREATE OR REPLACE VIEW v_users_admin AS
SELECT u.id,
       u.name,
       u.email,
       u.phone,
       u.avatar_url AS avatar,
       u.status,
       (SELECT count(*) FROM bookings b WHERE b.user_id = u.id)::int AS total_bookings,
       u.created_at AS joined_at
FROM users u
WHERE u.role = 'user' AND u.deleted_at IS NULL;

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
       sb.service_area,
       sb.working_hours
FROM service_boys sb
JOIN users u   ON u.id = sb.user_id
JOIN vendors v ON v.id = sb.vendor_id
WHERE u.deleted_at IS NULL;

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
       (SELECT count(*) FROM service_boys b JOIN users m ON m.id = b.user_id WHERE b.vendor_id = v.id AND m.deleted_at IS NULL)::int AS total_service_boys,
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
       v.commission_rate,
       v.admin_notes,
       v.operating_hours
FROM vendors v
JOIN users u ON u.id = v.user_id
WHERE u.deleted_at IS NULL;

CREATE OR REPLACE VIEW v_reviews AS
SELECT r.id,
       r.booking_id,
       b.code               AS booking_code,
       r.user_id,
       -- privacy: "Cathy C."
       CASE WHEN u.deleted_at IS NOT NULL THEN 'Former customer'
            ELSE split_part(u.name, ' ', 1) || CASE WHEN position(' ' IN u.name) > 0
                 THEN ' ' || left(split_part(u.name, ' ', 2), 1) || '.' ELSE '' END END AS customer_name,
       r.vendor_id,
       r.service_boy_id,
       b.service_name,
       r.rating::int        AS rating,
       r.comment,
       r.comment            AS review,
       r.created_at
FROM reviews r
JOIN bookings b ON b.id = r.booking_id
JOIN users u    ON u.id = r.user_id;

CREATE OR REPLACE FUNCTION fn_admin_dashboard_stats(p_tz text)
 RETURNS TABLE(total_vendors integer, pending_vendors integer, active_vendors integer, total_customers integer, total_service_boys integer, total_services integer, pending_service_requests integer, total_bookings integer, pending_bookings integer, completed_bookings integer, today_bookings integer, week_bookings integer, total_revenue numeric, today_revenue numeric, week_revenue numeric, monthly_revenue numeric, revenue_growth_week numeric, bookings_growth_week numeric)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE day_start timestamptz; wk_start timestamptz; prev_wk_start timestamptz; month_start timestamptz;
        rev_week numeric; rev_prev numeric; bk_week int; bk_prev int;
BEGIN
    day_start := date_trunc('day', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz;
    wk_start := now() - interval '7 days';
    prev_wk_start := now() - interval '14 days';
    month_start := date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz;

    SELECT COALESCE(sum(total), 0) INTO rev_prev FROM bookings WHERE completed_at >= prev_wk_start AND completed_at < wk_start AND status = 'completed';
    SELECT count(*)::int INTO bk_week FROM bookings WHERE is_placed AND created_at >= wk_start;
    SELECT count(*)::int INTO bk_prev FROM bookings WHERE is_placed AND created_at >= prev_wk_start AND created_at < wk_start;
    SELECT COALESCE(sum(total), 0) INTO rev_week FROM bookings WHERE completed_at >= wk_start AND status = 'completed';

    RETURN QUERY
    SELECT (SELECT count(*)::int FROM vendors v JOIN users u ON u.id = v.user_id WHERE u.deleted_at IS NULL),
           (SELECT count(*)::int FROM vendors WHERE status IN ('pending', 'under_review')),
           (SELECT count(*)::int FROM vendors WHERE status = 'approved'),
           (SELECT count(*)::int FROM users WHERE role = 'user' AND deleted_at IS NULL),
           (SELECT count(*)::int FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE u.deleted_at IS NULL),
           (SELECT count(*)::int FROM services WHERE status = 'approved'),
           (SELECT count(*)::int FROM service_requests WHERE status = 'pending'),
           (SELECT count(*)::int FROM bookings WHERE is_placed),
           (SELECT count(*)::int FROM bookings WHERE status = 'pending'),
           (SELECT count(*)::int FROM bookings WHERE status = 'completed'),
           (SELECT count(*)::int FROM bookings WHERE is_placed AND created_at >= day_start),
           bk_week,
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed'),
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed' AND completed_at >= day_start),
           rev_week,
           (SELECT COALESCE(sum(total), 0) FROM bookings WHERE status = 'completed' AND completed_at >= month_start),
           CASE WHEN rev_prev > 0 THEN round((rev_week - rev_prev) / rev_prev * 100, 1) END,
           CASE WHEN bk_prev > 0 THEN round((bk_week - bk_prev)::numeric / bk_prev * 100, 1) END;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_vendor_dashboard(p_vendor_id uuid)
 RETURNS TABLE(is_store_open boolean, total_services integer, total_locations integer, total_service_boys integer, total_bookings integer, pending_bookings integer, completed_bookings integer, today_bookings integer, today_revenue numeric, week_bookings integer, week_revenue numeric, total_revenue numeric, average_rating numeric, total_reviews integer)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE tz text; day_start timestamptz; day_end timestamptz; wk_start timestamptz;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = p_vendor_id) THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    day_start := date_trunc('day', now() AT TIME ZONE tz) AT TIME ZONE tz;
    day_end   := (date_trunc('day', now() AT TIME ZONE tz) + interval '1 day') AT TIME ZONE tz;
    wk_start  := (date_trunc('day', now() AT TIME ZONE tz) - interval '6 days') AT TIME ZONE tz;

    RETURN QUERY
    SELECT v.is_open,
           (SELECT count(*)::int FROM services s WHERE s.vendor_id = v.id AND s.status = 'approved'),
           (SELECT count(*)::int FROM vendor_areas va WHERE va.vendor_id = v.id),
           (SELECT count(*)::int FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = v.id AND u.deleted_at IS NULL),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'pending'),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status = 'completed'),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status <> 'cancelled' AND b.scheduled_at >= day_start AND b.scheduled_at < day_end),
           (SELECT e.net FROM fn_vendor_earnings(v.id, 'today', tz) e),
           (SELECT count(*)::int FROM bookings b WHERE b.is_placed AND b.vendor_id = v.id AND b.status <> 'cancelled' AND b.scheduled_at >= wk_start AND b.scheduled_at < day_end),
           (SELECT e.net FROM fn_vendor_earnings(v.id, 'week', tz) e),
           (SELECT e.net FROM fn_vendor_earnings(v.id, NULL, tz) e),
           v.rating_avg,
           v.rating_count
      FROM vendors v WHERE v.id = p_vendor_id;
END;
$function$;

-- Messages of deleted people, and all messages of a deleted customer's bookings. They stay while a report about the booking is open.
CREATE OR REPLACE FUNCTION fn_messages_erase(p_user_id uuid, p_booking_id uuid) RETURNS void LANGUAGE sql AS $function$
    DELETE FROM messages m USING conversations c, bookings b
     WHERE c.id = m.conversation_id AND b.id = c.booking_id
       AND (p_user_id IS NULL OR p_user_id IN (m.sender_id, b.user_id))
       AND (p_booking_id IS NULL OR b.id = p_booking_id)
       AND EXISTS (SELECT 1 FROM users u WHERE u.id IN (m.sender_id, b.user_id) AND u.deleted_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM complaints x WHERE x.booking_id = b.id AND x.status IN ('open', 'in_progress'));
$function$;

-- Takes out everything that says who somebody is. The bookings, payments and earnings stay for the accounts, without the person.
CREATE OR REPLACE FUNCTION fn_account_erase(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $function$
DECLARE u users; v_vendor uuid;
BEGIN
    SELECT * INTO u FROM users WHERE id = p_user_id FOR UPDATE;
    IF NOT FOUND OR u.deleted_at IS NOT NULL THEN RETURN; END IF;

    -- what others got from this person's messages
    DELETE FROM notifications n
     WHERE n.type = 'chat_message' AND n.title = 'New message from ' || u.name
       AND EXISTS (SELECT 1 FROM bookings b
                     JOIN vendors v ON v.id = b.vendor_id
                     LEFT JOIN service_boys sb ON sb.id = b.service_boy_id
                    WHERE b.id::text = n.data ->> 'bookingId' AND u.id IN (b.user_id, v.user_id, sb.user_id));

    UPDATE users SET name = 'Deleted account', email = 'deleted-' || id || '@deleted.invalid', phone = NULL, password_hash = NULL, google_id = NULL,
                     avatar_url = NULL, email_verified_at = NULL, must_change_password = false, preferences = '{}'::jsonb,
                     last_latitude = NULL, last_longitude = NULL, location_updated_at = NULL, status = 'inactive', deleted_at = now()
     WHERE id = u.id;
    DELETE FROM refresh_tokens WHERE user_id = u.id;
    DELETE FROM password_resets WHERE user_id = u.id;
    DELETE FROM device_tokens WHERE user_id = u.id;
    DELETE FROM notifications WHERE user_id = u.id;
    DELETE FROM addresses WHERE user_id = u.id;
    DELETE FROM favorite_vendors WHERE user_id = u.id;
    DELETE FROM quote_requests WHERE user_id = u.id;
    DELETE FROM user_blocks WHERE u.id IN (blocker_id, blocked_id);
    DELETE FROM uploads WHERE owner_id = u.id;
    UPDATE admin_audit_log SET details = details - 'email' WHERE details ->> 'email' = u.email;
    UPDATE reviews SET comment = NULL WHERE user_id = u.id;
    PERFORM fn_messages_erase(u.id, NULL);

    -- a customer: the tax office needs the city, nobody needs the street
    UPDATE bookings SET address = jsonb_strip_nulls(jsonb_build_object('line', 'Address deleted', 'city', address -> 'city', 'state', address -> 'state', 'pincode', address -> 'pincode')),
                        latitude = NULL, longitude = NULL, instructions = NULL, customer_signature = NULL,
                        cancel_reason = CASE WHEN cancelled_by_role = 'user' THEN NULL ELSE cancel_reason END
     WHERE user_id = u.id;
    UPDATE booking_events SET note = 'Cancelled by customer' WHERE actor_id = u.id AND to_status = 'cancelled' AND u.role = 'user';
    DELETE FROM job_notes WHERE booking_id IN (SELECT id FROM bookings WHERE user_id = u.id);

    -- a service boy
    UPDATE service_boys SET is_online = false, latitude = NULL, longitude = NULL, last_seen_at = NULL, service_area = NULL, working_hours = NULL WHERE user_id = u.id;
    DELETE FROM job_media WHERE created_by = u.id;

    -- a vendor: only the name of the business stays, it is on the bookings of its customers
    UPDATE vendors SET status = 'suspended', is_open = false, registration_number = NULL, gst_number = NULL, alternate_phone = NULL,
                       address = NULL, city = NULL, state = NULL, pincode = NULL, logo_url = NULL, description = NULL, years_in_business = NULL,
                       operating_hours = NULL, admin_notes = NULL, rejection_reason = NULL, stripe_account_id = NULL
     WHERE user_id = u.id RETURNING id INTO v_vendor;
    IF v_vendor IS NOT NULL THEN
        UPDATE services SET status = 'inactive', images = '{}' WHERE vendor_id = v_vendor;
        DELETE FROM service_area_map WHERE service_id IN (SELECT id FROM services WHERE vendor_id = v_vendor);
        DELETE FROM service_requests WHERE vendor_id = v_vendor;
        DELETE FROM vendor_documents WHERE vendor_id = v_vendor;
        DELETE FROM vendor_areas WHERE vendor_id = v_vendor;
        DELETE FROM vendor_categories WHERE vendor_id = v_vendor;
        DELETE FROM vendor_availability WHERE vendor_id = v_vendor;
        DELETE FROM vendor_time_off WHERE vendor_id = v_vendor;
        DELETE FROM vendor_pricing_overrides WHERE vendor_id = v_vendor;
        DELETE FROM favorite_vendors WHERE vendor_id = v_vendor;
    END IF;
END;
$function$;

-- Deletes an account when its owner asks for it. Open bookings come first: somebody is waiting for them.
CREATE OR REPLACE FUNCTION fn_account_delete(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $function$
DECLARE u users; v vendors; v_boy uuid; v_id uuid; v_open int; v_code text; v_balance numeric; v_unpaid numeric;
        c_open CONSTANT text[] := ARRAY['quote_requested', 'pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress'];
BEGIN
    SELECT * INTO u FROM users WHERE id = p_user_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'User not found' USING ERRCODE = 'VG404'; END IF;

    IF u.role = 'user' THEN
        -- an order that was never paid for is given up
        FOR v_id IN SELECT id FROM bookings WHERE user_id = u.id AND status = 'payment_pending' LOOP
            PERFORM fn_booking_customer_cancel(u.id, v_id, NULL);
        END LOOP;
        SELECT count(*) INTO v_open FROM bookings WHERE user_id = u.id AND status = ANY (c_open);
        SELECT code INTO v_code FROM bookings WHERE user_id = u.id AND status = 'completed' AND payment_status IN ('unpaid', 'failed') AND total > 0 ORDER BY completed_at LIMIT 1;
        IF v_open = 0 AND v_code IS NOT NULL THEN
            RAISE EXCEPTION 'Booking % is not paid yet. Please pay for it first. Did you pay in cash? Then ask the vendor to confirm it.', v_code USING ERRCODE = 'VG409';
        END IF;
    ELSIF u.role = 'vendor' THEN
        SELECT * INTO v FROM vendors WHERE user_id = u.id FOR UPDATE;      -- no new booking comes in meanwhile
        SELECT count(*) INTO v_open FROM bookings WHERE vendor_id = v.id AND status = ANY (c_open || 'payment_pending'::text);
    ELSIF u.role = 'serviceBoy' THEN
        SELECT id INTO v_boy FROM service_boys WHERE user_id = u.id;
        SELECT count(*) INTO v_open FROM bookings WHERE service_boy_id = v_boy AND status IN ('assigned', 'on_way', 'arrived', 'in_progress');
        IF v_open > 0 THEN
            RAISE EXCEPTION 'You still have % to do. Please finish it, or ask your vendor to give it to someone else, and try again.',
                  CASE WHEN v_open = 1 THEN 'a job' ELSE v_open || ' jobs' END USING ERRCODE = 'VG409';
        END IF;
    ELSE
        RAISE EXCEPTION 'An admin account cannot be deleted in the app' USING ERRCODE = 'VG403';
    END IF;
    IF v_open > 0 THEN
        RAISE EXCEPTION 'You still have %. Please finish or cancel %, and try again.',
              CASE WHEN v_open = 1 THEN 'an open booking' ELSE v_open || ' open bookings' END, CASE WHEN v_open = 1 THEN 'it' ELSE 'them' END USING ERRCODE = 'VG409';
    END IF;

    IF u.role = 'vendor' THEN
        -- money that is still open is settled by the admin, who needs to know how to reach the vendor
        SELECT x.balance, x.unpaid_amount INTO v_balance, v_unpaid FROM fn_vendor_balances(v.id) x;
        IF v_balance <> 0 OR v_unpaid <> 0 THEN
            PERFORM fn_notify_admins('payment_vendor_left', v.business_name || ' deleted its account. ' ||
                    CASE WHEN v_balance > 0 THEN 'You still owe it $' || to_char(v_balance, 'FM999999990.00')
                         WHEN v_balance < 0 THEN 'It still owes you $' || to_char(-v_balance, 'FM999999990.00')
                         ELSE 'Customers still have to pay $' || to_char(v_unpaid, 'FM999999990.00') END,
                    concat_ws(' · ', u.name, u.email, u.phone), jsonb_build_object('vendorId', v.id));
        ELSE
            PERFORM fn_notify_admins('account_vendor_left', v.business_name || ' deleted its account', NULL, jsonb_build_object('vendorId', v.id));
        END IF;
        FOR v_id IN SELECT user_id FROM service_boys WHERE vendor_id = v.id LOOP
            PERFORM fn_account_erase(v_id);                                -- the accounts the vendor made for its team
        END LOOP;
    ELSIF u.role = 'serviceBoy' THEN
        PERFORM fn_notify((SELECT ve.user_id FROM service_boys sb JOIN vendors ve ON ve.id = sb.vendor_id WHERE sb.id = v_boy),
                          'team_left', u.name || ' deleted their account and left your team', NULL, '{}'::jsonb);
    END IF;
    PERFORM fn_account_erase(u.id);
END;
$function$;

-- ==== Report and block =======================================================
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS against_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS review_id uuid REFERENCES reviews(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS ix_user_blocks_blocked ON user_blocks (blocked_id);

-- A report about a booking (the chat, the people, the work) or about a review
CREATE OR REPLACE FUNCTION fn_report_create(p_user_id uuid, p_booking_id uuid, p_review_id uuid, p_reason text, p_details text)
 RETURNS uuid LANGUAGE plpgsql AS $function$
DECLARE b bookings; v_booking uuid := p_booking_id; v_against uuid; v_id uuid;
BEGIN
    IF p_review_id IS NOT NULL THEN
        SELECT r.booking_id, r.user_id INTO v_booking, v_against FROM reviews r WHERE r.id = p_review_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Review not found' USING ERRCODE = 'VG404'; END IF;
    ELSE
        b := fn_chat_access(p_user_id, p_booking_id);
        v_against := CASE WHEN b.user_id = p_user_id THEN (SELECT user_id FROM vendors WHERE id = b.vendor_id) ELSE b.user_id END;
    END IF;
    IF v_against = p_user_id THEN RAISE EXCEPTION 'This is your own review' USING ERRCODE = 'VG400'; END IF;
    IF EXISTS (SELECT 1 FROM complaints x WHERE x.raised_by = p_user_id AND x.booking_id = v_booking AND x.review_id IS NOT DISTINCT FROM p_review_id
                AND x.subject = p_reason AND x.status IN ('open', 'in_progress')) THEN
        RAISE EXCEPTION 'You have already reported this. We are looking at it.' USING ERRCODE = 'VG409';
    END IF;
    INSERT INTO complaints (booking_id, review_id, raised_by, against_id, subject, description)
    VALUES (v_booking, p_review_id, p_user_id, v_against, p_reason, COALESCE(NULLIF(trim(p_details), ''), p_reason)) RETURNING id INTO v_id;
    PERFORM fn_notify_admins('complaint_new', 'New report: ' || p_reason, (SELECT code FROM bookings WHERE id = v_booking), jsonb_build_object('reportId', v_id, 'bookingId', v_booking));
    RETURN v_id;
END;
$function$;

CREATE OR REPLACE VIEW v_reports AS
SELECT x.id,
       CASE WHEN x.status IN ('open', 'in_progress') THEN 'open' ELSE 'closed' END AS status,
       x.subject                        AS reason,
       NULLIF(x.description, x.subject) AS details,
       x.created_at,
       r.name                           AS reporter_name,
       r.role                           AS reporter_role,
       a.id                             AS against_id,
       COALESCE(v.business_name, a.name) AS against_name,
       a.role                           AS against_role,
       a.status                         AS against_status,
       a.deleted_at IS NOT NULL         AS against_deleted,
       v.id                             AS against_vendor_id,
       x.booking_id,
       b.code                           AS booking_code,
       b.service_name,
       x.review_id,
       w.rating::int                    AS review_rating,
       w.comment                        AS review_text,
       x.resolution                     AS answer,
       CASE WHEN x.status IN ('resolved', 'closed') THEN x.updated_at END AS closed_at
FROM complaints x
JOIN users r         ON r.id = x.raised_by
LEFT JOIN users a    ON a.id = x.against_id
LEFT JOIN vendors v  ON v.user_id = a.id
LEFT JOIN bookings b ON b.id = x.booking_id
LEFT JOIN reviews w  ON w.id = x.review_id;

CREATE OR REPLACE FUNCTION fn_admin_reports(p_status text, p_limit integer, p_offset integer) RETURNS SETOF v_reports LANGUAGE sql STABLE AS $function$
    SELECT * FROM v_reports x WHERE p_status IS NULL OR x.status = p_status
     ORDER BY CASE WHEN x.status = 'open' THEN x.created_at END ASC NULLS LAST, x.created_at DESC      -- open: the one that waits longest comes first
     LIMIT COALESCE(p_limit, 30) OFFSET COALESCE(p_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION fn_admin_report_close(p_admin_id uuid, p_id uuid, p_answer text, p_remove_review boolean) RETURNS SETOF v_reports LANGUAGE plpgsql AS $function$
DECLARE x complaints;
BEGIN
    SELECT * INTO x FROM complaints WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Report not found' USING ERRCODE = 'VG404'; END IF;
    IF x.status NOT IN ('open', 'in_progress') THEN RAISE EXCEPTION 'This report is already closed' USING ERRCODE = 'VG409'; END IF;
    IF COALESCE(p_remove_review, false) THEN UPDATE reviews SET comment = NULL WHERE id = x.review_id; END IF;
    UPDATE complaints SET status = 'resolved', resolved_by = p_admin_id, resolution = NULLIF(trim(p_answer), '') WHERE id = x.id;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'report.close', 'report', x.id::text, jsonb_build_object('answer', p_answer, 'reviewRemoved', COALESCE(p_remove_review, false)));
    IF EXISTS (SELECT 1 FROM users WHERE id = x.raised_by AND deleted_at IS NULL) THEN
        PERFORM fn_notify(x.raised_by, 'report_closed', 'We looked at your report', COALESCE(NULLIF(trim(p_answer), ''), 'Thank you for telling us.'), '{}'::jsonb);
    END IF;
    PERFORM fn_messages_erase(NULL, x.booking_id);
    RETURN QUERY SELECT * FROM v_reports WHERE id = x.id;
END;
$function$;

-- Who blocked whom in the chat of a booking: the customer on one side, the vendor and the assigned service boy on the other
CREATE OR REPLACE FUNCTION fn_chat_blocks(p_booking_id uuid) RETURNS SETOF user_blocks LANGUAGE sql STABLE AS $function$
    SELECT x.*
      FROM bookings b
      CROSS JOIN LATERAL (SELECT user_id FROM vendors WHERE id = b.vendor_id UNION ALL SELECT user_id FROM service_boys WHERE id = b.service_boy_id) staff
      JOIN user_blocks x ON (x.blocker_id = b.user_id AND x.blocked_id = staff.user_id) OR (x.blocker_id = staff.user_id AND x.blocked_id = b.user_id)
     WHERE b.id = p_booking_id;
$function$;

CREATE OR REPLACE FUNCTION fn_chat_block_get(p_user_id uuid, p_booking_id uuid) RETURNS TABLE(is_blocked boolean, by_me boolean) LANGUAGE plpgsql STABLE AS $function$
BEGIN
    PERFORM fn_chat_access(p_user_id, p_booking_id);
    RETURN QUERY SELECT count(*) > 0, COALESCE(bool_or(x.blocker_id = p_user_id), false) FROM fn_chat_blocks(p_booking_id) x;
END;
$function$;

-- Blocking ends the chat for both sides, and there are no new bookings between the two. Open bookings go on.
CREATE OR REPLACE FUNCTION fn_chat_block_set(p_user_id uuid, p_booking_id uuid, p_blocked boolean) RETURNS TABLE(is_blocked boolean, by_me boolean) LANGUAGE plpgsql AS $function$
DECLARE b bookings; v_other uuid;
BEGIN
    b := fn_chat_access(p_user_id, p_booking_id);
    IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND role = 'admin') THEN
        RAISE EXCEPTION 'Admins suspend an account instead of blocking it' USING ERRCODE = 'VG403';
    END IF;
    v_other := CASE WHEN b.user_id = p_user_id THEN (SELECT user_id FROM vendors WHERE id = b.vendor_id) ELSE b.user_id END;
    IF p_blocked THEN
        INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (p_user_id, v_other) ON CONFLICT DO NOTHING;
        IF FOUND THEN
            PERFORM fn_notify_admins('booking_chat_blocked',
                    CASE (SELECT role FROM users WHERE id = p_user_id) WHEN 'user' THEN 'A customer blocked the vendor' WHEN 'vendor' THEN 'A vendor blocked the customer' ELSE 'A service boy blocked the customer' END,
                    b.code, jsonb_build_object('bookingId', b.id));
        END IF;
    ELSE
        DELETE FROM user_blocks WHERE blocker_id = p_user_id AND blocked_id = v_other;
    END IF;
    RETURN QUERY SELECT * FROM fn_chat_block_get(p_user_id, p_booking_id);
END;
$function$;

-- Vendors a customer cannot book: one of the two blocked the other
CREATE OR REPLACE FUNCTION fn_blocked_vendors(p_user_id uuid) RETURNS TABLE(vendor_id uuid) LANGUAGE sql STABLE AS $function$
    SELECT v.id FROM vendors v JOIN user_blocks x ON (x.blocker_id = p_user_id AND x.blocked_id = v.user_id) OR (x.blocker_id = v.user_id AND x.blocked_id = p_user_id);
$function$;

CREATE OR REPLACE FUNCTION fn_booking_check_people() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
    PERFORM 1 FROM users WHERE id = NEW.user_id AND deleted_at IS NULL FOR SHARE;      -- waits for "Delete account", if that is just running
    IF NOT FOUND THEN RAISE EXCEPTION 'This account was deleted' USING ERRCODE = 'VG403'; END IF;
    IF EXISTS (SELECT 1 FROM fn_blocked_vendors(NEW.user_id) x WHERE x.vendor_id = NEW.vendor_id) THEN
        RAISE EXCEPTION 'This vendor cannot take your booking. Please choose another one.' USING ERRCODE = 'VG409';
    END IF;
    RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_bookings_people ON bookings;
CREATE TRIGGER trg_bookings_people BEFORE INSERT ON bookings FOR EACH ROW EXECUTE FUNCTION fn_booking_check_people();

-- Same function as before, with the block added
CREATE OR REPLACE FUNCTION fn_chat_send(p_user_id uuid, p_booking_id uuid, p_body text)
 RETURNS SETOF v_chat_messages
 LANGUAGE plpgsql
AS $function$
DECLARE b bookings; v_conv uuid; v_id uuid;
BEGIN
    b := fn_chat_access(p_user_id, p_booking_id);
    IF EXISTS (SELECT 1 FROM fn_chat_blocks(b.id)) AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p_user_id AND u.role = 'admin') THEN
        RAISE EXCEPTION 'Messages are switched off in this chat' USING ERRCODE = 'VG403';
    END IF;
    IF COALESCE(trim(p_body), '') = '' THEN RAISE EXCEPTION 'Please type a message' USING ERRCODE = 'VG400'; END IF;
    INSERT INTO conversations (booking_id) VALUES (b.id) ON CONFLICT (booking_id) DO NOTHING;
    SELECT id INTO v_conv FROM conversations WHERE booking_id = b.id;
    INSERT INTO messages (conversation_id, sender_id, body) VALUES (v_conv, p_user_id, trim(p_body)) RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_chat_messages WHERE id = v_id;
END;
$function$;

-- ==== Words nobody should have to read =======================================
-- They become ***** in messages and reviews. The admin changes the list in Platform Settings.
INSERT INTO platform_settings (key, value) VALUES ('hidden_words',
    '["asshole", "bastard", "bitch", "bullshit", "cunt", "faggot", "fuck", "fucker", "fucking", "motherfucker", "nigga", "nigger", "retard", "shit", "slut", "whore"]'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION fn_hide_words(p_text text) RETURNS text LANGUAGE plpgsql STABLE AS $function$
DECLARE w text; v text := p_text;
BEGIN
    FOR w IN SELECT trim(x) FROM platform_settings s, jsonb_array_elements_text(s.value) x WHERE s.key = 'hidden_words' AND trim(x) <> '' LOOP
        v := regexp_replace(v, '\m' || regexp_replace(w, '([^[:alnum:][:space:]])', '\\\1', 'g') || '\M', repeat('*', length(w)), 'gi');
    END LOOP;
    RETURN v;
END;
$function$;

CREATE OR REPLACE FUNCTION fn_messages_hide_words() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
    NEW.body := fn_hide_words(NEW.body);
    RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_messages_hide_words ON messages;
CREATE TRIGGER trg_messages_hide_words BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION fn_messages_hide_words();

CREATE OR REPLACE FUNCTION fn_reviews_hide_words() RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
    NEW.comment := fn_hide_words(NEW.comment);
    RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_reviews_hide_words ON reviews;
CREATE TRIGGER trg_reviews_hide_words BEFORE INSERT ON reviews FOR EACH ROW EXECUTE FUNCTION fn_reviews_hide_words();

INSERT INTO schema_migrations (version) VALUES ('030_delete_account_and_reports') ON CONFLICT DO NOTHING;
