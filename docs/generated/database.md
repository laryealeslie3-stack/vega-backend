# Database reference

> Generated from a PostgreSQL with every migration applied (schema `vega`), by `npm run docs:gen` — do not edit by hand.
> 44 tables · 15 views · 158 `fn_*` functions · migrations: 001_schema, 002_auth_functions, 003_vendor_catalog, 004_ui_alignment, 005_service_boy_basics, 006_bookings_core, 007_dashboards_store, 008_customer_extras, 009_pricing_text_and_vendor_overrides, 010_vendor_approval_and_area_delete, 011_ui_pricing_alignment, 012_app_fields, 013_customer_actions_and_admin, 014_earnings_notifications_chat.

Legend: **in use** = read or written by the current API; **reserved** = created up front for a later module (payments, chat, reviews, ...), no endpoint touches it yet.

## Identity and customer data

```mermaid
erDiagram
  users {
    uuid id PK
    text email
    text name
    text role
    text status
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
  }
  password_resets {
    uuid id PK
    uuid user_id FK
  }
  device_tokens {
    uuid id PK
    uuid user_id FK
  }
  addresses {
    uuid id PK
    uuid user_id FK
  }
  quote_requests {
    uuid id PK
    uuid user_id FK
    uuid category_id FK
    text status
  }
  categories {
    uuid id PK
  }
  users ||--o{ refresh_tokens : "user_id"
  users ||--o{ password_resets : "user_id"
  users ||--o{ device_tokens : "user_id"
  users ||--o{ addresses : "user_id"
  categories ||--o{ quote_requests : "category_id"
  users ||--o{ quote_requests : "user_id"
```

| Table | Status | Columns |
|---|---|---|
| `users` | in use | 17 |
| `refresh_tokens` | in use | 7 |
| `password_resets` | in use | 6 |
| `device_tokens` | in use | 5 |
| `addresses` | in use | 13 |
| `quote_requests` | in use | 10 |

## Vendors, catalogue and team

```mermaid
erDiagram
  vendors {
    uuid id PK
    uuid user_id FK
    text status
    uuid reviewed_by FK
  }
  vendor_documents {
    uuid id PK
    uuid vendor_id FK
  }
  vendor_categories {
    uuid vendor_id PK,FK
    uuid category_id PK,FK
  }
  vendor_areas {
    uuid vendor_id PK,FK
    uuid area_id PK,FK
  }
  service_areas {
    uuid id PK
    text name
  }
  categories {
    uuid id PK
    text name
    text slug
  }
  services {
    uuid id PK
    uuid vendor_id FK
    uuid category_id FK
    text name
    text status
  }
  service_area_map {
    uuid service_id PK,FK
    uuid area_id PK,FK
  }
  service_requests {
    uuid id PK
    uuid vendor_id FK
    uuid category_id FK
    text status
    uuid reviewed_by FK
    uuid service_id FK
  }
  service_boys {
    uuid id PK
    uuid user_id FK
    uuid vendor_id FK
  }
  vendor_availability {
    uuid id PK
    uuid vendor_id FK
  }
  vendor_time_off {
    uuid id PK
    uuid vendor_id FK
  }
  users {
    uuid id PK
  }
  users ||--o{ vendors : "reviewed_by"
  users ||--o{ vendors : "user_id"
  vendors ||--o{ vendor_documents : "vendor_id"
  categories ||--o{ vendor_categories : "category_id"
  vendors ||--o{ vendor_categories : "vendor_id"
  service_areas ||--o{ vendor_areas : "area_id"
  vendors ||--o{ vendor_areas : "vendor_id"
  categories ||--o{ services : "category_id"
  vendors ||--o{ services : "vendor_id"
  service_areas ||--o{ service_area_map : "area_id"
  services ||--o{ service_area_map : "service_id"
  categories ||--o{ service_requests : "category_id"
  users ||--o{ service_requests : "reviewed_by"
  services ||--o{ service_requests : "service_id"
  vendors ||--o{ service_requests : "vendor_id"
  users ||--o{ service_boys : "user_id"
  vendors ||--o{ service_boys : "vendor_id"
  vendors ||--o{ vendor_availability : "vendor_id"
  vendors ||--o{ vendor_time_off : "vendor_id"
```

| Table | Status | Columns |
|---|---|---|
| `vendors` | in use | 27 |
| `vendor_documents` | reserved | 5 |
| `vendor_categories` | in use | 2 |
| `vendor_areas` | in use | 5 |
| `service_areas` | in use | 11 |
| `categories` | in use | 10 |
| `services` | in use | 16 |
| `service_area_map` | in use | 2 |
| `service_requests` | in use | 17 |
| `service_boys` | in use | 15 |
| `vendor_availability` | reserved | 5 |
| `vendor_time_off` | reserved | 5 |

## Pricing and settings

```mermaid
erDiagram
  pricing_rules {
    uuid id PK
    uuid category_id FK
    text rule_key
  }
  vendor_pricing_overrides {
    uuid vendor_id PK,FK
    uuid category_id PK,FK
    text rule_key PK
  }
  platform_settings {
    text key PK
  }
  promotions {
    uuid id PK
    text code
    uuid category_id FK
  }
  promo_redemptions {
    uuid id PK
    uuid promotion_id FK
    uuid user_id FK
  }
  categories {
    uuid id PK
  }
  vendors {
    uuid id PK
  }
  users {
    uuid id PK
  }
  categories ||--o{ pricing_rules : "category_id"
  categories ||--o{ vendor_pricing_overrides : "category_id"
  vendors ||--o{ vendor_pricing_overrides : "vendor_id"
  categories ||--o{ promotions : "category_id"
  promotions ||--o{ promo_redemptions : "promotion_id"
  users ||--o{ promo_redemptions : "user_id"
```

| Table | Status | Columns |
|---|---|---|
| `pricing_rules` | in use | 15 |
| `vendor_pricing_overrides` | in use | 10 |
| `platform_settings` | in use | 3 |
| `promotions` | reserved | 13 |
| `promo_redemptions` | reserved | 5 |

## Bookings

```mermaid
erDiagram
  bookings {
    uuid id PK
    text code
    uuid user_id FK
    uuid vendor_id FK
    uuid service_id FK
    uuid service_boy_id FK
    timestamptz scheduled_at
    numeric total
    text status
    uuid cancelled_by FK
    uuid category_id FK
  }
  booking_items {
    uuid id PK
    uuid booking_id FK
  }
  booking_events {
    uuid id PK
    uuid booking_id FK
    uuid actor_id FK
  }
  job_media {
    uuid id PK
    uuid booking_id FK
    uuid created_by FK
  }
  job_notes {
    uuid id PK
    uuid booking_id FK
    uuid author_id FK
  }
  job_issues {
    uuid id PK
    uuid booking_id FK
    uuid reported_by FK
  }
  reviews {
    uuid id PK
    uuid booking_id FK
    uuid user_id FK
    uuid vendor_id FK
    uuid service_id FK
    uuid service_boy_id FK
  }
  users {
    uuid id PK
  }
  categories {
    uuid id PK
  }
  service_boys {
    uuid id PK
  }
  services {
    uuid id PK
  }
  vendors {
    uuid id PK
  }
  users ||--o{ bookings : "cancelled_by"
  categories ||--o{ bookings : "category_id"
  service_boys ||--o{ bookings : "service_boy_id"
  services ||--o{ bookings : "service_id"
  users ||--o{ bookings : "user_id"
  vendors ||--o{ bookings : "vendor_id"
  bookings ||--o{ booking_items : "booking_id"
  users ||--o{ booking_events : "actor_id"
  bookings ||--o{ booking_events : "booking_id"
  bookings ||--o{ job_media : "booking_id"
  users ||--o{ job_media : "created_by"
  users ||--o{ job_notes : "author_id"
  bookings ||--o{ job_notes : "booking_id"
  bookings ||--o{ job_issues : "booking_id"
  users ||--o{ job_issues : "reported_by"
  bookings ||--o{ reviews : "booking_id"
  service_boys ||--o{ reviews : "service_boy_id"
  services ||--o{ reviews : "service_id"
  users ||--o{ reviews : "user_id"
  vendors ||--o{ reviews : "vendor_id"
```

| Table | Status | Columns |
|---|---|---|
| `bookings` | in use | 34 |
| `booking_items` | in use | 5 |
| `booking_events` | in use | 7 |
| `job_media` | reserved | 6 |
| `job_notes` | in use | 5 |
| `job_issues` | reserved | 5 |
| `reviews` | reserved | 9 |

## Money, communication and audit (mostly reserved)

```mermaid
erDiagram
  wallets {
    uuid user_id PK,FK
  }
  wallet_transactions {
    uuid id PK
    uuid user_id FK
  }
  payments {
    uuid id PK
    uuid booking_id FK
    uuid user_id FK
    text status
  }
  payouts {
    uuid id PK
    uuid recipient_id FK
    text status
  }
  earnings {
    uuid id PK
    uuid booking_id FK
    uuid vendor_id FK
    uuid service_boy_id FK
    text status
    uuid payout_id FK
  }
  stripe_events {
    text event_id PK
  }
  conversations {
    uuid id PK
    uuid booking_id FK
  }
  messages {
    uuid id PK
    uuid conversation_id FK
    uuid sender_id FK
  }
  complaints {
    uuid id PK
    uuid booking_id FK
    uuid raised_by FK
    text status
    uuid resolved_by FK
  }
  notifications {
    uuid id PK
    uuid user_id FK
  }
  admin_audit_log {
    uuid id PK
    uuid admin_id FK
  }
  users {
    uuid id PK
  }
  bookings {
    uuid id PK
  }
  service_boys {
    uuid id PK
  }
  vendors {
    uuid id PK
  }
  users ||--o{ wallets : "user_id"
  users ||--o{ wallet_transactions : "user_id"
  bookings ||--o{ payments : "booking_id"
  users ||--o{ payments : "user_id"
  users ||--o{ payouts : "recipient_id"
  bookings ||--o{ earnings : "booking_id"
  payouts ||--o{ earnings : "payout_id"
  service_boys ||--o{ earnings : "service_boy_id"
  vendors ||--o{ earnings : "vendor_id"
  bookings ||--o{ conversations : "booking_id"
  conversations ||--o{ messages : "conversation_id"
  users ||--o{ messages : "sender_id"
  bookings ||--o{ complaints : "booking_id"
  users ||--o{ complaints : "raised_by"
  users ||--o{ complaints : "resolved_by"
  users ||--o{ notifications : "user_id"
  users ||--o{ admin_audit_log : "admin_id"
```

| Table | Status | Columns |
|---|---|---|
| `wallets` | reserved | 3 |
| `wallet_transactions` | reserved | 7 |
| `payments` | reserved | 12 |
| `payouts` | reserved | 9 |
| `earnings` | reserved | 11 |
| `stripe_events` | reserved | 3 |
| `conversations` | reserved | 3 |
| `messages` | reserved | 6 |
| `complaints` | reserved | 11 |
| `notifications` | reserved | 8 |
| `admin_audit_log` | in use | 7 |

## Other tables

- `favorite_vendors`
- `schema_migrations`
- `uploads`

## Views (typed row shapes returned by functions)

- `v_addresses`
- `v_areas`
- `v_bookings`
- `v_categories`
- `v_chat_messages`
- `v_pricing_rules`
- `v_quote_requests`
- `v_reviews`
- `v_service_boys`
- `v_service_requests`
- `v_services_full`
- `v_users_admin`
- `v_vendor_locations`
- `v_vendors_admin`
- `v_vendors_public`

## Function catalogue

All data access goes through these functions (see DESIGN.md for the conventions).

| Function | Arguments | Returns |
|---|---|---|
| `fn_address_create` | `p_user_id uuid, p_label text, p_address text, p_landmark text, p_city text, p_state text, p_pincode text, p_latitude numeric, p_longitude...` | `SETOF vega.v_addresses` |
| `fn_address_delete` | `p_user_id uuid, p_id uuid` | `void` |
| `fn_address_update` | `p_user_id uuid, p_id uuid, p_label text, p_address text, p_landmark text, p_city text, p_state text, p_pincode text, p_latitude numeric, ...` | `SETOF vega.v_addresses` |
| `fn_addresses` | `p_user_id uuid` | `SETOF vega.v_addresses` |
| `fn_admin_booking_cancel` | `p_admin_id uuid, p_id uuid, p_reason text` | `SETOF vega.v_bookings` |
| `fn_admin_booking_complete` | `p_admin_id uuid, p_id uuid, p_notes text` | `SETOF vega.v_bookings` |
| `fn_admin_booking_counts` | `` | `TABLE(status text, total integer)` |
| `fn_admin_booking_reassign` | `p_admin_id uuid, p_id uuid, p_vendor_id uuid, p_service_boy_id uuid, p_notes text` | `SETOF vega.v_bookings` |
| `fn_admin_booking_restart` | `p_admin_id uuid, p_id uuid, p_notes text` | `SETOF vega.v_bookings` |
| `fn_admin_bookings` | `p_status text, p_search text, p_vendor_id uuid, p_limit integer, p_offset integer` | `SETOF vega.v_bookings` |
| `fn_admin_dashboard_stats` | `p_tz text` | `TABLE(total_vendors integer, pending_vendors integer, active_vendors integer, total_customers integer, total_service_boys integer, total_...` |
| `fn_admin_pricing_for_slug` | `p_slug text` | `SETOF vega.v_pricing_rules` |
| `fn_admin_pricing_upsert` | `p_admin_id uuid, p_slug text, p_rule_key text, p_label text, p_rule_type text, p_value numeric, p_requires_quote boolean, p_description t...` | `SETOF vega.v_pricing_rules` |
| `fn_admin_quote_requests` | `p_status text, p_limit integer, p_offset integer` | `SETOF vega.v_quote_requests` |
| `fn_admin_service_boy_set_status` | `p_id uuid, p_admin_id uuid, p_status text` | `SETOF vega.v_service_boys` |
| `fn_admin_service_request_review` | `p_id uuid, p_admin_id uuid, p_approve boolean, p_reason text` | `SETOF vega.v_service_requests` |
| `fn_admin_service_requests` | `p_status text, p_search text, p_limit integer, p_offset integer` | `SETOF vega.v_service_requests` |
| `fn_admin_services` | `p_category_id uuid, p_vendor_id uuid, p_status text, p_search text, p_limit integer, p_offset integer` | `SETOF vega.v_services_full` |
| `fn_admin_user_get` | `p_id uuid` | `SETOF vega.v_users_admin` |
| `fn_admin_user_set_status` | `p_id uuid, p_admin_id uuid, p_status text` | `SETOF vega.v_users_admin` |
| `fn_admin_users` | `p_search text, p_status text, p_limit integer, p_offset integer` | `SETOF vega.v_users_admin` |
| `fn_admin_vendor_create` | `p_admin_id uuid, p_email text, p_password_hash text, p_owner_name text, p_phone text, p_business_name text, p_description text, p_categor...` | `TABLE(user_id uuid, vendor_id uuid)` |
| `fn_area_create` | `p_name text, p_city text, p_state text, p_pincode text, p_latitude numeric, p_longitude numeric, p_radius numeric` | `SETOF vega.v_areas` |
| `fn_area_delete` | `p_id uuid, p_admin_id uuid` | `void` |
| `fn_area_for_point` | `p_latitude numeric, p_longitude numeric` | `TABLE(area_id uuid, area_name text, city text, state text, distance_km numeric)` |
| `fn_area_toggle` | `p_id uuid` | `SETOF vega.v_areas` |
| `fn_area_update` | `p_id uuid, p_name text, p_city text, p_state text, p_pincode text, p_latitude numeric, p_longitude numeric, p_radius numeric` | `SETOF vega.v_areas` |
| `fn_areas` | `p_only_active boolean, p_search text` | `SETOF vega.v_areas` |
| `fn_assert_vendor_selection` | `p_category_ids uuid[], p_area_ids uuid[]` | `void` |
| `fn_booking_create` | `p_user_id uuid, p_category_id uuid, p_vendor_id uuid, p_service_name text, p_service_details text, p_scheduled_at timestamp with time zon...` | `SETOF vega.v_bookings` |
| `fn_booking_customer_cancel` | `p_user_id uuid, p_id uuid, p_reason text` | `SETOF vega.v_bookings` |
| `fn_booking_earning_insert` | `b vega.bookings` | `void` |
| `fn_booking_earning_trigger` | `` | `trigger` |
| `fn_booking_event` | `p_booking_id uuid, p_from text, p_to text, p_actor uuid, p_note text` | `void` |
| `fn_booking_get` | `p_id uuid, p_user_id uuid, p_vendor_id uuid, p_service_boy_user_id uuid` | `SETOF vega.v_bookings` |
| `fn_booking_reschedule` | `p_user_id uuid, p_id uuid, p_scheduled_at timestamp with time zone` | `SETOF vega.v_bookings` |
| `fn_booking_review_create` | `p_user_id uuid, p_id uuid, p_rating integer, p_comment text` | `SETOF vega.v_bookings` |
| `fn_catalog_service` | `p_service_id uuid` | `SETOF vega.v_services_full` |
| `fn_catalog_services` | `p_category_id uuid, p_search text, p_area_id uuid, p_sort text, p_limit integer, p_offset integer` | `SETOF vega.v_services_full` |
| `fn_catalog_vendor_extras` | `p_id uuid` | `TABLE(phone text, categories jsonb, service_areas jsonb, services jsonb)` |
| `fn_catalog_vendor_get` | `p_id uuid` | `SETOF vega.v_vendors_public` |
| `fn_catalog_vendors` | `p_area_id uuid, p_category_id uuid, p_search text, p_limit integer, p_offset integer` | `SETOF vega.v_vendors_public` |
| `fn_categories` | `p_only_active boolean` | `SETOF vega.v_categories` |
| `fn_category_create` | `p_name text, p_description text, p_icon text, p_color text, p_sort_order integer` | `SETOF vega.v_categories` |
| `fn_category_delete` | `p_id uuid` | `void` |
| `fn_category_update` | `p_id uuid, p_name text, p_description text, p_icon text, p_color text, p_sort_order integer, p_is_active boolean` | `SETOF vega.v_categories` |
| `fn_chat_access` | `p_user_id uuid, p_booking_id uuid` | `vega.bookings` |
| `fn_chat_messages` | `p_user_id uuid, p_booking_id uuid, p_after timestamp with time zone, p_limit integer` | `SETOF vega.v_chat_messages` |
| `fn_chat_send` | `p_user_id uuid, p_booking_id uuid, p_body text` | `SETOF vega.v_chat_messages` |
| `fn_customer_stats` | `p_user_id uuid` | `TABLE(total_bookings integer, active_bookings integer, completed_bookings integer, cancelled_bookings integer, favorite_vendors integer, ...` |
| `fn_device_token_upsert` | `p_user_id uuid, p_token text, p_platform text` | `void` |
| `fn_distance_km` | `lat1 numeric, lon1 numeric, lat2 numeric, lon2 numeric` | `numeric` |
| `fn_favorite_add` | `p_user_id uuid, p_vendor_id uuid` | `void` |
| `fn_favorite_remove` | `p_user_id uuid, p_vendor_id uuid` | `void` |
| `fn_favorite_vendors` | `p_user_id uuid, p_limit integer, p_offset integer` | `SETOF vega.v_vendors_public` |
| `fn_lock_job` | `p_user_id uuid, p_id uuid` | `vega.bookings` |
| `fn_notification_read` | `p_user_id uuid, p_id uuid` | `SETOF vega.notifications` |
| `fn_notifications` | `p_user_id uuid, p_only_unread boolean, p_limit integer, p_offset integer` | `SETOF vega.notifications` |
| `fn_notifications_read_all` | `p_user_id uuid` | `integer` |
| `fn_notifications_unread_count` | `p_user_id uuid` | `integer` |
| `fn_notify` | `p_user_id uuid, p_type text, p_title text, p_body text, p_data jsonb` | `void` |
| `fn_notify_admins` | `p_type text, p_title text, p_body text, p_data jsonb` | `void` |
| `fn_notify_booking` | `` | `trigger` |
| `fn_notify_chat_message` | `` | `trigger` |
| `fn_notify_review` | `` | `trigger` |
| `fn_notify_service_request` | `` | `trigger` |
| `fn_notify_vendor_application` | `` | `trigger` |
| `fn_password_reset_complete` | `p_token_hash text, p_password_hash text` | `boolean` |
| `fn_password_reset_create` | `p_user_id uuid, p_token_hash text, p_expires_at timestamp with time zone` | `void` |
| `fn_period_start` | `p_period text, p_tz text` | `timestamp with time zone` |
| `fn_platform_setting_set` | `p_admin_id uuid, p_key text, p_value jsonb` | `void` |
| `fn_platform_settings` | `` | `TABLE(key text, value jsonb)` |
| `fn_pricing_for_slug` | `p_slug text` | `SETOF vega.v_pricing_rules` |
| `fn_quote_request_create` | `p_user_id uuid, p_square_footage text, p_floors integer, p_restrooms integer, p_special text, p_contact_method text, p_category text` | `SETOF vega.v_quote_requests` |
| `fn_refresh_token_create` | `p_user_id uuid, p_token_hash text, p_family_id uuid, p_expires_at timestamp with time zone` | `void` |
| `fn_refresh_token_revoke` | `p_token_hash text` | `void` |
| `fn_refresh_token_rotate` | `p_old_hash text, p_new_hash text, p_expires_at timestamp with time zone` | `TABLE(status text, user_id uuid)` |
| `fn_service_boy_create` | `p_vendor_id uuid, p_email text, p_password_hash text, p_name text, p_phone text` | `SETOF vega.v_service_boys` |
| `fn_service_boy_delete` | `p_vendor_id uuid, p_id uuid` | `void` |
| `fn_service_boy_earnings` | `p_user_id uuid, p_period text, p_tz text` | `TABLE(total numeric, jobs integer, pending numeric)` |
| `fn_service_boy_earnings_days` | `p_user_id uuid, p_period text, p_tz text` | `TABLE(day date, jobs integer, amount numeric)` |
| `fn_service_boy_earnings_recent` | `p_user_id uuid, p_limit integer` | `TABLE(booking_id uuid, booking_code text, service_name text, amount numeric, completed_at timestamp with time zone, status text)` |
| `fn_service_boy_extra_stats` | `p_user_id uuid, p_tz text` | `TABLE(today_completed integer, week_jobs integer, month_jobs integer, today_earnings numeric, week_earnings numeric, month_earnings numeric)` |
| `fn_service_boy_get` | `p_id uuid, p_vendor_id uuid` | `SETOF vega.v_service_boys` |
| `fn_service_boy_get_by_user` | `p_user_id uuid` | `SETOF vega.v_service_boys` |
| `fn_service_boy_job_accept` | `p_user_id uuid, p_id uuid` | `SETOF vega.v_bookings` |
| `fn_service_boy_job_complete` | `p_user_id uuid, p_id uuid, p_signature text, p_notes text` | `SETOF vega.v_bookings` |
| `fn_service_boy_job_decline` | `p_user_id uuid, p_id uuid` | `SETOF vega.v_bookings` |
| `fn_service_boy_job_status` | `p_user_id uuid, p_id uuid, p_status text` | `SETOF vega.v_bookings` |
| `fn_service_boy_jobs` | `p_user_id uuid, p_scope text, p_limit integer, p_offset integer` | `SETOF vega.v_bookings` |
| `fn_service_boy_reviews` | `p_user_id uuid, p_limit integer, p_offset integer` | `SETOF vega.v_reviews` |
| `fn_service_boy_set_extra` | `p_user_id uuid, p_service_area text, p_working_hours text` | `void` |
| `fn_service_boy_set_online` | `p_user_id uuid, p_is_online boolean` | `SETOF vega.v_service_boys` |
| `fn_service_boy_stats` | `p_user_id uuid` | `TABLE(total_jobs integer, completed_jobs integer, pending_jobs integer, today_jobs integer, average_rating numeric, total_reviews integer)` |
| `fn_service_boy_update` | `p_vendor_id uuid, p_id uuid, p_name text, p_phone text, p_status text` | `SETOF vega.v_service_boys` |
| `fn_service_boy_update_location` | `p_user_id uuid, p_latitude numeric, p_longitude numeric` | `void` |
| `fn_service_boy_update_profile` | `p_user_id uuid, p_name text, p_phone text, p_avatar_url text` | `SETOF vega.v_service_boys` |
| `fn_service_boys` | `p_vendor_id uuid, p_status text, p_search text, p_limit integer, p_offset integer` | `SETOF vega.v_service_boys` |
| `fn_service_request_create` | `p_vendor_id uuid, p_category_id uuid, p_service_name text, p_description text, p_price numeric, p_duration integer, p_area_ids uuid[]` | `SETOF vega.v_service_requests` |
| `fn_service_request_get` | `p_id uuid, p_vendor_id uuid` | `SETOF vega.v_service_requests` |
| `fn_service_request_resubmit` | `p_vendor_id uuid, p_id uuid` | `SETOF vega.v_service_requests` |
| `fn_set_updated_at` | `` | `trigger` |
| `fn_status_list` | `p_status text` | `text[]` |
| `fn_upload_create` | `p_owner_id uuid, p_file_name text, p_content_type text, p_data bytea` | `TABLE(id uuid, file_name text, content_type text, size integer)` |
| `fn_upload_delete` | `p_owner_id uuid, p_id uuid` | `void` |
| `fn_upload_get` | `p_id uuid` | `TABLE(content_type text, file_name text, data bytea)` |
| `fn_user_bookings` | `p_user_id uuid, p_tab text, p_limit integer, p_offset integer` | `SETOF vega.v_bookings` |
| `fn_user_create` | `p_email text, p_password_hash text, p_name text, p_phone text, p_role text, p_google_id text, p_avatar_url text, p_email_verified boolean...` | `SETOF vega.users` |
| `fn_user_get_by_email` | `p_email text` | `SETOF vega.users` |
| `fn_user_get_by_google_id` | `p_google_id text` | `SETOF vega.users` |
| `fn_user_get_by_id` | `p_user_id uuid` | `SETOF vega.users` |
| `fn_user_get_location` | `p_user_id uuid` | `TABLE(latitude numeric, longitude numeric, updated_at timestamp with time zone)` |
| `fn_user_link_google` | `p_user_id uuid, p_google_id text, p_avatar_url text` | `SETOF vega.users` |
| `fn_user_quote_requests` | `p_user_id uuid` | `SETOF vega.v_quote_requests` |
| `fn_user_set_location` | `p_user_id uuid, p_latitude numeric, p_longitude numeric` | `TABLE(latitude numeric, longitude numeric, updated_at timestamp with time zone)` |
| `fn_user_set_password` | `p_user_id uuid, p_password_hash text, p_revoke_sessions boolean` | `void` |
| `fn_user_update_preferences` | `p_user_id uuid, p_preferences jsonb` | `SETOF vega.users` |
| `fn_user_update_profile` | `p_user_id uuid, p_name text, p_phone text, p_avatar_url text` | `SETOF vega.users` |
| `fn_vendor_apply` | `p_email text, p_password_hash text, p_owner_name text, p_phone text, p_business_name text, p_description text, p_years_in_business intege...` | `TABLE(user_id uuid, vendor_id uuid)` |
| `fn_vendor_apply_with_area` | `p_email text, p_password_hash text, p_owner_name text, p_phone text, p_business_name text, p_description text, p_years_in_business intege...` | `TABLE(user_id uuid, vendor_id uuid)` |
| `fn_vendor_assignable_boys` | `p_vendor_id uuid, p_booking_id uuid` | `TABLE(id uuid, name text, phone text, avatar text, is_online boolean, rating numeric, availability text)` |
| `fn_vendor_availability` | `p_vendor_id uuid, p_date date` | `TABLE(slot text, starts_at timestamp with time zone, available boolean)` |
| `fn_vendor_booking_accept` | `p_vendor_id uuid, p_id uuid, p_actor uuid` | `SETOF vega.v_bookings` |
| `fn_vendor_booking_assign` | `p_vendor_id uuid, p_id uuid, p_actor uuid, p_service_boy_id uuid` | `SETOF vega.v_bookings` |
| `fn_vendor_booking_counts` | `p_vendor_id uuid` | `TABLE(status text, total integer)` |
| `fn_vendor_booking_reject` | `p_vendor_id uuid, p_id uuid, p_actor uuid, p_reason text` | `SETOF vega.v_bookings` |
| `fn_vendor_bookings` | `p_vendor_id uuid, p_status text, p_limit integer, p_offset integer` | `SETOF vega.v_bookings` |
| `fn_vendor_dashboard` | `p_vendor_id uuid` | `TABLE(is_store_open boolean, total_services integer, total_locations integer, total_service_boys integer, total_bookings integer, pending...` |
| `fn_vendor_document_add` | `p_vendor_id uuid, p_url text, p_doc_type text` | `SETOF vega.vendor_documents` |
| `fn_vendor_document_delete` | `p_vendor_id uuid, p_id uuid` | `void` |
| `fn_vendor_documents` | `p_vendor_id uuid` | `SETOF vega.vendor_documents` |
| `fn_vendor_earnings` | `p_vendor_id uuid, p_period text, p_tz text` | `TABLE(gross numeric, platform_cut numeric, service_boy_amount numeric, net numeric, jobs integer, pending numeric)` |
| `fn_vendor_earnings_days` | `p_vendor_id uuid, p_period text, p_tz text` | `TABLE(day date, jobs integer, amount numeric)` |
| `fn_vendor_effective_pricing` | `p_slug text, p_vendor_ids uuid[]` | `TABLE(vendor_id uuid, category_id uuid, category_name text, rule_key text, label text, rule_type text, value numeric, platform_value nume...` |
| `fn_vendor_get_by_id` | `p_vendor_id uuid` | `SETOF vega.v_vendors_admin` |
| `fn_vendor_get_by_user` | `p_user_id uuid` | `SETOF vega.v_vendors_admin` |
| `fn_vendor_location_add` | `p_vendor_id uuid, p_name text, p_city text, p_state text, p_pincode text, p_latitude numeric, p_longitude numeric, p_radius numeric` | `SETOF vega.v_vendor_locations` |
| `fn_vendor_location_delete` | `p_vendor_id uuid, p_area_id uuid` | `void` |
| `fn_vendor_location_toggle` | `p_vendor_id uuid, p_area_id uuid` | `SETOF vega.v_vendor_locations` |
| `fn_vendor_location_update` | `p_vendor_id uuid, p_area_id uuid, p_radius numeric` | `SETOF vega.v_vendor_locations` |
| `fn_vendor_locations` | `p_vendor_id uuid` | `SETOF vega.v_vendor_locations` |
| `fn_vendor_pricing_reset` | `p_vendor_id uuid, p_slug text, p_rule_key text` | `void` |
| `fn_vendor_pricing_set` | `p_vendor_id uuid, p_slug text, p_rule_key text, p_value numeric, p_description text, p_included text[], p_duration_label text, p_examples...` | `void` |
| `fn_vendor_recent_bookings` | `p_vendor_id uuid, p_limit integer` | `SETOF vega.v_bookings` |
| `fn_vendor_review` | `p_vendor_id uuid, p_admin_id uuid, p_action text, p_reason text, p_commission_rate numeric, p_notes text` | `SETOF vega.v_vendors_admin` |
| `fn_vendor_review_summary` | `p_vendor_id uuid` | `TABLE(average_rating numeric, total_reviews integer, five integer, four integer, three integer, two integer, one integer)` |
| `fn_vendor_reviews` | `p_vendor_id uuid, p_sort text, p_limit integer, p_offset integer` | `SETOF vega.v_reviews` |
| `fn_vendor_service_boy_location` | `p_vendor_id uuid, p_service_boy_id uuid` | `TABLE(latitude numeric, longitude numeric, updated_at timestamp with time zone, is_online boolean)` |
| `fn_vendor_service_delete` | `p_vendor_id uuid, p_service_id uuid` | `void` |
| `fn_vendor_service_requests` | `p_vendor_id uuid, p_status text` | `SETOF vega.v_service_requests` |
| `fn_vendor_service_toggle` | `p_vendor_id uuid, p_service_id uuid` | `SETOF vega.v_services_full` |
| `fn_vendor_service_update` | `p_vendor_id uuid, p_service_id uuid, p_name text, p_description text, p_price numeric, p_duration integer, p_area_ids uuid[]` | `SETOF vega.v_services_full` |
| `fn_vendor_services` | `p_vendor_id uuid` | `SETOF vega.v_services_full` |
| `fn_vendor_set_operating_hours` | `p_vendor_id uuid, p_hours text` | `void` |
| `fn_vendor_set_store_open` | `p_vendor_id uuid, p_is_open boolean` | `boolean` |
| `fn_vendor_update_profile` | `p_vendor_id uuid, p_business_name text, p_owner_name text, p_phone text, p_description text, p_years_in_business integer` | `SETOF vega.v_vendors_admin` |
| `fn_vendors_admin` | `p_status text, p_search text, p_limit integer, p_offset integer` | `SETOF vega.v_vendors_admin` |
| `fn_vendors_for_booking` | `p_category_id uuid, p_area_id uuid` | `SETOF vega.v_vendors_public` |
