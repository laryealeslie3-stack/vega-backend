# Vega Backend — Architecture

Audience: developers, reviewers and technical stakeholders.
Companion documents: [DESIGN.md](./DESIGN.md) (API, data model, authentication, domain rules) · [WORKFLOWS.md](./WORKFLOWS.md) (end-to-end flows and developer workflow) · generated references in [`generated/`](./generated).

## 1. Purpose and scope

Vega is a service-booking platform (home, car and office cleaning). One backend serves **four mobile portals** built in a single React Native (Expo) app:

| Portal | Role value | What the person does |
|---|---|---|
| Customer | `user` | Browses, gets a price quote, picks a vendor and a time slot, places and follows bookings |
| Vendor | `vendor` | Applies, gets approved, accepts bookings, assigns service boys, manages prices and services |
| Service boy | `serviceBoy` | Runs the jobs the vendor assigns (accept, travel, work, complete) |
| Admin | `admin` | Approves vendors and services, manages catalogue, pricing and people |

The backend is a **modular monolith**: one deployable Node.js service in front of one PostgreSQL database.

## 2. System context

```mermaid
flowchart LR
  subgraph Clients["Mobile app (Expo / React Native)"]
    C["Customer portal"]
    V["Vendor portal"]
    S["Service boy portal"]
    A["Admin portal"]
  end

  subgraph Render["Render (native Node runtime, no Docker)"]
    API["Vega API<br/>Fastify + TypeScript"]
    DB[("PostgreSQL 14+<br/>schema vega: tables, views, fn_* functions")]
  end

  C & V & S & A -->|"HTTPS JSON<br/>Bearer access token"| API
  API -->|"parameterised SELECT * FROM fn_...()"| DB
  API -->|"verify ID token"| G["Google Sign-In"]
  API -->|"password / credential emails"| M["Resend (email)"]
  API -.->|"planned"| P["Stripe, Expo push, SMS, file storage"]
  Dev["Developers / admins"] -->|"Swagger UI at /docs"| API
```

Solid lines exist today; dashed lines are planned and not built.

## 3. Inside the API

```mermaid
flowchart TB
  subgraph Boot["Bootstrap"]
    SRV["server.ts<br/>listen + graceful shutdown"]
    APP["app.ts<br/>build the Fastify app"]
    ENV["config/env.ts<br/>validated environment"]
  end

  subgraph Plugins["Cross-cutting plugins (src/plugins)"]
    SEC["security.ts<br/>helmet, CORS, rate limit"]
    ERR["error-handler.ts<br/>one error shape"]
    SWG["swagger.ts<br/>OpenAPI + UI"]
    AUTH["auth.ts<br/>JWT sign / authenticate / authorize"]
  end

  REG["routes/index.ts<br/>mounts every module under /api/v1"]

  subgraph Modules["Feature modules (src/modules)"]
    direction LR
    M1["auth, users"]
    M2["catalog, customer"]
    M3["bookings<br/>pricing engine + mapper"]
    M4["vendors"]
    M5["service-boy"]
    M6["admin"]
  end

  SCH["schemas/ + module schemas.ts<br/>zod: validation + types + OpenAPI"]
  DBH["db/pg.ts<br/>rows / one / scalar / withTransaction"]
  PG[("PostgreSQL<br/>fn_* functions + v_* views")]

  SRV --> APP
  APP --> ENV
  APP --> Plugins
  APP --> REG --> Modules
  Modules --> SCH
  Modules --> AUTH
  Modules --> DBH --> PG
```

### 3.1 Layers and what each may do

| Layer | Location | Responsibility | Must not |
|---|---|---|---|
| Plugins | `src/plugins` | Security headers, CORS, rate limiting, the single error format, Swagger, authentication guards | Contain feature logic |
| Routes | `src/modules/*/routes.ts` (and `*.routes.ts`) | Declare endpoints with a zod schema, call the data layer, map the result | Contain SQL or business rules |
| Schemas | `src/schemas`, `src/modules/*/schemas.ts` | **One zod schema per route** = request validation + TypeScript types + Swagger entry | Be duplicated elsewhere |
| Services / engines | `modules/auth/service.ts`, `modules/bookings/pricing.ts` | Logic that is not data access: password hashing, token issuing, price calculation | Talk to HTTP |
| Mappers | `utils/http.ts`, `modules/bookings/mapper.ts` | Convert database rows to the shapes the mobile screens use | Query the database |
| Data access | `src/db/pg.ts` | Run `SELECT * FROM fn_x($1, ...)` in the `vega` schema (set as the connection search path), convert `snake_case` to `camelCase`, transactions | Build SQL from user input |
| Database | `db/migrations` | Tables, constraints, views, **functions that own the data rules** | Know about HTTP |

### 3.2 Module map

| Module (`src/modules/…`) | Responsibility |
|---|---|
| `auth` | Register, login, Google login, refresh, logout, password reset and change (`service.ts` holds the logic) |
| `users` | `/me` profile, preferences, push device tokens |
| `catalog` | Public browsing: categories, service areas, services, vendors |
| `customer` | Saved location, saved addresses, enterprise-office quote requests |
| `bookings` | Pricing options, quote, vendor slots, place and read bookings; contains the **pricing engine** (`pricing.ts`) and booking mapper |
| `vendors` | Application (public), portal (profile, locations, services, service requests, team), bookings, dashboard, pricing overrides |
| `service-boy` | Profile, online switch, location, stats, jobs |
| `admin` | Vendors, applications, service requests, catalogue, pricing defaults, people, bookings, quote requests |

## 4. Request lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant F as Fastify
  participant Pre as preValidation hooks
  participant Z as zod validator
  participant H as Route handler
  participant DB as PostgreSQL fn_*
  participant E as Error handler

  App->>F: HTTP request with Bearer token
  F->>F: helmet, CORS, rate limit
  F->>Pre: authenticate then authorize role
  Pre->>DB: fn_user_get_by_id (account still active?)
  alt not signed in or wrong role
    Pre-->>E: 401 or 403
  end
  F->>Z: validate params, query, body
  alt invalid input
    Z-->>E: 400 VALIDATION_ERROR with field messages
  end
  F->>H: typed request
  H->>DB: SELECT * FROM fn_...(args)
  alt business rule broken
    DB-->>E: exception with SQLSTATE VGnnn
  end
  DB-->>H: typed rows
  H-->>App: 200 flat JSON body
  E-->>App: status plus message, code, errors
```

Two ordering rules are deliberate:
1. **Authentication runs in `preValidation`**, so an unauthorised caller gets 401/403 before any validation detail is revealed.
2. **Every response, including errors and deletes, carries a JSON body** — the mobile client calls `response.json()` on all responses, so empty bodies (204) would count as failures.

## 5. Data access: database functions

All reads and writes go through PostgreSQL **functions** (`fn_*`) that return typed rows (`SETOF v_*` views or `RETURNS TABLE`). The API never builds ad-hoc SQL.

```mermaid
flowchart LR
  R["Route handler"] -->|"one('fn_booking_create', [...])"| H["db/pg.ts"]
  H -->|"SELECT * FROM fn_booking_create($1,...)"| F["fn_booking_create()"]
  F --> T[("tables<br/>constraints, indexes")]
  F --> V["v_bookings view<br/>typed row shape"]
  V -->|"snake_case rows"| H
  H -->|"camelCase objects"| R
  F -. "RAISE ... ERRCODE 'VG409'" .-> X["error handler<br/>HTTP 409 + message"]
```

Why this pattern (decision record in section 9): business invariants live next to the data, are executed atomically in one round trip, are testable with plain SQL, and the API layer stays thin. Details and conventions: [DESIGN.md §7](./DESIGN.md#7-database-function-conventions).

## 6. Cross-cutting concerns

| Concern | Approach | Where |
|---|---|---|
| Configuration | 12-factor: everything from environment variables, validated at start-up (the process exits on a bad config) | `config/env.ts` |
| Errors | One shape `{ message, code, errors? }`; PostgreSQL errors mapped (`VGnnn` → HTTP status, `23505` → 409, `22P02`/`23503` → 400) | `plugins/error-handler.ts` |
| Security | `helmet`, CORS allow-list from env, global rate limit 300/min, stricter limits on credential endpoints (10/min, vendor application 5/min), argon2 passwords, hashed tokens at rest | `plugins/security.ts`, `utils/crypto.ts` |
| Authentication | Short-lived JWT access token + rotating refresh token; account status re-checked in the database on every request | `plugins/auth.ts`, `modules/auth/service.ts` |
| Observability | Structured JSON logs (pino via Fastify) with request ids; `/health` checks the database | `app.ts` |
| API documentation | OpenAPI generated from the zod schemas; Swagger UI at `/docs` (can be disabled with `DOCS_ENABLED=false`) | `plugins/swagger.ts` |
| Time | Stored as `timestamptz` (UTC). Business "day" and time slots use the platform `timezone` setting (default UTC) | `platform_settings` |
| Money | `numeric(12,2)` in USD; computed on the server only | `modules/bookings/pricing.ts` |
| Idempotency | `Idempotency-Key` header on booking creation, backed by a partial unique index | `fn_booking_create` |
| Concurrency | `SELECT ... FOR UPDATE` on the vendor row serialises slot booking; transitions lock the booking row | `fn_booking_create`, `fn_*_job_*` |

## 7. Deployment

```mermaid
flowchart LR
  Dev["Developer"] -->|"git push"| Repo["Git repository"]
  Repo -->|"Blueprint render.yaml"| Build["Render build<br/>npm ci, npm run build"]
  Build --> Web["Web service vega-api<br/>npm start, health check /health"]
  Web --> PG[("Render PostgreSQL")]
  DBA["Owner / CI"] -->|"npm run db:apply<br/>(numbered migrations)"| PG
  Phone["Mobile app"] -->|"EXPO_PUBLIC_API_URL<br/>https://host/api/v1"| Web
```

* **Runtime:** native Node.js service on Render (no Docker), defined by `render.yaml`.
* **Database:** managed PostgreSQL. Migrations are applied explicitly (`npm run db:apply` or by running the SQL files in order) — they are not run automatically on deploy.
* **Environments:** the same build runs everywhere; behaviour differs only through environment variables (see [DESIGN.md §9](./DESIGN.md#9-configuration-reference)).
* **Client wiring:** the app's base URL must include the version prefix (`…/api/v1`) because its HTTP client uses paths like `/auth/login`.

## 8. Quality strategy

| Level | What | How |
|---|---|---|
| Static | Type safety | TypeScript `strict`, `npm run typecheck` |
| Contract | Requests/responses/OpenAPI | zod schemas; `test/docs.test.ts` asserts the spec covers every module |
| Integration | The whole stack | Each test file starts a **throwaway embedded PostgreSQL**, applies all migrations, drives the real HTTP app with `fastify.inject` (65 tests) |
| Safety net | Test runner robustness | Files run sequentially (`--test-concurrency=1`); every file exits itself shortly after teardown |

## 9. Architecture decisions

| # | Decision | Why | Trade-off |
|---|---|---|---|
| ADR-1 | **Modular monolith** | Small team, one deployable, simple transactions | Must keep module boundaries disciplined |
| ADR-2 | **Data rules in PostgreSQL functions**, no ORM | Invariants and locking beside the data; atomic; thin API | SQL skills required; changes ship as migrations |
| ADR-3 | **zod as the single source** of validation, types and OpenAPI | No drift between code and docs | Response schemas document but do not filter output |
| ADR-4 | **Flat JSON bodies** (no `{data, success}` envelope) | The existing mobile client reads the raw body as `data` | Fixed contract with the app |
| ADR-5 | **JWT access + rotating refresh tokens**, account status checked per request | Stateless scale with instant lock-out of disabled accounts | One database read per authenticated request |
| ADR-6 | **Data-driven pricing** (`pricing_rules`, vendor overrides) | Admin/vendor change prices without a release | Engine must validate every option |
| ADR-7 | **Native Node on Render, no Docker** | Simplest hosting for this team | Less environment parity than containers |
| ADR-8 | **Numbered, forward-only migrations** | Auditable and repeatable across environments | Applied files must never be edited |

## 10. Best practices applied

### Node.js
| Practice | Applied as |
|---|---|
| Validate at the edge | zod on params, query and body of every route |
| Fail fast on configuration | `env.ts` validates and exits on invalid env |
| Centralised error handling | one handler, one error shape, internal errors never leak details |
| Don't block the event loop | argon2 (native, async) for hashing; no CPU-heavy work in handlers |
| Pool connections | one `pg.Pool` (max 10) shared by all handlers |
| Graceful shutdown | `SIGINT`/`SIGTERM` close the server and drain the pool |
| Secure defaults | helmet, CORS list, rate limits, request body limit 1 MB, `trustProxy` behind Render |
| Typed code | strict TypeScript; routes get typed `req.body/query/params` from the schema |
| Small modules | one folder per feature; routes registered in one place |
| Test against reality | integration tests on a real PostgreSQL, not mocks |

### PostgreSQL
| Practice | Applied as |
|---|---|
| Versioned, idempotent migrations | `db/migrations/NNN_*.sql`, tracked in `schema_migrations` |
| Integrity in the schema | foreign keys, `CHECK` constraints for every status, `NOT NULL` where required |
| Right types | `uuid` keys, `timestamptz`, `numeric` for money, `jsonb` for snapshots, arrays for small lists |
| Targeted indexes | foreign keys, status/lookup columns, **partial unique** indexes (`lower(email)`, Google id, idempotency key) |
| Parameterised access only | every call passes arguments as `$n`; function names are allow-listed by regex |
| Atomic multi-step changes | each function is one transaction; row locks (`FOR UPDATE`) for capacity and state transitions |
| Typed result shapes | views (`v_*`) define row shapes used by functions |
| Audit trail | `booking_events`, `admin_audit_log` |
| Least privilege (recommended) | run the API with a role that may only `EXECUTE` the `fn_*` functions |
| Don't store secrets in clear | password hashes (argon2), refresh and reset tokens stored as SHA-256 hashes |

## 11. Known limitations and roadmap

Tracked per screen in [UI_REQUIREMENTS.md](./UI_REQUIREMENTS.md). Main open areas: payments (Stripe) and customer cancellation rules, ratings and reviews, notifications and push, chat, earnings and payouts, file upload, admin dashboard definitions. Tables for several of these already exist in the schema (marked *reserved* in [generated/database.md](./generated/database.md)) but no endpoint uses them yet.
