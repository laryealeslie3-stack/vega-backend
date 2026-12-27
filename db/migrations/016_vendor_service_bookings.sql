-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 016: Book a vendor's own service.
--   * services / service_requests: pricing_overrides = the vendor's prices for the options of ONE service,
--       {"<rule key>": {"value": 1.5, "enabled": false}}; copied to the live service when an admin approves the request
--   * bookings carry the chosen service (service_id); prices are computed by the API (src/modules/bookings/pricing.ts)
--   * approving a service adds its category to the vendor's categories, otherwise the service could never be booked
--   * services count their real bookings
--   * booking flow: the office size step also asks for restrooms; reorder / delete no longer hit the unique step order
-- New function arguments have defaults, so an API version from before 016 keeps working.
-- Run after 015. Idempotent.
-- =====================================================================

ALTER TABLE services         ADD COLUMN IF NOT EXISTS pricing_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS pricing_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS ix_bookings_service ON bookings (service_id) WHERE service_id IS NOT NULL;

-- vendors that already have live services
INSERT INTO vendor_categories (vendor_id, category_id)
SELECT DISTINCT vendor_id, category_id FROM services WHERE status IN ('approved', 'inactive')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE VIEW v_services_full AS
SELECT s.id,
       s.vendor_id,
       v.business_name AS vendor_name,
       v.logo_url      AS vendor_logo,
       v.rating_avg    AS vendor_rating,
       v.status        AS vendor_status,
       s.category_id,
       c.name          AS category_name,
       s.name,
       s.description,
       s.base_price    AS price,
       s.duration_min  AS duration,
       s.images,
       s.status,
       (s.status = 'approved') AS is_active,
       s.rejection_reason,
       (SELECT count(*) FROM bookings b WHERE b.service_id = s.id AND b.status <> 'cancelled')::int AS total_bookings,
       s.rating_avg    AS rating,
       s.rating_count  AS total_reviews,
       COALESCE((SELECT jsonb_agg(m.area_id) FROM service_area_map m WHERE m.service_id = s.id), '[]'::jsonb) AS area_ids,
       s.created_at,
       -- appended in 016
       s.pricing_overrides,
       c.slug          AS category_key,
       v.is_open       AS vendor_is_open
FROM services s
JOIN vendors v    ON v.id = s.vendor_id
JOIN categories c ON c.id = s.category_id;

CREATE OR REPLACE VIEW v_service_requests AS
SELECT r.id,
       r.vendor_id,
       v.business_name AS vendor_name,
       r.category_id,
       c.name          AS category_name,
       r.service_name,
       r.description,
       r.price,
       r.duration_min  AS duration,
       to_jsonb(r.area_ids) AS serviceable_area_ids,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'city', a.city, 'state', a.state) ORDER BY a.name)
                   FROM service_areas a WHERE a.id = ANY (r.area_ids)), '[]'::jsonb) AS serviceable_areas,
       r.status,
       r.created_at    AS submitted_at,
       r.reviewed_at,
       ru.name         AS reviewed_by,
       r.rejection_reason,
       r.notes,
       r.service_id,
       -- appended in 016
       r.pricing_overrides
FROM service_requests r
JOIN vendors v    ON v.id = r.vendor_id
JOIN categories c ON c.id = r.category_id
LEFT JOIN users ru ON ru.id = r.reviewed_by;

DROP FUNCTION IF EXISTS fn_service_request_create(uuid, uuid, text, text, numeric, int, uuid[]);
CREATE OR REPLACE FUNCTION fn_service_request_create(
    p_vendor_id uuid, p_category_id uuid, p_service_name text, p_description text,
    p_price numeric, p_duration int, p_area_ids uuid[],
    p_pricing_overrides jsonb DEFAULT '{}'::jsonb
) RETURNS SETOF v_service_requests LANGUAGE plpgsql AS $$
DECLARE v_status text; v_id uuid;
BEGIN
    SELECT status INTO v_status FROM vendors WHERE id = p_vendor_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vendor not found' USING ERRCODE = 'VG404';
    END IF;
    IF v_status <> 'approved' THEN
        RAISE EXCEPTION 'Your vendor account must be approved before requesting services' USING ERRCODE = 'VG403';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM categories WHERE id = p_category_id AND is_active) THEN
        RAISE EXCEPTION 'Please select a valid service category' USING ERRCODE = 'VG400';
    END IF;
    IF COALESCE(cardinality(p_area_ids), 0) = 0 THEN
        RAISE EXCEPTION 'Please select at least one service area' USING ERRCODE = 'VG400';
    END IF;
    -- areas must be among the vendor's own areas
    IF (SELECT count(*) FROM vendor_areas WHERE vendor_id = p_vendor_id AND area_id = ANY (p_area_ids) AND is_active)
         <> (SELECT count(DISTINCT x) FROM unnest(p_area_ids) AS x) THEN
        RAISE EXCEPTION 'You can only choose areas you are approved to serve' USING ERRCODE = 'VG400';
    END IF;
    INSERT INTO service_requests (vendor_id, category_id, service_name, description, price, duration_min, area_ids, pricing_overrides)
    VALUES (p_vendor_id, p_category_id, p_service_name, p_description, p_price, p_duration,
            ARRAY(SELECT DISTINCT unnest(p_area_ids)), COALESCE(p_pricing_overrides, '{}'::jsonb))
    RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_service_requests WHERE id = v_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_service_request_review(p_id uuid, p_admin_id uuid, p_approve boolean, p_reason text)
RETURNS SETOF v_service_requests LANGUAGE plpgsql AS $$
DECLARE r service_requests; v_service uuid;
BEGIN
    SELECT * INTO r FROM service_requests WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service request not found' USING ERRCODE = 'VG404';
    END IF;
    IF r.status <> 'pending' THEN
        RAISE EXCEPTION 'Request is already %', r.status USING ERRCODE = 'VG409';
    END IF;

    IF p_approve THEN
        INSERT INTO services (vendor_id, category_id, name, description, base_price, duration_min, status, approved_at, pricing_overrides)
        VALUES (r.vendor_id, r.category_id, r.service_name, r.description, r.price, r.duration_min, 'approved', now(), r.pricing_overrides)
        RETURNING id INTO v_service;
        -- a vendor with a live service in a category offers that category (bookings check vendor_categories)
        INSERT INTO vendor_categories (vendor_id, category_id) VALUES (r.vendor_id, r.category_id) ON CONFLICT DO NOTHING;
        INSERT INTO service_area_map (service_id, area_id) SELECT v_service, a FROM unnest(r.area_ids) AS a;
        UPDATE service_requests
           SET status = 'approved', service_id = v_service, reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = NULL
         WHERE id = r.id;
    ELSE
        IF COALESCE(trim(p_reason), '') = '' THEN
            RAISE EXCEPTION 'Please provide a reason for rejection' USING ERRCODE = 'VG400';
        END IF;
        UPDATE service_requests
           SET status = 'rejected', reviewed_by = p_admin_id, reviewed_at = now(), rejection_reason = p_reason
         WHERE id = r.id;
    END IF;

    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, CASE WHEN p_approve THEN 'service_request.approve' ELSE 'service_request.reject' END,
            'service_request', r.id::text, jsonb_build_object('reason', p_reason));

    RETURN QUERY SELECT * FROM v_service_requests WHERE id = r.id;
END;
$$;

-- Vendor sets the price and the option prices of one live service (p_overrides replaces the stored ones; NULL keeps them)
CREATE OR REPLACE FUNCTION fn_vendor_service_pricing_set(p_vendor_id uuid, p_service_id uuid, p_price numeric, p_overrides jsonb)
RETURNS SETOF v_services_full LANGUAGE plpgsql AS $$
DECLARE s services;
BEGIN
    SELECT * INTO s FROM services WHERE id = p_service_id AND vendor_id = p_vendor_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Service not found' USING ERRCODE = 'VG404'; END IF;
    IF s.status NOT IN ('approved', 'inactive') THEN
        RAISE EXCEPTION 'A % service cannot be edited', s.status USING ERRCODE = 'VG409';
    END IF;
    UPDATE services SET base_price = COALESCE(p_price, base_price), pricing_overrides = COALESCE(p_overrides, pricing_overrides), updated_at = now()
     WHERE id = s.id;
    RETURN QUERY SELECT * FROM v_services_full WHERE id = s.id;
END;
$$;

-- fn_booking_create: same body as 007 plus the optional service
DROP FUNCTION IF EXISTS fn_booking_create(uuid, uuid, uuid, text, text, timestamptz, jsonb, numeric, numeric, text, jsonb, numeric, numeric, numeric, numeric, int, jsonb, text);
CREATE OR REPLACE FUNCTION fn_booking_create(
    p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text,
    p_scheduled_at timestamptz, p_address jsonb, p_latitude numeric, p_longitude numeric, p_instructions text,
    p_selections jsonb, p_subtotal numeric, p_platform_fee numeric, p_tax numeric, p_total numeric,
    p_pricing_version int, p_items jsonb, p_idempotency_key text,
    p_service_id uuid DEFAULT NULL
) RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE tz text; slots jsonb; local_ts timestamp; cap int; taken int; v_id uuid; v_status text; v_open boolean; v_existing uuid;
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
       AND status IN ('pending', 'confirmed', 'assigned', 'on_way', 'arrived', 'in_progress');
    IF cap = 0 OR taken >= cap THEN
        RAISE EXCEPTION 'That time slot is no longer available' USING ERRCODE = 'VG409';
    END IF;

    INSERT INTO bookings (code, user_id, vendor_id, category_id, service_name, service_details, address, latitude, longitude,
                          scheduled_at, instructions, selections, subtotal, platform_fee, tax, discount, total,
                          pricing_version, status, idempotency_key, service_id)
    VALUES ('VOP' || lpad(nextval('booking_code_seq')::text, 8, '0'), p_user_id, p_vendor_id, p_category_id, p_service_name,
            p_service_details, p_address, p_latitude, p_longitude, p_scheduled_at, p_instructions, COALESCE(p_selections, '{}'::jsonb),
            p_subtotal, p_platform_fee, p_tax, 0, p_total, p_pricing_version, 'pending', p_idempotency_key, p_service_id)
    RETURNING id INTO v_id;

    INSERT INTO booking_items (booking_id, kind, label, amount)
    SELECT v_id, i ->> 'kind', i ->> 'label', (i ->> 'amount')::numeric FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) AS i;
    PERFORM fn_booking_event(v_id, NULL, 'pending', p_user_id, 'Booking placed');

    RETURN QUERY SELECT * FROM v_bookings WHERE id = v_id;
END;
$$;

-- ---------------------------------------------------------------------
-- Booking flow steps
-- ---------------------------------------------------------------------
UPDATE booking_flow_steps SET fields = ARRAY['size', 'restrooms'], step_type = 'multi-field', updated_at = now()
 WHERE step_key = 'office-size' AND fields = ARRAY['size'];

-- Two passes: UNIQUE (category_id, step_order) is checked row by row, so rows first move out of the way
CREATE OR REPLACE FUNCTION fn_admin_flow_step_reorder(p_admin_id uuid, p_slug text, p_step_ids uuid[])
RETURNS SETOF v_booking_flow_steps LANGUAGE plpgsql AS $$
DECLARE v_cat_id uuid;
BEGIN
    SELECT id INTO v_cat_id FROM categories WHERE slug = p_slug;
    IF NOT FOUND THEN RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404'; END IF;
    IF cardinality(p_step_ids) <> (SELECT count(*) FROM booking_flow_steps WHERE category_id = v_cat_id)
       OR EXISTS (SELECT 1 FROM booking_flow_steps WHERE category_id = v_cat_id AND NOT (id = ANY (p_step_ids))) THEN
        RAISE EXCEPTION 'Send every step of this category exactly once' USING ERRCODE = 'VG400';
    END IF;

    UPDATE booking_flow_steps SET step_order = -step_order WHERE category_id = v_cat_id;
    UPDATE booking_flow_steps s SET step_order = o.pos, updated_at = now()
      FROM unnest(p_step_ids) WITH ORDINALITY AS o (id, pos) WHERE s.id = o.id;

    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'flow_step.reorder', 'category', v_cat_id::text, jsonb_build_object('newOrder', p_step_ids));
    RETURN QUERY SELECT * FROM v_booking_flow_steps WHERE category_id = v_cat_id ORDER BY step_order;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_flow_step_delete(p_admin_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_cat_id uuid; v_order int;
BEGIN
    SELECT category_id, step_order INTO v_cat_id, v_order FROM booking_flow_steps WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Step not found' USING ERRCODE = 'VG404'; END IF;
    DELETE FROM booking_flow_steps WHERE id = p_id;
    UPDATE booking_flow_steps SET step_order = -step_order WHERE category_id = v_cat_id AND step_order > v_order;
    UPDATE booking_flow_steps SET step_order = -step_order - 1, updated_at = now() WHERE category_id = v_cat_id AND step_order < 0;
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'flow_step.delete', 'booking_flow_step', p_id::text, '{}'::jsonb);   -- details is NOT NULL: the 015 version always failed here
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('016_vendor_service_bookings') ON CONFLICT DO NOTHING;
