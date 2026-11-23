-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 012: Extra fields and filters the screens read (all additive; views only get appended columns).
--   * categories: `booking_key` (home | car | office = a bookable flow, else null)
--   * bookings: confirmed_at / assigned_at / cancelled_at (from the status history)
--   * service boys: active_jobs_count / completed_jobs_count (the vendor Team card)
--   * vendors: operating_hours (free text such as "8 AM - 8 PM")
--   * public vendor list: description, service_names, is_open; filters by category and search text
--   * booking lists: the status filter takes a group (`active`) or a comma list
-- Run after 011. Idempotent.
-- =====================================================================

-- categories ----------------------------------------------------------
CREATE OR REPLACE VIEW v_categories AS
SELECT c.id, c.name, c.description, c.icon, c.color, c.sort_order, c.is_active,
       (SELECT count(*) FROM services s WHERE s.category_id = c.id AND s.status = 'approved')::int AS services_count,
       c.created_at,
       c.slug AS booking_key
FROM categories c;

-- bookings ------------------------------------------------------------
CREATE OR REPLACE VIEW v_bookings AS
SELECT b.id,
       b.code,
       b.user_id,
       cu.name           AS customer_name,
       cu.phone          AS customer_phone,
       cu.email          AS customer_email,
       b.vendor_id,
       v.business_name   AS vendor_name,
       b.category_id,
       c.name            AS category_name,
       c.slug            AS category_slug,
       b.service_id,
       b.service_name,
       b.service_details,
       b.service_boy_id,
       su.name           AS service_boy_name,
       su.phone          AS service_boy_phone,
       sb.latitude       AS service_boy_latitude,
       sb.longitude      AS service_boy_longitude,
       b.status,
       CASE WHEN b.status = 'assigned' AND b.service_boy_accepted_at IS NOT NULL THEN 'accepted' ELSE b.status END AS job_status,
       b.service_boy_accepted_at,
       b.scheduled_at,
       b.address,
       b.address ->> 'line' AS address_line,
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
       -- appended in 012
       (SELECT max(e.created_at) FROM booking_events e WHERE e.booking_id = b.id AND e.to_status = 'confirmed') AS confirmed_at,
       (SELECT max(e.created_at) FROM booking_events e WHERE e.booking_id = b.id AND e.to_status = 'assigned')  AS assigned_at,
       (SELECT max(e.created_at) FROM booking_events e WHERE e.booking_id = b.id AND e.to_status = 'cancelled') AS cancelled_at
FROM bookings b
JOIN users cu          ON cu.id = b.user_id
JOIN vendors v         ON v.id = b.vendor_id
LEFT JOIN categories c ON c.id = b.category_id
LEFT JOIN service_boys sb ON sb.id = b.service_boy_id
LEFT JOIN users su     ON su.id = sb.user_id;

-- service boys --------------------------------------------------------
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
       -- appended in 012
       (SELECT count(*) FROM bookings k WHERE k.service_boy_id = sb.id
           AND k.status IN ('assigned', 'on_way', 'arrived', 'in_progress'))::int AS active_jobs_count,
       sb.completed_jobs AS completed_jobs_count
FROM service_boys sb
JOIN users u   ON u.id = sb.user_id
JOIN vendors v ON v.id = sb.vendor_id;

-- vendors: operating hours -------------------------------------------
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS operating_hours text;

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
       (SELECT count(*) FROM service_boys b WHERE b.vendor_id = v.id)::int   AS total_service_boys,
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
       -- appended in 012
       v.operating_hours
FROM vendors v
JOIN users u ON u.id = v.user_id;

CREATE OR REPLACE FUNCTION fn_vendor_set_operating_hours(p_vendor_id uuid, p_hours text)
RETURNS void LANGUAGE sql AS $$
    UPDATE vendors SET operating_hours = NULLIF(trim(p_hours), ''), updated_at = now() WHERE id = p_vendor_id;
$$;

-- public vendor list --------------------------------------------------
CREATE OR REPLACE VIEW v_vendors_public AS
SELECT v.id,
       v.business_name,
       v.logo_url                  AS logo,
       v.rating_avg                AS rating,
       v.rating_count              AS total_reviews,
       (SELECT count(*) FROM bookings k WHERE k.vendor_id = v.id AND k.status = 'completed')::int AS total_bookings,
       (SELECT count(*) FROM services s WHERE s.vendor_id = v.id AND s.status = 'approved')::int   AS services_count,
       true                        AS is_verified,
       v.created_at                AS joined_at,
       -- appended in 012
       v.description,
       COALESCE((SELECT array_agg(s.name ORDER BY s.name) FROM services s WHERE s.vendor_id = v.id AND s.status = 'approved'), '{}'::text[]) AS service_names,
       v.is_open
FROM vendors v
WHERE v.status = 'approved';

DROP FUNCTION IF EXISTS fn_catalog_vendors(uuid, int, int);
CREATE OR REPLACE FUNCTION fn_catalog_vendors(p_area_id uuid, p_category_id uuid, p_search text, p_limit int, p_offset int)
RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    SELECT * FROM v_vendors_public v
     WHERE (p_area_id IS NULL OR EXISTS (
              SELECT 1 FROM vendor_areas va JOIN service_areas a ON a.id = va.area_id AND a.is_active
               WHERE va.vendor_id = v.id AND va.is_active AND va.area_id = p_area_id))
       AND (p_category_id IS NULL OR EXISTS (SELECT 1 FROM vendor_categories vc WHERE vc.vendor_id = v.id AND vc.category_id = p_category_id))
       AND (p_search IS NULL OR v.business_name ILIKE '%' || p_search || '%' OR v.description ILIKE '%' || p_search || '%')
     ORDER BY v.rating DESC, v.total_bookings DESC
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

-- booking list filters: a status, a comma list (`confirmed,assigned`) or the group `active` ---------
CREATE OR REPLACE FUNCTION fn_status_list(p_status text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p_status IS NULL THEN NULL
                ELSE (SELECT array_agg(DISTINCT x) FROM (
                        SELECT unnest(CASE WHEN t = 'active' THEN ARRAY['confirmed', 'assigned', 'on_way', 'arrived', 'in_progress'] ELSE ARRAY[t] END) AS x
                          FROM unnest(string_to_array(p_status, ',')) AS t) s)
           END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_bookings(p_vendor_id uuid, p_status text, p_limit int, p_offset int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE b.vendor_id = p_vendor_id AND (p_status IS NULL OR b.status = ANY (fn_status_list(p_status)))
     ORDER BY b.scheduled_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

CREATE OR REPLACE FUNCTION fn_admin_bookings(p_status text, p_search text, p_vendor_id uuid, p_limit int, p_offset int)
RETURNS SETOF v_bookings LANGUAGE sql STABLE AS $$
    SELECT * FROM v_bookings b
     WHERE (p_status IS NULL OR b.status = ANY (fn_status_list(p_status)))
       AND (p_vendor_id IS NULL OR b.vendor_id = p_vendor_id)
       AND (p_search IS NULL OR b.service_name ILIKE '%' || p_search || '%' OR b.customer_name ILIKE '%' || p_search || '%'
                             OR b.code ILIKE '%' || p_search || '%')
     ORDER BY b.created_at DESC
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$$;

-- service-boy stats: completed today, jobs this week / month ---------------------------------------
CREATE OR REPLACE FUNCTION fn_service_boy_extra_stats(p_user_id uuid, p_tz text)
RETURNS TABLE (today_completed int, week_jobs int, month_jobs int) LANGUAGE sql STABLE AS $$
    SELECT count(*) FILTER (WHERE b.status = 'completed' AND (b.completed_at AT TIME ZONE p_tz)::date = (now() AT TIME ZONE p_tz)::date)::int,
           count(*) FILTER (WHERE b.status = 'completed' AND b.completed_at >= now() - interval '7 days')::int,
           count(*) FILTER (WHERE b.status = 'completed' AND b.completed_at >= date_trunc('month', now() AT TIME ZONE p_tz) AT TIME ZONE p_tz)::int
      FROM bookings b
      JOIN service_boys sb ON sb.id = b.service_boy_id
     WHERE sb.user_id = p_user_id;
$$;

-- quote requests: office (default) or home ("Over 10,000 sq. ft.") ----------------------------------
DROP FUNCTION IF EXISTS fn_quote_request_create(uuid, text, int, int, text, text);
CREATE OR REPLACE FUNCTION fn_quote_request_create(
    p_user_id uuid, p_square_footage text, p_floors int, p_restrooms int, p_special text, p_contact_method text,
    p_category text DEFAULT 'office'
) RETURNS SETOF v_quote_requests LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
    INSERT INTO quote_requests (user_id, category_id, approx_square_footage, floors, restrooms, special_requirements, contact_method)
    VALUES (p_user_id, (SELECT id FROM categories WHERE slug = COALESCE(p_category, 'office')), NULLIF(trim(p_square_footage), ''), p_floors, p_restrooms,
            NULLIF(trim(p_special), ''), COALESCE(p_contact_method, 'phone'))
    RETURNING id INTO v_id;
    RETURN QUERY SELECT * FROM v_quote_requests WHERE id = v_id;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('012_app_fields') ON CONFLICT DO NOTHING;
