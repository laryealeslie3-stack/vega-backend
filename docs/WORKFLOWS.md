# Vega Backend — Workflows

Step-by-step behaviour of the main flows, then the developer workflow.
Terminology: **customer** = role `user`; **vendor**; **service boy** = role `serviceBoy`; **admin**. Structure: [ARCHITECTURE.md](./ARCHITECTURE.md). Rules and conventions: [DESIGN.md](./DESIGN.md).

## 1. Authentication flows

### 1.1 Sign-up, login, session

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant API as Vega API
  participant DB as PostgreSQL

  Note over App,DB: Customer sign-up (password of 8 or more characters)
  App->>API: POST /auth/register (name, email, password)
  API->>DB: fn_user_get_by_email
  API->>API: hash password with argon2id
  API->>DB: fn_user_create (role user)
  API->>DB: fn_refresh_token_create (SHA-256 of a new refresh token)
  API-->>App: 201 user, token, refreshToken

  Note over App,DB: Login (all roles, only email and password)
  App->>API: POST /auth/login
  API->>DB: fn_user_get_by_email
  API->>API: verify argon2 hash
  alt vendor not yet approved or rejected
    API-->>App: 403 VENDOR_PENDING or VENDOR_REJECTED
  else account not active
    API-->>App: 403 ACCOUNT_DISABLED
  else ok
    API->>DB: fn_refresh_token_create
    API-->>App: 200 user (with role), token, refreshToken
  end
  Note over App: The app opens the portal that matches user.role
```

### 1.2 Token refresh and reuse detection

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant API as Vega API
  participant DB as PostgreSQL
  App->>API: POST /auth/refresh (refreshToken)
  API->>DB: fn_refresh_token_rotate (old hash, new hash)
  alt token valid
    DB-->>API: ok plus user id (old token revoked, new one stored)
    API-->>App: new token and refreshToken
  else token already used
    DB-->>API: reused (whole family revoked)
    API-->>App: 401 INVALID_REFRESH_TOKEN
  else expired or unknown
    API-->>App: 401 INVALID_REFRESH_TOKEN
  end
```

### 1.3 Google sign-in (customers)

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant G as Google
  participant API as Vega API
  participant DB as PostgreSQL
  App->>G: sign in on the device
  G-->>App: ID token
  App->>API: POST /auth/google (idToken)
  API->>G: verify token against GOOGLE_CLIENT_IDS
  API->>DB: find by Google id, else by email
  alt email belongs to a vendor, service boy or admin
    API-->>App: 403 ROLE_MISMATCH
  else
    API->>DB: link Google to the customer, or create the customer
    API-->>App: 200 user, token, refreshToken
  end
```

### 1.4 Forgot and reset password

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant API as Vega API
  participant DB as PostgreSQL
  participant Mail as Email provider
  App->>API: POST /auth/forgot-password (email)
  API->>DB: fn_user_get_by_email
  opt active customer, not asked too often
    API->>DB: fn_password_reset_start (keyed hash of a 6-digit code, 10 minutes)
    API->>Mail: email with the code
  end
  API-->>App: 200 same message either way
  App->>API: POST /auth/reset-password (email, code, new password)
  API->>DB: fn_password_reset_finish
  Note over DB: sets the password, marks the code used (5 tries), revokes every refresh token
  API-->>App: 200 or 400 INVALID_RESET_CODE
```

## 2. Vendor onboarding

### 2.1 Vendor applies, admin decides

```mermaid
sequenceDiagram
  autonumber
  actor Vendor
  actor Admin
  participant API as Vega API
  participant DB as PostgreSQL
  Vendor->>API: GET /categories and GET /areas (public lists)
  Vendor->>API: POST /vendor/register (owner, email, phone, password, business, description, categories, areas)
  API->>DB: fn_vendor_apply
  Note over DB: creates a vendor user with status inactive and a vendor row with status pending
  API-->>Vendor: 201 application submitted
  Vendor->>API: POST /auth/login
  API-->>Vendor: 403 VENDOR_PENDING (2-3 business days)
  Admin->>API: GET /admin/vendor-requests
  alt approve
    Admin->>API: PATCH /admin/vendor-requests/{id}/approve
    API->>DB: fn_vendor_review (approve)
    Note over DB: user becomes active, the vendor's areas become active, audit log written
    Vendor->>API: POST /auth/login
    API-->>Vendor: 200 session
  else reject
    Admin->>API: PATCH /admin/vendor-requests/{id}/reject (reason)
    Vendor->>API: POST /auth/login
    API-->>Vendor: 403 VENDOR_REJECTED with the reason
  end
```

An admin can skip this: `POST /admin/vendors` creates an **already approved** vendor with a temporary password (shown once to the admin; the vendor must change it on first login).

### 2.2 Vendor adds a service (request, approval, live)

```mermaid
sequenceDiagram
  autonumber
  actor Vendor
  actor Admin
  participant API as Vega API
  participant DB as PostgreSQL
  Vendor->>API: POST /vendor/service-requests (category, name, description, price, duration, areas)
  API->>DB: fn_service_request_create
  Note over DB: vendor must be approved, areas must be the vendor's own
  Admin->>API: GET /admin/service-requests?status=pending
  alt approve
    Admin->>API: PATCH /admin/service-requests/{id}/approve
    API->>DB: fn_admin_service_request_review
    Note over DB: creates the live service in the requested areas
  else reject
    Admin->>API: PATCH .../reject (reason)
    Vendor->>API: POST /vendor/service-requests/{id}/resubmit
  end
  Vendor->>API: PATCH /vendor/services/{id}/toggle (switch on or off)
```

## 3. Pricing and quoting

```mermaid
sequenceDiagram
  autonumber
  participant App as Customer app
  participant API as Vega API
  participant E as Pricing engine
  participant DB as PostgreSQL
  App->>API: GET /pricing/home (options, prices, descriptions, included lists)
  API->>DB: fn_pricing_for_slug and platform settings
  API-->>App: platform defaults
  App->>API: POST /bookings/quote (category, selections)
  API->>DB: fn_pricing_for_slug
  API->>E: computeQuote with platform rules (validates every option)
  alt unknown option or option needing a custom quote
    API-->>App: 400 INVALID_OPTION or QUOTE_REQUIRED
  end
  API->>DB: fn_vendors_for_booking (approved, store open, offers the category, has an active service boy)
  API->>DB: fn_vendor_effective_pricing (platform default overridden by each vendor)
  loop each vendor
    API->>E: computeQuote with that vendor's rules
    Note over E: a vendor that switched a chosen option off is skipped
  end
  API-->>App: reference quote plus vendors with their own price, cheapest first
```

## 4. Booking lifecycle (customer, vendor, service boy)

```mermaid
sequenceDiagram
  autonumber
  actor C as Customer
  actor V as Vendor
  actor S as Service boy
  participant API as Vega API
  participant DB as PostgreSQL

  C->>API: GET /vendors/{id}/availability?date=
  API-->>C: slots (free while bookings are fewer than the vendor's active service boys)
  C->>API: POST /bookings (vendor, selections, slot, address) with Idempotency-Key
  API->>API: recompute price with the vendor's rules
  API->>DB: fn_booking_create
  Note over DB: locks the vendor row, checks store open, offered category, slot and capacity, writes booking, price lines and event
  API-->>C: 201 booking VOP00000012, status pending

  V->>API: GET /vendor/bookings?status=pending
  alt accept
    V->>API: PATCH /vendor/bookings/{id}/accept
    API-->>V: status confirmed
    V->>API: GET /vendor/bookings/{id}/assignable-service-boys
    V->>API: PATCH /vendor/bookings/{id}/assign (serviceBoyId)
    Note over DB: refused if the service boy is inactive, foreign, or busy at that time
    API-->>V: status assigned
  else reject
    V->>API: PATCH /vendor/bookings/{id}/reject (reason optional)
    API-->>C: booking becomes cancelled (cancelledBy vendor)
  end

  S->>API: GET /service-boy/jobs/assigned
  alt accept
    S->>API: PATCH /service-boy/jobs/{id}/accept
  else decline
    S->>API: PATCH /service-boy/jobs/{id}/decline
    Note over DB: booking returns to confirmed and the vendor assigns someone else
  end
  S->>API: PATCH .../status on_way
  S->>API: PATCH .../status arrived
  S->>API: PATCH .../status in_progress
  S->>API: PATCH .../complete (notes, signature)
  Note over DB: booking completed, completed_jobs incremented, every step recorded in booking_events
  C->>API: GET /bookings/{id}
  API-->>C: current status at any time
```

### 4.1 Status mapping between roles

| Booking status (customer and vendor) | Job status (service boy) | Who moves it |
|---|---|---|
| `pending` | — | created by the customer |
| `confirmed` | — | vendor accepts (or a service-boy decline returns it here) |
| `assigned`, not yet accepted | `assigned` ("New") | vendor assigns |
| `assigned`, accepted | `accepted` | service boy accepts |
| `on_way` | `on_way` | service boy |
| `arrived` | `arrived` | service boy |
| `in_progress` | `in_progress` (`started` accepted as an alias) | service boy |
| `completed` | `completed` | service boy |
| `cancelled` | `cancelled` | vendor reject (customer cancel and payment come later) |

## 5. Admin operations

| Task | Endpoint(s) | Effect |
|---|---|---|
| Review a vendor | `PATCH /admin/vendors/{id}/approve / reject / suspend / reactivate` | Changes the vendor and its login status; written to `admin_audit_log` |
| Create a vendor | `POST /admin/vendors` | Approved vendor plus temporary password |
| Approve a service | `PATCH /admin/service-requests/{id}/approve / reject` | Creates the live service |
| Maintain catalogue | `/admin/categories`, `/admin/areas` | Customers and the sign-up forms read these lists |
| Maintain prices and text | `PUT /admin/pricing/{category}/{key}` | New default for everyone; vendors' own overrides are kept |
| Manage people | `/admin/users`, `/admin/service-boys` | Suspend or reactivate accounts |
| Follow bookings | `GET /admin/bookings` | Read-only list with search and status filter |
| Follow quote requests | `GET /admin/quote-requests` | Enterprise office requests to answer within 24 hours |

## 6. Developer workflow

### 6.1 Daily loop

```mermaid
flowchart TD
  A["Pick a requirement<br/>docs/UI_REQUIREMENTS.md"] --> B{"Needs new data<br/>or a rule change?"}
  B -- yes --> C["Write a new migration<br/>db/migrations/NNN_name.sql<br/>tables, views, fn_* functions"]
  B -- no --> D
  C --> D["Add or change the route<br/>zod schema + handler calling fn_*"]
  D --> E["Write the integration test<br/>test/*.test.ts"]
  E --> F["npm run typecheck and npm test<br/>(temporary PostgreSQL, all migrations)"]
  F -->|"fails"| D
  F -->|"passes"| G["npm run docs:gen<br/>refresh endpoint and database references"]
  G --> H["Update docs/UI_REQUIREMENTS.md status"]
  H --> I["Commit and open a pull request"]
```

### 6.2 Add an endpoint — checklist
1. Put the request schema (zod) in the module's `schemas.ts`; reuse `IdParams`, `PagingQuery`, `errors(...)` from `src/schemas/common.ts`.
2. Add the route with `schema: { tags, summary, security, body/params/querystring, response }` — validation, types and the Swagger entry all come from it.
3. Call a database function through `rows` / `one` / `scalar`; never write SQL in a route.
4. Map the row to the shape the screen expects (`utils/http.ts` or a module mapper).
5. Test success, validation failure, wrong role (401/403) and the not-found / conflict cases.

### 6.3 Change the database — checklist
1. Create `db/migrations/NNN_description.sql`; never edit an applied migration.
2. Put the rule in a function (`fn_*`) that returns a view row; raise `VGnnn` errors for business failures.
3. Lock rows (`FOR UPDATE`) when you check a state and then change it.
4. End the file with the `schema_migrations` insert.
5. Run `npm test` — it applies every migration to a fresh database, so a broken script fails immediately.

### 6.4 Local setup
```text
npm install
copy .env.example .env      (set DATABASE_URL and JWT_ACCESS_SECRET)
npm run db:apply            (or npm run db:local for a throwaway embedded PostgreSQL on :5433)
npm run admin:create -- admin@vega.com "StrongPassword1!" "Vega Admin"
npm run dev                 (API on :4000, Swagger on /docs)
```

## 7. Release workflow

```mermaid
flowchart LR
  PR["Pull request"] --> T["npm run typecheck<br/>npm test"]
  T --> M["Merge to main"]
  M --> MIG["Apply new migrations<br/>npm run db:apply with the target DATABASE_URL"]
  MIG --> D["Render builds and starts the service<br/>npm ci, npm run build, npm start"]
  D --> H{"GET /health OK?"}
  H -- yes --> L["Live"]
  H -- no --> R["Fix forward or redeploy the previous build<br/>(migrations are forward-only)"]
```

**Order matters:** apply migrations **before** the new build starts when the new code needs them; keep each migration backward-compatible with the running version where possible (add columns and functions first, remove later).
