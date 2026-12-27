-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 015: Booking flow steps (dynamic step configuration per category).
--
-- Makes the booking flow steps configurable from the backend instead of
-- hardcoded in the frontend. Each category can have different steps.
-- The frontend fetches this configuration and renders steps dynamically.
-- Run after 014. Idempotent.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Table: booking_flow_steps
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS booking_flow_steps (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    category_id     uuid        NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
    step_order      int         NOT NULL,
    step_key        text        NOT NULL,           -- unique key for routing: 'cleaning-type', 'home-size', 'extras'
    title           text        NOT NULL,           -- display title: 'Cleaning Type', 'Home Size'
    subtitle        text,                           -- optional subtitle
    step_type       text        NOT NULL,           -- 'single-select', 'multi-field', 'multi-select', 'count'
    fields          text[]      NOT NULL DEFAULT '{}',  -- pricing field names: ['cleaningType'] or ['bedrooms', 'bathrooms', 'footage']
    is_required     boolean     NOT NULL DEFAULT true,
    is_active       boolean     NOT NULL DEFAULT true,
    icon            text,                           -- optional icon name for the step
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (category_id, step_order),
    UNIQUE (category_id, step_key)
);

-- ---------------------------------------------------------------------
-- Seed: Initial flow steps matching the current hardcoded frontend
-- ---------------------------------------------------------------------

-- HOME flow steps (3 configuration steps, then shared choose-cleaner/schedule/confirmation)
INSERT INTO booking_flow_steps (category_id, step_order, step_key, title, subtitle, step_type, fields, is_required, icon)
SELECT c.id, v.step_order, v.step_key, v.title, v.subtitle, v.step_type, v.fields, v.is_required, v.icon
FROM categories c
JOIN (VALUES
    ('home', 1, 'cleaning-type', 'Cleaning Type', 'Choose the service that best fits your needs', 'single-select', ARRAY['cleaningType'], true, 'sparkles-outline'),
    ('home', 2, 'home-size', 'Home Size', 'Tell us about your home', 'multi-field', ARRAY['bedrooms', 'bathrooms', 'footage'], true, 'home-outline'),
    ('home', 3, 'extras', 'Extra Services', 'Customize your cleaning (optional)', 'multi-select', ARRAY['extras'], false, 'add-circle-outline')
) AS v (slug, step_order, step_key, title, subtitle, step_type, fields, is_required, icon) ON v.slug = c.slug
ON CONFLICT (category_id, step_order) DO NOTHING;

-- CAR flow steps
INSERT INTO booking_flow_steps (category_id, step_order, step_key, title, subtitle, step_type, fields, is_required, icon)
SELECT c.id, v.step_order, v.step_key, v.title, v.subtitle, v.step_type, v.fields, v.is_required, v.icon
FROM categories c
JOIN (VALUES
    ('car', 1, 'car-type', 'Vehicle Type', 'Select your vehicle type', 'single-select', ARRAY['carType'], true, 'car-outline'),
    ('car', 2, 'car-service', 'Service Type', 'What service do you need?', 'single-select', ARRAY['serviceType'], true, 'construct-outline'),
    ('car', 3, 'extras', 'Extra Services', 'Add extra services (optional)', 'multi-select', ARRAY['extras'], false, 'add-circle-outline')
) AS v (slug, step_order, step_key, title, subtitle, step_type, fields, is_required, icon) ON v.slug = c.slug
ON CONFLICT (category_id, step_order) DO NOTHING;

-- OFFICE flow steps
INSERT INTO booking_flow_steps (category_id, step_order, step_key, title, subtitle, step_type, fields, is_required, icon)
SELECT c.id, v.step_order, v.step_key, v.title, v.subtitle, v.step_type, v.fields, v.is_required, v.icon
FROM categories c
JOIN (VALUES
    ('office', 1, 'office-size', 'Office Size', 'Select your office size', 'single-select', ARRAY['size'], true, 'business-outline'),
    ('office', 2, 'office-service', 'Service Type', 'Choose your cleaning service', 'single-select', ARRAY['serviceType'], true, 'construct-outline'),
    ('office', 3, 'extras', 'Extra Services', 'Add extra services (optional)', 'multi-select', ARRAY['extras'], false, 'add-circle-outline')
) AS v (slug, step_order, step_key, title, subtitle, step_type, fields, is_required, icon) ON v.slug = c.slug
ON CONFLICT (category_id, step_order) DO NOTHING;

-- ---------------------------------------------------------------------
-- View: booking flow steps with category info
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW v_booking_flow_steps AS
SELECT 
    s.id,
    s.category_id,
    c.name AS category_name,
    c.slug AS category_slug,
    s.step_order,
    s.step_key,
    s.title,
    s.subtitle,
    s.step_type,
    s.fields,
    s.is_required,
    s.is_active,
    s.icon,
    s.created_at,
    s.updated_at
FROM booking_flow_steps s
JOIN categories c ON c.id = s.category_id;

-- ---------------------------------------------------------------------
-- Function: Get flow steps for a category
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_flow_steps(p_slug text)
RETURNS TABLE (
    step_order int,
    step_key text,
    title text,
    subtitle text,
    step_type text,
    fields text[],
    is_required boolean,
    icon text
) LANGUAGE sql STABLE AS $$
    SELECT s.step_order, s.step_key, s.title, s.subtitle, s.step_type, s.fields, s.is_required, s.icon
    FROM v_booking_flow_steps s
    WHERE s.category_slug = p_slug AND s.is_active
    ORDER BY s.step_order;
$$;

-- ---------------------------------------------------------------------
-- Function: Get complete booking flow config (steps + options count)
-- Returns the total number of configuration steps plus the shared final steps
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_booking_flow_config(p_slug text)
RETURNS TABLE (
    category_slug text,
    config_steps int,       -- number of configuration steps (the dynamic ones)
    total_steps int,        -- total including choose-cleaner, schedule, confirmation
    steps jsonb             -- array of step objects
) LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_config_steps int;
    v_steps jsonb;
BEGIN
    SELECT count(*), jsonb_agg(jsonb_build_object(
        'stepOrder', s.step_order,
        'stepKey', s.step_key,
        'title', s.title,
        'subtitle', s.subtitle,
        'stepType', s.step_type,
        'fields', s.fields,
        'isRequired', s.is_required,
        'icon', s.icon
    ) ORDER BY s.step_order)
    INTO v_config_steps, v_steps
    FROM v_booking_flow_steps s
    WHERE s.category_slug = p_slug AND s.is_active;

    RETURN QUERY SELECT 
        p_slug,
        v_config_steps,
        v_config_steps + 3,  -- +3 for choose-cleaner, schedule, confirmation
        COALESCE(v_steps, '[]'::jsonb);
END;
$$;

-- ---------------------------------------------------------------------
-- Admin functions: manage flow steps
-- ---------------------------------------------------------------------

-- Add a new step
CREATE OR REPLACE FUNCTION fn_admin_flow_step_create(
    p_admin_id uuid,
    p_slug text,
    p_step_key text,
    p_title text,
    p_subtitle text,
    p_step_type text,
    p_fields text[],
    p_is_required boolean,
    p_icon text
) RETURNS SETOF v_booking_flow_steps LANGUAGE plpgsql AS $$
DECLARE
    v_cat_id uuid;
    v_next_order int;
    v_id uuid;
BEGIN
    SELECT id INTO v_cat_id FROM categories WHERE slug = p_slug;
    IF NOT FOUND THEN RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404'; END IF;
    
    IF p_step_type NOT IN ('single-select', 'multi-field', 'multi-select', 'count') THEN
        RAISE EXCEPTION 'Invalid step type. Must be: single-select, multi-field, multi-select, or count' USING ERRCODE = 'VG400';
    END IF;
    
    SELECT COALESCE(MAX(step_order), 0) + 1 INTO v_next_order
    FROM booking_flow_steps WHERE category_id = v_cat_id;
    
    INSERT INTO booking_flow_steps (category_id, step_order, step_key, title, subtitle, step_type, fields, is_required, icon)
    VALUES (v_cat_id, v_next_order, p_step_key, p_title, p_subtitle, p_step_type, COALESCE(p_fields, '{}'), COALESCE(p_is_required, true), p_icon)
    RETURNING id INTO v_id;
    
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'flow_step.create', 'booking_flow_step', v_id::text, jsonb_build_object('category', p_slug, 'stepKey', p_step_key));
    
    RETURN QUERY SELECT * FROM v_booking_flow_steps WHERE id = v_id;
END;
$$;

-- Update a step
CREATE OR REPLACE FUNCTION fn_admin_flow_step_update(
    p_admin_id uuid,
    p_id uuid,
    p_title text,
    p_subtitle text,
    p_step_type text,
    p_fields text[],
    p_is_required boolean,
    p_is_active boolean,
    p_icon text
) RETURNS SETOF v_booking_flow_steps LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM booking_flow_steps WHERE id = p_id) THEN
        RAISE EXCEPTION 'Step not found' USING ERRCODE = 'VG404';
    END IF;
    
    IF p_step_type IS NOT NULL AND p_step_type NOT IN ('single-select', 'multi-field', 'multi-select', 'count') THEN
        RAISE EXCEPTION 'Invalid step type' USING ERRCODE = 'VG400';
    END IF;
    
    UPDATE booking_flow_steps SET
        title = COALESCE(p_title, title),
        subtitle = COALESCE(p_subtitle, subtitle),
        step_type = COALESCE(p_step_type, step_type),
        fields = COALESCE(p_fields, fields),
        is_required = COALESCE(p_is_required, is_required),
        is_active = COALESCE(p_is_active, is_active),
        icon = COALESCE(p_icon, icon),
        updated_at = now()
    WHERE id = p_id;
    
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'flow_step.update', 'booking_flow_step', p_id::text, jsonb_build_object('title', p_title));
    
    RETURN QUERY SELECT * FROM v_booking_flow_steps WHERE id = p_id;
END;
$$;

-- Reorder steps
CREATE OR REPLACE FUNCTION fn_admin_flow_step_reorder(
    p_admin_id uuid,
    p_slug text,
    p_step_ids uuid[]
) RETURNS SETOF v_booking_flow_steps LANGUAGE plpgsql AS $$
DECLARE
    v_cat_id uuid;
    v_id uuid;
    v_order int := 1;
BEGIN
    SELECT id INTO v_cat_id FROM categories WHERE slug = p_slug;
    IF NOT FOUND THEN RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404'; END IF;
    
    FOREACH v_id IN ARRAY p_step_ids LOOP
        UPDATE booking_flow_steps SET step_order = v_order, updated_at = now()
        WHERE id = v_id AND category_id = v_cat_id;
        v_order := v_order + 1;
    END LOOP;
    
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'flow_step.reorder', 'category', v_cat_id::text, jsonb_build_object('newOrder', p_step_ids));
    
    RETURN QUERY SELECT * FROM v_booking_flow_steps WHERE category_id = v_cat_id AND is_active ORDER BY step_order;
END;
$$;

-- Delete a step
CREATE OR REPLACE FUNCTION fn_admin_flow_step_delete(p_admin_id uuid, p_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_cat_id uuid; v_order int;
BEGIN
    SELECT category_id, step_order INTO v_cat_id, v_order FROM booking_flow_steps WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Step not found' USING ERRCODE = 'VG404'; END IF;
    
    DELETE FROM booking_flow_steps WHERE id = p_id;
    
    -- Reorder remaining steps
    UPDATE booking_flow_steps SET step_order = step_order - 1, updated_at = now()
    WHERE category_id = v_cat_id AND step_order > v_order;
    
    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'flow_step.delete', 'booking_flow_step', p_id::text, NULL);
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('015_booking_flow_steps') ON CONFLICT DO NOTHING;
