# Vega app — API backlog (what to add or change)

Source: review of the updated `vega` Expo app (`origin/main` @ 093e9a6, which already calls the real API) against this backend, 23 Nov 2026.
The UI design is **final**; the backend adapts to it. Scope confirmed by the owner: everything the UI shows is in scope (cancel / reschedule / rate, earnings, reviews, messages, admin controls, settings).
Status key: **DONE** = built, tested and documented; **DEFERRED** = needs a decision; everything else is still pending.
All items are **pending** unless marked done. Of the app's 112 API calls, 111 already match a backend endpoint; the exception is `PUT /vendor/pricing/{category}` (no key segment).

## Phase 1 — Pricing must match the booking screens (largest item)
The customer screens use their own option ids and a different price model. The backend pricing data must be changed to the UI's, then the screens read `GET /pricing/{category}`.
| # | Change |
|---|---|
| 1.1 | **DONE** **Car type** options `compact, sedan, suv, large` (UI: x1 / x1.15 +$15 / x1.35 +$35 / x1.5 +$50) with the UI `examples` text |
| 1.2 | **DONE** **Car service** `exterior $35, interior $55, full $79, detailing $149` as **fixed prices** (backend today: multiplier on base 85) x the car-type factor; durations 30-45 min / 45-60 / 1-1.5 h / 3-4 h |
| 1.3 | **DONE** **Car extras** `leather $50, odor $40, headlight $35, petHair $30, wax $60, engine $45` (backend has wax, engine, headlights, odor at other prices) |
| 1.4 | **DONE** **Office size** prices `small 149, medium 299, large 549`, `enterprise` = quote; new **restrooms** selection (+$25 per restroom after the 2nd) |
| 1.5 | **DONE** **Office service** `standard x1, deep x1.5, disinfection x1.8, moveinout x2.0` (rename `sanitization`) |
| 1.6 | **DONE** **Office extras** `carpet 150, windows 75, upholstery 100, floor 200, hvac 125, electronics 50, supplies 40, recycling 35` |
| 1.7 | **DONE** **Home**: add `footage.custom` ("Over 10,000 sq ft", `requiresQuote`); UI bedrooms stop at 4 (backend has 5+: harmless) |
| 1.8 | **DONE** Quote response: add per-vendor `estimatedArrival` / `etaMinutes` ("Soonest" sort) and a derived `badge` (e.g. Top Rated); `discount` only if promotions are built |
| 1.9 | **DONE** (price model follows the screens; fixed rule type used) Decide the price model: the UI mixes multiplicative (car type) and fixed prices; confirm it is final, then the pricing engine gets a `fixed` rule type |

## Phase 2 — Fields and params on existing endpoints
| # | Change | Used by |
|---|---|---|
| 2.1 | **DONE** Assignable service boys: add `isBusy` (alongside `availability`) | vendor bookings, assign sheet |
| 2.2 | **DONE** `GET /vendor/services`: add `basePrice` (= price) | vendor services |
| 2.3 | **DONE** Service request: accept `locationIds` as alias of `areaIds`; return `areaCount`, `createdAt` (= submittedAt) | vendor add / my service requests |
| 2.4 | **DONE** Vendor service-boy DTO: `activeJobsCount`, `completedJobsCount` | vendor Team |
| 2.5 | **DONE** Vendor profile: `reviewCount` (= totalReviews), `operatingHours` | vendor profile |
| 2.6 | **PARTLY DONE** (todayCompleted, weekJobs, monthJobs added; earnings and tips need the earnings rule D9/D17) `GET /service-boy/stats`: `todayCompleted`, `todayEarnings`, `weekEarnings`, `monthEarnings`, tips, `weekJobs`, `monthJobs`, `pendingPayout` (earnings rule D9/D17 needed) | service-boy home, earnings |
| 2.7 | **DONE** Job DTO: `completedAt`, `acceptedAt`, `tip` | service-boy earnings, jobs |
| 2.8 | **DEFERRED** (no data source for serviceArea / workingHours) Service-boy profile: `serviceArea`, `workingHours` | service-boy profile |
| 2.9 | **DONE** `GET /vendors`: `categoryId`, `q` filters; fields `description`, `serviceNames` (minPrice optional) | customer vendors |
| 2.10 | **DONE** `GET /categories`: bookable `key` (`home`, `car`, `office`) and `slug` | customer services / home |
| 2.11 | **DONE** Vendor request: `businessInfo` city/state/address/pincode (or the app derives them from `serviceableAreas[0]`); drop gstNumber / documents rows | admin vendor requests |
| 2.12 | **DONE** `GET /admin/bookings` and `GET /vendor/bookings`: `status` accepts a group (`active` = confirmed, assigned, on_way, arrived, in_progress) and a comma list | admin / vendor filters |
| 2.13 | **DEFERRED** (creating a public area from an unauthenticated application needs a moderation rule; admin creates areas first for now) `POST /vendor/register`: accept `serviceArea{name,city,state,pincode,coordinates,radius}` when `areaIds` is empty (creates an inactive area), or the UI blocks until areas exist | vendor-register |
| 2.14 | **DONE** `QuoteRequestForm`: optional `category` (home custom footage uses it) | quote request |
| 2.15 | **DONE** List paging: the app sends `limit` only (and an `offset` the backend ignores); support `offset` or fix the app | all lists |

## Phase 3 — New endpoints
| # | Endpoint | Used by |
|---|---|---|
| 3.1 | **DONE** `GET /admin/dashboard/stats` (totals, today/week bookings + revenue, completed, growth) | admin home (computed client-side today, capped at 100 rows) |
| 3.2 | **DONE** `PATCH /bookings/{id}/cancel` `{reason?}` (pending / confirmed) | customer bookings "Cancel Booking" |
| 3.3 | **DONE** `PATCH /bookings/{id}/reschedule` `{scheduledAt}` | customer bookings |
| 3.4 | **DONE** `POST /bookings/{id}/review` `{rating, review?}` + `rating` / `review` on the booking; `GET /vendors/{id}/reviews` | customer rate, choose-vendor reviews modal |
| 3.5 | **DONE** `GET /vendors/{id}` (public detail) | customer vendors card tap |
| 3.6 | **DONE** Admin booking actions: `PATCH /admin/bookings/{id}/cancel`, `/complete`, `/reassign`, `/restart` (+ `GET /admin/bookings/counts`) | admin bookings control |
| 3.7 | **DONE** `PUT` / `DELETE /vendor/services/{id}` (edit goes through admin re-approval) | vendor services Edit / Delete |
| 3.8 | **DONE** Bulk `PUT /vendor/pricing/{category}` `{overrides:[{field,key,enabled?,value?}]}` (or the app loops the per-key PUT) | `vendorApi.updatePricing` |
| 3.9 | **DONE** `GET /vendor/service-boys/{id}/location` | vendor "Track" |
| 3.10 | **PENDING DECISION** (earnings rule D9/D17) `GET /service-boy/earnings?period=today / week / month` + payout / withdraw | service-boy earnings |
| 3.11 | **PENDING DECISION** (which events, which roles) Notifications: `GET /admin/notifications`, `PATCH .../{id}/read`, `POST .../read-all` (+ feeds for the other roles) | admin notifications (mock) |
| 3.12 | **DONE** `GET/PUT /admin/settings` (platform fee, tax, commission, contact) | admin settings |
| 3.13 | **PENDING DECISION** (who chats with whom, real time?) Chat: `GET/POST /bookings/{id}/messages` (threads per booking) | customer chat (demo today) |
| 3.14 | **PENDING DECISION** (wallet / coupons / favourites / payment methods are not designed) Customer extras from the app's own list: wallet, favourites, coupons, payment methods, `customers/me/stats` | customer profile rows |
| 3.15 | **PENDING DECISION** (storage: S3 / Cloudinary; Render has no disk) File upload (avatar, documents); needs a storage choice (Render has no disk) | profiles |
| 3.16 | **PENDING DECISION** (guest browsing: should quotes be public?) Quote for guests (`POST /bookings/quote` public); the app's "Skip" uses a fake token | guest flow |

Already in the backend (the app's own `MISSING_APIS.md` lists them as missing): areas CRUD incl. delete, vendor approve / reject (PATCH, with commissionRate / notes), vendor login status messages, vendor dashboard, service-boy dashboard / stats, job status / start / complete, `POST /service-boy/location`, `POST /quote-requests`.

## App-side fixes (no backend change)
- **api.ts wrapper:** it returns `{data, success, message}` and never throws; many admin screens use the wrapper itself as the list (`setVendors(data)`). Read `.data`.
- **Vendor status:** screens test `'approved'`; the backend sends `'active'`.
- **Booking display:** show `bookingId` (not `id.slice`); the admin "Active" filter misses on_way / arrived; add those chips and badges.
- **Currency:** screens mix `$` and `₹`; the backend is USD only.
- **Customer booking flow is not wired:** no screen calls `GET /pricing/{category}`, `POST /bookings` or `POST /quote-requests`. Replace `config/pricing.ts`; send selections as strings and include `footage`, `size` (not `officeSize`); read `v.quote.total`, `quote.platformFee`, `quote.tax`; read slots `{slot, startsAt, available}`; send `address{line, city, state, pincode, latitude, longitude}`; create the booking and show `bookingId` / `priceBreakdown` on confirmation; remove fake vendors and slots.
- **Auth:** forgot-password is mock (call `POST /auth/forgot-password`) and there is no reset-password screen; register minimum password 4 becomes 8; Google / Facebook buttons have no handler; the location screen should show "not available in your area" when `area` is null.
- **Vendor:** change-password is mock (`POST /vendor/change-password`); service request sends `locationIds` (backend `areaIds`); "Add service boy", Edit profile, Edit / Delete service have no handlers; load `isStoreOpen` / `isOnline` into Redux at start; the Today / Week tab never switches; request counts are computed from the filtered list.
- **Service boy:** never sends its location (`POST /service-boy/location`); the earnings screen shows zeros until 2.6 / 3.10.
- **Admin:** no suspend / reactivate or service-boy status buttons, no area delete (`DELETE /admin/areas/{id}` is not in `adminApi`), approve has no commission / notes input, notifications and settings are mock.
