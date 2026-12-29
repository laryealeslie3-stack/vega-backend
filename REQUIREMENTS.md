# Vega Backend — Requirements Specification

Version 1.0 · 2026-11-03 · Frontend: `D:\Workspace\vega` (Expo SDK 57, React Native, Redux Toolkit)

## 1. Decisions (locked)

| Topic | Decision |
|---|---|
| Runtime | Node.js 22 LTS, TypeScript, Fastify |
| Database | PostgreSQL 16 + PostGIS |
| Data access | **Database functions only** (`SELECT * FROM fn_*`, typed `RETURNS SETOF <view>`; errors via `RAISE ... ERRCODE 'VGnnn'`) via `pg`; no ORM. Authored as numbered, idempotent migrations in `db/migrations`, applied by the owner; tracked in `schema_migrations`. Procedures are reserved for future batch jobs |
| Payments | **Stripe**, currency **USD ($)** |
| Hosting | **Render** native Node runtime (**no Docker**): web service, worker, Postgres, Redis; `render.yaml` blueprint |
| Architecture | Modular monolith |
| Accounts | One role per account. Roles: `user`, `vendor`, `service_boy`, `admin`. Each role has its own login (separate emails). Login body includes `role`; mismatch → 403 |
| API prefix | `/api/v1` |
| Response shape | **Success: the resource body returned flat** (e.g. login returns `{ user, token, refreshToken }`) because the frontend `api.ts` wraps the raw JSON body as `data`; lists use `{ items, meta }`. Error: `{ message, code, errors? }` |
| Role values | `user`, `vendor`, `serviceBoy`, `admin` (exactly as in the frontend `UserRole`) |
| Social login | **Google Sign-In for customers**: client gets a Google ID token (expo-auth-session) and POSTs it to `/auth/google`; server verifies against `GOOGLE_CLIENT_IDS` |

Frontend alignment tasks (not backend work, but required):
- Replace remaining ₹ strings (`FEATURES.md`, UI text) with $.
- Make `src/config/pricing.ts` the reference tiers; remove conflicting sq-ft tiers in docs.
- `API_BASE_URL` default `https://api.vegaoperation.com` → set `EXPO_PUBLIC_API_URL` to the Render URL.
- Add customer endpoints to `src/services/api.ts` (section 7.1) and a refresh-token flow.

## 2. Roles and Permissions

| Role | Can do |
|---|---|
| user | Browse catalog, get quotes, book/cancel, pay, chat, review, manage profile/addresses/wallet, raise complaints |
| vendor | Register (needs approval), manage locations, services, service boys; accept/reject/assign bookings; view dashboard |
| service_boy | Created by vendor. Toggle online, share location, accept/run jobs, upload photos/notes/issues, view earnings |
| admin | Approve/reject/suspend vendors and services, manage categories, areas, users, bookings, complaints, settings, reports |

Rules:
- Every query is scoped by ownership (vendor sees only own service boys/bookings; service boy only own jobs; user only own bookings).
- Suspended or inactive accounts cannot authenticate.
- Service boys cannot self-register. Vendor creates them; server emails a temporary password and forces change on first login.

## 3. Functional Requirements

### 3.1 Authentication and account (FR-AUTH)
- FR-AUTH-1 Register (user; vendor via vendor-register) with email, password, name, phone.
- FR-AUTH-2 Login with email, password, role. Returns access token (15 min) and refresh token (30 days, rotating, stored hashed).
- FR-AUTH-3 Refresh with reuse detection (reuse revokes the token family).
- FR-AUTH-4 Logout revokes the refresh token.
- FR-AUTH-5 Forgot / reset password via emailed single-use token (1 h expiry).
- FR-AUTH-6 Change password (vendor, service boy, user).
- FR-AUTH-7 Google login for the `user` role only (`POST /auth/google`, ID-token verification, find-or-create by Google ID/email, never links to vendor/service-boy/admin accounts). Apple/Facebook deferred.
- FR-AUTH-8 Email verification and phone OTP (SMS) for users.
- FR-AUTH-9 Register Expo push tokens per device; prune on `DeviceNotRegistered`.
- FR-AUTH-10 Account deletion and data export (store compliance).

### 3.2 Vendor onboarding and management (FR-VEN)
- FR-VEN-1 Multi-step registration: contact info, business info, serviceable areas, requested services, documents. Creates vendor with status `pending`.
- FR-VEN-2 Admin reviews (`under_review`, `approved`, `rejected` with reason). Vendor is notified.
- FR-VEN-3 Approved vendors only appear to users; suspended vendors are hidden and their open bookings flagged to admin.
- FR-VEN-4 Vendor profile CRUD, logo and document upload.
- FR-VEN-5 Vendor locations (serviceable areas) CRUD and toggle.
- FR-VEN-6 Vendor services CRUD and toggle. New or changed services go through admin approval.
- FR-VEN-7 Additional-service requests (existing vendors) with admin approve/reject.
- FR-VEN-8 Service-boy CRUD (create, update, deactivate, delete if no job history).
- FR-VEN-9 Vendor dashboard and stats: bookings, revenue, ratings, service-boy performance.

### 3.3 Catalog and discovery (FR-CAT)
- FR-CAT-1 Categories (Home, Office, Car, extensible) managed by admin.
- FR-CAT-2 Service listing with search, category filter, area/coordinate filter, sort (price, rating, popularity).
- FR-CAT-3 Service and vendor detail with rating, reviews, duration, price, images.
- FR-CAT-4 Service areas managed by admin (city, state, pincode, geo point, radius, active flag).
- FR-CAT-5 Promotions/banners for the home carousel.

### 3.4 Pricing and quotes (FR-PRC)
- FR-PRC-1 Single server-side pricing engine. Inputs: category, selections (cleaning type, bedrooms, bathrooms, size, extras, car type, etc.). Output: line items, sales tax, total. No platform fee (decided December 2026).
- FR-PRC-2 Rules in `pricing_rules` (fixed, multiplier, surcharge), editable by admin, versioned.
- FR-PRC-3 Defaults from `pricing.ts`: home base $190 service price, multipliers (standard 1.0, deep 1.75, move-in/out 2.0), bedroom, bathroom, size, extras; car and office tables likewise.
- FR-PRC-4 Selections flagged "custom quote" (5+ bedrooms, over 5,000 sq ft) return `requiresQuote: true`; booking is created in `quote_requested` state for admin/vendor follow-up.
- FR-PRC-5 Booking stores the full price breakdown. Later rule changes never alter existing bookings.
- FR-PRC-6 Client totals are never trusted; the server recomputes at booking time.
- FR-PRC-7 Promo codes: percent or fixed, validity window, usage limit.
- FR-PRC-8 Sales tax (GST): the admin sets the rate of each city; cities without one have the rate for all other cities (8% until changed). The address of the service decides (decided December 2026).

### 3.5 Booking lifecycle (FR-BKG)
- FR-BKG-1 Quote: selections to line items plus list of eligible cleaners (vendor/service, price, rating, badges, available slots).
- FR-BKG-2 Availability: slot grid (9 AM to 5 PM) for the next 7+ days per vendor, respecting working hours, time-off, existing bookings, service duration.
- FR-BKG-3 Create booking (address, date/time, instructions, selections). Idempotent via `Idempotency-Key`.
- FR-BKG-4 Status machine:

```
payment_pending -> pending -> confirmed -> assigned -> on_way -> arrived -> in_progress -> completed
pending -> rejected (vendor) ; any pre-start state -> cancelled
```

| Transition | Actor |
|---|---|
| payment_pending -> pending | system (payment webhook) |
| pending -> confirmed / rejected | vendor |
| confirmed -> assigned | vendor (assigns service boy) |
| assigned -> on_way -> arrived -> in_progress -> completed | service boy |
| cancel | user (within cancellation window), vendor, admin |
| any | admin override |

- FR-BKG-5 Every transition recorded in `booking_events` and triggers a notification to affected parties.
- FR-BKG-6 No double-booking: a service boy cannot hold overlapping slots (DB exclusion constraint plus transaction).
- FR-BKG-7 Cancellation policy from platform settings (window in hours, fee/refund rules).
- FR-BKG-8 Tracking: user sees assigned service boy, status, and live location from `on_way`.
- FR-BKG-9 Human-readable booking code (e.g. `VG-2026-000123`).
- FR-BKG-10 Auto-expire `pending` bookings not accepted within a configurable time (job), with refund.
- FR-BKG-11 Vendor assigns service boy; later optional auto-assign by proximity (PostGIS).

### 3.6 Service-boy job flow (FR-JOB)
- FR-JOB-1 Assigned and completed job lists, job detail (customer contact, address, coordinates, schedule, instructions).
- FR-JOB-2 Accept job, update status, start job, complete job (signature, notes).
- FR-JOB-3 Before/after/completion photos (presigned upload, then register URL).
- FR-JOB-4 Add notes and report issues.
- FR-JOB-5 Online/offline toggle and location updates (throttled to ~10 s).
- FR-JOB-6 Earnings (today, week, month, total, pending payout), history by period, stats (jobs, rating, on-time rate).

### 3.7 Payments, wallet, payouts (FR-PAY) — Stripe, USD
- FR-PAY-1 Stripe Payment Intents for booking payment; PaymentSheet on mobile.
- FR-PAY-2 Wallet top-up through Stripe; wallet payment for bookings; split payment (wallet + card) optional.
- FR-PAY-3 Webhooks (`payment_intent.succeeded`, `.payment_failed`, `charge.refunded`) with signature verification and idempotent handling.
- FR-PAY-4 Refunds on cancellation or rejection: to original method or wallet.
- FR-PAY-5 Append-only wallet ledger with `balance_after`.
- FR-PAY-6 Earnings recorded per completed job (vendor share, service-boy share, platform commission, set in settings).
- FR-PAY-7 Payouts to vendors via Stripe Connect (Express accounts); vendors onboard to Connect. Service-boy payouts are paid out by the vendor (platform tracks the earnings record).
- FR-PAY-8 Saved payment methods (Stripe customer and payment methods).
- FR-PAY-9 Reconciliation job compares Stripe and DB daily.

### 3.8 Chat and notifications (FR-COM)
- FR-COM-1 One conversation per booking between user and assigned service boy (vendor visible). Messages persisted; realtime over Socket.IO; read receipts.
- FR-COM-2 Notification types: booking events, vendor approval/rejection, new job, payment, complaint updates, promotions.
- FR-COM-3 Channels: in-app list, Expo push, email, SMS (user preferences honoured: push/SMS/email toggles).
- FR-COM-4 Notification list, mark-as-read, unread count (badge).

### 3.9 Reviews and complaints (FR-REV)
- FR-REV-1 One review per completed booking (rating 1–5, comment); updates vendor, service, and service-boy aggregates atomically.
- FR-REV-2 Complaints: user, vendor or service boy raises against a booking; priority, status (`open`, `in_progress`, `resolved`, `closed`), resolution note; admin manages.

### 3.10 Admin (FR-ADM)
- FR-ADM-1 Dashboard: revenue and growth, bookings (today/week), completed, vendor and service counts, pending approvals, open complaints.
- FR-ADM-2 Recent activity feed from `booking_events` and approval events.
- FR-ADM-3 Users, vendors (approve/reject/suspend/reactivate), service boys, services (approve/reject), categories, areas, bookings (status override), complaints.
- FR-ADM-4 Add vendor directly (add-vendor screen).
- FR-ADM-5 Reports: bookings, revenue, vendors, filtered by date range; CSV export.
- FR-ADM-6 Platform settings: sales tax per city, commission, cancellation window, expiry time.
- FR-ADM-7 Audit log of all admin actions.

## 4. Non-Functional Requirements

| Area | Requirement |
|---|---|
| Performance | p95 < 300 ms for reads, < 600 ms for writes at 50 rps; list endpoints paginated (default 20, max 100) |
| Availability | 99.5% at launch; daily DB backups, point-in-time recovery; health endpoint `/health` |
| Security | Argon2id; JWT access + rotating refresh; Helmet, strict CORS; Zod validation on all inputs; parameterized queries; rate limit (auth 10/min/IP); upload MIME and size checks; signed URLs for documents; secrets only in env |
| Privacy | Minimal PII logging; account deletion/export; vendor KYC documents access-restricted |
| Observability | Pino structured logs with request IDs, Sentry, job/queue metrics |
| Testing | Unit (pricing, state machine), integration (API + test DB), webhook tests, cross-tenant access tests; CI gate |
| Docs | OpenAPI generated from Zod; Postman collection |
| Compatibility | Backend returns shapes matching existing Redux slice types (User, Vendor, Job, Earnings, VendorListingRequest etc.) |

## 5. Data Model

All tables: `id uuid pk`, `created_at`, `updated_at`. Money in integer cents.

**Identity:** `users`, `oauth_accounts`, `refresh_tokens`, `password_resets`, `device_tokens`, `addresses`.
- users: email unique, phone, password_hash, name, avatar_url, role, status, email_verified_at, must_change_password

**Vendors/catalog:** `vendors`, `vendor_documents`, `service_areas`, `vendor_areas`, `categories`, `services`, `service_area_map`, `service_requests`, `service_boys`, `vendor_availability` (working hours), `vendor_time_off`.
- vendors: user_id, business_name, business_type, registration_no, gst_no, address fields, logo_url, status, reviewed_by/at, rejection_reason, rating_avg/count, stripe_account_id
- services: vendor_id, category_id, name, description, price_cents, duration_min, images[], status, rating_avg, total_bookings
- service_boys: user_id, vendor_id, is_online, last_geo, last_seen_at, rating_avg, completed_jobs, on_time_rate

**Pricing:** `pricing_rules` (versioned), `platform_settings`, `promotions`, `promo_redemptions`.

**Bookings:** `bookings`, `booking_items`, `booking_events`, `job_media`, `job_notes`, `job_issues`.
- bookings: code, user_id, vendor_id, service_id, service_boy_id, address snapshot (jsonb), geo, scheduled_at, duration_min, instructions, selections jsonb, subtotal/platform_fee/tax/discount/total cents, status, payment_status, cancelled_by, cancel_reason, pricing_rule_version

**Money:** `wallets`, `wallet_transactions`, `payments`, `earnings`, `payouts`, `stripe_events` (idempotency).

**Engagement:** `reviews` (booking_id unique), `conversations`, `messages`, `complaints`, `notifications`, `admin_audit_log`.

**Indexes/constraints:** GiST on geo columns; `bookings(user_id,status)`, `(vendor_id,status)`, `(service_boy_id,status)`, `(scheduled_at)`; exclusion constraint on service-boy time ranges for active bookings; unique `reviews(booking_id)`; unique `stripe_events(event_id)`.

## 6. Architecture

```
src/
  modules/  auth users vendors service-boys catalog pricing bookings dispatch
            payments wallet chat reviews complaints notifications uploads admin reports settings
  middleware/ authenticate authorize validate rateLimit error idempotency
  jobs/       BullMQ workers (notifications, expiry, payouts, reconcile)
  realtime/   Socket.IO gateway (+ Redis adapter)
  db/         prisma schema, migrations, seeds
```
Layering: route, controller, service, repository, Zod schemas per module.
Realtime rooms: `booking:{id}`, `conversation:{id}`, `user:{id}`; JWT-authenticated handshake.

## 7. API Specification

### 7.1 Customer (new — not yet in frontend `api.ts`)
| Method | Path | Purpose |
|---|---|---|
| GET | /categories | List categories |
| GET | /services | Search/filter (`category,q,areaId,lat,lng,sort,page,limit`) |
| GET | /services/:id | Service detail |
| GET | /vendors, /vendors/:id | Vendor list/detail |
| GET | /promotions | Home banners |
| POST | /bookings/quote | Selections to line items + cleaners |
| GET | /bookings/availability | Slots (`vendorId,date`) |
| POST | /bookings | Create booking (Idempotency-Key) |
| GET | /bookings | `?tab=active|past` |
| GET | /bookings/:id | Detail |
| POST | /bookings/:id/cancel | Cancel |
| GET | /bookings/:id/track | Status + live location |
| POST | /bookings/:id/review | Rate and review |
| POST | /bookings/:id/pay | Create Stripe PaymentIntent |
| GET | /conversations; GET/POST /conversations/:id/messages | Chat |
| GET/PUT | /me | Profile |
| CRUD | /me/addresses | Saved addresses |
| GET | /me/wallet, /me/wallet/transactions | Wallet |
| POST | /me/wallet/topup | Top-up PaymentIntent |
| GET/POST/DELETE | /me/payment-methods | Saved cards |
| PUT | /me/preferences | Push/SMS/email toggles |
| POST | /me/device-tokens | Push token |
| GET | /me/notifications | Notifications (+ `PATCH /:id/read`) |
| POST | /complaints | Raise complaint |
| DELETE | /me | Delete account |

### 7.2 Auth (public)
`POST /auth/register`, `/auth/login`, `/auth/logout`, `/auth/refresh`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password`, `/auth/social/{google|apple|facebook}`, `/auth/verify-email`, `/auth/otp/send`, `/auth/otp/verify`. Public: `POST /vendor/register`.

### 7.3 Vendor (matches `vendorApi`)
`GET/PUT /vendor/profile`, `POST /vendor/submit-approval`, `/vendor/locations` CRUD + `PATCH /:id/toggle`, `/vendor/services` CRUD + toggle, `/vendor/service-boys` CRUD, `GET /vendor/bookings[?status]`, `GET /vendor/bookings/:id`, `PATCH /vendor/bookings/:id/accept|reject|assign`, `GET /vendor/dashboard`, `GET /vendor/stats`.
Additions: `/vendor/service-requests` CRUD, `POST /vendor/change-password`, `POST /vendor/stripe/onboarding`, `GET /vendor/earnings`.

### 7.4 Service boy (matches `serviceBoyApi`)
`GET/PUT /service-boy/profile`, `PATCH /service-boy/status`, `POST /service-boy/location`, `GET /service-boy/jobs/assigned|completed`, `GET /service-boy/jobs/:id`, `PATCH /service-boy/jobs/:id/accept|status|start|complete`, `POST /service-boy/jobs/:id/photos/before|after`, `POST .../notes`, `POST .../issues`, `GET /service-boy/earnings`, `GET /service-boy/earnings/history`, `GET /service-boy/stats`.
Additions: `POST /service-boy/uploads/presign`, `POST /service-boy/change-password`.

### 7.5 Admin (matches `adminApi`)
`GET /admin/dashboard`, `/admin/activities`, `/admin/users[/:id][/status]`, `/admin/vendors[/pending|/:id]` + `PATCH approve|reject|suspend|reactivate`, `/admin/service-boys[/:id][/status]`, `/admin/services` + `PATCH approve|reject`, `/admin/categories` CRUD, `/admin/bookings[/:id][/status]`, `/admin/complaints[/:id][/status]`, `/admin/areas` CRUD + toggle, `/admin/reports/bookings|revenue|vendors`, `GET/PUT /admin/settings`.
Additions: `/admin/vendor-requests[/:id]` + approve/reject, `/admin/service-requests` approve/reject, `POST /admin/vendors`, `/admin/pricing-rules` CRUD, `/admin/promotions` CRUD, `GET /admin/audit-log`.

### 7.6 Webhooks
`POST /webhooks/stripe` (signature-verified, idempotent via `stripe_events`).

## 8. Integrations

| Service | Use |
|---|---|
| Stripe (+ Connect) | Payments, wallet top-up, refunds, vendor payouts |
| Expo Push API | Push notifications |
| Twilio (or MSG91) | SMS, OTP |
| Resend or SES | Email |
| S3-compatible storage (Cloudflare R2 or S3) | Photos, logos, KYC documents (presigned) |
| Google Maps / Geocoding | Address to coordinates, distance |
| Google/Apple/Facebook OAuth | Social login |
| Sentry | Error tracking |

## 9. Hosting on Render

- Services: `vega-api` (native Node web service), `vega-worker` (BullMQ worker, same image, different start command), `vega-db` (Postgres + PostGIS extension), `vega-redis`.
- `render.yaml` blueprint in repo; environments `staging` and `production`.
- Env vars: `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `S3_*`, `RESEND_API_KEY`, `TWILIO_*`, `GOOGLE_MAPS_KEY`, `SENTRY_DSN`, `CORS_ORIGINS`.
- Migrations run on deploy (`prisma migrate deploy`).
- Run Socket.IO on a single instance at launch; add the Redis adapter before scaling to multiple instances.
- Keep the app 12-factor (all config via env) so a later move to AWS is a data migration, not a rewrite.
- Confirm PostGIS can be enabled (`CREATE EXTENSION postgis`) before Phase 1.

## 10. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Double booking races | Transaction + exclusion constraint |
| Price drift | Server recompute, stored breakdown, versioned rules |
| Payment inconsistency | Idempotent webhooks, append-only ledger, daily reconciliation |
| Stripe Connect onboarding friction for vendors | Make vendor payouts a later phase; MVP records earnings, pays manually |
| Live-location write volume | Redis buffer, batched flush |
| Availability complexity | Start with vendor working hours + bookings; add time-off later |
| Push token churn | Prune on error receipts |
| Scope creep from custom quotes | Treat as manual admin flow in MVP |

## 11. Delivery Plan

| Phase | Scope | Est. |
|---|---|---|
| 1 Foundation (**done: scaffold, auth, Google login, /me, migrations, tests**)  | Repo, `render.yaml`, CI, Prisma schema/migrations, auth + RBAC, uploads, error/log conventions, seeds | 1.5 wk |
| 2 Vendor and catalog (**done: vendor register/approval, categories, areas, services, service boys, public catalog, admin users; 26 tests**) | Vendor register/approval, areas, categories, services, service boys, admin approvals | 2 wk |
| 3 Booking core | Pricing engine, quote, availability, state machine, vendor assign, service-boy job flow, photos | 3 wk |
| 4 Payments | Stripe intents, wallet, webhooks, refunds, earnings; Connect payouts | 2 wk |
| 5 Engagement | Reviews, complaints, chat/realtime, tracking, push/SMS/email | 2 wk |
| 6 Admin and reports | Dashboard, activity, reports, settings, promotions, audit log | 1.5 wk |
| 7 Hardening | Load test, security review, OpenAPI, backups, monitoring, go-live | 1.5 wk |

MVP = Phases 1–3 plus the Stripe card flow from Phase 4 (user books and pays, vendor assigns, service boy completes).

## 12. Acceptance Criteria (MVP)

1. A user registers, browses services in their area, gets a quote, pays with a card, and sees a confirmed booking.
2. A vendor registered via the app is approved by admin, then can create services and service boys.
3. The vendor accepts and assigns a booking; the service boy moves it through to completed with photos.
4. Every transition notifies the right parties; admin sees it in activity and bookings.
5. All frontend endpoints in `api.ts` respond with shapes the Redux slices accept.
6. No user can read or modify another account's data (verified by automated tests).
7. Deployed on Render staging with CI running migrations and tests.

## 13. Open Items
- Stripe account country and Connect eligibility (affects vendor payouts).
- Cancellation fee and refund rules; commission percentages.
- Service-boy payout path (vendor-handled vs platform).
- SMS provider region (Twilio vs MSG91).
