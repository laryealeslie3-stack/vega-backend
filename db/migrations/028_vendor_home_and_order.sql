-- What the vendor sees. Same functions as in 023, with the changes named here.
SET search_path TO vega, public;

-- The next open booking comes first; finished and cancelled ones follow, the newest first (was: the farthest day first)
CREATE OR REPLACE FUNCTION fn_vendor_bookings(p_vendor_id uuid, p_status text, p_limit integer, p_offset integer)
 RETURNS SETOF v_bookings
 LANGUAGE sql
 STABLE
AS $function$
    SELECT * FROM v_bookings b
     WHERE b.vendor_id = p_vendor_id AND b.is_placed AND (p_status IS NULL OR b.status = ANY (fn_status_list(p_status)))
     ORDER BY b.status IN ('completed', 'cancelled'),
              CASE WHEN b.status NOT IN ('completed', 'cancelled') THEN b.scheduled_at END,
              b.scheduled_at DESC, b.id
     LIMIT COALESCE(p_limit, 50) OFFSET COALESCE(p_offset, 0);
$function$;

-- "Today's Earnings" on the home page is what the vendor earns, the same number as on the Earnings page
-- (was: everything the customer paid, with the fee and the tax of the platform)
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
           (SELECT count(*)::int FROM service_boys sb WHERE sb.vendor_id = v.id),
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

-- Customers read "service professional", the same words as in the app
CREATE OR REPLACE FUNCTION fn_notify_booking()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE v_vendor_user uuid; v_boy_user uuid; v_data jsonb; v_label text;
BEGIN
    v_data := jsonb_build_object('bookingId', NEW.id, 'code', NEW.code);
    v_label := NEW.code || COALESCE(' · ' || NEW.service_name, '');
    SELECT user_id INTO v_vendor_user FROM vendors WHERE id = NEW.vendor_id;

    -- not paid yet: the vendor hears of it once it is
    IF NEW.status = 'payment_pending' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'payment_pending' AND NEW.status = 'cancelled' THEN
        IF NEW.cancelled_by_role = 'system' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_cancelled', 'Your booking was not placed: it was not paid in time', v_label, v_data);
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' OR OLD.status = 'payment_pending' THEN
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
            PERFORM fn_notify(NEW.user_id, 'booking_assigned', 'A service professional was assigned', v_label, v_data);
            PERFORM fn_notify(v_boy_user, 'job_assigned', 'New job assigned', v_label, v_data);
        ELSIF NEW.status = 'on_way' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_on_way', 'Your service professional is on the way', v_label, v_data);
        ELSIF NEW.status = 'arrived' THEN
            PERFORM fn_notify(NEW.user_id, 'booking_arrived', 'Your service professional has arrived', v_label, v_data);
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
$function$;

INSERT INTO schema_migrations (version) VALUES ('028_vendor_home_and_order') ON CONFLICT DO NOTHING;
