# Vega — UI ↔ API Integration Guide

For **frontend developers** connecting the Expo / React Native app (`D:\Workspace\vega`) to the backend.
It lists every screen, the endpoints it uses, what goes in, what comes back, how the data lands in the UI, and what to keep in state.

| Companion | Use it for |
|---|---|
| [`generated/api-types.ts`](./generated/api-types.ts) | **Exact TypeScript types** of every request and response (generated from the live OpenAPI spec) |
| [`generated/endpoints.md`](./generated/endpoints.md) | Complete endpoint list |
| `http://localhost:4000/docs` | Swagger UI — try any call in the browser |
| [UI_REQUIREMENTS.md](./UI_REQUIREMENTS.md) · [UI_INTEGRATION_PLAN.md](./UI_INTEGRATION_PLAN.md) | What is built, and the step-by-step integration plan |

All JSON examples below are **real responses** captured from the running backend (arrays shortened to one item, long text trimmed, UUIDs left intact).

---

## 1. Ground rules

### 1.1 Connection
| Item | Value |
|---|---|
| Base URL | `EXPO_PUBLIC_API_URL`, **must end in `/api/v1`** (e.g. `http://localhost:4000/api/v1`; Android emulator `http://10.0.2.2:4000/api/v1`; phone `http://<computer IP>:4000/api/v1`). Set it in the app's `.env.local` |
| Headers | `Content-Type: application/json`, and `Authorization: Bearer <token>` on protected calls (added automatically by `services/api.ts` after `setAuthSession`) |
| Success body | The plain resource — **no envelope**. Lists are plain arrays |
| Error body | `{ "message": string, "code": string, "errors"?: { field: string[] } }`. Show `message` to the user |
| Every response has a JSON body | Including deletes and logout (the client calls `response.json()` on everything) |

### 1.2 Using the app's client (`src/services/api.ts`)
`api.get/post/put/patch/delete` return `{ data, success, message }` and **never throw**: on any error `success` is `false` and `message` holds the server's text.

```ts
const res = await vendorApi.getServices();            // or api.get('/vendor/services')
if (!res.success) { Alert.alert('Error', res.message); return; }
setServices(res.data as VendorService[]);            // res.data IS the response body
```
Typed alternative (copy from `generated/api-types.ts`):
```ts
import type { ApiResponse, ApiBody } from '…/api-types';
type Booking = ApiResponse<'GET /bookings/{id}'>;
```

### 1.3 Authentication and tokens
| Step | What happens |
|---|---|
| Login | `POST /auth/login` → `{ user, token, refreshToken }`. Call `setAuthSession(token, refreshToken)` and `dispatch(loginSuccess({ user, token }))` |
| Access token | Lives **10 minutes** (configurable). The client renews it automatically **once** on `401 TOKEN_EXPIRED` using the refresh token — screens do nothing special |
| Refresh token | Rotates on every renewal; kept in memory only (no storage library installed, so an app restart logs out) |
| Logout | `signOut()` (calls `POST /auth/logout` and forgets both tokens) then `dispatch(logout())` |
| Other 401 | `UNAUTHORIZED` / `Account unavailable` (e.g. account suspended): send the user to login |

```mermaid
flowchart LR
  L["POST /auth/login<br/>email + password"] --> R{"user.role"}
  R -- user --> U["/(user)/location"]
  R -- vendor --> V["/(vendor)/home"]
  R -- serviceBoy --> S["/(serviceBoy)/home"]
  R -- admin --> A["/(admin)/home"]
  L -. "403 VENDOR_PENDING / VENDOR_REJECTED / ACCOUNT_DISABLED" .-> E["Alert with the server message"]
```
The login screen has **no role picker**: the role comes from the account.

### 1.4 Error handling (same everywhere)
| HTTP · `code` | Meaning | What the screen does |
|---|---|---|
| 400 `VALIDATION_ERROR` | A field is invalid; `errors` has messages per field | `Alert('Error', message)` (first message is already readable) |
| 400 `QUOTE_REQUIRED` / `INVALID_OPTION` | Option needs a custom quote / unknown option | Show message; for `QUOTE_REQUIRED` open the quote-request form |
| 401 `INVALID_CREDENTIALS` | Wrong email/password (or wrong current password) | Show message |
| 401 other | Not signed in | Go to login |
| 403 `VENDOR_PENDING` / `VENDOR_REJECTED` | Vendor not approved | Show message (it carries the rejection reason) |
| 403 `FORBIDDEN` | Wrong portal for this account | Go to login |
| 404 `NOT_FOUND` | Record gone or not yours | Show message, refresh list |
| 409 `CONFLICT` / `OPTION_UNAVAILABLE` | State changed (slot taken, booking already accepted…) | Show message **and refetch** the screen's data |
| 429 `RATE_LIMITED` | Too many requests | Ask the user to retry shortly |
| 503 `DATABASE_UNAVAILABLE` | Server problem | Generic "try again later" |

### 1.5 Conventions you will meet on many screens
| Topic | Rule |
|---|---|
| IDs | UUID strings. Categories and areas must be used by **id** (the screens' hard-coded `'1'`, `'2'` ids go away) |
| Money | USD numbers (`478`, `35.44`). Show with `$`. Exact to the cent: show the cents when there are any |
| Dates | `scheduledAt` ISO timestamp. Ready-made display strings: `scheduledDate` (`2026-11-06`) and `scheduledTime` (`10:00 AM`) in the platform time zone |
| Lists | Plain arrays. Optional `?page=1&limit=50` (limit max 100). Filtering and search are query parameters (`status`, `search`) — do client-side filtering only for tiny lists |
| Aliases | Where a screen and another screen name the same field differently the API sends both: `amount`/`totalAmount`, `assignedJobs`/`assignedOrders`, `completedJobs`/`completedOrders`, `category`/`categoryName`, `bookingsCount`/`totalBookings`, `zipCode`/`pincode`, `name`/`ownerName` (vendor) |
| Booking statuses | `pending → confirmed → assigned → on_way → arrived → in_progress → completed`, plus `cancelled` |
| Real time | Push notifications for the phone, no websocket. **Refetch on screen focus**, after any action, and (for status-following screens) poll every 20–30 s |

### 1.6 State management
| Kind of data | Where to keep it |
|---|---|
| Session (`user`, `token`) | Redux `authSlice` (already used by login) |
| Lists and details shown on one screen | **Screen-local `useState`**, loaded in `useEffect` / on focus. Keep the screen's existing variable names so JSX is untouched |
| Reference lists used by several screens (categories, areas) | Fetch once and share (small hook or Redux). Both change rarely |
| Customer booking in progress | The flow already forwards **route params** step to step; keep that. Carry: `category`, `selections` (option keys), `areaId`, then `vendorId`, `scheduledAt`, `address`, `instructions`. Store the latest `quote` from `POST /bookings/quote` |
| Customer location | After `PUT /me/location` keep `area.id` (needed as `areaId` in quotes) in Redux `userSlice` |
| Mutations | Call the API, then **replace the item from the response** (every action returns the updated record) or refetch. Avoid optimistic updates: state changes can be refused (409) |
| Loading / error | A `loading` flag per screen; show the server `message` on failure; keep the existing empty-state texts |

Existing slices (`vendorSlice`, `adminSlice`, `serviceBoySlice`, `userSlice`) were designed for this data but no screen reads them yet; the guide assumes screen-local state because it is the smallest change. If you prefer slices, dispatch the response into them instead — the field names already match.

---

## 2. Screen → endpoint index

Legend — **App**: ✅ connected in the app today · ⏳ planned step · 🔒 backend exists, no screen/UI control · ⛔ no backend yet (stays mock).

### Auth
| Screen (`src/app/…`) | Endpoints | App |
|---|---|---|
| `index.tsx` (splash) | none | — |
| `(auth)/login.tsx` | `POST /auth/login` | ✅ |
| `(auth)/register.tsx` | `POST /auth/register` | ✅ |
| `(auth)/forgot-password.tsx` | `POST /auth/forgot-password` | ✅ |
| `(auth)/vendor-register.tsx` | `GET /categories`, `GET /areas`, `POST /vendor/register` | ⏳ step 2 |
| Google button on login/register | `POST /auth/google` | 🔒 (needs `expo-auth-session`) |

### Customer
| Screen | Endpoints | App |
|---|---|---|
| `(user)/location.tsx` | `PUT /me/location` | ⏳ step 6 |
| `(user)/home.tsx` | `POST /bookings/quote` (card "from" prices, optional) | ⏳ step 6 |
| `(user)/booking/home/cleaning-type · home-size · home-extras` | `GET /pricing/home`, `POST /bookings/quote` | ⏳ step 6 |
| `(user)/booking/car/car-type · car-service · car-extras` | `GET /pricing/car`, `POST /bookings/quote` | ⏳ step 6 |
| `(user)/booking/office/office-size · office-service · office-extras` | `GET /pricing/office`, `POST /bookings/quote`, `POST /quote-requests` | ⏳ step 6 |
| `(user)/booking/choose-cleaner.tsx` ("Choose vendor") | `POST /bookings/quote` | ⏳ step 6 |
| `(user)/booking/schedule.tsx` | `GET /vendors/{id}/availability`, `GET /me/addresses` | ⏳ step 6 |
| `(user)/booking/confirmation.tsx` | `POST /bookings` | ⏳ step 6 |
| `(user)/bookings.tsx` | `GET /bookings`, `GET /bookings/{id}` | ⏳ step 6 |
| `(user)/profile.tsx` | `GET /me`, `PUT /me`, `PUT /me/preferences`, `/me/addresses`, `POST /auth/logout` | logout ✅, rest ⏳ |
| `(user)/vendors.tsx` | `GET /vendors` (basic list only) | ⏳ partial |
| `(user)/services.tsx` | `GET /services`, `GET /services/{id}` | 🔒 (screen unreachable) |
| `(user)/chat/[cleanerId].tsx` | — | ⛔ |

### Vendor
| Screen | Endpoints | App |
|---|---|---|
| `(vendor)/home.tsx` | `GET /vendor/dashboard`, `PATCH /vendor/store-status` | ⏳ step 4 |
| `(vendor)/bookings.tsx` | `GET /vendor/bookings`, `GET /vendor/bookings/counts`, `PATCH …/accept`, `…/reject`, `GET …/assignable-service-boys`, `PATCH …/assign` | ⏳ step 4 |
| `(vendor)/services.tsx` | `GET /vendor/services`, `PATCH /vendor/services/{id}/toggle` | ⏳ step 4 |
| `(vendor)/add-service-request.tsx` | `GET /categories`, `GET /vendor/locations`, `POST /vendor/service-requests` | ⏳ step 4 |
| `(vendor)/my-service-requests.tsx` | `GET /vendor/service-requests`, `POST /vendor/service-requests/{id}/resubmit` | ⏳ step 4 |
| `(vendor)/service-boys.tsx` (Team) | `GET /vendor/service-boys` (+ `POST`, `PUT`, `DELETE` for the FAB/Edit) | ⏳ step 4 |
| `(vendor)/profile.tsx` | `GET /vendor/profile`, `PUT /vendor/profile`, `POST /auth/logout` | logout ✅, rest ⏳ |
| `(vendor)/change-password.tsx` | `POST /vendor/change-password` | ⏳ step 4 |
| (no screen) prices and text per option | `GET/PUT/DELETE /vendor/pricing/{category}[/{key}]` | 🔒 |
| (no screen) service locations | `GET/POST/PUT/PATCH/DELETE /vendor/locations…` | 🔒 |

### Service boy
| Screen | Endpoints | App |
|---|---|---|
| `(serviceBoy)/home.tsx` | `GET /service-boy/stats`, `PATCH /service-boy/status`, `POST /service-boy/location`, `GET /service-boy/jobs/assigned` | ⏳ step 5 |
| `(serviceBoy)/jobs.tsx` | `GET /service-boy/jobs/assigned`, `GET /service-boy/jobs/completed`, `PATCH …/accept`, `…/decline`, `…/status` | ⏳ step 5 |
| `(serviceBoy)/earnings.tsx` | — | ⛔ |
| `(serviceBoy)/profile.tsx` | `GET /service-boy/profile`, `PUT /service-boy/profile`, `POST /auth/logout` | logout ✅, rest ⏳ |

### Admin
| Screen | Endpoints | App |
|---|---|---|
| `(admin)/home.tsx` | — (counts can come from the two pending lists below) | ⛔ |
| `(admin)/vendors.tsx` | `GET /admin/vendors`, `PATCH /admin/vendors/{id}/approve` | ⏳ step 3 |
| `(admin)/vendor-requests.tsx` | `GET /admin/vendor-requests` | ⏳ step 3 |
| `(admin)/vendor-request-detail.tsx` | `GET /admin/vendor-requests/{id}`, `PATCH …/approve`, `PATCH …/reject` | ⏳ step 3 |
| `(admin)/service-requests.tsx` | `GET /admin/service-requests`, `PATCH …/approve`, `PATCH …/reject` | ⏳ step 3 |
| `(admin)/add-vendor.tsx` | `GET /categories`, `GET /areas`, `POST /admin/vendors` | ⏳ step 2 |
| `(admin)/service-boys.tsx` | `GET /admin/service-boys`, `PATCH …/status` | ⏳ step 3 |
| `(admin)/bookings.tsx` | `GET /admin/bookings`, `GET /admin/bookings/{id}` | ⏳ step 3 |
| `(admin)/notifications.tsx` | — | ⛔ |
| `(admin)/settings.tsx` | `POST /auth/logout` | logout ✅ |
| (no screen) platform prices/text, customers, quote requests | `/admin/pricing/…`, `/admin/users…`, `GET /admin/quote-requests` | 🔒 |

---

## 3. Data shapes used by many screens

Real examples. Full types: `generated/api-types.ts`.

### 3.1 Session (login / register / refresh)
```json
{ "user": { "id": "e70401fe-…", "email": "c…@example.com", "name": "Cathy Customer", "phone": "",
            "role": "user", "mustChangePassword": false },
  "token": "<access-token JWT>", "refreshToken": "<refresh-token>" }
```
`phone` is `""` when unknown. `mustChangePassword: true` means the account still has a temporary password (vendors created by an admin, service boys).

### 3.2 Booking (customer, vendor and admin screens)
```json
{ "id": "8133b8a8-…", "bookingId": "VOP00000001", "code": "VOP00000001",
  "serviceName": "Deep Cleaning", "category": "Home Cleaning",
  "serviceDetails": "2 Bedrooms, 2 Bathrooms, Large (2,500 - 4,000 sq. ft.) • Extras: Inside Oven",
  "customerId": "e70401fe-…", "customerName": "Cathy Customer", "customerPhone": null, "customerEmail": "c…@example.com",
  "vendorId": "d5819360-…", "vendorName": "Sparkle Clean Co",
  "serviceBoyId": "f7771f4e-…", "serviceBoyName": "Sam Boy", "serviceBoyPhone": "5559990000",
  "status": "pending",
  "scheduledAt": "2026-11-06T10:00:00.000Z", "scheduledDate": "2026-11-06", "scheduledTime": "10:00 AM",
  "address": "123 Main St, Apt 4B", "coordinates": { "lat": 40.75, "lng": -73.98 }, "instructions": "Ring the bell",
  "selections": { "cleaningType": "deep", "bedrooms": "2", "bathrooms": "2", "footage": "large", "extras": ["oven"] },
  "amount": 472.5, "totalAmount": 472.5,
  "priceBreakdown": { "servicePrice": 437.5, "discount": 0, "platformFee": 0, "taxRate": 0.08, "tax": 35, "total": 472.5 },
  "paymentStatus": "pending", "createdAt": "2026-11-05T05:40:18.887Z" }
```
`serviceBoy*` fields only appear after a service boy is assigned; `cancelReason`/`cancelledBy` only when cancelled. `paymentStatus` is `pending` until payments exist.

### 3.3 Status → label (what each portal shows)
| `status` | Customer badge | Vendor badge | Service-boy job status (`status` in `/service-boy/jobs`) |
|---|---|---|---|
| `pending` | Pending | Pending | — |
| `confirmed` | Confirmed | Confirmed | — |
| `assigned` | Assigned | Assigned | `assigned` → **"New"**; after accepting → `accepted` |
| `on_way` | On the way | On Way | `on_way` → "On Way" |
| `arrived` | Arrived | Arrived | `arrived` |
| `in_progress` | In Progress | In Progress | `in_progress` |
| `completed` | Completed | Completed | `completed` |
| `cancelled` | Cancelled | Cancelled | `cancelled` |

### 3.4 Quote
```json
{ "quote": { "category": "home", "currency": "USD", "serviceName": "Deep Cleaning",
             "serviceDetails": "2 Bedrooms, 2 Bathrooms, Large (2,500 - 4,000 sq. ft.) • Extras: Inside Oven",
             "servicePrice": 437.5, "discount": 0, "taxRate": 0.08, "tax": 35, "total": 472.5, "lines": [ { "kind": "base", "label": "Deep Cleaning", "amount": 332.5 } ] },
  "vendors": [ { "id": "d5819360-…", "businessName": "Sparkle Clean Co", "rating": 0, "totalReviews": 0, "totalBookings": 0,
                 "servicesCount": 1, "isVerified": true, "logo": null,
                 "quote": { "servicePrice": 437.5, "total": 472.5 } } ] }
```
`quote` = platform reference price. Each vendor carries **its own** `quote` (its price overrides applied); vendors come cheapest first.

### 3.5 Vendor (admin lists, vendor profile)
```json
{ "id": "d5819360-…", "name": "Vee Vendor", "ownerName": "Vee Vendor", "businessName": "Sparkle Clean Co",
  "email": "v…@example.com", "phone": "5551234567", "description": "We provide reliable home and car cleaning…",
  "yearsInBusiness": 5, "licenseNumber": "LIC-123",
  "status": "pending", "approvalStatus": "pending", "rejectionReason": null,
  "categories": [ { "id": "33532ff5-…", "name": "Home Cleaning", "icon": "home-outline" } ],
  "serviceAreas": [ { "id": "6389a110-…", "name": "Manhattan", "city": "New York", "state": "NY", "pincode": "10001", "zipCode": "10001" } ],
  "services": 0, "totalServiceBoys": 0, "totalBookings": 0, "totalRevenue": 0, "rating": 0, "totalReviews": 0,
  "reviewedAt": null, "createdAt": "2026-11-05T05:40:18.723Z" }
```
`status` is the **screen's word**: `active` (approved), `pending`, `rejected`, `suspended`. `approvalStatus` is the raw value (`approved`, `under_review`, …).

### 3.6 Service boy (vendor Team, admin list, profile)
```json
{ "id": "f7771f4e-…", "userId": "4a493382-…", "vendorId": "d5819360-…", "vendorName": "Sparkle Clean Co",
  "name": "Sam Boy", "email": "boy…@example.com", "phone": "5559990000", "avatar": null,
  "status": "active", "isOnline": false, "rating": 0, "totalReviews": 0,
  "completedJobs": 0, "assignedJobs": 0, "completedOrders": 0, "assignedOrders": 0,
  "createdAt": "2026-11-05T05:40:18.799Z", "joinedAt": "2026-11-05T05:40:18.799Z" }
```

### 3.7 Service request (vendor "My Service Requests", admin "Service Requests")
```json
{ "id": "366b9a2d-…", "vendorId": "d5819360-…", "vendorName": "Sparkle Clean Co",
  "categoryId": "33532ff5-…", "categoryName": "Home Cleaning", "serviceName": "Carpet Cleaning",
  "description": "Steam cleaning for all carpet types", "price": 100, "duration": 120,
  "serviceableAreaIds": ["6389a110-…"], "serviceableAreas": [ { "id": "6389a110-…", "name": "Manhattan", "city": "New York", "state": "NY" } ],
  "status": "pending", "submittedAt": "2026-11-05T05:40:18.776Z", "reviewedAt": null, "reviewedBy": null,
  "rejectionReason": null, "notes": null, "serviceId": null }
```
`duration` is minutes (a number) — format it yourself (`120` → "2h 0m"). `serviceId` is filled when approved.

---

## 4. Authentication screens

### 4.1 Login — `(auth)/login.tsx` — ✅ connected
| When | Request | Returns |
|---|---|---|
| "Sign in" pressed | `POST /auth/login` body `{ email, password }` (no role) | Session (§3.1) |

* Use: `user.role` picks the portal (§1.3); `token` + `refreshToken` → `setAuthSession`; `user` → `loginSuccess`.
* Errors, shown with `Alert('Error', message)`: `401 INVALID_CREDENTIALS`, `403 VENDOR_PENDING` ("…2-3 business days."), `403 VENDOR_REJECTED` (message includes the admin's reason), `403 VENDOR_SUSPENDED` ("Your account has been suspended"), `403 ACCOUNT_DISABLED`.
* State: `setLoading(true)` before, `loginFailure(message)` on error (resets the spinner).
* "Skip" (guest) is unchanged: it creates a local guest with no token, so protected calls fail (open decision D10).

### 4.2 Register (customer) — `(auth)/register.tsx` — ✅ connected
| Request | Returns |
|---|---|
| `POST /auth/register` body `{ name, email, password }` (phone and role optional) | `201` Session (ignored: the screen sends the user to login) |

* Password rule: **8+ characters** (the screen's client check was raised to match). Server messages: `400 password: Password must be at least 8 characters`, `409 EMAIL_TAKEN`.
* Only customers register here. Vendors apply (§4.4); service boys are created by vendors; admins by script.

### 4.3 Forgot password — `(auth)/forgot-password.tsx` — ✅ connected
| Request | Returns |
|---|---|
| `POST /auth/forgot-password` body `{ email }` | `200 { message }` — **always**, whether or not the email exists |

* Customers only. The email holds a 6-digit code (10 minutes, 5 tries). The app then opens `(auth)/reset-password.tsx`, which calls `POST /auth/reset-password` `{ email, code, password }` (password ≥ 8; all sessions are revoked afterwards).

### 4.4 Vendor registration — `(auth)/vendor-register.tsx` — ⏳ step 2
| When | Request | Returns |
|---|---|---|
| Screen opens (steps 3 and 4) | `GET /categories` | `[{ id, name, icon, color, … }]` |
| | `GET /areas` | `[{ id, name, city, state, pincode, zipCode, … }]` |
| Step 4 "Submit" | `POST /vendor/register` | `201 { message, vendorId, status: "pending" }` |

Request body (field names exactly as the form's state):
```json
{ "ownerName": "Vee Vendor", "email": "v@example.com", "phone": "5551234567", "password": "secret1",
  "businessName": "Sparkle Clean Co", "businessDescription": "We provide reliable home and car cleaning with five years of experience.",
  "yearsInBusiness": 5, "licenseNumber": "LIC-123",
  "categoryIds": ["33532ff5-…"], "areaIds": ["6389a110-…"] }
```
* **Replace the hard-coded lists** with the two GET calls and store **ids** in `selectedCategories` / `selectedAreas`. The area card's "city" line is the API's `name`; its second line is `state` + `zipCode`.
* Validation texts are the form's own (description ≥ 20 chars, phone ≥ 10, password ≥ 6, at least one category and area). `yearsInBusiness` is optional: send a number or omit it (never `""`).
* Success: show the existing "Application Submitted!" alert, then go to login. The vendor cannot log in until an admin approves (`VENDOR_PENDING`).
* **First run:** the area list is empty until an admin creates areas (`POST /admin/areas`, Swagger).

---

## 5. Customer portal

### 5.1 Enable location — `(user)/location.tsx` — ⏳ step 6
| When | Request | Returns |
|---|---|---|
| Permission granted, coordinates read | `PUT /me/location` body `{ latitude, longitude }` | `{ latitude, longitude, updatedAt, area: { id, name, city, state, distanceKm } \| null }` |

```json
{ "latitude": 40.75, "longitude": -73.98, "updatedAt": "2026-11-05T05:40:18.845Z",
  "area": { "id": "6389a110-…", "name": "Manhattan", "city": "New York", "state": "NY", "distanceKm": 3.75 } }
```
* Replace the existing `console.log('User Location:', …)` with this call (keep the navigation to `home`).
* State: keep `area` (or just `area.id`) in Redux `userSlice` — it is the `areaId` for quotes. `area` is `null` when no service area covers the point: then omit `areaId` (all vendors) or show "not available in your area".
* `GET /me/location` returns the saved value (404 until saved).

### 5.2 Home — `(user)/home.tsx` — ⏳ step 6 (optional)
The three service cards (Home / Car / Office) show an all-inclusive "from" price. Today these are hard-coded (`219`, `99`, `199`). The server price for the **default selection** is what a customer would actually pay:

| Card | Default selection | `quote.total` |
|---|---|---|
| Home | standard, 1 BR, 1 BA, standard size | **$211** |
| Car | sedan, exterior | **$97** |
| Office | small, standard | **$189** |

Get it with `POST /bookings/quote` (needs login). Tapping a card still starts the flow with `serviceCategory` = `home` / `car` / `office`.

### 5.3 Booking flow — option screens
Applies to `booking/home/*`, `booking/car/*`, `booking/office/*`.

| When | Request | Returns |
|---|---|---|
| First option screen of a flow opens | `GET /pricing/{category}` (`home` \| `car` \| `office`) — public | Every option with price, text, order |
| Running total on later screens / extras screen | `POST /bookings/quote` | Quote (§3.4) |

`GET /pricing/home` (trimmed):
```json
{ "category": "home", "currency": "USD", "serviceBase": 190,
  "fields": [ { "field": "cleaningType", "kind": "single", "required": true,
      "options": [ { "key": "standard", "label": "Standard Cleaning", "type": "multiplier", "value": 1, "requiresQuote": false,
                     "description": "Regular maintenance cleaning to keep your home fresh and tidy.",
                     "included": ["Dusting all surfaces", "Vacuuming & mopping floors"], "durationLabel": null, "examples": null } ] } ] }
```
**How the response maps onto the UI**
| API | UI element |
|---|---|
| `fields[].field` | Which section: `cleaningType`, `bedrooms`, `bathrooms`, `footage`, `extras` (home) · `carType`, `serviceType`, `extras` (car) · `size`, `serviceType`, `extras` (office) |
| `options[].label` | Option title |
| `options[].description` | Subtitle under the title |
| `options[].included[]` | "What's included" bullet list |
| `options[].durationLabel` | Duration chip (e.g. "1-1.5 hours") |
| `options[].examples` | Example car models under a vehicle size |
| `options[].type` + `value` | Badge: `multiplier` 1.75 → "+75%"; `surcharge` 20 → "+$20"; value 0 → "Base" |
| `options[].requiresQuote` | Selecting it must open the quote-request form (§5.9), not continue |
| `kind: "multiple"` | Multi-select (extras) |

**Selections sent to the server** (values are the option `key`s; keep them in the route params / draft):
```json
{ "category": "home", "selections": { "cleaningType": "deep", "bedrooms": "2", "bathrooms": "2", "footage": "large", "extras": ["oven"] } }
```
**Option keys: screens vs server** — *render from `GET /pricing/...` so keys are always right.* Today's screens use their own ids:

| Flow | Screen id | Server key |
|---|---|---|
| Home | `standard`, `deep`, `moveinout` · beds `studio,1,2,3,4` · baths `1…5+` · footage `standard,large,verylarge,estate` · extras `oven,refrigerator,windows,laundry` | **same** (server also has bedrooms `5+`, extras `cabinets`, `garage`). Footage `custom` is not supported (needs a quote) |
| Car type | `compact`, `sedan`, `suv`, `large` | **same** (multipliers 1 / 1.15 / 1.35 / 1.5) |
| Car service | `exterior`, `interior`, `full`, `detailing` | **same** (fixed prices $35 / $55 / $79 / $149) |
| Car extras | `leather, odor, headlight, petHair, wax, engine` | **same** |
| Office size | `small, medium, large, enterprise` | **same** (fixed $149 / $299 / $549; `enterprise` → `QUOTE_REQUIRED`) |
| Office service | `standard, deep, disinfection, moveinout` | **same** (multipliers 1 / 1.5 / 1.8 / 2) |
| Office extras | `carpet, windows, upholstery, floor, hvac, electronics, supplies, recycling` | **same** |
| Office restrooms | stepper, first 2 free, +$25 each | send `selections.restrooms` (1-20); described by the `restrooms` field of `GET /pricing/office` |

Admins can add more options (`PUT /admin/pricing/{category}/{key}`), so a server-rendered list automatically shows them.

* **Prices:** do not hard-code; call the quote endpoint. Formulas (`round2` = to the cent): home `round2(base × cleaningMultiplier) + surcharges + extras`; car `round2(service price × car-type multiplier) + extras`; office `round2((size price + restroom surcharge) × service multiplier) + extras`; then `- coupon`, `+ tax`. There is no platform fee.
* **Sales tax** depends on the address: send `location`, `city` and `state` with `POST /bookings/quote` and `POST /bookings/coupon`; `POST /bookings` takes them from `address` (and `location` when the address has no position). Until the address is known show the service price and "+ sales tax".
* Bedroom / bathroom counts may be sent as numbers or strings. Home footage `custom` (over 10,000 sq. ft.) returns `QUOTE_REQUIRED`: send the customer to `POST /quote-requests` (with `category: "home"`).
* Errors: `400 INVALID_OPTION` (key not in the list), `400 QUOTE_REQUIRED` (e.g. enterprise office).

### 5.4 Choose vendor — `(user)/booking/choose-cleaner.tsx` — ⏳ step 6
The customer picks a **vendor**; the vendor assigns the service boy later.

| When | Request | Returns |
|---|---|---|
| Screen opens | `POST /bookings/quote` body `{ category, selections, location, city, state, scheduledAt }` | Quote with `vendors[]` (§3.4) |

| Card element (today's name) | Comes from |
|---|---|
| name | `vendors[].businessName` |
| rating, "(n reviews)" | `vendors[].rating`, `vendors[].totalReviews` |
| jobs completed | `vendors[].totalBookings` |
| price | `vendors[].quote.total` (already includes the tax) |
| price breakdown text | `vendors[].quote.servicePrice`, `.taxRate`, `.tax` |
| sort "Price" (default) | The list already arrives cheapest first |
| sort "Rating" | Sort by `rating` desc on the client |

* **Not provided for vendors:** discount %, "Budget Friendly/Top Rated" badge, arrival ETA, next-available time, review list. Hide those parts of the card (or leave them empty). "Soonest" sorting needs `GET /vendors/{id}/availability` per vendor.
* Empty `vendors` = nobody offers this combination in the area (or the vendor switched an option off): show an empty state.
* State: remember the chosen `vendorId` and that vendor's `quote` for the next screens.

### 5.5 Schedule — `(user)/booking/schedule.tsx` — ⏳ step 6
| When | Request | Returns |
|---|---|---|
| Screen opens / a date is tapped | `GET /vendors/{vendorId}/availability?date=YYYY-MM-DD` | Slots of that day |
| Address picker (optional) | `GET /me/addresses` | Saved addresses (§5.8) |

```json
[ { "slot": "09:00", "startsAt": "2026-11-06T09:00:00.000Z", "available": true } ]
```
* Build the date strip on the client (today + 6 days); call the endpoint per selected date. `available: false` → disabled slot. Slot labels come from `slot` (`09:00`, `10:00`, … `17:00`; there is no 13:00).
* Keep `startsAt` of the chosen slot — it is the `scheduledAt` you send when booking.
* The "slots left" counter per date is not provided (count `available` slots yourself after loading the day).
* Address: the text field's value goes to `address.line`. "Use current location" → device coordinates → `address.latitude/longitude`. A saved address supplies `address`, `city`, `state`, `pincode`, `coordinates`.

### 5.6 Confirmation — `(user)/booking/confirmation.tsx` — ⏳ step 6
| When | Request | Returns |
|---|---|---|
| Screen opens (or a "Confirm" press) | `POST /bookings` + header `Idempotency-Key` | `201` Booking (§3.2) |

```json
{ "category": "home", "selections": { "cleaningType": "deep", "bedrooms": "2", "bathrooms": "2", "footage": "large", "extras": ["oven"] },
  "vendorId": "d5819360-…", "scheduledAt": "2026-11-06T10:00:00.000Z",
  "address": { "line": "123 Main St, Apt 4B", "city": "New York", "state": "NY", "pincode": "10001", "latitude": 40.75, "longitude": -73.98 },
  "instructions": "Ring the bell" }
```
| UI element | Comes from |
|---|---|
| Booking ID (+ copy) | `bookingId` (e.g. `VOP00000001`) — replaces the client-made `VOP` + `Date.now()` |
| Service type / details | `serviceName`, `serviceDetails` |
| Scheduled | `scheduledDate` + `scheduledTime` |
| Address | `address` |
| Payment summary | `priceBreakdown.servicePrice`, `.discount`, `.taxRate`, `.tax`, `.total` (`.platformFee` only for bookings from before migration 029) |
| "Your cleaner" card | Not known yet: a service boy is assigned later by the vendor. Show the vendor (`vendorName`) or hide the card |

* **Create the idempotency key once per attempt** (e.g. a UUID kept in screen state) and reuse it on retry — a double tap or a lost connection then never creates two bookings.
* The price is recomputed on the server with the chosen vendor's prices. Send the `total` the customer saw: when prices changed meanwhile the answer is 409 and nothing is booked.
* Errors: `409 That time slot is no longer available` (go back to Schedule and refresh slots), `409 This vendor is not accepting bookings right now`, `409 OPTION_UNAVAILABLE`, `400 Please choose a future time slot`.
* Payment is not part of this step (decision pending); `paymentStatus` is `pending`.

### 5.7 My Bookings — `(user)/bookings.tsx` — ⏳ step 6
| When | Request | Returns |
|---|---|---|
| Screen focus, "Upcoming" tab | `GET /bookings?tab=upcoming` | Bookings not completed/cancelled (soonest first) |
| "Previous" tab | `GET /bookings?tab=previous` | Completed and cancelled (newest first) |
| Open the detail modal (optional refresh) | `GET /bookings/{id}` | One booking |

| Screen field | API field |
|---|---|
| `serviceName`, `category`, `vendorName` | same names |
| `serviceBoyId`, `serviceBoyName`, `serviceBoyPhone` | same names (present after assignment) |
| `status` | `status` (§3.3) |
| `scheduledDate`, `scheduledTime` | same names (ISO date and `10:00 AM`) — replaces "Today"/"Jan 20" strings |
| `address` | `address` |
| `amount` | `amount` (also `totalAmount`) |
| `paymentStatus` | `paymentStatus` (`pending` \| `paid` \| `refunded`) |
| `serviceDetails` | `serviceDetails` |
| `createdAt` | `createdAt` |
| `rating` | **not available yet** (no rating endpoint) |

* The Upcoming/Previous split is **done by the server**; do not filter by status on the client.
* Follow progress: refetch on focus and poll every 20–30 s while a booking is open.
* "Cancel Booking" (pending only) and "Chat" have **no backend yet** — leave them as they are.

### 5.8 Profile — `(user)/profile.tsx` — logout ✅, rest ⏳ step 6
| When | Request | Returns |
|---|---|---|
| Screen opens | `GET /me` | `{ user: { id, email, name, phone, role, … } }` |
| Edit profile | `PUT /me` body `{ name?, phone?, avatar? }` | `{ user }` |
| Notifications switch | `PUT /me/preferences` body `{ push?, sms?, email?, language? }` | `{ preferences }` |
| "Saved Addresses" | `GET /me/addresses` · `POST /me/addresses` · `PUT /me/addresses/{id}` · `DELETE /me/addresses/{id}` | Address list / address |
| Log out | `POST /auth/logout` via `signOut()` | `{ message }` ✅ |

Address example (create `POST /me/addresses` body `{ label, address, landmark?, coordinates?, isDefault? }`):
```json
{ "id": "e662aca1-…", "label": "Home", "address": "123 Main St, Apt 4B", "landmark": "Near the park",
  "city": null, "state": null, "pincode": null, "isDefault": true, "createdAt": "2026-11-05T05:40:18.945Z",
  "coordinates": { "lat": 40.75, "lng": -73.98 } }
```
* The first address is the default; `isDefault: true` on another clears the previous default; deleting the default promotes the newest.
* Name and email come from `GET /me` (today they come from the auth slice, which `loginSuccess` already filled — only `phone` is empty until edited).
* Wallet, payment methods, offers, favourites, stats (`totalBookings`/`completed`/`saved`): **no backend** — leave as mock.

### 5.9 Enterprise office quote — `(user)/booking/office/office-size.tsx` — ⏳ step 6
| When | Request | Returns |
|---|---|---|
| "Submit Quote Request" | `POST /quote-requests` | `201` request with `status: "new"` |

```json
{ "approxSquareFootage": "25,000 sq ft", "floors": 3, "restrooms": 12, "specialRequirements": "Server rooms", "contactMethod": "email" }
```
* The modal's inputs are currently uncontrolled; bind them to state so the values can be sent (`floors`, `restrooms` are numbers; `contactMethod` is `phone` or `email`; all fields optional).
* Contact details come from the profile. Keep the existing "Quote Request Sent!" message.

### 5.10 Vendors near you — `(user)/vendors.tsx` — ⏳ partial
`GET /vendors?areaId=<uuid>&page&limit` returns approved vendors: `{ id, businessName, logo, rating, totalReviews, totalBookings, servicesCount, isVerified, joinedAt }`.
The screen also shows `services[]`, `serviceableAreas`, `categories`, `yearsInBusiness`, `responseTime` per vendor and filters by city/category/search/sort — **not available** from this endpoint yet. Leave the screen on its mock data, or show the basic list only.

### 5.11 Services list — `(user)/services.tsx` — 🔒
`GET /services?categoryId&areaId&q&sort=price_asc|price_desc|rating|popular&page&limit` and `GET /services/{id}` exist (vendor services that admins approved), but the screen is unreachable and uses another catalogue model (open decision D20).

### 5.12 Chat — `(user)/chat/[cleanerId].tsx` — ⛔
No backend. Keep the simulated chat.

---

## 6. Vendor portal

### 6.1 Home — `(vendor)/home.tsx` — ⏳ step 4
| When | Request | Returns |
|---|---|---|
| Focus | `GET /vendor/dashboard` | Stats + `recentBookings[]` (up to 5, newest first) |
| Store switch | `PATCH /vendor/store-status` body `{ isOpen: boolean }` | `{ isStoreOpen }` |

```json
{ "isStoreOpen": true, "totalServices": 1, "totalLocations": 1, "totalServiceBoys": 1, "totalBookings": 1,
  "pendingBookings": 1, "completedBookings": 0, "todayBookings": 0, "todayRevenue": 0,
  "weekBookings": 0, "weekRevenue": 0, "totalRevenue": 0, "averageRating": 0, "totalReviews": 0,
  "recentBookings": [ { "id": "8133b8a8-…", "serviceName": "Deep Cleaning", "customerName": "Cathy Customer", "scheduledTime": "10:00 AM", "status": "pending" } ] }
```
| Card / element | Field |
|---|---|
| Today's Earnings | `todayRevenue` (completed today; USD with cents) |
| Today's Bookings | `todayBookings` |
| Active Services | `totalServices` |
| Team Members | `totalServiceBoys` |
| "N bookings waiting for confirmation" alert, tab badge | `pendingBookings` |
| Rating card | `averageRating` |
| Store switch (`isStoreOpen`) | `isStoreOpen` (`false` hides the vendor from customers and blocks new bookings) |
| Recent Bookings rows | `recentBookings[]`: `serviceName`, `customerName` • `scheduledTime`, `status` |
| Week tab | `weekBookings`, `weekRevenue` (last 7 days) |

The "8%" growth badge has no data (baseline undefined). `GET /vendor/stats` returns the same numbers without `recentBookings`.

### 6.2 Bookings — `(vendor)/bookings.tsx` — ⏳ step 4
| When | Request | Returns |
|---|---|---|
| Focus / chip tapped | `GET /vendor/bookings?status=pending` (omit `status` for "All") | Bookings (§3.2) |
| Filter chip counts | `GET /vendor/bookings/counts` | `{ all, pending, confirmed, assigned, on_way, arrived, in_progress, completed, cancelled }` |
| **Accept** (pending) | `PATCH /vendor/bookings/{id}/accept` body `{}` | Booking with `status: "confirmed"` |
| **Reject** (pending) | `PATCH /vendor/bookings/{id}/reject` body `{ reason? }` (reason optional) | Booking with `status: "cancelled"` |
| **Assign** (confirmed) opens the sheet | `GET /vendor/bookings/{id}/assignable-service-boys` | `[{ id, name, phone, avatar, isOnline, rating, availability: "available" \| "busy" }]` |
| Pick a service boy | `PATCH /vendor/bookings/{id}/assign` body `{ serviceBoyId }` | Booking with `status: "assigned"` |

* Row fields: `serviceName`, `customerName`, `scheduledDate`, `scheduledTime`, `address`, `status`, `totalAmount`, `serviceBoyName` ("Assigned to: …") — same names as the screen's interface.
* Chip counts come from the counts endpoint (do not count the current page).
* The assign sheet should list only `availability: "available"` as tappable; assigning a busy/inactive boy returns `409` ("This service boy is busy at that time").
* After any action, **replace the row with the returned booking** (or refetch list + counts). `409` means someone else changed it — show the message and refetch.
* "Track" has no backend.

### 6.3 Services — `(vendor)/services.tsx` — ⏳ step 4
| When | Request | Returns |
|---|---|---|
| Focus | `GET /vendor/services` | Live services (below) |
| Switch | `PATCH /vendor/services/{id}/toggle` body `{}` | Service with `isActive` flipped |

```json
{ "id": "79fd5b5b-…", "name": "Carpet Cleaning", "category": "Home Cleaning", "categoryName": "Home Cleaning",
  "description": "Steam cleaning for all carpet types", "price": 100, "duration": 120, "images": [],
  "status": "approved", "isActive": true, "bookingsCount": 0, "totalBookings": 0, "rating": 0, "totalReviews": 0, "areaIds": ["6389a110-…"] }
```
* Screen fields: `name`, `category`, `price` (`$${price}`), `duration` (**minutes number** — the screen's mock uses text like "1-2 hrs", so format it), `isActive` (switch), `bookingsCount`, `rating`.
* A service only exists after an admin approves a service request (§6.4); there is no create/edit/delete API. Edit and Delete buttons stay inert. Toggling a not-yet-approved service returns `409`.

### 6.4 Add Service request — `(vendor)/add-service-request.tsx` — ⏳ step 4
| When | Request | Returns |
|---|---|---|
| Screen opens | `GET /categories` | Category chips (`id`, `name`, `icon`) |
| | `GET /vendor/locations` | The vendor's areas for "Service Areas" (`id`, `name`, `city`, `state`) |
| Submit | `POST /vendor/service-requests` | `201` Service request (§3.7), `status: "pending"` |

```json
{ "categoryId": "33532ff5-…", "serviceName": "Carpet Cleaning", "description": "Steam cleaning for all carpet types",
  "price": 100, "duration": 120, "areaIds": ["6389a110-…"] }
```
* `duration` in **minutes** (an integer); `price` a positive number; `areaIds` must be areas from `GET /vendor/locations` (others → 400).
* Replace the fake `setTimeout`; keep the confirm and success alerts. Errors: `400` field messages, `403` if the vendor is not approved.

### 6.5 My Service Requests — `(vendor)/my-service-requests.tsx` — ⏳ step 4
| When | Request | Returns |
|---|---|---|
| Focus / pull to refresh | `GET /vendor/service-requests` (`?status=pending\|approved\|rejected`) | Service requests |
| "Resubmit Request" on a rejected card | `POST /vendor/service-requests/{id}/resubmit` body `{}` | Request back to `pending` (409 if not rejected) |

Fields as the screen: `serviceName`, `categoryName`, `description`, `price`, `duration`, `serviceableAreas.length`, `status`, `submittedAt`, `reviewedAt`, `rejectionReason` ("Admin Feedback"). Filter tabs and counts can be computed from the one list.

### 6.6 Team — `(vendor)/service-boys.tsx` — ⏳ step 4
| When | Request | Returns |
|---|---|---|
| Focus | `GET /vendor/service-boys` (`?status=&q=`) | Service boys (§3.6) |
| FAB (screen to be built) | `POST /vendor/service-boys` body `{ name, email, phone }` | `201` service boy **plus `temporaryPassword`** (non-production) — it is also emailed |
| Edit / deactivate | `PUT /vendor/service-boys/{id}` body `{ name?, phone?, status?: "active" \| "inactive" }` | Service boy |
| Delete | `DELETE /vendor/service-boys/{id}` | `{ message }`; `409` if the boy has job history (deactivate instead) |

* Screen fields match 1:1: `name`, `isOnline`, `assignedJobs`, `completedJobs`, `rating`, `status`, `joinedAt`. Online/Offline filter and counts are client-side on `isOnline`.
* Call, Message, Track: no backend.

### 6.7 Profile and change password — ⏳ step 4
| Screen | Request | Returns |
|---|---|---|
| `profile.tsx` | `GET /vendor/profile` | Vendor (§3.5): `businessName`, `rating`, `totalReviews`… |
| | `PUT /vendor/profile` body `{ businessName?, ownerName?, phone?, description?, yearsInBusiness? }` | Vendor |
| | Log out → `signOut()` | ✅ |
| `change-password.tsx` | `POST /vendor/change-password` body `{ currentPassword, newPassword }` | `{ message }` |

* Change password: new password ≥ 6. Wrong current password → `401 INVALID_CREDENTIALS` ("Current password is incorrect"). **On success all sessions are revoked**, so after the success alert call `signOut()` and go to login (the screen currently does `router.back()`).
* The profile screen shows the name from the auth slice and a hard-coded rating (4.6, 256 reviews): use `businessName`, `rating`, `totalReviews` from the response.

### 6.8 No screen yet (API ready)
* **Prices and text per option:** `GET /vendor/pricing/{category}` (platform defaults with the vendor's overrides, `customized`, `enabled`, `platformValue`), `PUT /vendor/pricing/{category}/{key}` body `{ price?, description?, included?, durationLabel?, examples?, enabled? }`, `DELETE …` to go back to the default.
* **Service locations:** `GET/POST /vendor/locations`, `PUT /vendor/locations/{id}`, `PATCH …/toggle`, `DELETE …`.

---

## 7. Service-boy portal

### 7.1 Home — `(serviceBoy)/home.tsx` — ⏳ step 5
| When | Request | Returns |
|---|---|---|
| Focus | `GET /service-boy/stats` | `{ totalJobs, completedJobs, pendingJobs, todayJobs, averageRating, totalReviews, onTimeRate }` |
| | `GET /service-boy/profile` | Profile (§3.6): `name`, `isOnline` |
| | `GET /service-boy/jobs/assigned` | Jobs (§7.2) for "Upcoming Jobs" and the "New Job Available" alert |
| "Go Online / Go Offline" | `PATCH /service-boy/status` body `{ isOnline }` | Updated profile. Offline: assigning a new job answers `409` |
| While online | `POST /service-boy/location` body `{ latitude, longitude }` | `{ message }` |

| UI | Field |
|---|---|
| "Pending" stat and New-job alert (`isOnline && pendingJobs > 0`) | `stats.pendingJobs` (new jobs waiting to be accepted) |
| "Completed", "Rating", "Reviews" | `completedJobs`, `averageRating`, `totalReviews` |
| Upcoming job rows | `jobs[]`: `serviceName`, `address`, `scheduledTime`, `distance` |
| Alert text "AC Repair • 2.5 km • $120" | First `status: "assigned"` job: `serviceName`, `distance`, `amount` |

* Send the device location (expo-location is already installed) every 30–60 s while online and once when going online; `distance` on jobs is calculated from it (`null` until a location was sent).
* **Not available:** `onTimeRate` (always `null`), earnings figures ("Today's Earnings", "This Week") — keep those on mock data.

### 7.2 My Jobs — `(serviceBoy)/jobs.tsx` — ⏳ step 5
| When | Request | Returns |
|---|---|---|
| "Active" tab | `GET /service-boy/jobs/assigned` | Active jobs |
| "History" tab | `GET /service-boy/jobs/completed` | Completed and cancelled jobs |
| **Accept** | `PATCH /service-boy/jobs/{id}/accept` body `{}` | Job with `status: "accepted"` |
| **Decline** | `PATCH /service-boy/jobs/{id}/decline` body `{}` | Job (booking returns to the vendor); `409` if already accepted |
| **Start Navigation** | `PATCH /service-boy/jobs/{id}/status` body `{ "status": "on_way" }` | Job with `status: "on_way"` |

```json
{ "id": "8133b8a8-…", "bookingId": "VOP00000001", "serviceName": "Deep Cleaning",
  "serviceDescription": "2 Bedrooms, 2 Bathrooms, …", "customerName": "Cathy Customer", "customerPhone": null,
  "address": "123 Main St, Apt 4B", "coordinates": { "lat": 40.75, "lng": -73.98 },
  "scheduledAt": "2026-11-06T10:00:00.000Z", "scheduledDate": "2026-11-06", "scheduledTime": "10:00 AM",
  "instructions": "Ring the bell", "status": "assigned", "amount": 478, "distanceKm": 0, "distance": "0 km" }
```
* Status badges: `assigned` → **New** (buttons Decline / Accept), `accepted` (button Start Navigation), `on_way`, `arrived`, `in_progress`, `completed`, `cancelled`. Screen fields map 1:1: `serviceName`, `customerName`, `customerPhone`, `address`, `scheduledDate`, `scheduledTime`, `status`, `amount`, `distance`.
* The API also supports the rest of the job flow, but the screen has no buttons for it yet: `PATCH …/status` `arrived` then `in_progress` (alias `started`), `PATCH …/complete` body `{ notes?, signature? }`. Out-of-order steps return `409` with a message.
* Photos, notes and issue reports: not available (no upload endpoint yet).

### 7.3 Earnings — `(serviceBoy)/earnings.tsx` — ⛔
No backend (definitions open). Keep mock data.

### 7.4 Profile — `(serviceBoy)/profile.tsx` — logout ✅, rest ⏳ step 5
`GET /service-boy/profile` → name, email, phone, `completedJobs`, `rating`; `PUT /service-boy/profile` body `{ name?, phone?, avatar? }`. Vehicle info, documents, bank details, service area and working hours: no backend. A first login with a temporary password (`mustChangePassword`) should lead to `POST /auth/change-password` — there is no screen for it yet.

---

## 8. Admin portal

### 8.1 Vendors — `(admin)/vendors.tsx` — ⏳ step 3
| When | Request | Returns |
|---|---|---|
| Focus / filter | `GET /admin/vendors?status=&search=` | Vendors (§3.5) |
| **Approve** on a pending card | `PATCH /admin/vendors/{id}/approve` body `{}` | Vendor (`status: "active"`) |

* Filter pills map to `status`: All = omit, **Active** = `active`, **Pending** = `pending`, Inactive has no meaning (returns nothing).
* Screen fields: `name`, `businessName`, `email`, `status`, `totalBookings`, `rating`, `services` (count) — same names. The count badge on "Pending" = length of the pending list.
* **Approve** accepts an optional body `{ commissionRate?: 0-100 (percent), notes? }`; both are stored and returned as `commissionRate` / `adminNotes` (`null` commission = platform default). The screen sends `{}` today.
* **Reject** needs a reason (`PATCH …/reject` body `{ reason }`); this screen has no reason box, so leave that button as it is. Suspend/reactivate: `PATCH …/suspend` (reason optional), `PATCH …/reactivate` — no buttons on the screen.

### 8.2 Vendor requests — `(admin)/vendor-requests.tsx` and detail — ⏳ step 3
| When | Request | Returns |
|---|---|---|
| List focus / filter | `GET /admin/vendor-requests?status=pending\|under_review\|approved\|rejected&search=` | Requests |
| Detail opens (param `requestId`) | `GET /admin/vendor-requests/{id}` | One request |
| "Approve Vendor" | `PATCH /admin/vendor-requests/{id}/approve` body `{}` | Request |
| "Confirm Rejection" | `PATCH /admin/vendor-requests/{id}/reject` body `{ reason }` | Request (reason required) |

```json
{ "id": "d5819360-…", "contactInfo": { "ownerName": "Vee Vendor", "email": "v@example.com", "phone": "5551234567" },
  "businessInfo": { "businessName": "Sparkle Clean Co", "description": "We provide reliable…", "yearsInBusiness": 5, "registrationNumber": "LIC-123" },
  "categories": [ { "id": "33532ff5-…", "name": "Home Cleaning", "icon": "home-outline" } ],
  "serviceableAreas": [ { "id": "6389a110-…", "name": "Manhattan", "city": "New York", "state": "NY", "pincode": "10001" } ],
  "requestedServices": [], "status": "pending", "submittedAt": "2026-11-05T05:40:18.723Z" }
```
* The detail screen currently ignores `requestId` and shows a mock; read it from `useLocalSearchParams` and call the endpoint.
* **Fields the screens read but the sign-up form never collects** (so the API cannot send them): `businessInfo.businessType`, `address`, `city`, `state`, `pincode`, `gstNumber`, `documents`, `contactInfo.alternatePhone`, and `requestedServices` (always `[]`). Add optional-chaining guards (`?.`) wherever a screen reads them (for example the list card's `businessInfo.city`, the detail's `businessType.charAt(0)`) so it does not crash; use `serviceableAreas[0]` (`city`, `state`) for the location line.
* Approving (optionally with `commissionRate` and `notes`, as above) enables the vendor's login and areas; the vendor can then sign in. Rejecting stores the reason, which the vendor sees at login.

### 8.3 Service requests — `(admin)/service-requests.tsx` — ⏳ step 3
| When | Request | Returns |
|---|---|---|
| Focus / filter / search | `GET /admin/service-requests?status=&search=` | Service requests (§3.7) |
| **Approve** | `PATCH /admin/service-requests/{id}/approve` body `{}` | Request with `status: "approved"` and `serviceId` (the live service is created) |
| **Reject** (modal) | `PATCH /admin/service-requests/{id}/reject` body `{ reason }` | Request with `rejectionReason` |

Screen fields map 1:1 (`serviceName`, `vendorName`, `categoryName`, `price`, `duration`, `serviceableAreas`, `submittedAt`, `rejectionReason`). After an action, replace the item from the response (the mock never updated its list). Pending count = items with `status: "pending"`.

### 8.4 Add vendor — `(admin)/add-vendor.tsx` — ⏳ step 2
| When | Request | Returns |
|---|---|---|
| Screen opens | `GET /categories`, `GET /areas` | Category chips and area list (ids!) |
| "Create Vendor Account" | `POST /admin/vendors` | `201 { vendor, credentials: { email, temporaryPassword } }` |

```json
{ "ownerName": "Alan Made", "email": "made@example.com", "phone": "5559876543", "businessName": "Made Co",
  "businessDescription": "Created by admin", "categoryIds": ["33532ff5-…"], "areaIds": ["6389a110-…"], "temporaryPassword": "Temp1234ab" }
```
* `temporaryPassword` is optional: the screen generates one today — keep sending it so the success dialog needs no change, or omit it and show `credentials.temporaryPassword` from the response. The vendor is created already approved and must change the password at first login.
* `409 EMAIL_TAKEN` if the email exists. The `Copy Credentials` text uses `credentials.email` and `credentials.temporaryPassword`.

### 8.5 Service boys — `(admin)/service-boys.tsx` — ⏳ step 3
`GET /admin/service-boys?vendorId=&status=active|inactive|suspended&search=` → service boys (§3.6). Fields: `name`, `vendorName`, `status`, `isOnline`, **`assignedOrders`**, **`completedOrders`**, `rating` (the admin screen's names; the API sends both naming styles). Status change: `PATCH /admin/service-boys/{id}/status` body `{ status }`. Call/Message/Track and the FAB: no backend.

### 8.6 Bookings — `(admin)/bookings.tsx` — ⏳ step 3
`GET /admin/bookings?status=&search=&vendorId=` → bookings (§3.2). Filter pills: All = omit, Pending = `pending`, **Active = `in_progress`**, Done = `completed`. Search matches service name, customer name or booking code on the server. Fields: `serviceName`, `customerName`, `vendorName`, `status`, `scheduledDate`, `scheduledTime`, `amount`, `address` (same names). The card shows `#{id.padStart(5,'0')}`: use `bookingId` (`VOP00000001`) instead. Detail: `GET /admin/bookings/{id}` (no screen yet).

### 8.7 Home, notifications, settings
* **Home** — no dashboard endpoint yet (definitions pending). The two "needs attention" counts can come from `GET /admin/vendor-requests?status=pending` and `GET /admin/service-requests?status=pending` (use the array length). Everything else stays mock.
* **Notifications** — no backend; keep mock.
* **Settings** — only Log out (✅). 🔒 Available without a screen: `GET/PUT /admin/pricing/{category}[/{key}]`, `GET /admin/quote-requests`, `GET/PATCH /admin/users…`, categories and areas CRUD.

---

## 9. Typical call sequences

### 9.1 Customer books a home cleaning
```mermaid
sequenceDiagram
  autonumber
  participant App as Customer app
  participant API as Vega API
  App->>API: GET /pricing/home
  API-->>App: options, prices, descriptions
  Note over App: customer picks options on the 3 option screens, selections kept in route params
  App->>API: POST /bookings/quote (category, selections, areaId)
  API-->>App: reference quote plus vendors with their own price
  Note over App: customer picks a vendor
  App->>API: GET /vendors/{id}/availability?date=
  API-->>App: slots
  Note over App: customer picks a slot, address and instructions
  App->>API: POST /bookings (Idempotency-Key)
  API-->>App: 201 booking VOP00000001 status pending
  loop on focus and every 20-30 s
    App->>API: GET /bookings?tab=upcoming
    API-->>App: status pending, confirmed, assigned, on_way ...
  end
```

### 9.2 Who sees what as a booking moves
```mermaid
sequenceDiagram
  autonumber
  participant C as Customer app
  participant V as Vendor app
  participant S as Service-boy app
  C->>V: booking appears in GET /vendor/bookings (pending)
  V->>V: PATCH accept then GET assignable-service-boys then PATCH assign
  V-->>S: job appears in GET /service-boy/jobs/assigned (status assigned = New)
  S->>S: PATCH accept, then status on_way
  S-->>C: GET /bookings/{id} shows on_way
  S->>S: PATCH status arrived, in_progress, then complete
  S-->>C: status completed, listed under the Previous tab
```
Phones get a push notification (Expo); the lists in the app still update on their next fetch.

---

## 10. `api.ts` helpers: what exists, what to add

The app's `src/services/api.ts` already defines helper objects. Compared with the real backend:

| Result | Count | Notes |
|---|---|---|
| Helpers whose endpoint exists | 57 | Use as they are (login, register, logout, forgot/reset, vendor/service-boy/admin lists, accept/reject/assign, approve/reject vendors …) |
| Helpers pointing at endpoints that **do not exist** | 24 | Do not call them: `vendorApi.createService / updateService / deleteService / submitForApproval`, `adminApi.approveService / rejectService / getSettings / updateSettings / getDashboardStats / getRecentActivities / getComplaints* / get*Report / updateBookingStatus / updateComplaintStatus`, `serviceBoyApi.getEarnings / getEarningsHistory / uploadBeforePhoto / uploadAfterPhoto / addJobNotes / reportIssue` |
| Backend endpoints with **no helper yet** | about 55 | Add the ones a screen needs (below) |

Helpers to add as each step needs them (same style as the existing ones):

```ts
export const publicApi = {
  getCategories: () => api.get('/categories'),
  getAreas: () => api.get('/areas'),
  getPricing: (category: 'home' | 'car' | 'office') => api.get(`/pricing/${category}`),
  getAvailability: (vendorId: string, date: string) => api.get(`/vendors/${vendorId}/availability?date=${date}`),
  getVendors: (areaId?: string) => api.get(`/vendors${areaId ? `?areaId=${areaId}` : ''}`),
};
export const customerApi = {
  getMe: () => api.get('/me'),
  updateMe: (data: unknown) => api.put('/me', data),
  updatePreferences: (data: unknown) => api.put('/me/preferences', data),
  saveLocation: (latitude: number, longitude: number) => api.put('/me/location', { latitude, longitude }),
  getAddresses: () => api.get('/me/addresses'),
  createAddress: (data: unknown) => api.post('/me/addresses', data),
  updateAddress: (id: string, data: unknown) => api.put(`/me/addresses/${id}`, data),
  deleteAddress: (id: string) => api.delete(`/me/addresses/${id}`),
  quote: (data: unknown) => api.post('/bookings/quote', data),
  createBooking: (data: unknown, idempotencyKey: string) =>
    api.post('/bookings', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  getBookings: (tab: 'upcoming' | 'previous') => api.get(`/bookings?tab=${tab}`),
  getBooking: (id: string) => api.get(`/bookings/${id}`),
  requestQuote: (data: unknown) => api.post('/quote-requests', data),
};
// vendorApi additions
//   getBookings: (status?) => api.get(`/vendor/bookings${status ? `?status=${status}` : ''}`)  (already exists)
//   getBookingCounts: () => api.get('/vendor/bookings/counts')
//   getAssignableServiceBoys: (id) => api.get(`/vendor/bookings/${id}/assignable-service-boys`)
//   setStoreOpen: (isOpen: boolean) => api.patch('/vendor/store-status', { isOpen })
//   getServiceRequests: () => api.get('/vendor/service-requests')
//   createServiceRequest: (data) => api.post('/vendor/service-requests', data)
//   resubmitServiceRequest: (id) => api.post(`/vendor/service-requests/${id}/resubmit`, {})
//   changePassword: (currentPassword, newPassword) => api.post('/vendor/change-password', { currentPassword, newPassword })
// vendorApi.rejectBooking(id, reason) should send { reason } as today (reason is optional)
// serviceBoyApi additions
//   declineJob: (id) => api.patch(`/service-boy/jobs/${id}/decline`, {})
// adminApi additions
//   getVendorRequests / getVendorRequest / approveVendorRequest / rejectVendorRequest  -> /admin/vendor-requests…
//   getServiceRequests / approveServiceRequest / rejectServiceRequest                  -> /admin/service-requests…
//   createVendor: (data) => api.post('/admin/vendors', data)
vendorRegister: (data: unknown) => api.post('/vendor/register', data)   // goes in authApi
```
Notes: `vendorApi.getBookings` is already defined with a status query; the `GET /vendor/bookings` path in the comparison is that helper. `api.post(path, body, config)` accepts `{ headers }`, which is how the idempotency header is passed.

---

## 11. Still mock (no backend yet)

| Area | Why |
|---|---|
| Admin dashboard figures, notifications, Settings fields | Definitions pending |
| Service-boy earnings; vendor "reviews" and "reports" | Definitions pending |
| Customer chat, wallet, payment methods, offers, favourites, notifications | Not built |
| Customer cancel booking, payment, rating a booking | Rules pending / not built |
| "Skip" (guest) on login | Decision pending |
| Google / Facebook sign-in buttons | Backend for Google ready; app needs `expo-auth-session` |
| Vendors screen extras (services, areas, filters) | Not in the endpoint yet |

Details and status per requirement: [UI_REQUIREMENTS.md](./UI_REQUIREMENTS.md).

---

## 12. Newer endpoints (added after the screen sections above)

| Screen / feature | Endpoint | Notes |
|---|---|---|
| Customer · My Bookings "Cancel Booking" | `PATCH /bookings/{id}/cancel` body `{ reason? }` | Only `pending` / `confirmed`; `409` once a service boy is assigned. Returns the booking (`status: "cancelled"`, `cancelReason`, `cancelledAt`) |
| Customer · reschedule | `PATCH /bookings/{id}/reschedule` body `{ scheduledAt }` | `scheduledAt` = the `startsAt` of a slot from `GET /vendors/{id}/availability`. A confirmed booking returns to `pending` (the vendor accepts the new time) |
| Customer · "Rate" | `POST /bookings/{id}/review` body `{ rating: 1-5, comment? }` | Completed bookings only, once. The booking then carries `rating` and `review` |
| Customer · vendor reviews modal | `GET /vendors/{id}/reviews?sort=recent\|highest\|lowest` (public), `GET /vendors/{id}/reviews/summary` | Names are shortened ("Cathy C."); summary has `averageRating`, `totalReviews`, `ratingBreakdown` |
| Customer · vendor card tap | `GET /vendors/{id}` (public) | List fields plus `phone`, `categories`, `serviceAreas`, `services` |
| Vendor · reviews | `GET /vendor/reviews` | Same shape as the public list |
| Vendor · Services Edit / Delete | `PUT /vendor/services/{id}` `{ name?, description?, price?, duration?, areaIds? }`, `DELETE /vendor/services/{id}` | Edits apply immediately; delete is refused (`409`) when the service has bookings: switch it off instead |
| Vendor · Track | `GET /vendor/service-boys/{id}/location` | `{ latitude, longitude, updatedAt, isOnline }`; coordinates are null until the service boy sends a location |
| Vendor · prices in one call | `PUT /vendor/pricing/{category}` `{ overrides: [{ field, key, value?, enabled? }] }` | `field` is the screen field (`cleaningType`, `carType`, `extras` ...) or `base` |
| Service boy · reviews | `GET /service-boy/reviews` | |
| Admin · Home | `GET /admin/dashboard/stats` | Totals, today / last 7 days, completed-booking revenue, growth % (null when there is nothing to compare) |
| Admin · Bookings chips | `GET /admin/bookings/counts` | `{ all, pending, confirmed, assigned, on_way, arrived, in_progress, completed, cancelled }` |
| Admin · Admin Control dialog | `PATCH /admin/bookings/{id}/cancel` `{ reason }`, `/complete` `{ notes? }`, `/reassign` `{ serviceBoyId? \| vendorId?, notes? }`, `/restart` `{ notes? }` | Reassigning to another vendor returns the booking to `pending`; restart works on cancelled or in-flight bookings with a future time |
| Admin · Settings | `GET /admin/settings`, `PUT /admin/settings` (send only what changes) | Default sales tax, default commission, time zone, booking slots, cancellation window, support contact. USD only |
| Admin · Sales Tax | `GET /admin/taxes`, `PUT /admin/taxes` `{ city, state, rate }` | Every city with a service area and its rate (0.0825 = 8.25%); `rate: null` = back to the default |

### 12b. Earnings, notifications, chat, favourites, uploads

| Screen / feature | Endpoint | Notes |
|---|---|---|
| Vendor · earnings | `GET /vendor/earnings?period=today\|week\|month\|all` | `{ gross, platformCut, serviceBoyAmount, net, jobs, pending, days[] }`. Gross = service price (without tax) |
| Service boy · Earnings screen | `GET /service-boy/earnings?period=` | `{ total, jobs, days[], recent[] }`: service price of the finished jobs, a record only (the vendor pays personally); `GET /service-boy/stats` also has `todayEarnings`, `weekEarnings`, `monthEarnings`, `todayCompleted`, `weekJobs`, `monthJobs` |
| Everyone · bell icon, notification lists | `GET /notifications?unread=true`, `GET /notifications/unread-count`, `PATCH /notifications/{id}/read`, `POST /notifications/read-all` | Same endpoints for every role. `data` holds ids to open the right screen (`bookingId`, `vendorId`, `serviceRequestId`). No push yet: refresh on focus |
| Customer / vendor / service boy / admin · chat | `GET /bookings/{id}/messages?after=<last createdAt>`, `POST /bookings/{id}/messages` `{ body }` | One thread per booking. Poll every few seconds while the chat is open, passing the last `createdAt` as `after`. The chat screen needs the **booking id** (not a service-boy id) |
| Customer · Profile "Favorites" and numbers | `GET /me/favorites/vendors`, `PUT` / `DELETE /me/favorites/vendors/{id}`, `GET /me/stats` | Stats: total / active / completed / cancelled bookings, favourites, reviews given |
| Avatars, vendor logo, documents | `POST /uploads` `{ fileName, contentType, data(base64) }` then use the returned `url` | Images and PDFs up to 3 MB. Save the url with `PUT /me` (avatar) or `POST /vendor/documents` `{ url, docType? }` |
| Customer · Home banners | `GET /banners` | `[{ id, url }]` in order. Empty until an admin uploads one: show the built-in picture |
| Admin · Home banners | `POST /admin/banners` `{ contentType, data(base64) }`, `PUT` / `DELETE /admin/banners/{id}` | 1 to 4 banners, up to 3 MB each. Each call returns the new list; a changed banner gets a new id, and old pictures are not kept |
| Service boy · Profile | `PUT /service-boy/profile` also takes `serviceArea`, `workingHours` | Free text, returned on the profile |
| Vendor sign-up without areas | `POST /vendor/register` with `serviceArea { name, city, state, pincode?, coordinates?, radius? }` instead of `areaIds` | The area is created inactive; an admin activates it. Admins are notified |
| Guests | `POST /bookings/quote` needs no login | `POST /bookings` still does |

**Earnings rules (provisional, owner can change):** platform commission = the vendor's commission rate (set at approval) or the platform default 15%; the service boy gets `serviceBoySharePct` of the vendor net (admin setting, default 0 = the platform does not pay service boys); nothing is paid out automatically (no payout flow yet).
