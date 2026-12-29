# Vega — Requirements derived from the app screens (with build status)

Source: a complete read of **every screen, slice, config and doc** in `D:\Workspace\vega` (4 parallel audits, ~100 files).
Nothing here is guessed: where the UI is ambiguous or contradicts itself the item is marked **❓** and is *not built* until you decide.
You do not need to re-check the UI — this file is the checklist, and the full per-screen detail (exact field names, validation messages, mock data) is saved in `docs/ui-audit/`.

**Status legend**

| Mark | Meaning |
|---|---|
| ✅ | Done — built, matches the screen, covered by tests |
| ⚠️ | Partial — something exists but does not fully match the screen (what is missing is stated) |
| ⏳ | Pending — clear from the UI, not built yet |
| ❓ | Decision needed — the UI is unclear or conflicts with itself (see section 9); not built |

**Totals — 121 requirements:** ✅ 61 done · ⚠️ 20 partial · ⏳ 20 pending · ❓ 20 need your decision (16 open questions in section 9; D1, D2, D3, D6, D11, D12 are resolved).

| Area | ✅ Done | ⚠️ Partial | ⏳ Pending | ❓ Decision |
|---|---|---|---|---|
| API contract | 8 | 0 | 0 | 1 |
| Authentication | 8 | 3 | 0 | 3 |
| Customer portal | 8 | 5 | 10 | 4 |
| Vendor portal | 13 | 4 | 0 | 4 |
| Service-boy portal | 8 | 3 | 2 | 1 |
| Admin portal | 12 | 2 | 4 | 6 |
| Public catalog | 2 | 1 | 0 | 0 |
| Infrastructure | 2 | 2 | 4 | 1 |

> Important fact about the app today: **no screen calls any API yet** — all lists are hard-coded mock data and login uses a fake table of 4 accounts. So "done" means the *backend* is ready for that screen.

---

## 1. API contract the app's HTTP client expects (`src/services/api.ts`, `useAuth.ts`)

| # | Requirement | Status |
|---|---|---|
| C1 | Success body is the **plain JSON** (login → `{ user:{id,email,name,phone,role,avatar?}, token }`), no `{success,data}` envelope | ✅ |
| C2 | Errors are non-2xx with JSON `{ message }` (client shows `message`) | ✅ |
| C3 | **Every** response has a JSON body (client calls `response.json()` even on logout/DELETE) — no empty 204s | ✅ (fixed in this pass) |
| C4 | Bearer token auth: `Authorization: Bearer <token>` | ✅ |
| C5 | Roles are exactly `user`, `vendor`, `serviceBoy`, `admin` | ✅ |
| C6 | Base URL: client uses `EXPO_PUBLIC_API_URL` with paths like `/auth/login` (no prefix). Our API serves under `/api/v1`, so set `EXPO_PUBLIC_API_URL=https://<host>/api/v1` | ✅ (config only) |
| C7 | Timestamps ISO-8601; the app formats "Today / 2 min ago" itself (`helpers.formatRelativeTime`) | ✅ |
| C8 | Session survives restart: app stores nothing (no AsyncStorage/SecureStore installed) and `/auth/refresh` is called with `{}` and no refresh token | ❓ (D14) |
| C9 | Pagination: UI has none (all filtering is client-side); API supports `?page&limit` | ✅ |

---

## 2. Authentication screens

| ID | Screen / requirement | API | Status |
|---|---|---|---|
| A1 | **Login** — fields email + password only (no role selector). The role comes from the account and the app opens the matching portal from `user.role` in the response | `POST /auth/login` (role optional) | ✅ |
| A2 | Login errors shown from server `message` | — | ✅ |
| A3 | Vendor login blocked until approved (`VENDOR_PENDING` "2-3 business days", `VENDOR_REJECTED` + reason) | `POST /auth/login` | ✅ |
| A4 | **Register (customer)** — name, email, password, no phone/role; success → back to login. **Server requires 8+ characters** (your decision; the screen's own check is only 4, so the server message is what the user sees for 4–7 characters) | `POST /auth/register` | ✅ |
| A5 | **Forgot password** — email → "Check your email" (always success, never reveals if email exists) | `POST /auth/forgot-password` | ✅ |
| A6 | Reset password with emailed token | `POST /auth/reset-password` | ⚠️ API done, **no reset screen / deep link exists in the app** (D13) |
| A7 | **Vendor register** (4 steps) | `POST /vendor/register` | ✅ |
| A8 | Google sign-in (customer) | `POST /auth/google` | ⚠️ API done; buttons in login/register have **no handler** and no OAuth package is installed |
| A9 | Facebook sign-in; Apple sign-in (docs only) | — | ❓ (D14) |
| A10 | "Skip" as guest (fake user `guest`) | — | ❓ (D10) |
| A11 | Phone/email OTP verification, T&C checkbox (docs say "to build", not in UI) | — | ❓ (D13) |
| A12 | Logout (client-side only today) | `POST /auth/logout` | ✅ |
| A13 | Change password (vendor screen; min 6, new ≠ current, confirm matches) | `POST /vendor/change-password`, `POST /auth/change-password` | ✅ (wrong current password → 401 "Current password is incorrect") |
| A14 | Token refresh / "get current user" | `POST /auth/refresh`, `GET /me` | ⚠️ built with refresh-token rotation; the app never sends a refresh token (D14) |

---

## 3. Customer ("user") portal — 19 screens

Reachability facts: `profile` and `services` screens have **no link** to them; `vendors` is reachable but vendor tap does nothing; there is no checkout, payment, review-order or create-booking step.

| ID | Screen / requirement | API needed | Status |
|---|---|---|---|
| U1 | **Location** — after the permission, store the device coordinates | `PUT /me/location`, `GET /me/location` | ✅ (also returns the service area the point falls in, when an area with coordinates and radius covers it; no address lookup / geocoding yet) |
| U2 | **Home** — 3 service cards (id, name, price, rating, "bookings" label, badge, includes[]) | `GET /catalog/service-types` | ⏳ (D2 pricing) |
| U3 | Home banners carousel | `GET /banners` | ⏳ |
| U4 | **Pricing and option text for the 3 booking flows** — options and prices (USD) **plus** each option's description, "included" list, duration and example car models (the car-type screen's "Honda Accord, Toyota Camry…"). Admin sets the platform defaults, each vendor can override | `GET /pricing/{home, car, office}`, `GET /vendors/{id}/pricing/{category}`, `POST /bookings/quote` | ✅ (text seeded from the screens where an option matches `pricing.ts`; screen-only options such as compact/large car sizes, pet hair, leather, detailing, office move-in/out are not seeded — admin can add them) |
| U5 | **Home flow** (cleaning type, bedrooms, bathrooms, footage, extras) → price = round(190 × type + bedrooms + bathrooms + footage + extras) + the sales tax of the city | quote | ✅ (the screen's own total ignored type/bedrooms/bathrooms; the server includes them) |
| U6 | **Car flow** (type, service, extras) | quote | ⚠️ server done from `pricing.ts` (types sedan/suv/truck/van/luxury, services exterior/interior/full/premium); the screen's own ids and prices (compact/large, $35/55/79/149) differ — the screen must read `GET /pricing/car` |
| U7 | **Office flow** (size, service, extras) | quote | ⚠️ server done from `pricing.ts`; enterprise → `QUOTE_REQUIRED`; the screen's restroom counter (+$25 beyond 2) is not in `pricing.ts` so it is not priced |
| U8 | **Enterprise office quote request** (sq ft, floors, restrooms, special requirements, contact method phone/email → "within 24 hours") | `POST /quote-requests`, `GET /quote-requests`, admin `GET /admin/quote-requests` | ✅ (all fields optional, as in the form; contact details come from the profile) |
| U9 | **Choose vendor** (the "Choose Cleaner" step; the vendor assigns the service boy) — each vendor shows its **own price** (its overrides applied), cheapest first | `POST /bookings/quote` → `vendors[].quote` | ⚠️ done: vendor list with per-vendor price, rating, reviews; the card's badge, ETA and next-available are not defined for vendors |
| U10 | Cleaner reviews modal | `GET /cleaners/:id/reviews` | ⏳ |
| U11 | **Schedule** — time slots per day for the chosen vendor, address (text + optional coordinates), special instructions | `GET /vendors/{id}/availability?date=` | ✅ (slots 09:00–17:00 without 13:00, from settings; free while bookings < the vendor's active service boys; time zone is a setting, default UTC) |
| U12 | **Confirmation / create booking** — id `VOP########`, price breakdown, status `pending` | `POST /bookings` | ✅ (payment step comes later — D4) |
| U13 | **My Bookings** — Upcoming / Previous tabs, detail | `GET /bookings?tab=`, `GET /bookings/:id` | ✅ |
| U14 | Customer cancels a booking (only when `pending`; no reason/fee in UI) | `POST /bookings/:id/cancel` | ⏳ (rules later — D5) |
| U15 | Rate completed booking (displayed; no entry UI) | `POST /bookings/:id/review` | ⏳ |
| U16 | **Vendors Near You** — filter by city, category, search; sort Rating/Reviews/Price; card with services, areas, years, responseTime, verified | `GET /vendors?city&category&q&sort` | ⚠️ basic public list exists (`GET /vendors`); missing city/category/search/sort and nested services/areas/yearsInBusiness/responseTime fields (D20) |
| U17 | **Services list** (13 services in ₹, unreachable screen) | `GET /services` | ❓ (D20 — legacy or real?) |
| U18 | **Profile** — name/email/phone, stats (bookings, completed, saved), wallet balance, Saved Addresses, Payment Methods, Offers, Favorites, prefs | `GET /me` … | ⚠️ `GET/PUT /me`, `PUT /me/preferences`, device tokens done; stats, wallet, addresses, payment methods, offers, favorites pending |
| U19 | Saved addresses CRUD (+ default) — Profile menu "Saved Addresses (Home, Work, Other)" | `GET/POST /me/addresses`, `PUT/DELETE /me/addresses/:id` | ✅ (shape from `userSlice`: label, address, landmark, coordinates, isDefault; the first address is the default; deleting the default promotes the newest) |
| U20 | Wallet: balance, add money, transactions | `/me/wallet…` | ❓ (D4 payments) |
| U21 | Payment methods | `/me/payment-methods` | ❓ (D4) |
| U22 | Offers & coupons, apply coupon | `/offers` | ⏳ (no coupon input exists in the flow) |
| U23 | **Chat** with service boy (messages, sent/delivered/read, typing, online, attachments) | `/conversations…` + realtime | ⏳ (D22) |
| U24 | Notifications for customers (types booking/promotion/system/reminder) | `/me/notifications` | ⏳ |
| U25 | SMS "booking details" on confirmation | — | ⏳ (SMS provider) |
| U26 | Call cleaner (button, no handler) | — | ⏳ (tel: / masked number) |
| U27 | Live tracking of cleaner (statuses imply it; no map in app) | — | ❓ |

---

## 4. Vendor portal

| ID | Screen / requirement | API | Status |
|---|---|---|---|
| V1 | **Home** — store open/closed switch ("Accepting Bookings" / "Not Accepting") | `PATCH /vendor/store-status {isOpen}` | ✅ (a closed store is hidden from quotes and cannot get new bookings; existing ones continue) |
| V2 | Home stats: today's earnings, today's bookings, active services, team members, pending bookings, average rating (+ week figures for the Today/Week tabs) | `GET /vendor/dashboard`, `GET /vendor/stats` | ⚠️ done with provisional definitions (revenue = gross total of completed bookings, today = platform-time-zone day, week = last 7 days — D8). The "8%" growth badge is not provided (the app does not define its baseline) |
| V3 | Home recent bookings | in `GET /vendor/dashboard` (`recentBookings`, newest 5) | ✅ |
| V4 | **Bookings** — list, filter counts (All/Pending/Confirmed/Assigned/In Progress/Completed) | `GET /vendor/bookings[?status]`, `GET /vendor/bookings/counts` | ✅ |
| V5 | Accept booking (pending → confirmed) | `PATCH /vendor/bookings/:id/accept` | ✅ |
| V6 | Reject booking (UI has no reason box) | `PATCH /vendor/bookings/:id/reject {reason?}` | ✅ (becomes `cancelled`, cancelledBy = vendor, reason optional) |
| V7 | Assign service boy (dialog lists boys as available/busy) | `GET /vendor/bookings/:id/assignable-service-boys`, `PATCH …/assign` | ✅ (busy = another active job at that time; inactive boys not listed) |
| V8 | Track assigned/in-progress booking | — | ❓ |
| V9 | **Services** — list, search, Active/Inactive counts, on/off switch | `GET /vendor/services`, `PATCH …/toggle` | ✅ |
| V10 | Services — Edit and Delete buttons (no handler, no form) | — | ❓ (D15) |
| V11 | **Add New Service** request (category, name, description, price, duration min, areas) | `POST /vendor/service-requests` | ✅ |
| V12 | **My Service Requests** — list + status filter + rejection feedback | `GET /vendor/service-requests` | ✅ |
| V13 | Resubmit a rejected request | `POST …/:id/resubmit` | ✅ |
| V14 | **Team (service boys)** — list, search, Online/Offline filter, counts | `GET /vendor/service-boys` | ✅ |
| V15 | Team: add (FAB, screen missing), edit, deactivate, delete, Call/Message/Track | `POST/PUT/DELETE /vendor/service-boys` | ⚠️ endpoints built with name/email/phone (taken from api.ts types); the UI form does not exist so the real fields are unknown (D15) |
| V16 | **Profile** — store name/email, rating, Change Password | `GET /vendor/profile`, `PUT`, change password | ✅ |
| V17 | Profile items with no screen: Store Information, Operating Hours, Store Location, Commission Settings ("15% per order"), Auto-Accept, Preparation Time, Delivery Settings (food-delivery leftovers), Email notifications, 2FA | — | ❓ (D9, D15) |
| V18 | Service locations (areas served) — no screen, but api.ts defines it | `/vendor/locations` | ✅ (API only) |
| V19 | Reviews list, Reports (quick links go nowhere) | — | ❓ |
| V21 | **Vendor sets its own prices / descriptions / included lists / durations**, or switches an option off | `GET /vendor/pricing/{category}`, `PUT/DELETE /vendor/pricing/{category}/{key}` | ⚠️ API done; **no vendor screen exists** for it (the profile menu has no item) |
| V20 | Notification counts: tab badge / pending alert = `pendingBookings` (in the dashboard); push notifications | — | ⚠️ counts done; push built |

---

## 5. Service-boy portal

| ID | Screen / requirement | API | Status |
|---|---|---|---|
| S1 | **Home** — Online toggle (saved; visible to vendor and admin lists) | `PATCH /service-boy/status` | ✅ |
| S2 | Home stats (jobs done, pending, completed, rating, reviews, today's jobs; on-time %; this-week earnings) | `GET /service-boy/stats` | ⚠️ everything except `onTimeRate` (always null, not defined — D17) and earnings |
| S3 | Home "New Job Available" alert + upcoming jobs with distance | `GET /service-boy/stats` (`pendingJobs`), `GET /service-boy/jobs/assigned` (status `assigned` = New, `distance`) | ✅ |
| S4 | Send device location (stored with last-seen time; km distances arrive with jobs) | `POST /service-boy/location` | ✅ |
| S5 | **My Jobs** — Active / History tabs | `GET /service-boy/jobs/assigned`, `GET /service-boy/jobs/completed` | ✅ (History = completed + cancelled; job has distance km when a location was sent) |
| S6 | Accept job ("New" → accepted) | `PATCH /service-boy/jobs/:id/accept` | ✅ |
| S7 | **Decline** job | `PATCH /service-boy/jobs/:id/decline` | ✅ (booking returns to `confirmed` for the vendor to reassign; only before accepting) |
| S8 | Start Navigation (accepted → on the way) | `PATCH /service-boy/jobs/:id/status {on_way}` | ✅ |
| S9 | Progress and finish: arrived → in progress (`started` accepted as alias) → complete with optional notes and signature — **buttons for these do not exist in the UI yet** | `PATCH …/status`, `…/start`, `…/complete` | ✅ API (UI buttons missing) |
| S9b | Before / after / completion photos, issue report, cancel with reason — no UI buttons; need a file-upload endpoint | `POST …/photos`, `…/issues` | ⏳ |
| S10 | **Earnings** — Today/Week/Month: total, jobs count, tips, avg per job, entries list, "Available balance", Withdraw | `GET /service-boy/earnings…` | ❓ (D17) |
| S11 | **Profile** — name/email, stats, Personal Info, Vehicle Info, Documents, Bank Details, Service Area, Working Hours | `GET/PUT /service-boy/profile` | ⚠️ name, email, phone, avatar, vendor, rating, completed jobs done; Vehicle / Documents / Bank / Service Area / Working Hours have no defined fields (D17) |
| S12 | Service boy first login with temporary password → must change password | login returns `mustChangePassword`; `POST /auth/change-password` | ⚠️ API ready; the service-boy app has **no change-password screen** |
| S13 | Notifications (bell 2, tab badge 3) | — | ⏳ |

---

## 6. Admin portal

| ID | Screen / requirement | API | Status |
|---|---|---|---|
| M1 | **Dashboard** — today/week revenue (+growth %), bookings, completed, vendors, services, needs-attention counts | `GET /admin/dashboard` | ⏳ (D8) |
| M2 | Recent activity feed | `GET /admin/activities` | ⏳ |
| M3 | "Service Requests" pending count on home (hard-coded "2") | in dashboard | ⏳ |
| M4 | Global search bar (no handler) | — | ❓ |
| M5 | **Vendors list** — search, filters All/Active/Pending/Inactive, counts | `GET /admin/vendors` | ✅ ("inactive" has no meaning — D7) |
| M6 | Vendors list Approve / Reject buttons | `PATCH /admin/vendors/:id/approve / reject` | ✅ |
| M7 | **Add New Vendor** (temp credentials dialog) | `POST /admin/vendors` | ✅ |
| M8 | **Vendor Requests** list + filters (All/Pending/In Review/Approved/Rejected) | `GET /admin/vendor-requests` | ✅ |
| M9 | **Vendor Request detail** — approve (creates vendor account) / reject with reason | `GET/PATCH /admin/vendor-requests/:id…` | ⚠️ done; the screen also reads address/city/businessType/GST/documents which the sign-up form never collects (D19) |
| M10 | Move a request to "under review" (status exists, no UI) | — | ❓ |
| M11 | **Service Requests** — list, filters, details, approve / reject with reason | `GET/PATCH /admin/service-requests…` | ✅ |
| M12 | Suspend / reactivate vendor (no UI button; API/docs only) | `PATCH …/suspend / reactivate` | ✅ (API) |
| M13 | **Bookings** — list, search (service / customer / booking id), filters All/Pending/Active/Done | `GET /admin/bookings`, `GET /admin/bookings/:id` | ✅ ("Active" = `in_progress`; also filter by vendor) |
| M14 | **Service Boys** — list, search, filters, online count, assigned/completed/rating | `GET /admin/service-boys` | ✅ |
| M15 | Service boys: create (FAB), Call/Message/Track | — | ❓ |
| M16 | **Notifications** — list, All/Unread, mark one/all read, grouping Today/Yesterday/Older, 5 types | `/admin/notifications…` | ⏳ (D21) |
| M17 | **Settings** — only local toggles + links that go nowhere | — | ❓ (D9) |
| M18 | Customers management (API in api.ts, **no screen**) | `GET/PATCH /admin/users…` | ✅ (API) |
| M19 | Categories CRUD (API only, no screen) | `/admin/categories` | ✅ (API) |
| M20 | Service areas CRUD (API only, no screen; add-vendor & sign-up need the list) | `/admin/areas` | ✅ (API) |
| M21 | Complaints (api.ts + slice, **no screen**) | `/admin/complaints` | ❓ |
| M22 | Reports (api.ts, **no screen**) | `/admin/reports…` | ❓ |
| M24 | **Admin manages platform options**: price, label, description, included list, duration, example car models, switch off, add new options | `GET /admin/pricing/{category}`, `PUT /admin/pricing/{category}/{key}` | ⚠️ API done; **no admin screen exists** (Settings has no fields) |
| M23 | Audit log of admin actions | table | ✅ (stored; no endpoint/screen) |

---

## 7. Public catalog used by sign-up / add-vendor / booking screens

| ID | Requirement | API | Status |
|---|---|---|---|
| P1 | Categories list (id, name, icon) | `GET /categories` | ✅ |
| P2 | Service areas list (id, name, city, state, zipCode) | `GET /areas` | ✅ (admins must create areas first) |
| P3 | Services search/filter/sort | `GET /services` | ⚠️ exists; the customer UI that would use it is unclear (D20) |

---

## 8. Cross-cutting infrastructure the UI implies

| ID | Requirement | Status |
|---|---|---|
| X1 | Swagger / OpenAPI docs at `/docs` | ✅ |
| X2 | Database migrations + stored functions, tests, Render config | ✅ |
| X3 | Push notifications (Expo push) — device tokens stored | ✔ sent through Expo (`src/modules/notifications/push.ts`) |
| X4 | Email sending (temp passwords, reset links, rejection reasons) | ⚠️ Resend or console log; templates basic |
| X5 | SMS (booking confirmation) | ⏳ |
| X6 | File upload (vendor documents, service-boy photos, signature, avatars) — UI sends URL strings, there is no upload endpoint | ⏳ |
| X7 | Realtime (chat, live status) via Socket.IO | ⏳ |
| X8 | Payments (Stripe) | ❓ (D4) |
| X9 | Maps / distance (km) / geocoding | ⏳ |

---

## 9. Decisions needed from you (the UI is unclear or contradicts itself)

I have **not** built anything that depends on these. Each lists exactly what the UI shows so you can choose.

| ID | Question | What the UI shows |
|---|---|---|
| **D1** | *(resolved)* **Currency** | **USD ($)** only, no rupees (your answer). Screens that still show ₹ (services, bookings, profile, confirmation) must switch to $. |
| **D2** | *(resolved)* **Prices and text** | USD from **`pricing.ts`** as the platform default (my call), editable by admin. **Both admin and vendor can set** (your answer): admin owns the options and default price/description/included/duration/examples; a vendor can override any of them for its own store or switch an option off; customers compare each vendor's own price. Vendor overrides are not limited or approved by admin — say if you want limits. |
| **D3** | *(resolved)* **Who does the customer pick?** | **The customer picks a vendor; the vendor assigns the service boy** (your answer). The "Choose Cleaner" step therefore lists vendors; the per-cleaner discount % has no vendor equivalent and is not built. |
| **D4** | **Payment** | Confirmation says "Pay after service completion"; profile shows wallet, Add Money, "Cards, UPI, Wallet"; docs mention gateway/tips/invoices. There is no payment screen. Cash on completion, wallet, or Stripe card? |
| **D5** | **Cancellation / refund / reschedule rules** | UI: Cancel only for `pending`, no reason, no fee. Chat mock mentions "reschedule up to 24 hours before". |
| **D6** | *(resolved by me — please review)* **Status model** | One vocabulary: `pending → confirmed → assigned → on_way → arrived → in_progress → completed`, plus `cancelled`. **Vendor Accept** = confirmed. **Vendor Reject** = `cancelled` (cancelledBy vendor, reason optional). **Assign** = assigned. **Service-boy Accept** keeps `assigned` and shows the job as "accepted". **Service-boy Decline** (only before accepting) = back to `confirmed`, vendor reassigns. `started` is an alias of `in_progress`. A slot holds as many bookings as the vendor has active service boys. |
| **D7** | **Vendor status words** | Vendors screen: active / inactive / pending / suspended; slice: pending / approved / rejected / suspended; requests: pending / under_review / approved / rejected. Built: approved shown as "active". What is "inactive"? |
| **D8** | **Dashboard numbers** | Revenue = gross, commission, or paid only? "Today"/"Week" = calendar or rolling? Growth badges "+12% / +8%" (admin), "8%" (vendor), "+15%" (service boy) baseline? Does "pending vendors" include under_review? |
| **D9** | **Commission, platform fee, tax, admin settings** | Settings screen has no editable fields; vendor profile says "15% per order"; pricing says fee $5 / tax 8% (decided Dec 2026: no platform fee, sales tax per city set by the admin). Percent or flat? Global or per vendor/category? |
| **D10** | **Guest "Skip"** | Creates a fake user `guest`. May guests book? Should the API support anonymous users? |
| **D11** | *(resolved for customers)* **Password rules** | Customer sign-up: **8** (your decision; screen checks 4). Vendor sign-up and change-password stay at the screens' own **6** (the strength checklist is advisory only). Say if you want 8 everywhere. |
| **D12** | *(resolved)* Login has no role selector → role optional, taken from the account | ✅ done |
| **D13** | **Forgot password** | Screen is link-based; no reset screen or deep link; docs want OTP + verify-otp. Which one? |
| **D14** | **Sessions / social** | App keeps token in memory only and calls refresh with `{}`. Do you want refresh tokens + secure storage (needs app changes)? Facebook / Apple login? |
| **D15** | **Vendor Edit/Delete service, "add service boy" form** | Buttons exist without any form. What fields can a vendor edit on a service? What fields does "add service boy" collect (only name/email/phone assumed from types)? |
| **D16** | **Service-boy availability** | Team screen: online/offline and active/inactive; assign modal: available/busy (a boy who is inactive appears "available"). What defines "busy"? |
| **D17** | **Earnings & service-boy profile** | Earnings screen uses delivery wording (Deliveries, Delivery Fee, ORD-001) and numbers that disagree with home. Define tips, periods, payout/withdraw, and what Vehicle / Bank / Service Area / Working Hours contain. |
| **D18** | **Dates** | Screens hold "Today", "Jan 20", "2:00 PM" strings; schedule has 4 fixed dates with no year. API will use real timestamps; slot rules (9AM–5PM, lead time, per-date slots)? |
| **D19** | **Vendor request screens** | Admin detail/list read address, city, state, pincode, businessType, GST, documents, requested services (with prices) — the sign-up form collects none of these. Remove from screens or add to the form? |
| **D20** | **Customer catalogs** | Three conflicting models: 3-flow parametric pricing, `services.tsx` (13 services, ₹, vendor "VegaClean Pro", unreachable) and `vendors.tsx` (US vendors with own services/prices). Which are real? |
| **D21** | **Notifications** | Admin types: booking/vendor/complaint/system/payment; customer types: booking/promotion/system/reminder. Server sends a type + entity id and the app maps the route? |
| **D22** | **Chat** | Thread per booking or per service boy? Chat id from confirmation is hard-coded `michael`. |

---

## 10. Suggested build order

1. ~~Service-boy basics~~ and ~~Bookings core (pricing, quote, slots, place booking, vendor accept/reject/assign, service-boy job flow, admin list)~~ — **done** (migrations 005, 006), then ~~vendor Home (store switch, stats, recent bookings) and service-boy Home stats~~ (migration 007), then ~~customer location, saved addresses, enterprise quote requests~~ (migration 008), then ~~option text + admin/vendor pricing overrides~~ (migration 009).
2. **Vendor store open/closed switch** (V1) and notification counts (V20); vendor dashboard stats (V2–V3 after D8).
3. **Bookings core** (needs D2, D3, D6): pricing engine → quote → availability → create booking → vendor accept/assign → service-boy job flow → customer "My Bookings".
4. **Admin**: dashboard (D8), bookings list, notifications.
5. **Customer account**: addresses, wallet/payments (D4), offers, notifications, chat (realtime).
6. **Infra**: SMS, file upload, Socket.IO.
