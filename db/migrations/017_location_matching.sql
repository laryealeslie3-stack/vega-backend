-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 017: Location matching.
--   * The apps enter and show every service radius in MILES. The numbers were compared as kilometres, so a
--     10 mile area covered only 6.2 miles. The column keeps its name (radius_km) but holds miles.
--   * A customer is served by EVERY vendor area that covers the point, not only by the nearest one.
--   * Free time slots over several vendors, and the next free ones when a day is full.
-- Run after 016. Idempotent.
-- =====================================================================
COMMENT ON COLUMN service_areas.radius_km IS 'Service radius in MILES (the name is historical)';
COMMENT ON COLUMN vendor_areas.radius_km  IS 'The vendor''s own radius for the area in MILES (the name is historical); NULL = radius of the area';

CREATE OR REPLACE FUNCTION fn_distance_miles(lat1 numeric, lon1 numeric, lat2 numeric, lon2 numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
    SELECT fn_distance_km(lat1, lon1, lat2, lon2) / 1.609344;
$$;

-- The nearest active service area that covers the point (name of the customer's area)
CREATE OR REPLACE FUNCTION fn_area_for_point(p_latitude numeric, p_longitude numeric)
RETURNS TABLE (area_id uuid, area_name text, city text, state text, distance_km numeric) LANGUAGE sql STABLE AS $$
    SELECT a.id, a.name, a.city, a.state, round(fn_distance_km(p_latitude, p_longitude, a.latitude, a.longitude), 2)
      FROM service_areas a
     WHERE a.is_active AND a.latitude IS NOT NULL AND a.longitude IS NOT NULL AND a.radius_km IS NOT NULL
       AND fn_distance_miles(p_latitude, p_longitude, a.latitude, a.longitude) <= a.radius_km
     ORDER BY fn_distance_km(p_latitude, p_longitude, a.latitude, a.longitude)
     LIMIT 1;
$$;

-- Every active vendor area whose radius (the vendor's own, else the area's) covers the point
CREATE OR REPLACE FUNCTION fn_vendor_areas_near(p_latitude numeric, p_longitude numeric)
RETURNS TABLE (vendor_id uuid, area_id uuid) LANGUAGE sql STABLE AS $$
    SELECT va.vendor_id, va.area_id
      FROM vendor_areas va
      JOIN service_areas a ON a.id = va.area_id
     WHERE va.is_active AND a.is_active AND a.latitude IS NOT NULL AND a.longitude IS NOT NULL
       AND fn_distance_miles(p_latitude, p_longitude, a.latitude, a.longitude) <= COALESCE(va.radius_km, a.radius_km);
$$;

-- Vendors that can do a job at all: at least one active service boy
CREATE OR REPLACE FUNCTION fn_vendor_has_team(p_vendor_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM service_boys sb JOIN users u ON u.id = sb.user_id WHERE sb.vendor_id = p_vendor_id AND u.status = 'active');
$$;

-- Live services a customer at this point can book
CREATE OR REPLACE FUNCTION fn_catalog_services_near(
    p_category_id uuid, p_search text, p_latitude numeric, p_longitude numeric, p_sort text, p_limit int, p_offset int
) RETURNS SETOF v_services_full LANGUAGE sql STABLE AS $$
    WITH near AS MATERIALIZED (SELECT * FROM fn_vendor_areas_near(p_latitude, p_longitude))
    SELECT s.* FROM v_services_full s
     WHERE s.status = 'approved' AND s.vendor_status = 'approved'
       AND EXISTS (SELECT 1 FROM near n JOIN service_area_map m ON m.area_id = n.area_id WHERE n.vendor_id = s.vendor_id AND m.service_id = s.id)
       AND fn_vendor_has_team(s.vendor_id)
       AND (p_category_id IS NULL OR s.category_id = p_category_id)
       AND (p_search IS NULL OR s.name ILIKE '%' || p_search || '%' OR s.description ILIKE '%' || p_search || '%'
                             OR s.vendor_name ILIKE '%' || p_search || '%')
     ORDER BY CASE WHEN p_sort = 'price_asc'  THEN s.price  END ASC,
              CASE WHEN p_sort = 'price_desc' THEN s.price  END DESC,
              CASE WHEN p_sort = 'rating'     THEN s.rating END DESC,
              s.total_bookings DESC, s.created_at DESC, s.id
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

-- Vendors with at least one service a customer at this point can book
CREATE OR REPLACE FUNCTION fn_catalog_vendors_near(
    p_latitude numeric, p_longitude numeric, p_category_id uuid, p_search text, p_limit int, p_offset int
) RETURNS SETOF v_vendors_public LANGUAGE sql STABLE AS $$
    WITH near AS MATERIALIZED (SELECT * FROM fn_vendor_areas_near(p_latitude, p_longitude))
    SELECT v.* FROM v_vendors_public v
     WHERE EXISTS (SELECT 1 FROM near n JOIN service_area_map m ON m.area_id = n.area_id
                     JOIN services s ON s.id = m.service_id AND s.vendor_id = n.vendor_id AND s.status = 'approved'
                    WHERE n.vendor_id = v.id AND (p_category_id IS NULL OR s.category_id = p_category_id))
       AND fn_vendor_has_team(v.id)
       AND (p_search IS NULL OR v.business_name ILIKE '%' || p_search || '%' OR v.description ILIKE '%' || p_search || '%')
     ORDER BY v.rating DESC, v.total_bookings DESC, v.id
     LIMIT COALESCE(p_limit, 20) OFFSET COALESCE(p_offset, 0);
$$;

-- Can a customer at this point book the service?
CREATE OR REPLACE FUNCTION fn_service_near(p_service_id uuid, p_latitude numeric, p_longitude numeric)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM services s
                     JOIN fn_vendor_areas_near(p_latitude, p_longitude) n ON n.vendor_id = s.vendor_id
                     JOIN service_area_map m ON m.service_id = s.id AND m.area_id = n.area_id
                    WHERE s.id = p_service_id AND fn_vendor_has_team(s.vendor_id));
$$;

-- Does the vendor (with this service, when given) work at the point? Also true when none of its areas has a
-- position on the map yet: then there is nothing to check against.
CREATE OR REPLACE FUNCTION fn_vendor_covers(p_vendor_id uuid, p_service_id uuid, p_latitude numeric, p_longitude numeric)
RETURNS boolean LANGUAGE sql STABLE AS $$
    WITH areas AS (
        SELECT va.area_id FROM vendor_areas va
         WHERE va.vendor_id = p_vendor_id AND va.is_active
           AND (p_service_id IS NULL OR EXISTS (SELECT 1 FROM service_area_map m WHERE m.service_id = p_service_id AND m.area_id = va.area_id)))
    SELECT EXISTS (SELECT 1 FROM fn_vendor_areas_near(p_latitude, p_longitude) n JOIN areas USING (area_id) WHERE n.vendor_id = p_vendor_id)
        OR NOT EXISTS (SELECT 1 FROM areas JOIN service_areas a ON a.id = areas.area_id WHERE a.latitude IS NOT NULL AND a.longitude IS NOT NULL);
$$;

-- Time slots of a day over several vendors: free when any of them is free
CREATE OR REPLACE FUNCTION fn_availability(p_vendor_ids uuid[], p_date date)
RETURNS TABLE (slot text, starts_at timestamptz, available boolean) LANGUAGE sql STABLE AS $$
    SELECT s.slot, s.starts_at, bool_or(s.available)
      FROM unnest(p_vendor_ids) AS v(id) CROSS JOIN LATERAL fn_vendor_availability(v.id, p_date) s
     GROUP BY s.slot, s.starts_at ORDER BY s.starts_at;
$$;

-- The first free slots from a day on (at most two weeks ahead)
CREATE OR REPLACE FUNCTION fn_next_available(p_vendor_ids uuid[], p_from date, p_limit int)
RETURNS TABLE (date text, slot text, starts_at timestamptz) LANGUAGE sql STABLE AS $$
    SELECT to_char(d, 'YYYY-MM-DD'), a.slot, a.starts_at
      FROM generate_series(p_from::timestamp, p_from::timestamp + interval '13 days', interval '1 day') AS d
      CROSS JOIN LATERAL fn_availability(p_vendor_ids, d::date) a
     WHERE a.available ORDER BY a.starts_at LIMIT p_limit;
$$;

-- Which of the vendors are free at the start of a slot
CREATE OR REPLACE FUNCTION fn_vendors_free_at(p_vendor_ids uuid[], p_starts_at timestamptz)
RETURNS TABLE (vendor_id uuid) LANGUAGE sql STABLE AS $$
    SELECT v.id
      FROM unnest(p_vendor_ids) AS v(id)
      CROSS JOIN LATERAL fn_vendor_availability(v.id,
          (p_starts_at AT TIME ZONE COALESCE((SELECT value #>> '{}' FROM platform_settings WHERE key = 'timezone'), 'UTC'))::date) s
     WHERE s.starts_at = p_starts_at AND s.available;
$$;

-- The customer also gets a notification with the booking ID when the booking is placed (same function as in 014, one line added)
CREATE OR REPLACE FUNCTION fn_notify_booking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_vendor_user uuid; v_boy_user uuid; v_data jsonb; v_label text;
BEGIN
    v_data := jsonb_build_object('bookingId', NEW.id, 'code', NEW.code);
    v_label := NEW.code || COALESCE(' · ' || NEW.service_name, '');
    SELECT user_id INTO v_vendor_user FROM vendors WHERE id = NEW.vendor_id;

    IF TG_OP = 'INSERT' THEN
        PERFORM fn_notify(v_vendor_user, 'booking_new', 'New booking request', v_label, v_data);
        PERFORM fn_notify(NEW.user_id, 'booking_placed', 'Booking placed - waiting for the vendor to confirm', v_label, v_data);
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

INSERT INTO schema_migrations (version) VALUES ('017_location_matching') ON CONFLICT DO NOTHING;
