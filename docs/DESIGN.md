# Vega Backend — Design

How the system is specified: API conventions, roles, authentication, data model, domain rules and database-function conventions.
See [ARCHITECTURE.md](./ARCHITECTURE.md) for structure and [WORKFLOWS.md](./WORKFLOWS.md) for step-by-step flows.
Generated, always-current references: [endpoint catalogue](./generated/endpoints.md) · [database reference](./generated/database.md) · live Swagger UI at `/docs`.

## 1. API conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` (health check at `/health`, Swagger at `/docs`) |
| Format | JSON in, JSON out. **Every** response has a body (the mobile client parses all of them) |
| Success body | The plain resource — **no envelope**. Lists are plain arrays. Example: login returns `{ user, token, refreshToken }` |
| Error body | Always `{ "message": string, "code": string, "errors"?: { field: string[] } }` |
| Verbs | `GET` read · `POST` create / action · `PUT` replace-or-edit · `PATCH` state change or toggle · `DELETE` remove |
| Naming | Prefix by portal: `/vendor/*`, `/service-boy/*`, `/admin/*`; customer endpoints are unprefixed (`/bookings`, `/me/*`) |
| Pagination | `?page=1&limit=50` (limit max 100) on list endpoints; no envelope, the array is returned |
| Filtering | Query parameters, e.g. `?status=pending&search=acme` |
| Identifiers | UUIDs. Bookings also have a human code `VOP########` |
| Dates and times | ISO 8601 timestamps (UTC). Convenience fields `scheduledDate` / `scheduledTime` are rendered in the platform time zone |
| Money | USD, numbers with two decimals. Prices, tax and total are exact to the cent, so the lines of a quote always add up |
| Idempotency | `Idempotency-Key` header on `POST /bookings` |
| Documentation | OpenAPI 3 generated from the route schemas |

### 1.1 Error codes

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Body/query/params failed validation; `errors` lists messages per field |
| 400 | `BAD_REQUEST`, `INVALID_OPTION`, `QUOTE_REQUIRED` | Rule or option problem (e.g. an unknown price option, an option that needs a custom quote) |
| 401 | `UNAUTHORIZED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`, `INVALID_GOOGLE_TOKEN` | Not signed in or wrong credentials |
| 403 | `FORBIDDEN`, `ROLE_MISMATCH`, `ACCOUNT_DISABLED`, `VENDOR_PENDING`, `VENDOR_REJECTED`, `VENDOR_SUSPENDED` | Signed in but not allowed |
| 404 | `NOT_FOUND` | No such record (also used when the record belongs to someone else) |
| 409 | `CONFLICT`, `EMAIL_TAKEN`, `OPTION_UNAVAILABLE` | State conflict (e.g. slot full, wrong status for the action, duplicate) |
| 429 | `RATE_LIMITED` | Too many requests |
| 503 | `GOOGLE_NOT_CONFIGURED` | Feature not configured on this server |
| 503 | `DATABASE_UNAVAILABLE` | The database cannot be reached or rejected the login (check `DATABASE_URL`, that PostgreSQL is running) |
| 500 | `INTERNAL_ERROR` | Unexpected; details are logged. Outside production the body also has `detail` with the reason (for example: run `npm run db:apply`); production never returns it |

Example:

```json
{ "message": "email: Invalid email address", "code": "VALIDATION_ERROR",
  "errors": { "email": ["Invalid email address"], "password": ["Invalid input: expected string, received undefined"] } }
```

## 2. Roles and permissions

| Area | Public | Customer `user` | Vendor | Service boy | Admin |
|---|:--:|:--:|:--:|:--:|:--:|
| Register, login, Google login, password reset | ✔ | | | | |
| Browse categories, areas, services, vendors, prices, slots | ✔ | ✔ | ✔ | ✔ | ✔ |
| Vendor application (`POST /vendor/register`) | ✔ | | | | |
| `/me` profile, preferences, push tokens | | ✔ | ✔ | ✔ | ✔ |
| Quote, place and view own bookings, addresses, location, quote requests | | ✔ | | | |
| `/vendor/*` (profile, locations, services, service requests, team, bookings, dashboard, pricing) | | | ✔ | | |
| `/service-boy/*` (profile, status, location, stats, jobs) | | | | ✔ | |
| `/admin/*` (everything administrative) | | | | | ✔ |

Enforced by `authenticate` + `authorize(role)` hooks registered once per portal module. Ownership is enforced in the database functions (a vendor only ever sees its own bookings, a service boy only its own jobs, a customer only their own).

## 3. Authentication design

### 3.1 Credentials and accounts

| Item | Design |
|---|---|
| Identity | `users` row: email (unique, case-insensitive), password hash, role, status |
| Roles | `user` (customer), `vendor`, `serviceBoy`, `admin` — **one role per account**; the login screen has no role picker, the response's `user.role` decides the portal. An optional `role` in the login body must match the account |
| Customer sign-up | Public. Password ≥ 8 characters |
| Vendor | Applies publicly (password ≥ 6); the login stays **inactive until an admin approves** (`VENDOR_PENDING` / `VENDOR_REJECTED` meanwhile). An admin can also create a vendor with a temporary password |
| Service boy | Created by a vendor with a generated temporary password; `mustChangePassword = true` until changed |
| Admin | Created with `npm run admin:create` |
| Status | `active` · `inactive` · `suspended` — only `active` accounts can sign in or use a token |
| Passwords | argon2id; never logged or returned |
| Google | Customers only: the app sends a Google **ID token**, the server verifies it against `GOOGLE_CLIENT_IDS`, then finds or creates the customer. Never links to vendor/service-boy/admin accounts |

### 3.2 Tokens

| Token | Form | Lifetime | Storage | Notes |
|---|---|---|---|---|
| Access | JWT (HS256) with `sub` = user id and `role` | `ACCESS_TOKEN_TTL`, default **10 min** | Client memory | Sent as `Authorization: Bearer`; each request also re-checks the account is `active` in the database |
| Refresh | 48 random bytes (base64url) | `REFRESH_TOKEN_TTL_DAYS`, default **30 days** | Only the **SHA-256 hash** is stored (`refresh_tokens`) | **Rotates on every use**; tokens share a `family_id` |
| Password reset | 32 random bytes | **1 hour**, single use | SHA-256 hash (`password_resets`) | Emailed; all sessions are revoked after a reset |

```mermaid
stateDiagram-v2
  [*] --> Issued: login / register / refresh
  Issued --> Used: POST /auth/refresh
  Used --> Issued: new token in the same family
  Used --> FamilyRevoked: the used token is presented again (theft signal)
  Issued --> Revoked: logout / password change / password reset
  Issued --> Expired: after 30 days
  FamilyRevoked --> [*]
  Revoked --> [*]
  Expired --> [*]
```

### 3.3 Security properties
* Reuse of a rotated refresh token revokes the **whole family**.
* Changing or resetting a password revokes every refresh token of the user.
* Disabling an account (suspend/deactivate) blocks it immediately, even with a valid access token.
* Forgot-password never reveals whether an email exists.
* Credential endpoints are rate limited (10/min per client; vendor application 5/min).
* Secrets live only in environment variables.

## 4. Data model

The full, always-current diagrams are generated from the database: **[generated/database.md](./generated/database.md)** (currently 42 tables in 5 domains, 13 views and 100+ functions). Overview:

```mermaid
flowchart LR
  subgraph Identity
    users --> refresh_tokens
    users --> password_resets
    users --> device_tokens
    users --> addresses
  end
  subgraph Catalogue
    categories --> services
    service_areas --> vendor_areas
    vendors --> vendor_areas
    vendors --> vendor_categories
    vendors --> services
    vendors --> service_requests
    vendors --> service_boys
  end
  subgraph Pricing
    pricing_rules
    vendor_pricing_overrides
    platform_settings
  end
  subgraph Bookings
    bookings --> booking_items
    bookings --> booking_events
    bookings --> job_notes
  end
  users --> vendors
  users --> service_boys
  users --> bookings
  vendors --> bookings
  service_boys --> bookings
  categories --> pricing_rules
  categories --> vendor_pricing_overrides
  vendors --> vendor_pricing_overrides
  categories --> bookings
```

### 4.1 Modelling rules
* **Schema:** all objects live in the PostgreSQL schema **`vega`**, never `public`. Migrations select it (`SET search_path TO vega, public`) and the API selects it on every connection (start-up option `-c search_path=vega,public`), because function bodies resolve table names through the search path. If a hosting provider's connection pooler rejects start-up options, set it on the account instead: `ALTER ROLE <api_user> SET search_path TO vega, public;`.
* **Keys:** `uuid` primary keys (`gen_random_uuid()`, no extension needed).
* **Status columns** are `text` with a `CHECK` constraint listing the allowed values.
* **Email** is unique through `lower(email)`; Google id and booking idempotency key use **partial unique indexes**.
* **Money** `numeric(12,2)`; coordinates `numeric(9,6)` (no PostGIS); times `timestamptz`.
* **Snapshots:** a booking stores its address (`jsonb`), the chosen selections (`jsonb`) and its price lines (`booking_items`), so later price changes never rewrite history.
* **Payments:** card payments go through Stripe (`src/modules/payments`). The database functions of `023_payments.sql` decide what a payment means for a booking; every step can safely run twice, because the app, the webhook and the minute check may report the same payment. A card booking waits as `payment_pending`, holds its slot and is invisible to vendors and admins until it is paid. Cash is recorded by the vendor or service boy. Vendors are paid outside the app (`GET /admin/vendor-balances`).
* **Coupons:** table `promotions` (`024_coupons.sql`, `src/modules/coupons`). `fn_coupon_check` holds all rules and is used both by `POST /bookings/coupon` (shows the price) and by `fn_booking_create`, which locks the coupon so its limits hold when several people book at once. A use is a booking that is not cancelled. The discount lowers the service price before tax and is paid by Vega: earnings are counted from the full service price.
* **Reserved tables:** wallet, complaints, job media/issues exist in the schema for later modules.
* **Sales tax:** the admin sets a rate per city (`city_taxes`, `029_sales_tax_by_city.sql`, `GET/PUT /admin/taxes`); cities without one have the setting `tax_rate`. `fn_tax_rate` finds the rate at an address: its own city as the admin sees it in the list, else (a suburb that is not in the list) the city whose service area it lies in, else (position not known) the city the vendor works in. A booking keeps the rate it was made with (`bookings.tax_rate`).
* **No platform fee** since migration 029. `bookings.platform_fee` is 0; only bookings from before have one, so their lines still add up.
* **Settings** live in `platform_settings` (`tax_rate`, `timezone`, `booking_slots`, ...).

## 5. API design by area

Full, always-current list: [generated/endpoints.md](./generated/endpoints.md).

| Area | Representative endpoints |
|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password` |
| Customer | `GET /pricing/{category}`, `POST /bookings/quote`, `GET /vendors/{id}/availability`, `POST /bookings`, `GET /bookings`, `PUT /me/location`, `/me/addresses`, `POST /quote-requests` |
| Vendor | `POST /vendor/register`, `GET /vendor/dashboard`, `PATCH /vendor/store-status`, `GET /vendor/bookings`, `PATCH /vendor/bookings/{id}/accept / reject / assign`, `/vendor/service-requests`, `/vendor/service-boys`, `PUT /vendor/pricing/{category}/{key}` |
| Service boy | `GET /service-boy/jobs/assigned`, `PATCH /service-boy/jobs/{id}/accept / decline / status / complete`, `PATCH /service-boy/status`, `POST /service-boy/location` |
| Admin | `GET/PATCH /admin/vendors…`, `/admin/vendor-requests`, `/admin/service-requests`, `/admin/categories`, `/admin/areas`, `/admin/taxes`, `PUT /admin/pricing/{category}/{key}`, `/admin/bookings`, `/admin/users`, `/admin/service-boys` |

### 5.1 Example: price a booking, then place it

```http
POST /api/v1/bookings/quote
Authorization: Bearer <token>

{ "category": "home",
  "selections": { "cleaningType": "deep", "bedrooms": "2", "bathrooms": "2", "footage": "large", "extras": ["oven"] } }
```
```json
{ "quote":   { "servicePrice": 437.5, "taxRate": 0.08, "tax": 35, "total": 472.5, "currency": "USD", "lines": [ "..." ] },
  "vendors": [ { "id": "…", "businessName": "Store 1", "rating": 4.8,
                 "quote": { "servicePrice": 400, "total": 432 } } ] }
```
```http
POST /api/v1/bookings
Idempotency-Key: 6f1c…

{ "category": "home", "selections": { "...": "..." }, "vendorId": "…",
  "scheduledAt": "2026-11-05T10:00:00.000Z",
  "address": { "line": "123 Main St, Apt 4B", "latitude": 40.7, "longitude": -74 } }
```
→ `201` with the booking (`status: "pending"`, `bookingId: "VOP00000012"`, `priceBreakdown`). The server **recomputes** the price with the chosen vendor's rules; the client total is never trusted.

## 6. Domain rules

### 6.1 Vendor lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: vendor applies
  pending --> approved: admin approves
  pending --> rejected: admin rejects (reason required)
  rejected --> approved: admin approves later
  approved --> suspended: admin suspends
  suspended --> approved: admin reactivates
  [*] --> approved: admin creates the vendor directly
```

Approval enables the login and activates the vendor's areas. Suspension blocks the login and hides the vendor from customers. A vendor can also **close its store** (`is_open = false`): it disappears from quotes and cannot receive new bookings, while existing bookings continue.

### 6.2 Service requests (how vendors add services)

```mermaid
stateDiagram-v2
  [*] --> pending: vendor submits category, name, description, price, duration, areas
  pending --> approved: admin approves (creates the live service)
  pending --> rejected: admin rejects (reason required)
  rejected --> pending: vendor resubmits
```

### 6.3 Booking state machine

```mermaid
stateDiagram-v2
  [*] --> pending: customer places booking
  pending --> confirmed: vendor accepts
  pending --> cancelled: vendor rejects (reason optional)
  confirmed --> assigned: vendor assigns a service boy
  assigned --> confirmed: service boy declines (before accepting)
  assigned --> on_way: service boy accepted, starts navigation
  on_way --> arrived
  arrived --> in_progress: service boy starts the job
  in_progress --> completed: service boy completes (notes, signature)
  completed --> [*]
  cancelled --> [*]
```

* **One vocabulary** for all roles. The service boy's extra step "accepted" is represented by `service_boy_accepted_at` while the booking stays `assigned`; the job API reports it as status `accepted`.
* **Slot capacity:** a time slot can hold as many active bookings as the vendor has **active service boys**; a service boy cannot hold two active jobs at the same time.
* Customers can cancel until a service boy is assigned; card payments are refunded in full.

### 6.4 Pricing engine

Rules live in `pricing_rules` (seeded from the app's `pricing.ts`, USD) with text fields for the screens (description, included list, duration, example car models).

```
servicePrice = round2( base × multiplier ) + Σ surcharges + Σ extras
taxable      = servicePrice − coupon discount
tax          = round2( taxable × sales tax rate )     (of the city of the address, set by the admin)
total        = taxable + tax                          (exact, charged to the card)
```

| Category | Required choices | Multiplier comes from |
|---|---|---|
| `home` | cleaningType, bedrooms, bathrooms, footage (+ extras) | cleaningType |
| `car` | carType, serviceType (+ extras) | serviceType |
| `office` | size, serviceType (+ extras) | serviceType |

**Who sets what** — admin and vendor can both set:

```mermaid
flowchart LR
  A["Admin: platform default<br/>price, label, description,<br/>included list, duration, examples"] --> R{{"Effective option<br/>for a vendor"}}
  V["Vendor override (optional)<br/>price, description, included,<br/>duration, examples, on/off"] --> R
  R --> Q["Quote per vendor<br/>+ booking price"]
```

An override wins; anything the vendor leaves empty falls back to the admin default. A vendor can switch an option off (it then disappears from quotes that include it). Options that need a custom quote (`requires_quote`, e.g. enterprise office) are rejected with `QUOTE_REQUIRED`.

### 6.5 Audit
Admin actions (vendor decisions, service-request decisions, status changes, pricing edits) are written to `admin_audit_log`; every booking transition is written to `booking_events`.

## 7. Database function conventions

| Convention | Rule |
|---|---|
| Naming | `fn_<entity>_<action>` (`fn_booking_create`); views `v_<name>`; arguments `p_<name>` |
| Return | `SETOF v_<view>` / `RETURNS TABLE` for rows (no row = not found), scalar for flags, `void` for fire-and-forget |
| Partial updates | `NULL` argument = keep the current value (`COALESCE(p_x, x)`) |
| Business errors | `RAISE EXCEPTION '<message>' USING ERRCODE = 'VGnnn'` where `nnn` is the HTTP status: `VG400`, `VG403`, `VG404`, `VG409` |
| Constraint errors | `23505` (unique) → 409, `22P02` (bad input) and `23503` (foreign key) → 400 |
| Atomicity | One function = one transaction; lock rows (`FOR UPDATE`) before checking-then-writing |
| Ownership | Functions take the caller's scope (user id / vendor id) and filter by it |
| Pass-through | The API passes only parameters; names are allow-listed (`^[a-zA-Z_][a-zA-Z0-9_.]*$`) |

```sql
CREATE OR REPLACE FUNCTION fn_vendor_booking_accept(p_vendor_id uuid, p_id uuid, p_actor uuid)
RETURNS SETOF v_bookings LANGUAGE plpgsql AS $$
DECLARE b bookings;
BEGIN
  SELECT * INTO b FROM bookings WHERE id = p_id AND vendor_id = p_vendor_id FOR UPDATE;   -- lock + ownership
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'VG404'; END IF;
  IF b.status <> 'pending' THEN RAISE EXCEPTION 'Only pending bookings can be accepted' USING ERRCODE = 'VG409'; END IF;
  UPDATE bookings SET status = 'confirmed' WHERE id = b.id;
  PERFORM fn_booking_event(b.id, 'pending', 'confirmed', p_actor, 'Accepted by vendor');
  RETURN QUERY SELECT * FROM v_bookings WHERE id = b.id;
END; $$;
```

## 8. Migration policy

| Rule | Detail |
|---|---|
| Location | `db/migrations/NNN_name.sql`, applied **in numeric order**; each file starts with `SET search_path TO vega, public;` (001 also creates the schema) |
| Forward only | Never edit an applied file; add a new one. Changing a function's signature or a view's column order needs `DROP` in a new migration |
| Tracking | Each file ends with `INSERT INTO schema_migrations`; `npm run db:apply` skips applied files |
| Idempotent where possible | `IF NOT EXISTS`, `CREATE OR REPLACE`, `ON CONFLICT DO NOTHING` |
| Seeds | Reference data (categories, pricing rules, settings) is seeded by migrations and editable afterwards |

Current set: 001 schema · 002 auth functions · 003 vendors and catalogue · 004 screen alignment (vendor application, admin-created vendors, service requests) · 005 service-boy basics · 006 bookings core · 007 dashboards and store switch · 008 customer extras · 009 option text and vendor pricing overrides.

## 9. Configuration reference

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | `production` hides internal details and the temporary-password echo |
| `PORT` | `4000` | HTTP port |
| `DATABASE_URL` | — (required) | PostgreSQL connection string |
| `JWT_ACCESS_SECRET` | — (required, ≥ 32 chars) | Signs access tokens |
| `ACCESS_TOKEN_TTL` | `10m` | Access-token lifetime (e.g. `7d`) |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | Refresh-token lifetime |
| `CORS_ORIGINS` | `*` | Comma-separated allowed origins |
| `DOCS_ENABLED` | `true` | Serve Swagger UI at `/docs` |
| `GOOGLE_CLIENT_IDS` | empty | Accepted Google OAuth client ids (empty = Google login disabled) |
| `APP_URL` | `https://vegastrategicsolutions.com` | Used in the service boy welcome email |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | empty | Card payments (without them only "pay after service"); ignored when `NODE_ENV=test` |
| `STRIPE_WEBHOOK_SECRET` | empty | Checks Stripe's messages to `POST /payments/webhook` |
| `RESEND_API_KEY`, `MAIL_FROM` | empty | Email provider (without a key, emails are printed to the log) |

## 10. Contract with the mobile app

The API is shaped by the existing app screens, documented per screen in [UI_REQUIREMENTS.md](./UI_REQUIREMENTS.md) with raw findings in [`ui-audit/`](./ui-audit). Key points: flat response bodies; role values exactly `user | vendor | serviceBoy | admin`; the app's base URL must end in `/api/v1`; every response must be JSON.
