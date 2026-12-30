# Vega Backend

Fastify + TypeScript + PostgreSQL. All data access goes through **database functions** (`SELECT * FROM fn_...`), no ORM.
**Documentation index (architecture, design, workflows, generated API and database references): [docs/README.md](./docs/README.md).**
**What is built vs pending, per screen: [docs/UI_REQUIREMENTS.md](./docs/UI_REQUIREMENTS.md)** (raw screen audits in `docs/ui-audit/`).
API docs are generated automatically (Swagger UI at **`/docs`**). Spec: [REQUIREMENTS.md](./REQUIREMENTS.md). Docker is only used for [deployment](./docs/DEPLOYMENT.md).

## How to run

You need **Node 20+** and a **PostgreSQL 14+** database. Pick one database option:

### Option A — your own PostgreSQL
```bash
# 1. create an empty database (any SQL client or psql); the tables go into a schema named "vega"
#    that the migrations create for you
CREATE DATABASE vega;

# 2. install and configure
npm install
copy .env.example .env          # (macOS/Linux: cp)  then edit .env:
#    DATABASE_URL=postgresql://<user>:<password>@localhost:5432/vega
#    JWT_ACCESS_SECRET=<any random string, 32+ characters>

# 3. create tables + functions (runs db/migrations/*.sql in order, skipping ones already applied)
npm run db:apply
#    ...or open db/migrations/001..004_*.sql in your SQL client and run each file ONCE, in order

# 4. create the first admin login
npm run admin:create -- admin@vega.com "StrongPassword1!" "Vega Admin"

# 5. start the API (auto-restarts on change)
npm run dev
```

### Option B — no PostgreSQL installed (embedded, for development)
```bash
npm install
copy .env.example .env          # set JWT_ACCESS_SECRET, and DATABASE_URL=postgresql://postgres:postgres@localhost:5433/vega
npm run db:local                # terminal 1: starts a local Postgres on :5433 and applies the migrations (leave running)
npm run admin:create -- admin@vega.com "StrongPassword1!" "Vega Admin"   # terminal 2 (first time only)
npm run dev                     # terminal 2
```

### Then open
| URL | What |
|---|---|
| http://localhost:4000/docs | **Swagger UI** — try every endpoint in the browser |
| http://localhost:4000/docs/json | OpenAPI 3 JSON (import into Postman / Insomnia / codegen) |
| http://localhost:4000/health | Health check (also checks the database) |

**Using Swagger:** open `/docs` → expand **Auth → POST /auth/login** → *Try it out* with
`{"email":"admin@vega.com","password":"StrongPassword1!","role":"admin"}` → copy the `token` from the response →
click **Authorize** (top right) → paste the token → all locked endpoints now work.

### Other commands
| Command | Purpose |
|---|---|
| `npm test` | All tests (files run one after another): spins up a temporary Postgres, applies the migrations, calls the API (no setup needed) |
| `npm run typecheck` | TypeScript check |
| `npm run build` then `npm start` | Production build / run (`dist/`) |
| `npm run db:apply` | Apply new migration files only |
| `npm run docs:gen` | Regenerate `docs/generated/` (endpoint catalogue + database reference with ER diagrams) from the real code and a migrated database |

Environment variables are documented in [`.env.example`](./.env.example). Set `DOCS_ENABLED=false` to hide Swagger in production.

## Project structure

```
db/migrations/              numbered, idempotent SQL: tables, views, functions (you run these)
  001_schema.sql              all tables + schema_migrations tracker
  002_auth_functions.sql      users, sessions, password reset, push tokens
  003_vendor_catalog.sql      vendors, categories, areas, service boys, catalog, admin
  004_ui_alignment.sql        vendor sign-up / admin add-vendor / service requests exactly as the app screens (see below)
  005_service_boy_basics.sql  service-boy profile, online switch, location
  006_bookings_core.sql       pricing rules (USD), quote, slots, bookings, vendor accept/reject/assign, service-boy jobs
  007_dashboards_store.sql    vendor store open/closed, vendor dashboard figures, service-boy home stats
  008_customer_extras.sql     customer location, saved addresses, enterprise office quote requests
  009_pricing_text_and_vendor_overrides.sql   option descriptions / included / durations / example car models; admin defaults + vendor overrides
  010_vendor_approval_and_area_delete.sql  vendor commission rate + notes on approval, safe area delete
  011_ui_pricing_alignment.sql  car and office options, prices and texts exactly as the booking screens show them
  012_app_fields.sql          extra fields / filters the screens read (category key, booking timestamps, vendor list, status groups ...)
  013_customer_actions_and_admin.sql  customer cancel / reschedule / review, vendor reviews, admin dashboard + booking controls, service edit / delete, settings
  014_earnings_notifications_chat.sql earnings, in-app notifications, booking chat, favourites, uploads, profile extras, vendor sign-up with a proposed area
  019_service_extras_opt_in.sql  extras are offered with a service only when its vendor switched them on
  020_home_banners.sql        up to 4 home page banners chosen by an admin; only the pictures in use are kept
  021_service_boy_record.sql  offline service boys get no new jobs; their app shows the value of finished jobs as a record
  030_delete_account_and_reports.sql  people delete their account themselves; reports, blocked chats, hidden words
  031_areas_customers_find.sql  a proposed area goes live with its vendor; the radius of the admin counts for all vendors
  018_area_force_delete.sql   admin can delete an area that is in use after confirming; its vendors are notified
scripts/                    apply-sql.ts (migration runner), create-admin.ts, local-db.ts (embedded Postgres), gen-docs.ts (generated docs)
docs/                       ARCHITECTURE, DESIGN, WORKFLOWS, UI_REQUIREMENTS, generated/ and ui-audit/ (index: docs/README.md)
src/
  server.ts                 starts the HTTP server, graceful shutdown
  app.ts                    builds the app: validation, errors, security, swagger, routes, /health
  config/env.ts             validated environment variables
  db/pg.ts                  pool + helpers: rows() / one() / scalar() call DB functions, camelCase results
  plugins/
    auth.ts                   JWT sign + authenticate / authorize(role) guards
    error-handler.ts          every error -> { message, code, errors? }; maps DB errors (VG4xx, unique violation)
    security.ts               helmet, CORS, rate limiting
    swagger.ts                OpenAPI + Swagger UI setup, tag list
  routes/index.ts           the one list of API modules, mounted at /api/v1
  modules/                  one folder per feature
    auth/                     schemas.ts (validation) · routes.ts (endpoints + docs) · service.ts (logic)
    users/                    /me profile, preferences, push tokens
    reports/                  report a chat, a booking or a review; the admin's list of reports
    catalog/                  public browsing (categories, areas, services, vendors)
    vendors/                  schemas.ts · public.routes.ts (register) · portal.routes.ts (vendor portal)
    admin/                    schemas.ts · vendors / catalog / people .routes.ts (guarded by one admin hook)
  schemas/                  common.ts (params, paging, errors) · entities.ts (response shapes for the docs)
  types/app.ts              typed-route helper (zod request types)
  utils/                    errors · crypto (argon2, sha256) · mailer · http (row mappers)
test/                       integration tests, one file per subject (auth, bookings, payments, coupons, push, …)
```

**Adding an endpoint:** put the zod schema in the module's `schemas.ts`, the route in `routes.ts` with
`schema: { tags, summary, body/params/querystring, response }` — validation, TypeScript types and the Swagger
entry all come from that one schema. New database work = a new numbered file in `db/migrations/` (never edit an applied one).

## API summary (all under `/api/v1`)
Success responses are plain JSON; errors are always `{ message, code, errors? }`.

- **Auth:** register, login `{email,password,role}`, Google `{idToken}`, refresh (rotating), logout, forgot/reset/change password
- **Me:** profile, preferences, device tokens
- **Catalog (public):** categories, areas, services (search/filter/sort), service detail, vendors
- **Bookings (customer):** `GET /pricing/{home, car, office}`, `POST /bookings/quote` (price + vendors), `GET /vendors/:id/availability?date=`, `POST /bookings`, `GET /bookings?tab=upcoming|previous`, `GET /bookings/:id`
- **Bookings (vendor):** `GET /vendor/bookings[?status]`, `/counts`, `/:id`, `/:id/assignable-service-boys`, `PATCH …/accept`, `…/reject`, `…/assign`
- **Jobs (service boy):** `GET /service-boy/jobs/assigned`, `/completed`, `/:id`, `PATCH …/accept`, `…/decline`, `…/status`, `…/start`, `…/complete`
- **Option text and prices:** public `GET /pricing/{home, car, office}` (admin defaults) and `GET /vendors/:id/pricing/:category` (that vendor's own); vendor `GET/PUT/DELETE /vendor/pricing/:category[/:key]`; admin `GET/PUT /admin/pricing/:category[/:key]`. Each option has a price, description, included list, duration and example models; a vendor override wins over the admin default, and `POST /bookings/quote` returns each vendor's own price.
- **Customer extras:** `PUT/GET /me/location`, `GET/POST /me/addresses`, `PUT/DELETE /me/addresses/:id`, `POST/GET /quote-requests` (admin: `GET /admin/quote-requests`)
- **Vendor Home:** `GET /vendor/dashboard`, `GET /vendor/stats`, `PATCH /vendor/store-status {isOpen}`
- **Service-boy Home:** `GET /service-boy/stats`
- **Bookings (admin):** `GET /admin/bookings`, `GET /admin/bookings/:id`
- **Service boy:** `GET/PUT /service-boy/profile`, `PATCH /service-boy/status {isOnline}`, `POST /service-boy/location {latitude, longitude}` (jobs and earnings come with bookings)
- **Vendor:** `POST /vendor/register` (public application form) · portal: profile, locations, services (list + on/off), service requests (create / list / resubmit), service boys
- **Admin:** vendors (list, create with temp password, approve / reject / suspend / reactivate), vendor applications, service requests (approve / reject), categories, areas, service boys, customers

Not built yet: wallet, complaints.

## How the vendor flow matches the app screens
| Screen | API |
|---|---|
| `auth/vendor-register.tsx` (4 steps) | `POST /vendor/register` with `ownerName, email, phone, password, businessName, businessDescription (20-500 chars), yearsInBusiness?, licenseNumber?, categoryIds[], areaIds[]`. Creates a **pending** application; login returns 403 `VENDOR_PENDING` until approved. Category/area IDs come from public `GET /categories` and `GET /areas` (admins create areas first: `POST /admin/areas`). |
| `admin/add-vendor.tsx` | `POST /admin/vendors` with `ownerName, email, phone, businessName, businessDescription?, categoryIds[], areaIds[], temporaryPassword?` → approved vendor + `credentials` for the success dialog (the vendor must change the password on first login) |
| `admin/vendor-requests` + `vendor-request-detail` | `GET /admin/vendor-requests[?status]`, `GET /:id`, `PATCH /:id/approve`, `PATCH /:id/reject {reason}` |
| `admin/vendors.tsx` | `GET /admin/vendors[?status=active\|pending]` (approved vendors are shown as `active`) |
| `vendor/add-service-request.tsx` | `POST /vendor/service-requests` with `categoryId, serviceName, description, price, duration (minutes), areaIds[]` (areas must be the vendor's own) |
| `vendor/my-service-requests.tsx` | `GET /vendor/service-requests`, `POST /vendor/service-requests/:id/resubmit` (rejected ones) |
| `admin/service-requests.tsx` | `GET /admin/service-requests`, `PATCH /:id/approve` (creates the live service), `PATCH /:id/reject {reason}` |
| `vendor/services.tsx` | `GET /vendor/services`, `PATCH /vendor/services/:id/toggle` |

The sign-up forms do not collect GST number, address, business type or documents, so the API does not ask for them.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Every call returns **500** (even `/health`) or **503 DATABASE_UNAVAILABLE** | The API cannot use the database. The terminal running `npm run dev` now prints the reason at start-up. Fix `DATABASE_URL` in `.env` (host, port, user, **password**, database name) and make sure PostgreSQL is running. A password with special characters must be URL-encoded |
| Start-up says the `vega` schema has no tables | Run `npm run db:apply` (or run `db/migrations/*.sql` in order). Already ran them into `public`? Run `db/optional/move_public_to_vega.sql` |
| 500 with `detail` mentioning a missing function or table | Same: migrations are not applied to the `vega` schema |
| Register returns 400 | Password under 8 characters, invalid email, or a `role` other than `user` (customer sign-up only; other roles are created by an admin, see below) |

## Database schema

Every table, view, sequence and function lives in the PostgreSQL schema **`vega`** (not `public`). The migrations start with `CREATE SCHEMA IF NOT EXISTS vega; SET search_path TO vega, public;` and the API selects the schema on every connection. If you already ran the old migrations into `public`, run `db/optional/move_public_to_vega.sql` once to move everything (data is kept).

## Conventions for DB functions
- Return typed rows (`SETOF v_...` views); "not found" = zero rows.
- Business-rule failures `RAISE EXCEPTION ... USING ERRCODE = 'VGnnn'` where `nnn` is the HTTP status (400/403/404/409).
- Production hardening: connect the API with a DB role that can only `EXECUTE` the `fn_*` functions.

## Google Sign-In (backend)
Set `GOOGLE_CLIENT_IDS=<web>,<ios>,<android>`. The client sends a Google ID token to `/auth/google`; the server verifies it and
finds/creates a customer account. Google never links to vendor / serviceBoy / admin accounts.

## Deploy with Docker (own Linux server)
Caddy (HTTPS), the API and PostgreSQL in containers: [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).

## Deploy to Render
New → Blueprint → `render.yaml` (native Node, no Docker). Apply `db/migrations/*.sql` to the Render database
(`DATABASE_URL=<render url> npm run db:apply`), create the first admin with `admin:create`, then set `GOOGLE_CLIENT_IDS`,
`STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` (without them customers can only pay after the service) and `RESEND_API_KEY` (without it no email is sent; check it with `npm run mail:test -- you@example.com`) in the dashboard.
