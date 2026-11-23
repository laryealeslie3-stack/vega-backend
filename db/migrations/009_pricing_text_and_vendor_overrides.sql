-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 009: Option text (description / included / duration / example car models) + per-vendor overrides.
--   Owner decision: "both admin and vendor can set".
--     * ADMIN sets the platform default for every option: price, description, included list, duration, examples.
--     * VENDOR may override any option for its own store: price, description, included list, duration, examples,
--       or switch the option off. Anything not overridden falls back to the platform default.
--   Text below is copied from the booking screens (src/app/(user)/booking/**): cleaning-type cards, car-type "examples"
--   (model names), car/office service "included" lists + durations, extras descriptions, office size descriptions.
--   Seeded only where an option's id/meaning matches the pricing.ts option; edit or add others through the admin API.
-- Run after 008. Idempotent (the seed UPDATEs only fill empty text).
-- =====================================================================

ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS description    text;
ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS included       text[] NOT NULL DEFAULT '{}';
ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS duration_label text;      -- free text like the screens: "30-45 mins"
ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS examples       text;      -- e.g. car models for a vehicle size
ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS sort_order     integer NOT NULL DEFAULT 0;

-- keep the order the options were seeded in (the screens list them in this order)
UPDATE pricing_rules p SET sort_order = x.rn
  FROM (SELECT id, row_number() OVER (PARTITION BY category_id ORDER BY ctid) AS rn FROM pricing_rules) x
 WHERE p.id = x.id AND p.sort_order = 0;

-- ---------------------------------------------------------------------
-- Seed text from the screens
-- ---------------------------------------------------------------------
UPDATE pricing_rules p
   SET description    = COALESCE(p.description, v.description),
       included       = CASE WHEN cardinality(p.included) = 0 THEN COALESCE(v.included, '{}') ELSE p.included END,
       duration_label = COALESCE(p.duration_label, v.duration_label),
       examples       = COALESCE(p.examples, v.examples)
  FROM categories c
  JOIN (VALUES
    -- HOME cleaning types (home/cleaning-type.tsx)
    ('home', 'cleaning_type.standard',  'Regular maintenance cleaning to keep your home fresh and tidy.',
        ARRAY['Dusting all surfaces','Vacuuming & mopping floors','Bathroom cleaning & sanitizing','Kitchen surface cleaning','Making beds','Trash removal'], NULL, NULL),
    ('home', 'cleaning_type.deep',      'Thorough top-to-bottom cleaning for a spotless home.',
        ARRAY['Everything in Standard','Inside cabinet cleaning','Appliance deep clean','Wall spot cleaning','Baseboard cleaning','Light fixture cleaning'], NULL, NULL),
    ('home', 'cleaning_type.moveinout', 'Complete cleaning for empty homes during transitions.',
        ARRAY['Everything in Deep','Inside all closets','Inside all drawers','Garage sweep','Window tracks','All appliances inside/out'], NULL, NULL),
    -- HOME extras (home/home-extras.tsx)
    ('home', 'extra.oven',         'Deep cleaning inside your oven, removing grease and buildup', NULL, NULL, NULL),
    ('home', 'extra.refrigerator', 'Clean shelves, drawers, and interior surfaces',               NULL, NULL, NULL),
    ('home', 'extra.windows',      'Clean all interior window surfaces and frames',               NULL, NULL, NULL),
    ('home', 'extra.laundry',      'Wash, dry, and fold one load of laundry',                     NULL, NULL, NULL),
    -- CAR vehicle sizes: example models (car/car-type.tsx)
    ('car', 'car_type.sedan', NULL, NULL, NULL, 'Honda Accord, Toyota Camry, BMW 3 Series, Mercedes C-Class'),
    ('car', 'car_type.suv',   NULL, NULL, NULL, 'Honda CR-V, Toyota RAV4, Ford Explorer, Jeep Cherokee'),
    -- CAR services (car/car-service.tsx)
    ('car', 'service_type.exterior', 'Complete exterior cleaning and shine',
        ARRAY['Hand wash with premium soap','Wheel & tire cleaning','Window cleaning (exterior)','Door jamb wipe-down','Tire dressing'], '30-45 mins', NULL),
    ('car', 'service_type.interior', 'Deep interior vacuuming and wipe-down',
        ARRAY['Full vacuum (seats, carpets, trunk)','Dashboard & console wipe-down','Door panel cleaning','Window cleaning (interior)','Air freshener'], '45-60 mins', NULL),
    ('car', 'service_type.full',     'Complete interior + exterior wash',
        ARRAY['All Exterior Wash services','All Interior Cleaning services','Leather/vinyl conditioning','Trunk vacuum','Cup holder cleaning'], '1-1.5 hours', NULL),
    -- CAR extras (car/car-extras.tsx)
    ('car', 'extra.odor',       'Deep sanitization and odor elimination treatment',        NULL, NULL, NULL),
    ('car', 'extra.wax',        'Premium hand wax application for lasting shine',          NULL, NULL, NULL),
    ('car', 'extra.engine',     'Clean and degrease engine compartment',                   NULL, NULL, NULL),
    ('car', 'extra.headlights', 'Polish and restore cloudy or yellowed headlights',        NULL, NULL, NULL),
    -- OFFICE sizes (office/office-size.tsx)
    ('office', 'size.small',      'Home offices, startups, small teams (5-10 people)',              NULL, NULL, NULL),
    ('office', 'size.medium',     'Growing teams, co-working spaces (10-30 people)',                NULL, NULL, NULL),
    ('office', 'size.large',      'Corporate offices, multiple departments (30-75 people)',         NULL, NULL, NULL),
    ('office', 'size.enterprise', 'Large buildings, multiple floors, commercial facilities',        NULL, NULL, NULL),
    -- OFFICE services (office/office-service.tsx)
    ('office', 'service_type.standard',     'Regular maintenance cleaning for daily operations',
        ARRAY['Vacuuming & mopping floors','Dusting surfaces & desks','Trash removal','Restroom sanitization','Kitchen/break room cleaning'], '2-3 hours', NULL),
    ('office', 'service_type.deep',         'Thorough cleaning for a refreshed workspace',
        ARRAY['All Standard Cleaning services','Carpet deep cleaning','Window interior cleaning','Upholstery cleaning','High dusting (vents, lights)','Baseboard cleaning'], '4-6 hours', NULL),
    ('office', 'service_type.sanitization', 'EPA-approved disinfection for health safety',
        ARRAY['All Standard Cleaning services','EPA-approved disinfectants','High-touch surface sanitization','Air purification treatment','Certificate of completion'], '3-5 hours', NULL),
    -- OFFICE extras (office/office-extras.tsx)
    ('office', 'extra.carpets', 'Deep extraction cleaning for all carpeted areas', NULL, NULL, NULL),
    ('office', 'extra.windows', 'Streak-free cleaning of all interior windows',    NULL, NULL, NULL)
  ) AS v (slug, rule_key, description, included, duration_label, examples) ON v.slug = c.slug
 WHERE p.category_id = c.id AND p.rule_key = v.rule_key;

-- ---------------------------------------------------------------------
-- Views / functions
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW v_pricing_rules AS
SELECT r.id, r.category_id, c.name AS category_name, c.slug AS category_slug, r.rule_key, r.label, r.rule_type, r.value,
       r.requires_quote, r.description, r.included, r.duration_label, r.examples, r.sort_order, r.version, r.is_active
FROM pricing_rules r
JOIN categories c ON c.id = r.category_id;

-- Platform defaults of a bookable category (home | car | office): active options of the latest version
DROP FUNCTION IF EXISTS fn_pricing_for_slug(text);
CREATE OR REPLACE FUNCTION fn_pricing_for_slug(p_slug text)
RETURNS SETOF v_pricing_rules LANGUAGE sql STABLE AS $$
    SELECT * FROM v_pricing_rules r
     WHERE r.category_slug = p_slug AND r.is_active
       AND r.version = (SELECT max(r2.version) FROM pricing_rules r2 WHERE r2.category_id = r.category_id AND r2.is_active)
     ORDER BY r.sort_order, r.rule_key;
$$;

-- Admin view: includes switched-off options
CREATE OR REPLACE FUNCTION fn_admin_pricing_for_slug(p_slug text)
RETURNS SETOF v_pricing_rules LANGUAGE sql STABLE AS $$
    SELECT * FROM v_pricing_rules r
     WHERE r.category_slug = p_slug
       AND r.version = (SELECT max(r2.version) FROM pricing_rules r2 WHERE r2.category_id = r.category_id)
     ORDER BY r.sort_order, r.rule_key;
$$;

-- Platform default overridden by the vendor's own settings
CREATE TABLE IF NOT EXISTS vendor_pricing_overrides (
    vendor_id       uuid        NOT NULL REFERENCES vendors (id)    ON DELETE CASCADE,
    category_id     uuid        NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
    rule_key        text        NOT NULL,
    value           numeric(12, 4),                 -- NULL = use the platform value
    description     text,                           -- NULL = use the platform text
    included        text[],
    duration_label  text,
    examples        text,
    is_enabled      boolean     NOT NULL DEFAULT true,   -- false = this vendor does not offer the option
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (vendor_id, category_id, rule_key)
);

-- Effective options for one or many vendors (override, else platform default)
CREATE OR REPLACE FUNCTION fn_vendor_effective_pricing(p_slug text, p_vendor_ids uuid[])
RETURNS TABLE (
    vendor_id uuid, category_id uuid, category_name text, rule_key text, label text, rule_type text,
    value numeric, platform_value numeric, requires_quote boolean, description text, included text[],
    duration_label text, examples text, is_enabled boolean, is_customized boolean, sort_order int, version int
) LANGUAGE sql STABLE AS $$
    SELECT v.vid, r.category_id, r.category_name, r.rule_key, r.label, r.rule_type,
           COALESCE(o.value, r.value), r.value, r.requires_quote,
           COALESCE(o.description, r.description), COALESCE(o.included, r.included),
           COALESCE(o.duration_label, r.duration_label), COALESCE(o.examples, r.examples),
           COALESCE(o.is_enabled, true), (o.vendor_id IS NOT NULL), r.sort_order, r.version
      FROM unnest(p_vendor_ids) AS v (vid)
     CROSS JOIN fn_pricing_for_slug(p_slug) r
      LEFT JOIN vendor_pricing_overrides o ON o.vendor_id = v.vid AND o.category_id = r.category_id AND o.rule_key = r.rule_key
     ORDER BY v.vid, r.sort_order, r.rule_key;
$$;

-- Vendor sets its own price/text for one option. NULL fields mean "use the platform default".
CREATE OR REPLACE FUNCTION fn_vendor_pricing_set(
    p_vendor_id uuid, p_slug text, p_rule_key text, p_value numeric, p_description text,
    p_included text[], p_duration_label text, p_examples text, p_is_enabled boolean
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r v_pricing_rules; v_enabled boolean;
BEGIN
    SELECT * INTO r FROM fn_pricing_for_slug(p_slug) f WHERE f.rule_key = p_rule_key;
    IF NOT FOUND THEN RAISE EXCEPTION 'Option not found' USING ERRCODE = 'VG404'; END IF;
    IF NOT EXISTS (SELECT 1 FROM vendor_categories WHERE vendor_id = p_vendor_id AND category_id = r.category_id) THEN
        RAISE EXCEPTION 'Your store does not offer this category' USING ERRCODE = 'VG403';
    END IF;
    v_enabled := COALESCE(p_is_enabled, true);
    IF p_rule_key = 'base' AND NOT v_enabled THEN
        RAISE EXCEPTION 'The service base cannot be switched off' USING ERRCODE = 'VG400';
    END IF;
    IF p_value IS NOT NULL AND ((r.rule_type = 'multiplier' AND p_value <= 0) OR p_value < 0) THEN
        RAISE EXCEPTION 'Invalid price' USING ERRCODE = 'VG400';
    END IF;

    p_description := NULLIF(trim(p_description), '');
    p_duration_label := NULLIF(trim(p_duration_label), '');
    p_examples := NULLIF(trim(p_examples), '');

    IF p_value IS NULL AND p_description IS NULL AND p_included IS NULL AND p_duration_label IS NULL AND p_examples IS NULL AND v_enabled THEN
        DELETE FROM vendor_pricing_overrides WHERE vendor_id = p_vendor_id AND category_id = r.category_id AND rule_key = p_rule_key;
    ELSE
        INSERT INTO vendor_pricing_overrides (vendor_id, category_id, rule_key, value, description, included, duration_label, examples, is_enabled)
        VALUES (p_vendor_id, r.category_id, p_rule_key, p_value, p_description, p_included, p_duration_label, p_examples, v_enabled)
        ON CONFLICT (vendor_id, category_id, rule_key) DO UPDATE
           SET value = EXCLUDED.value, description = EXCLUDED.description, included = EXCLUDED.included,
               duration_label = EXCLUDED.duration_label, examples = EXCLUDED.examples, is_enabled = EXCLUDED.is_enabled, updated_at = now();
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION fn_vendor_pricing_reset(p_vendor_id uuid, p_slug text, p_rule_key text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_cat uuid;
BEGIN
    SELECT id INTO v_cat FROM categories WHERE slug = p_slug;
    IF NOT FOUND THEN RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404'; END IF;
    DELETE FROM vendor_pricing_overrides WHERE vendor_id = p_vendor_id AND category_id = v_cat AND rule_key = p_rule_key;
END;
$$;

-- Admin: create or edit a platform option. NULL arguments keep the current value (a new option needs label, type and value).
CREATE OR REPLACE FUNCTION fn_admin_pricing_upsert(
    p_admin_id uuid, p_slug text, p_rule_key text, p_label text, p_rule_type text, p_value numeric, p_requires_quote boolean,
    p_description text, p_included text[], p_duration_label text, p_examples text, p_is_active boolean, p_sort_order int
) RETURNS SETOF v_pricing_rules LANGUAGE plpgsql AS $$
DECLARE v_cat uuid; v_version int; v_id uuid;
BEGIN
    SELECT id INTO v_cat FROM categories WHERE slug = p_slug;
    IF NOT FOUND THEN RAISE EXCEPTION 'Category not found' USING ERRCODE = 'VG404'; END IF;
    IF p_rule_key <> 'base' AND p_rule_key !~ '^[a-z_]+\.[A-Za-z0-9+_-]+$' THEN
        RAISE EXCEPTION 'Option key must look like group.name (for example extra.balcony)' USING ERRCODE = 'VG400';
    END IF;
    IF p_rule_key = 'base' AND p_rule_type IS NOT NULL AND p_rule_type <> 'fixed' THEN
        RAISE EXCEPTION 'The service base must be of type fixed' USING ERRCODE = 'VG400';
    END IF;
    IF p_value IS NOT NULL AND p_value < 0 THEN RAISE EXCEPTION 'Invalid price' USING ERRCODE = 'VG400'; END IF;

    SELECT COALESCE(max(version), 1) INTO v_version FROM pricing_rules WHERE category_id = v_cat;
    SELECT id INTO v_id FROM pricing_rules WHERE category_id = v_cat AND rule_key = p_rule_key AND version = v_version;

    IF v_id IS NULL THEN
        IF p_label IS NULL OR p_rule_type IS NULL OR p_value IS NULL THEN
            RAISE EXCEPTION 'A new option needs a label, a type and a value' USING ERRCODE = 'VG400';
        END IF;
        INSERT INTO pricing_rules (category_id, rule_key, label, rule_type, value, requires_quote, description, included, duration_label, examples,
                                   is_active, sort_order, version)
        VALUES (v_cat, p_rule_key, p_label, p_rule_type, p_value, COALESCE(p_requires_quote, false), NULLIF(trim(p_description), ''),
                COALESCE(p_included, '{}'), NULLIF(trim(p_duration_label), ''), NULLIF(trim(p_examples), ''),
                COALESCE(p_is_active, true),
                COALESCE(p_sort_order, (SELECT COALESCE(max(sort_order), 0) + 1 FROM pricing_rules WHERE category_id = v_cat)), v_version)
        RETURNING id INTO v_id;
    ELSE
        UPDATE pricing_rules SET
            label = COALESCE(p_label, label), rule_type = COALESCE(p_rule_type, rule_type), value = COALESCE(p_value, value),
            requires_quote = COALESCE(p_requires_quote, requires_quote), description = COALESCE(NULLIF(trim(p_description), ''), description),
            included = COALESCE(p_included, included), duration_label = COALESCE(NULLIF(trim(p_duration_label), ''), duration_label),
            examples = COALESCE(NULLIF(trim(p_examples), ''), examples), is_active = COALESCE(p_is_active, is_active),
            sort_order = COALESCE(p_sort_order, sort_order)
         WHERE id = v_id;
    END IF;

    INSERT INTO admin_audit_log (admin_id, action, entity, entity_id, details)
    VALUES (p_admin_id, 'pricing.upsert', 'pricing_rule', v_id::text, jsonb_build_object('category', p_slug, 'key', p_rule_key, 'value', p_value));
    RETURN QUERY SELECT * FROM v_pricing_rules WHERE id = v_id;
END;
$$;

INSERT INTO schema_migrations (version) VALUES ('009_pricing_text_and_vendor_overrides') ON CONFLICT DO NOTHING;
