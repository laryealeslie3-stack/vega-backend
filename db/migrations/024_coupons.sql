-- 024: coupons. The admin makes them, a customer uses one per booking.
--   * Vega pays for the discount: vendor earnings are still counted from the full service price.
--   * The discount lowers the service price before tax.
--   * A use is a booking with the coupon that is not cancelled, so a cancelled booking gives the coupon back by itself.
--   * bookings.discount / coupon_code keep what was given, whatever happens to the coupon later.

ALTER TABLE promotions ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS max_discount numeric(12,2) CHECK (max_discount > 0);
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS min_order numeric(12,2) NOT NULL DEFAULT 0 CHECK (min_order >= 0);
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS per_user_limit integer NOT NULL DEFAULT 1 CHECK (per_user_limit > 0);
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
-- the code of a deleted coupon can be used again
ALTER TABLE promotions DROP CONSTRAINT IF EXISTS promotions_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_promotions_code ON promotions (upper(code)) WHERE deleted_at IS NULL;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS promotion_id uuid REFERENCES promotions (id);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS coupon_code text;
CREATE INDEX IF NOT EXISTS ix_bookings_promotion ON bookings (promotion_id, user_id) WHERE promotion_id IS NOT NULL;

CREATE OR REPLACE VIEW v_bookings AS
 SELECT b.id,
    b.code,
    b.user_id,
    cu.name AS customer_name,
    cu.phone AS customer_phone,
    cu.email AS customer_email,
    b.vendor_id,
    v.business_name AS vendor_name,
    b.category_id,
    c.name AS category_name,
    c.slug AS category_slug,
    b.service_id,
    b.service_name,
    b.service_details,
    b.service_boy_id,
    su.name AS service_boy_name,
    su.phone AS service_boy_phone,
    sb.latitude AS service_boy_latitude,
    sb.longitude AS service_boy_longitude,
    b.status,
        CASE
            WHEN ((b.status = 'assigned'::text) AND (b.service_boy_accepted_at IS NOT NULL)) THEN 'accepted'::text
            ELSE b.status
        END AS job_status,
    b.service_boy_accepted_at,
    b.scheduled_at,
    b.address,
    (b.address ->> 'line'::text) AS address_line,
    b.latitude,
    b.longitude,
    b.instructions,
    b.selections,
    b.subtotal,
    b.platform_fee,
    b.tax,
    b.discount,
    b.total,
    b.payment_status,
    b.cancel_reason,
    b.cancelled_by_role,
    b.started_at,
    b.completed_at,
    b.customer_signature,
    b.created_at,
    ( SELECT max(e.created_at) AS max
           FROM booking_events e
          WHERE ((e.booking_id = b.id) AND (e.to_status = 'confirmed'::text))) AS confirmed_at,
    ( SELECT max(e.created_at) AS max
           FROM booking_events e
          WHERE ((e.booking_id = b.id) AND (e.to_status = 'assigned'::text))) AS assigned_at,
    ( SELECT max(e.created_at) AS max
           FROM booking_events e
          WHERE ((e.booking_id = b.id) AND (e.to_status = 'cancelled'::text))) AS cancelled_at,
    ( SELECT r.rating
           FROM reviews r
          WHERE (r.booking_id = b.id)) AS rating,
    ( SELECT r.comment
           FROM reviews r
          WHERE (r.booking_id = b.id)) AS review,
    b.payment_method,
    b.is_placed,
    ( SELECT p.method FROM payments p WHERE p.booking_id = b.id AND p.status = 'succeeded' ORDER BY p.created_at LIMIT 1) AS paid_with,
    b.coupon_code
   FROM (((((bookings b
     JOIN users cu ON ((cu.id = b.user_id)))
     JOIN vendors v ON ((v.id = b.vendor_id)))
     LEFT JOIN categories c ON ((c.id = b.category_id)))
     LEFT JOIN service_boys sb ON ((sb.id = b.service_boy_id)))
     LEFT JOIN users su ON ((su.id = sb.user_id)));

CREATE OR REPLACE FUNCTION fn_coupon_uses(p_id uuid, p_user_id uuid DEFAULT NULL, p_except_key text DEFAULT NULL)
RETURNS integer LANGUAGE sql AS $$
    SELECT count(*)::int FROM bookings b
     WHERE b.promotion_id = p_id AND b.status <> 'cancelled' AND (p_user_id IS NULL OR b.user_id = p_user_id)
       AND (p_except_key IS NULL OR b.idempotency_key IS DISTINCT FROM p_except_key OR b.user_id <> p_user_id);
$$;

-- What a coupon takes off a service price, or an error that tells the customer why it cannot be used.
--   p_except_key: the same booking sent again must not count as a second use
CREATE OR REPLACE FUNCTION fn_coupon_check(p_code text, p_user_id uuid, p_category_id uuid, p_price numeric, p_fee numeric, p_except_key text DEFAULT NULL)
RETURNS TABLE (promotion_id uuid, code text, title text, discount numeric) LANGUAGE plpgsql AS $$
DECLARE p promotions; v numeric;
BEGIN
    SELECT x.* INTO p FROM promotions x WHERE upper(x.code) = upper(trim(p_code)) AND x.deleted_at IS NULL;
    IF NOT FOUND OR NOT p.is_active OR p.valid_from > now() THEN
        RAISE EXCEPTION 'This coupon code is not valid' USING ERRCODE = 'VG404';
    END IF;
    IF p.valid_to <= now() THEN RAISE EXCEPTION 'This coupon has expired' USING ERRCODE = 'VG409'; END IF;
    IF fn_coupon_uses(p.id, p_user_id, p_except_key) >= p.per_user_limit THEN
        RAISE EXCEPTION 'You have already used this coupon' USING ERRCODE = 'VG409';
    END IF;
    IF p.usage_limit IS NOT NULL AND fn_coupon_uses(p.id) - (fn_coupon_uses(p.id, p_user_id) - fn_coupon_uses(p.id, p_user_id, p_except_key)) >= p.usage_limit THEN
        RAISE EXCEPTION 'This coupon has been used up' USING ERRCODE = 'VG409';
    END IF;
    IF p.category_id IS NOT NULL AND p.category_id <> p_category_id THEN
        RAISE EXCEPTION 'This coupon is only for %', (SELECT c.name FROM categories c WHERE c.id = p.category_id) USING ERRCODE = 'VG409';
    END IF;
    IF p_price < p.min_order THEN
        RAISE EXCEPTION 'This coupon needs a service price of at least $%', to_char(p.min_order, 'FM999999990.00') USING ERRCODE = 'VG409';
    END IF;
    v := CASE p.discount_type WHEN 'percent' THEN round(p_price * p.value / 100, 2) ELSE p.value END;
    -- never more than the service costs, and at least $1 stays to pay (a card cannot be charged less than $0.50)
    v := greatest(least(v, COALESCE(p.max_discount, v), p_price, p_price + p_fee - 1), 0);
    RETURN QUERY SELECT p.id, p.code, p.title, v;
END;
$$;

-- The coupons customers see: of everyone, or without the ones this customer has used
CREATE OR REPLACE FUNCTION fn_coupons_open(p_user_id uuid)
RETURNS TABLE (id uuid, code text, title text, description text, discount_type text, value numeric, max_discount numeric, min_order numeric,
               category_name text, category_key text, valid_to timestamptz) LANGUAGE sql AS $$
    SELECT p.id, p.code, p.title, p.description, p.discount_type, p.value, p.max_discount, p.min_order, c.name, c.slug, p.valid_to
      FROM promotions p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.deleted_at IS NULL AND p.is_active AND p.is_public AND p.valid_from <= now() AND p.valid_to > now()
       AND (p.usage_limit IS NULL OR fn_coupon_uses(p.id) < p.usage_limit)
       AND (p_user_id IS NULL OR fn_coupon_uses(p.id, p_user_id) < p.per_user_limit)
     ORDER BY p.valid_to, p.created_at;
$$;

CREATE OR REPLACE FUNCTION fn_admin_coupons()
RETURNS TABLE (id uuid, code text, title text, description text, discount_type text, value numeric, max_discount numeric, min_order numeric,
               category_id uuid, category_name text, starts_on text, expires_on text, usage_limit integer, per_user_limit integer,
               is_active boolean, is_public boolean, used integer, discount_given numeric, state text) LANGUAGE sql AS $$
    SELECT p.id, p.code, p.title, p.description, p.discount_type, p.value, p.max_discount, p.min_order, p.category_id, c.name,
           to_char(p.valid_from AT TIME ZONE z.tz, 'YYYY-MM-DD'), to_char((p.valid_to AT TIME ZONE z.tz) - interval '1 second', 'YYYY-MM-DD'),
           p.usage_limit, p.per_user_limit, p.is_active, p.is_public, u.n,  u.given,
           CASE WHEN NOT p.is_active THEN 'off' WHEN p.valid_to <= now() THEN 'expired' WHEN p.usage_limit <= u.n THEN 'used_up'
                WHEN p.valid_from > now() THEN 'scheduled' ELSE 'active' END
      FROM promotions p
      CROSS JOIN (SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') AS tz) z
      LEFT JOIN categories c ON c.id = p.category_id
      CROSS JOIN LATERAL (SELECT count(*)::int AS n, COALESCE(sum(b.discount), 0) AS given FROM bookings b WHERE b.promotion_id = p.id AND b.status <> 'cancelled') u
     WHERE p.deleted_at IS NULL
     ORDER BY p.created_at DESC;
$$;

-- Add (p_id null) or change a coupon. Days are whole days in the platform time zone; the last day is included.
CREATE OR REPLACE FUNCTION fn_admin_coupon_save(p_admin_id uuid, p_id uuid, p jsonb)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE tz text; v_id uuid; v_from date; v_to date; v_old promotions;
BEGIN
    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    v_from := COALESCE((p ->> 'startsOn')::date, (now() AT TIME ZONE tz)::date);
    v_to := (p ->> 'expiresOn')::date;
    IF v_to < v_from THEN RAISE EXCEPTION 'The last day must not be before the first day' USING ERRCODE = 'VG400'; END IF;
    IF p_id IS NOT NULL THEN
        SELECT * INTO v_old FROM promotions WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Coupon not found' USING ERRCODE = 'VG404'; END IF;
    ELSIF v_to < (now() AT TIME ZONE tz)::date THEN
        RAISE EXCEPTION 'The last day has already passed' USING ERRCODE = 'VG400';
    END IF;
    IF p ->> 'categoryId' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories WHERE id = (p ->> 'categoryId')::uuid) THEN
        RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404';
    END IF;
    IF EXISTS (SELECT 1 FROM promotions x WHERE upper(x.code) = upper(p ->> 'code') AND x.deleted_at IS NULL AND x.id IS DISTINCT FROM p_id) THEN
        RAISE EXCEPTION 'You already have a coupon with this code' USING ERRCODE = 'VG409';
    END IF;
    IF p_id IS NULL THEN
        INSERT INTO promotions (title) VALUES (p ->> 'title') RETURNING id INTO v_id;
    ELSE
        v_id := p_id;
    END IF;
    UPDATE promotions SET code = upper(p ->> 'code'), title = p ->> 'title', description = p ->> 'description', discount_type = p ->> 'discountType',
           value = (p ->> 'value')::numeric, max_discount = (p ->> 'maxDiscount')::numeric, min_order = COALESCE((p ->> 'minOrder')::numeric, 0),
           category_id = (p ->> 'categoryId')::uuid, valid_from = v_from::timestamp AT TIME ZONE tz, valid_to = (v_to + 1)::timestamp AT TIME ZONE tz,
           usage_limit = (p ->> 'usageLimit')::int, per_user_limit = COALESCE((p ->> 'perUserLimit')::int, 1),
           is_active = COALESCE((p ->> 'isActive')::boolean, true), is_public = COALESCE((p ->> 'isPublic')::boolean, true)
     WHERE id = v_id;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, CASE WHEN p_id IS NULL THEN 'coupon.add' ELSE 'coupon.change' END, 'coupon', v_id::text, p);
    RETURN v_id;
END;
$$;

-- Bookings that used it keep their discount
CREATE OR REPLACE FUNCTION fn_admin_coupon_delete(p_admin_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    UPDATE promotions SET deleted_at = now(), is_active = false WHERE id = p_id AND deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Coupon not found' USING ERRCODE = 'VG404'; END IF;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id) VALUES (p_admin_id, 'coupon.delete', 'coupon', p_id::text);
END;
$$;

-- As in 023, with the coupon
DROP FUNCTION IF EXISTS fn_booking_create(uuid, uuid, uuid, text, text, timestamptz, jsonb, numeric, numeric, text, jsonb, numeric, numeric, numeric, numeric, integer, jsonb, text, uuid, text);
CREATE OR REPLACE FUNCTION fn_booking_create(p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text, p_scheduled_at timestamp with time zone, p_address jsonb, p_latitude numeric, p_longitude numeric, p_instructions text, p_selections jsonb, p_subtotal numeric, p_platform_fee numeric, p_tax numeric, p_total numeric, p_pricing_version integer, p_items jsonb, p_idempotency_key text, p_service_id uuid DEFAULT NULL::uuid, p_payment_method text DEFAULT 'after_service'::text, p_promotion_id uuid DEFAULT NULL::uuid, p_discount numeric DEFAULT 0)
 RETURNS SETOF v_bookings
 LANGUAGE plpgsql
AS $function$
DECLARE tz text; slots jsonb; local_ts timestamp; cap int; taken int; v_id uuid; v_status text; v_open boolean; v_existing uuid; c record;
BEGIN
    IF p_idempotency_key IS NOT NULL THEN
        SELECT id INTO v_existing FROM bookings WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
        IF FOUND THEN
            RETURN QUERY SELECT * FROM v_bookings WHERE id = v_existing;
            RETURN;
        END IF;
    END IF;

    SELECT status, is_open INTO v_status, v_open FROM vendors WHERE id = p_vendor_id FOR UPDATE;   -- serialises bookings per vendor
    IF NOT FOUND OR v_status <> 'approved' THEN
        RAISE EXCEPTION 'This vendor is not available' USING ERRCODE = 'VG400';
    END IF;
    IF NOT v_open THEN
        RAISE EXCEPTION 'This vendor is not accepting bookings right now' USING ERRCODE = 'VG409';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM vendor_categories WHERE vendor_id = p_vendor_id AND category_id = p_category_id) THEN
        RAISE EXCEPTION 'This vendor does not offer the selected service' USING ERRCODE = 'VG400';
    END IF;

    IF p_service_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id AND category_id = p_category_id AND status = 'approved') THEN
        RAISE EXCEPTION 'This service is no longer available' USING ERRCODE = 'VG409';
    END IF;

    SELECT COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC') INTO tz;
    SELECT COALESCE((SELECT value FROM platform_settings WHERE key = 'booking_slots'), '[]'::jsonb) INTO slots;
    IF p_scheduled_at <= now() THEN
        RAISE EXCEPTION 'Please choose a future time slot' USING ERRCODE = 'VG400';
    END IF;
    local_ts := p_scheduled_at AT TIME ZONE tz;
    IF NOT (to_char(local_ts, 'HH24:MI') = ANY (ARRAY(SELECT jsonb_array_elements_text(slots))))
       OR date_trunc('minute', local_ts) <> local_ts THEN
        RAISE EXCEPTION 'Please choose one of the available time slots' USING ERRCODE = 'VG400';
    END IF;

    SELECT count(*) INTO cap FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = p_vendor_id AND u.status = 'active';
    SELECT count(*) INTO taken FROM bookings
     WHERE vendor_id = p_vendor_id AND scheduled_at = p_scheduled_at
       AND status IN ('payment_pending', 'pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress');
    IF cap = 0 OR taken >= cap THEN
        RAISE EXCEPTION 'That time slot is no longer available' USING ERRCODE = 'VG409';
    END IF;

    IF p_promotion_id IS NOT NULL THEN
        -- one booking at a time per coupon, so its limits hold when several people book at once
        PERFORM 1 FROM promotions WHERE id = p_promotion_id FOR UPDATE;
        SELECT * INTO c FROM fn_coupon_check((SELECT p.code FROM promotions p WHERE p.id = p_promotion_id), p_user_id, p_category_id, p_subtotal, p_platform_fee);
        IF c.promotion_id IS DISTINCT FROM p_promotion_id OR c.discount <> p_discount THEN
            RAISE EXCEPTION 'This coupon has just changed. Please apply it again.' USING ERRCODE = 'VG409';
        END IF;
    ELSIF p_discount <> 0 THEN
        RAISE EXCEPTION 'A discount needs a coupon' USING ERRCODE = 'VG400';
    END IF;

    INSERT INTO bookings (code, user_id, vendor_id, category_id, service_name, service_details, address, latitude, longitude,
                          scheduled_at, instructions, selections, subtotal, platform_fee, tax, discount, total,
                          pricing_version, status, idempotency_key, service_id, payment_method, promotion_id, coupon_code)
    VALUES ('VOP' || lpad(nextval('booking_code_seq')::text, 8, '0'), p_user_id, p_vendor_id, p_category_id, p_service_name,
            p_service_details, p_address, p_latitude, p_longitude, p_scheduled_at, p_instructions, COALESCE(p_selections, '{}'::jsonb),
            p_subtotal, p_platform_fee, p_tax, p_discount, p_total, p_pricing_version, CASE WHEN p_payment_method = 'card' THEN 'payment_pending' ELSE 'pending' END, p_idempotency_key, p_service_id, p_payment_method, p_promotion_id, (SELECT p.code FROM promotions p WHERE p.id = p_promotion_id))
    RETURNING id INTO v_id;

    INSERT INTO booking_items (booking_id, kind, label, amount)
    SELECT v_id, i ->> 'kind', i ->> 'label', (i ->> 'amount')::numeric FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) AS i;
    IF p_payment_method = 'card' THEN
        PERFORM fn_booking_event(v_id, NULL, 'payment_pending', p_user_id, 'Waiting for the card payment');
    ELSE
        PERFORM fn_booking_event(v_id, NULL, 'pending', p_user_id, 'Booking placed');
    END IF;

    RETURN QUERY SELECT * FROM v_bookings WHERE id = v_id;
END;
$function$;

INSERT INTO schema_migrations (version) VALUES ('024_coupons') ON CONFLICT DO NOTHING;
