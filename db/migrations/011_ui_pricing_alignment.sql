-- Everything Vega creates lives in the `vega` schema.
SET search_path TO vega, public;

-- =====================================================================
-- 011: Pricing options exactly as the booking screens of the app show them (owner decision: the UI is final).
--
--   HOME   unchanged, plus footage.custom ("Over 10,000 sq. ft.", needs a quote)
--   CAR    car_type    compact x1, sedan x1.15, suv x1.35, large x1.5            (multiplier on the service price)
--          service_type exterior $35, interior $55, full $79, detailing $149    (FIXED price)
--          extras      leather 50, odor 40, headlight 35, petHair 30, wax 60, engine 45
--          servicePrice = round(service price x car-type multiplier) + extras
--   OFFICE size        small $149, medium $299, large $549, enterprise = quote   (FIXED price)
--          restrooms   first 2 included, +$25 for each additional one
--          service_type standard x1, deep x1.5, disinfection x1.8, moveinout x2
--          extras      carpet 150, windows 75, upholstery 100, floor 200, hvac 125, electronics 50, supplies 40, recycling 35
--          servicePrice = round((size price + restroom surcharge) x service multiplier) + extras
--
--   Renamed options keep their vendor overrides (sanitization -> disinfection, headlights -> headlight,
--   carpets -> carpet, premium -> detailing). Options that are no longer on the screens are switched off, not deleted.
--   Where an option changed its price model, vendors' old price overrides are cleared (their text / on-off settings stay),
--   because an old surcharge amount would now be read as a multiplier or a fixed price.
--   For office sizes the `examples` text holds the square-footage band shown under the size name.
-- Run after 010. Idempotent.
-- =====================================================================

CREATE OR REPLACE FUNCTION _vega_rule(
    p_slug text, p_key text, p_label text, p_type text, p_value numeric, p_quote boolean, p_sort int,
    p_desc text, p_included text[], p_duration text, p_examples text, p_old_key text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_cat uuid;
    v_ver int;
    v_old pricing_rules;
BEGIN
    SELECT id INTO v_cat FROM categories WHERE slug = p_slug;
    IF v_cat IS NULL THEN RETURN; END IF;
    SELECT max(version) INTO v_ver FROM pricing_rules WHERE category_id = v_cat;

    -- rename: move the old option (and the vendors' overrides) to the new key
    IF p_old_key IS NOT NULL
       AND EXISTS (SELECT 1 FROM pricing_rules WHERE category_id = v_cat AND rule_key = p_old_key)
       AND NOT EXISTS (SELECT 1 FROM pricing_rules WHERE category_id = v_cat AND rule_key = p_key) THEN
        UPDATE pricing_rules SET rule_key = p_key WHERE category_id = v_cat AND rule_key = p_old_key;
        UPDATE vendor_pricing_overrides SET rule_key = p_key WHERE category_id = v_cat AND rule_key = p_old_key;
        -- an old price override has another meaning now
        UPDATE vendor_pricing_overrides SET value = NULL WHERE category_id = v_cat AND rule_key = p_key;
    END IF;

    SELECT * INTO v_old FROM pricing_rules WHERE category_id = v_cat AND rule_key = p_key AND version = v_ver;
    IF FOUND AND v_old.rule_type <> p_type THEN
        UPDATE vendor_pricing_overrides SET value = NULL WHERE category_id = v_cat AND rule_key = p_key;
    END IF;

    INSERT INTO pricing_rules (category_id, rule_key, label, rule_type, value, requires_quote, version, is_active,
                               description, included, duration_label, examples, sort_order)
    VALUES (v_cat, p_key, p_label, p_type, p_value, p_quote, v_ver, true,
            p_desc, COALESCE(p_included, '{}'), p_duration, p_examples, p_sort)
    ON CONFLICT (category_id, rule_key, version) DO UPDATE SET
        label = EXCLUDED.label, rule_type = EXCLUDED.rule_type, value = EXCLUDED.value, requires_quote = EXCLUDED.requires_quote,
        is_active = true, description = EXCLUDED.description, included = EXCLUDED.included,
        duration_label = EXCLUDED.duration_label, examples = EXCLUDED.examples, sort_order = EXCLUDED.sort_order;
END;
$$;

CREATE OR REPLACE FUNCTION _vega_rule_off(p_slug text, p_keys text[]) RETURNS void LANGUAGE sql AS $$
    UPDATE pricing_rules SET is_active = false
     WHERE category_id = (SELECT id FROM categories WHERE slug = p_slug) AND rule_key = ANY (p_keys);
$$;

-- ---------------------------------------------------------------------
-- HOME: custom footage = quote
-- ---------------------------------------------------------------------
SELECT _vega_rule('home', 'footage.custom', 'Custom Quote', 'surcharge', 0, true, 50,
                  'Over 10,000 sq. ft.', NULL, NULL, NULL);

-- ---------------------------------------------------------------------
-- CAR
-- ---------------------------------------------------------------------
SELECT _vega_rule('car', 'car_type.compact', 'Small / Compact', 'multiplier', 1.0,  false, 1, NULL, NULL, NULL, 'Honda Fit, Toyota Yaris, Mazda 3, VW Golf, Mini Cooper');
SELECT _vega_rule('car', 'car_type.sedan',   'Sedan',           'multiplier', 1.15, false, 2, NULL, NULL, NULL, 'Honda Accord, Toyota Camry, BMW 3 Series, Mercedes C-Class');
SELECT _vega_rule('car', 'car_type.suv',     'SUV / Crossover', 'multiplier', 1.35, false, 3, NULL, NULL, NULL, 'Honda CR-V, Toyota RAV4, Ford Explorer, Jeep Cherokee');
SELECT _vega_rule('car', 'car_type.large',   'Large SUV / Van / Truck', 'multiplier', 1.5, false, 4, NULL, NULL, NULL, 'Chevy Suburban, Ford F-150, Toyota Sienna, GMC Yukon');
SELECT _vega_rule_off('car', ARRAY['car_type.truck', 'car_type.van', 'car_type.luxury']);

SELECT _vega_rule('car', 'service_type.exterior', 'Exterior Wash', 'fixed', 35, false, 1,
    'Complete exterior cleaning and shine',
    ARRAY['Hand wash with premium soap','Wheel & tire cleaning','Window cleaning (exterior)','Door jamb wipe-down','Tire dressing'], '30-45 mins', NULL);
SELECT _vega_rule('car', 'service_type.interior', 'Interior Cleaning', 'fixed', 55, false, 2,
    'Deep interior vacuuming and wipe-down',
    ARRAY['Full vacuum (seats, carpets, trunk)','Dashboard & console wipe-down','Door panel cleaning','Window cleaning (interior)','Air freshener'], '45-60 mins', NULL);
SELECT _vega_rule('car', 'service_type.full', 'Full Cleaning', 'fixed', 79, false, 3,
    'Complete interior + exterior wash',
    ARRAY['All Exterior Wash services','All Interior Cleaning services','Leather/vinyl conditioning','Trunk vacuum','Cup holder cleaning'], '1-1.5 hours', NULL);
SELECT _vega_rule('car', 'service_type.detailing', 'Full Detailing', 'fixed', 149, false, 4,
    'Professional-grade deep clean & protection',
    ARRAY['All Full Cleaning services','Clay bar treatment','Paint sealant/wax','Engine bay cleaning','Headlight restoration','Carpet shampoo'], '3-4 hours', NULL, 'service_type.premium');

SELECT _vega_rule('car', 'extra.leather',   'Leather Conditioning',   'surcharge', 50, false, 1, 'Premium leather treatment to restore and protect seats', NULL, NULL, NULL);
SELECT _vega_rule('car', 'extra.odor',      'Odor Removal',           'surcharge', 40, false, 2, 'Deep sanitization and odor elimination treatment', NULL, NULL, NULL);
SELECT _vega_rule('car', 'extra.headlight', 'Headlight Restoration',  'surcharge', 35, false, 3, 'Polish and restore cloudy or yellowed headlights', NULL, NULL, NULL, 'extra.headlights');
SELECT _vega_rule('car', 'extra.petHair',   'Pet Hair Removal',       'surcharge', 30, false, 4, 'Thorough removal of pet hair from all surfaces', NULL, NULL, NULL);
SELECT _vega_rule('car', 'extra.wax',       'Hand Wax & Polish',      'surcharge', 60, false, 5, 'Premium hand wax application for lasting shine', NULL, NULL, NULL);
SELECT _vega_rule('car', 'extra.engine',    'Engine Bay Detailing',   'surcharge', 45, false, 6, 'Clean and degrease engine compartment', NULL, NULL, NULL);

-- ---------------------------------------------------------------------
-- OFFICE
-- ---------------------------------------------------------------------
SELECT _vega_rule('office', 'size.small',      'Small Office',         'fixed', 149, false, 1, 'Home offices, startups, small teams (5-10 people)',                NULL, NULL, 'Up to 2,000 sq ft');
SELECT _vega_rule('office', 'size.medium',     'Medium Office',        'fixed', 299, false, 2, 'Growing teams, co-working spaces (10-30 people)',                  NULL, NULL, '2,000 - 5,000 sq ft');
SELECT _vega_rule('office', 'size.large',      'Large Office',         'fixed', 549, false, 3, 'Corporate offices, multiple departments (30-75 people)',           NULL, NULL, '5,000 - 15,000 sq ft');
SELECT _vega_rule('office', 'size.enterprise', 'Enterprise / Complex', 'fixed', 0,   true,  4, 'Large buildings, multiple floors, commercial facilities',         NULL, NULL, '15,000+ sq ft');

SELECT _vega_rule('office', 'restroom.included', 'Restrooms included in the price', 'fixed',     2,  false, 90, NULL, NULL, NULL, NULL);
SELECT _vega_rule('office', 'restroom.extra',    'Per additional restroom',         'surcharge', 25, false, 91, NULL, NULL, NULL, NULL);

SELECT _vega_rule('office', 'service_type.standard', 'Standard Cleaning', 'multiplier', 1.0, false, 1,
    'Regular maintenance cleaning for daily operations',
    ARRAY['Vacuuming & mopping floors','Dusting surfaces & desks','Trash removal','Restroom sanitization','Kitchen/break room cleaning'], '2-3 hours', NULL);
SELECT _vega_rule('office', 'service_type.deep', 'Deep Cleaning', 'multiplier', 1.5, false, 2,
    'Thorough cleaning for a refreshed workspace',
    ARRAY['All Standard Cleaning services','Carpet deep cleaning','Window interior cleaning','Upholstery cleaning','High dusting (vents, lights)','Baseboard cleaning'], '4-6 hours', NULL);
SELECT _vega_rule('office', 'service_type.disinfection', 'Sanitization & Disinfection', 'multiplier', 1.8, false, 3,
    'EPA-approved disinfection for health safety',
    ARRAY['All Standard Cleaning services','EPA-approved disinfectants','High-touch surface sanitization','Air purification treatment','Certificate of completion'], '3-5 hours', NULL, 'service_type.sanitization');
SELECT _vega_rule('office', 'service_type.moveinout', 'Move-In/Move-Out', 'multiplier', 2.0, false, 4,
    'Complete cleaning for office transitions',
    ARRAY['All Deep Cleaning services','Wall spot cleaning','Light fixture cleaning','Inside cabinet cleaning','Floor waxing/polishing','Final walkthrough inspection'], '6-8 hours', NULL);

SELECT _vega_rule('office', 'extra.carpet',      'Carpet Shampooing',            'surcharge', 150, false, 1, 'Deep extraction cleaning for all carpeted areas', NULL, NULL, NULL, 'extra.carpets');
SELECT _vega_rule('office', 'extra.windows',     'Window Cleaning (Interior)',   'surcharge', 75,  false, 2, 'Streak-free cleaning of all interior windows', NULL, NULL, NULL);
SELECT _vega_rule('office', 'extra.upholstery',  'Upholstery Cleaning',          'surcharge', 100, false, 3, 'Clean office chairs and fabric furniture', NULL, NULL, NULL);
SELECT _vega_rule('office', 'extra.floor',       'Floor Waxing & Polishing',     'surcharge', 200, false, 4, 'Professional wax and polish for hard floors', NULL, NULL, NULL);
SELECT _vega_rule('office', 'extra.hvac',        'HVAC Vent Cleaning',           'surcharge', 125, false, 5, 'Clean air vents and replace filters', NULL, NULL, NULL);
SELECT _vega_rule('office', 'extra.electronics', 'Electronics Sanitization',     'surcharge', 50,  false, 6, 'Safe cleaning of keyboards, phones, and screens', NULL, NULL, NULL);
SELECT _vega_rule('office', 'extra.supplies',    'Restocking Supplies',          'surcharge', 40,  false, 7, 'Restock paper towels, soap, and toilet paper', NULL, NULL, NULL);
SELECT _vega_rule('office', 'extra.recycling',   'Recycling Management',         'surcharge', 35,  false, 8, 'Sort and manage recyclable materials', NULL, NULL, NULL);
SELECT _vega_rule_off('office', ARRAY['extra.kitchen', 'extra.restrooms']);

DROP FUNCTION _vega_rule(text, text, text, text, numeric, boolean, int, text, text[], text, text, text);
DROP FUNCTION _vega_rule_off(text, text[]);

INSERT INTO schema_migrations (version) VALUES ('011_ui_pricing_alignment') ON CONFLICT DO NOTHING;
