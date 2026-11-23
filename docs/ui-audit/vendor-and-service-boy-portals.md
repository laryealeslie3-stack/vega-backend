# Audit: Vendor portal + Service Boy portal (Vega, Expo Router)

All files read completely. No project file modified. Every screen currently uses hardcoded mock data; no screen calls api.ts. The only live state is Redux (`vendorSlice`, `serviceBoySlice`, `authSlice`) and local `useState`.
Style files (`vendorStyles.ts`, `serviceBoyStyles.ts`) only expose colours/fonts (PRIMARY_GREEN `#34C759`, PRIMARY_ORANGE `#F59E0B`, gradients, FONTS); they reveal no data.

---------------------------------------------------------------------
## PART 0. Cross-cutting facts

### Routing / layouts
- `(vendor)/_layout.tsx`: bottom Tabs, `headerShown:false`. Visible tabs (name -> title): `home`->"Home", `bookings`->"Bookings" (`tabBarBadge: 5` HARDCODED), `services`->"Services", `service-boys`->"Team", `profile`->"Profile".
  Hidden (`href:null`): `locations`, `reports`, `add-service-request`, `my-service-requests`, `change-password`.
  - **`locations` and `reports` are declared in the layout but NO FILE EXISTS** at `(vendor)/locations.tsx` / `(vendor)/reports.tsx` (glob of folder: only add-service-request, bookings, change-password, home, my-service-requests, profile, service-boys, services, _layout). Home quick-action "Reports" has `route: null` (does nothing).
  - Tab bar active tint `#34C759`.
- `(serviceBoy)/_layout.tsx`: Tabs: `home`->"Home", `jobs`->"My Jobs" (`tabBarBadge: 3` HARDCODED), `earnings`->"Earnings", `profile`->"Profile". Active tint PRIMARY_ORANGE. No hidden screens, **no job-detail screen, no history screen, no notifications screen, no change-password screen** exist for service boy.
- Badge counts (vendor 5, service boy 3) are hardcoded in layout; backend should provide pending-booking count (vendor) and pending/new-job count (service boy).
- Header back buttons (`router.back()`) are on every tab screen including tab roots (bookings, services, service-boys, profile, jobs, earnings) - cosmetic.

### Auth/global state used
- `state.auth.user` fields used: `name`, `email` (vendor profile, service boy profile, greeting fallback). `logout()` action + `router.replace('/(auth)/login')` on logout (both portals). No logout API call (api.ts has `authApi.logout`).
- Currency is hardcoded `$` everywhere.

### Vocabulary summary (statuses)
| Context | Values (exact strings) |
|---|---|
| Vendor Booking (bookings.tsx UI) | `pending`, `confirmed`, `assigned`, `in_progress`, `completed`, `cancelled` |
| Vendor filter ids | `all`, `pending`, `confirmed`, `assigned`, `in_progress`, `completed` (no `cancelled` filter) |
| vendorSlice Booking.status | same 6 as above; Booking.paymentStatus: `pending`,`paid`,`refunded` |
| Service Boy job (jobs.tsx UI) | `assigned`, `accepted`, `on_way`, `arrived`, `in_progress`, `completed` |
| serviceBoySlice Job.status | `assigned`, `accepted`, `on_way`, `arrived`, **`started`**, `completed`, `cancelled` |
| FEATURES/PLATFORM JobTicket | `assigned/accepted/on_way/arrived/started/completed` |
| Vendor service request | `pending`, `approved`, `rejected` (type also: VendorListingRequest adds `under_review`) |
| VendorProfile.status | `pending`,`approved`,`rejected`,`suspended` |
| VendorServiceBoy.status | `active`,`inactive` ; ServiceBoyProfile.status adds `suspended` |

**Vocabulary mismatches (important):**
1. Job status `in_progress` (jobs.tsx UI) vs `started` (serviceBoySlice, docs). UNCLEAR which is canonical. Vendor booking uses `in_progress`.
2. Vendor booking has NO `accepted`/`on_way`/`arrived`; service-boy job has NO `confirmed`/`pending`. No mapping between the two documented anywhere. Needed mapping (UNCLEAR, must be decided): vendor `assigned` <-> job `assigned`; job `accepted/on_way/arrived/started` all appear to be sub-states of vendor `assigned`/`in_progress`.
3. Service boy label `assigned` is displayed as "New"; `on_way` displayed "On Way" (jobs.tsx).
4. serviceBoy Job has `cancelled` but the UI has no cancelled style/tab (falls to default branch: color textTertiary, label = raw status string).
5. A service boy "decline" exists in UI (Decline button) with no corresponding status/API (`serviceBoyApi` has no decline; Job.status has no `declined`). After decline the booking presumably goes back to vendor for re-assign - UNCLEAR.

---------------------------------------------------------------------
## PART 1. VENDOR PORTAL

### 1.1 `(vendor)/home.tsx` - VendorHome (dashboard)
**Purpose:** dashboard: store online toggle, quick links, today's stats, pending alert, rating, recent bookings.

**Data (source):**
- `isStoreOpen: boolean` (Redux `state.vendor.isStoreOpen`, initial `true`). Toggle only dispatches `setStoreStatus(!isStoreOpen)` - local only.
- `profile?.businessName` (Redux, initial null) -> greeting `Hi, {profile?.businessName || user?.name || 'Vendor'}`; avatar letter = first char uppercased of same fallback chain (`'V'` final fallback).
- `stats` (`VendorStats | null`); if null, fallback hardcoded `mockStats`:
  `totalServices:12, totalLocations:3, totalServiceBoys:8, totalBookings:456, pendingBookings:5, todayBookings:8, completedBookings:420, todayRevenue:1250.00, totalRevenue:45680.00, averageRating:4.6`.
- Which are displayed: `todayRevenue` (rendered `${todayRevenue.toFixed(0)}` label "Today's Earnings"), `todayBookings` ("Today's Bookings"), `totalServices` (label **"Active Services"** - but field name is totalServices; UNCLEAR whether it means all or active only; Services screen has active/inactive so should be active count), `totalServiceBoys` (label "Team Members"; team screen has inactive members too -> UNCLEAR if total or active), `pendingBookings` (alert shown only when `> 0`, text `{n} bookings waiting for confirmation`, no singular form), `averageRating` (rendered raw, e.g. 4.6).
- NOT displayed: `totalLocations`, `totalBookings`, `completedBookings`, `totalRevenue`.
- Hardcoded literals (not from any state): growth badge "8%" with up arrow on earnings card (no field; period/baseline UNCLEAR - presumably vs yesterday). "Today" / "Week" tabs: **the tabs do nothing** (no onPress, no state; "Today" always active). Docs say "Today / Week" tabs; backend would need a week variant of the 4 stats but UI never switches. Labels remain "Today's ..." anyway.
- Recent Bookings: 3 fully hardcoded rows (JSX literals, not in any array): "AC Repair Service / John Smith • 2:00 PM / Pending", "Plumbing Service / Sarah Johnson • 4:30 PM / Confirmed", "House Cleaning / Mike Davis • Tomorrow / **Scheduled**". Note status "Scheduled" is not in the booking status vocabulary (probably = `assigned`? UNCLEAR). Icons per service hardcoded (snow-outline, water-outline, brush-outline). Row subtitle format: `{customerName} • {time or 'Tomorrow'}` (relative day word). Rows are not tappable.
- Rating card: star + `averageRating`, label "Average Rating"; "View Reviews" button has NO onPress. No reviews screen exists.
- Notification: none.

**Actions:**
| Control | Behaviour | Backend implied |
|---|---|---|
| Store Status Switch | `dispatch(setStoreStatus(!isStoreOpen))`; text 'Accepting Bookings'/'Not Accepting', subtitle 'You are online'/'You are offline' | PATCH vendor store open/closed (no endpoint in vendorApi!) |
| Quick action pills (horizontal): Services -> `/(vendor)/services`; Bookings -> `/(vendor)/bookings`; Team -> `/(vendor)/service-boys`; **Reports -> null (no-op)**; **Reviews -> null (no-op)** | navigation | Reports + Reviews features have no screen/API |
| Revenue card | not tappable | |
| Bookings card -> `/(vendor)/bookings`; Services card -> `/(vendor)/services`; Team card -> `/(vendor)/service-boys` | navigation | |
| Pending alert -> `/(vendor)/bookings` (does not pre-select Pending filter; no route param) | | |
| "See all" (Recent Bookings) -> `/(vendor)/bookings` | | |
| "View Reviews" | none | reviews list endpoint missing |
No route params used anywhere in the vendor portal.

**Statuses:** store open/closed boolean.
**Third-party/realtime:** none visible (pending count suggests push/real-time, not implemented).

### 1.2 `(vendor)/bookings.tsx` - BookingsScreen
**Purpose:** list vendor's bookings, filter by status, accept/reject, assign service boy.

**Booking row fields (local interface `Booking`):**
`id: string`, `customerName: string`, `customerPhone: string` (NOT displayed), `serviceName: string`, `scheduledDate: string` (mock `'2024-01-16'`, ISO yyyy-mm-dd displayed raw), `scheduledTime: string` (mock `'10:00 AM'`, 12-hour display string), `address: string` (single line, numberOfLines=1), `status` (6 values), `totalAmount: number` (rendered `$` + toFixed(2)), `serviceBoyName?: string`.
Display: title serviceName, subtitle customerName, badge = status with `_` replaced by space and each word capitalised (e.g. "In Progress"), line `{scheduledDate} at {scheduledTime}`, address, `Assigned to: {serviceBoyName}` when present, amount.
Mock data: 5 bookings (ids '1'..'5'): pending, confirmed, assigned (Mike Johnson), in_progress (David Lee), completed (Chris Martin).
(vendorSlice `Booking` additionally has userId, customerEmail, vendorId, serviceId, serviceBoyId, coordinates, notes, paymentStatus, createdAt - not shown in the UI, but the slice declares them.)

**Filters (chips, single-select, default `all`):** ids/labels with live counts computed from the list: `all`/"All", `pending`/"Pending", `confirmed`/"Confirmed", `assigned`/"Assigned", `in_progress`/"In Progress", `completed`/"Completed". Counts = number of bookings with that status in the (full) list (so counts need to come from backend or full list; pagination would break them). No `cancelled` chip (cancelled bookings only appear in "All"). No search, no date filter, no sort (list order as returned). Docs (PLATFORM_FEATURES 1.4) want filter by status/date/service - only status implemented.
**Empty state:** icon + text "No bookings found".

**Actions per card status:**
- `pending`: **Reject** button (no onPress - does nothing, no reason prompt) and **Accept** button (no onPress). Implied: PATCH accept (-> `confirmed`), PATCH reject with reason (api.ts has `rejectBooking(id, reason)` but UI has no reason input; UNCLEAR whether reason is required; docs say "Reject booking requests with reason").
- `confirmed`: **Assign** button -> opens bottom-sheet Modal "Assign Service Boy" with subtitle `Select a service boy for: {serviceName}`. Lists service boys (hardcoded: Mike Johnson available, David Lee busy, Chris Martin available, Sam Wilson available; fields id, name, status `'available'|'busy'`). Row label "Available" (green) / "Busy" (orange); chevron only for available. **Tapping ANY row (even Busy) just closes the modal** - no assignment is performed, no confirm, no busy-blocking. Implied: PATCH assign `{serviceBoyId}` (-> booking status `assigned`; slice reducer `assignServiceBoyToBooking` sets serviceBoyId, serviceBoyName, status='assigned'). Backend must return per-boy availability `available|busy` (concept not in `VendorServiceBoy` type, which only has `status active|inactive`, `isOnline`; "busy" likely derived from assigned jobs - UNCLEAR). Inactive/offline boys: the modal list is unfiltered (Sam Wilson 'available' in modal while 'inactive' on the team screen -> **inconsistency**).
- `assigned` and `in_progress`: **Track** button (navigate icon) - no onPress. Implies live GPS tracking of service boy / job progress (`serviceBoyApi.updateLocation` exists to feed this; no vendor endpoint to read location).
- `completed` / `cancelled`: no actions.
- Card tap: none (no booking details screen; api has `getBookingDetails`, UI doesn't use).
- Header back arrow.
**Docs vs code:** docs list "Reschedule bookings", "Cancel bookings", "View booking history", "reassign" - none in UI.
**Status transitions evidenced:** pending -> confirmed (Accept) / pending -> rejected(cancelled? UNCLEAR what status Reject sets; no `rejected` in vocabulary - probably `cancelled`) ; confirmed -> assigned (Assign); assigned -> in_progress (set by service boy flow, not vendor); in_progress -> completed (service boy).

### 1.3 `(vendor)/services.tsx` (compact; previously analysed)
- Local `Service`: `id, name, category (string: HVAC|Plumbing|Cleaning|Electrical), price:number (dollars, shown `$${price}`), duration: string ('1-2 hrs' free text!), isActive:boolean, bookingsCount:number, rating:number`. 6 mock services.
- Slice `Service` differs: `duration:number (minutes)`, `categoryId/categoryName`, `description`, `images[]`, `availability[]`, `locationId`, `vendorId`, `createdAt` -> **type mismatch** (duration string vs minutes number; category string vs id+name).
- Features: search (name or category, case-insensitive), stats row Total/Active/Inactive (computed client side), Switch toggles `isActive` locally only (-> `PATCH /vendor/services/:id/toggle`), Edit button & Delete (trash) button have no handlers, FAB -> `/(vendor)/add-service-request`, bottom-left link "My Service Requests" -> `/(vendor)/my-service-requests`. Empty state: "No services found" / "Add your first service to get started". Note: vendors cannot directly create services - FAB goes through admin-approved request flow (api.ts `createService` unused by UI).

### 1.4 `(vendor)/add-service-request.tsx` (compact)
Form submitted for admin approval. Fields: category (single select, REQUIRED; mock `CATEGORIES` ids c1..c6: Home Cleaning, Car Cleaning, AC Services, Plumbing, Electrical, Pest Control), serviceName (trim, required), description (trim, required, multiline), price (numeric string; `!price || parseFloat(price) <= 0`), duration in MINUTES (`!duration || parseInt(duration) <= 0`), serviceable areas (multi-select chips from vendor's approved areas, a1..a4 Manhattan/Brooklyn/Queens/Bronx; "Select All"/"Deselect All"). Exact Alert (title `'Error'`) messages: `Please select a service category.`, `Please enter a service name.`, `Please enter a service description.`, `Please enter a valid price.`, `Please enter a valid duration.`, `Please select at least one service area.` Confirm Alert 'Submit Service Request' / 'Your service request will be sent to the admin for approval. Once approved, it will be visible to users in your selected areas.' [Cancel / Submit]; success Alert 'Request Submitted' / 'Your service request has been submitted for approval. You will be notified once it is reviewed.' -> back. API is simulated with 1500 ms timeout. Payload per `AdditionalServiceFormData`: categoryId, categoryName, serviceName, description, price, duration, images? (no image UI), serviceableAreaIds. Backend needs: categories list, vendor serviceable areas list (`ServiceableArea{id,name,city,state,pincode?,coordinates?,radius?}`). Notification on review implied (push).

### 1.5 `(vendor)/my-service-requests.tsx` (compact)
List of `AdditionalServiceRequest` (fields: id, vendorId, vendorName, categoryId, categoryName, serviceName, description, price, duration(minutes), serviceableAreaIds, serviceableAreas[], status `pending|approved|rejected`, submittedAt ISO, reviewedAt?, reviewedBy?, rejectionReason?, notes?, serviceId?). Filter tabs (ids): `all`,`pending`,`approved`,`rejected` with counts. Status labels: "Pending Review", "Approved", "Rejected". Pull-to-refresh. Duration formatted `<60 -> "{n} mins"`, else `{h}h {m}m`. Area text `{n} area(s)`. Dates `en-US` short. Rejected card shows "Admin Feedback:" `rejectionReason` and a "Resubmit Request" button (no handler; UNCLEAR whether resubmit edits the same request or creates a new one). Card tap: no handler. Header "+" -> add-service-request. Empty text: all -> "You haven't submitted any service requests yet" + button "Request New Service"; else `No ${filterStatus} requests`. `notes` (approval note) is in the type/mock but NOT displayed. Note: mock data is Miami/FL areas while add form mock areas are New York - mock inconsistency only. Mock dates are in 2026.

### 1.6 `(vendor)/service-boys.tsx` - ServiceBoysScreen ("Team")
**Data (local interface `ServiceBoy`):** `id, name, email (not displayed), phone (not displayed), status 'active'|'inactive', isOnline:boolean, assignedJobs:number, completedJobs:number, rating:number (raw e.g. 4.8), joinedAt:string (not displayed)`. 5 mock members.
**Computed:** header stats Total = list length; Online = count `isOnline`; Offline = total - online (these use the full list, not filtered). Avatar initials = first letters of each word of name (joined, not limited to 2). Online dot green `#34C759` / grey `#8e8e93`. Row shows "Online"/"Offline", badge `{assignedJobs} active jobs` when > 0 (so `assignedJobs` = currently active assigned jobs, but stat tile labelled "Assigned" shows same number), Active/Inactive badge, stats Completed (`completedJobs`), Rating, Assigned (`assignedJobs`).
**List controls:** search (placeholder "Search team members...", name only, case-insensitive substring); filter tabs ids `all`, `online`, `offline` (labels capitalised "All/Online/Offline"; filter by `isOnline`, NOT by `status`; inactive+offline boys appear under Offline). No sort. Empty state: "No team members found".
**Actions (all UNIMPLEMENTED, no handlers):** card tap; **Call**, **Message**, **Track**, **Edit** per card; FAB (person-add) only `console.log('Add service boy')` with comment `// TODO: Create /(vendor)/service-boys/add screen`. Implies: add service boy form (not designed - fields UNCLEAR; slice type suggests name, email, phone, avatar; also password/credentials for service-boy login UNCLEAR), edit, activate/deactivate (no UI control for it besides Edit), delete (api has `deleteServiceBoy`, no UI), call (phone dialer), message (in-app chat or SMS? UNCLEAR), Track (live GPS).
**Third-party:** phone dialer, messaging, live map tracking.

### 1.7 `(vendor)/profile.tsx` - VendorProfile
**Displayed:** `user?.name || 'My Store'`, `user?.email || 'store@vegaoperation.com'` (from auth user, NOT vendorSlice.profile.businessName - inconsistent with Home which prefers businessName). Rating row HARDCODED "4.6" and "(256 reviews)" (`totalReviews` field exists in VendorProfile but unused). Avatar = storefront icon (no logo image). Footer "Version 1.0.0".
**Local-only state:** `notificationsEnabled` (default true), `autoAccept` (default false) - not persisted, not in any slice/API.
**Every item and its destination:**
| Section / Item | Subtitle (hardcoded) | Control | Destination exists? |
|---|---|---|---|
| Card: "Edit Store Profile" | - | button | NO handler / no screen |
| Store Settings: Store Information | "Name, description, images" | `onPress={() => {}}` | NO (no-op) |
| Operating Hours | "Mon-Sun: 9AM - 10PM" | no-op | NO |
| Store Location | (none) | no-op | NO (`locations` hidden route declared in layout but file missing) |
| Commission Settings | "15% per order" | no-op | NO (commission is admin-controlled per docs; vendor view-only? UNCLEAR) |
| Order Settings: Auto-Accept Orders | "Automatically accept incoming orders" | Switch (local state `autoAccept`) | toggle, no persistence |
| Preparation Time | "15-20 minutes" | no-op | NO (food-delivery wording; irrelevant to service booking) |
| Delivery Settings | - | no-op | NO (delivery wording) |
| Notifications: Push Notifications | - | Switch (local `notificationsEnabled`) | toggle only |
| Email Notifications | - | no-op | NO |
| Support: Help Center / Contact Support / Terms & Conditions | - | no-op | NO |
| Account & Security: Change Password | "Update your account password" | `router.push('/(vendor)/change-password')` | **YES** (only working menu item) |
| Two-Factor Authentication | "Not enabled" | no-op | NO |
| Log Out | - | `dispatch(logout()); router.replace('/(auth)/login')` | YES (client-side only) |
Header back arrow `router.back()`.
**Docs vs code:** FEATURES.md "Vendor Portal > Profile Screen" lists *Deliveries/Rating/Earned stats, Personal Information, Vehicle Information, Documents, Bank Details, Service Area, Working Hours* - this is a copy of the Service Boy profile text and does NOT match the vendor code (which has Store Settings / Order Settings / Notifications / Support / Account & Security). Code is authoritative; docs wrong. The vendor code retains food-delivery leftovers: "Auto-Accept Orders", "Preparation Time", "Delivery Settings", "Commission Settings 15% per order".
No language setting, no payout/bank info, no documents screen in the vendor profile (docs: documents/bank not in vendor code; PLATFORM_FEATURES 1.1 wants business registration, documents, logo/images, contact info).

### 1.8 `(vendor)/change-password.tsx` - ChangePasswordScreen
**Fields (all required, secure text, show/hide eye toggles):** `currentPassword` (label "Current Password", placeholder "Enter current password"), `newPassword` ("New Password", "Enter new password"), `confirmPassword` ("Confirm New Password", "Confirm new password").
**Validation order and EXACT Alert messages (title always `'Error'`):**
1. `!currentPassword` -> `Please enter your current password`
2. `!newPassword` -> `Please enter a new password`
3. `newPassword.length < 6` -> `New password must be at least 6 characters`
4. `newPassword === currentPassword` -> `New password must be different from current password`
5. `newPassword !== confirmPassword` -> `Passwords do not match`
(Note: no trailing periods here, unlike add-service-request.) No trimming.
**Hard minimum enforced = 6 chars only.** The on-screen "Password Requirements" checklist shows 4 items: "At least 6 characters", "Contains uppercase letter" (`/[A-Z]/`), "Contains a number" (`/[0-9]/`), "Contains special character" (`/[^A-Za-z0-9]/`) - these are ADVISORY ONLY (not enforced on submit). Strength meter (4 bars) computed: score +1 each for length>=6, length>=8, uppercase, digit, special; score<=2 -> "Weak"(level1), <=3 -> "Medium"(2), <=4 -> "Strong"(3), else "Very Strong"(4); shown only for new password when non-empty. Live match indicator: "Passwords match"/"Passwords do not match" when confirm non-empty.
**Submit:** button "Update Password"; simulated `setTimeout 1500ms` then Alert `'Password Changed!'` / `'Your password has been updated successfully. Please use your new password for future logins.'` [OK -> `router.back()`]. Spinner while loading, button disabled.
**Backend:** POST change-password `{currentPassword, newPassword}` (api.ts has NO `changePassword` in authApi/vendorApi). Server must verify current password (error string needed for wrong current password - UI has no message for it; UNCLEAR). Server should at minimum enforce min 6; decide whether to enforce the advisory rules (the UI would then need to match).
**Only the vendor has this screen** (service boy profile has no Change Password menu item; PLATFORM docs don't mention it).

---------------------------------------------------------------------
## PART 2. SERVICE BOY PORTAL

### 2.1 `(serviceBoy)/home.tsx` - ServiceBoyHome
**Data (Redux `state.serviceBoy`, initial null; fallbacks hardcoded):**
- `isOnline` (initial false in slice; toggle -> `setOnlineStatus`, local only; backend op `PATCH /service-boy/status {isOnline}` exists in api but unused).
- `profile?.name || user?.name || 'Partner'` greeting `Hi, {name}`; avatar letter (`'P'` fallback).
- `mockStats` fallback: `ServiceBoyStats{ totalJobs:234, completedJobs:220, pendingJobs:3, todayJobs:5, averageRating:4.8, totalReviews:189, onTimeRate:96 }`.
- `mockEarnings` fallback: `Earnings{ today:185.50, thisWeek:876.00, thisMonth:3240.00, total:15680.00, pendingPayout:450.00, completedJobs:{today:5,thisWeek:28,thisMonth:89,total:234} }`.
- Displayed:
  - "Today's Earnings": `earnings.today` `$x.toFixed(2)`; badge "+15%" HARDCODED (no field).
  - "Jobs Done": `earnings.completedJobs.today`; "Pending": `stats.pendingJobs`; "On-Time": `{stats.onTimeRate}%` (integer percent; definition not stated in code - presumably % of completed jobs started/arrived by scheduled time - UNCLEAR).
  - Performance grid: "Completed" = `stats.completedJobs` (lifetime? 220; but section tabs say Week/Month - UNCLEAR period; mock 220 vs total 234 suggests lifetime), "Rating" = `stats.averageRating`, "Reviews" = `stats.totalReviews`, "This Week" = `${(earnings.thisWeek/1000).toFixed(1)}k` (876 -> "$0.9k"; formatting quirk - rounds to 0.1k, shows "$0.0k" for tiny amounts).
  - Performance "Week"/"Month" tabs: **no handlers, no state** (Week always highlighted). The 4 values don't change.
  - NOT displayed: `totalJobs`, `todayJobs`, `earnings.total/thisMonth/pendingPayout`, `completedJobs.thisWeek/thisMonth/total`.
- Notification bell with badge "2" HARDCODED, no handler, no notifications screen.
- "New Job Alert" card: shown only when `isOnline && stats.pendingJobs > 0`; text HARDCODED "New Job Available!" / "AC Repair • 2.5 km away • $120"; whole card -> `/(serviceBoy)/jobs`; inner "View" button no separate handler (tap bubbles? inner TouchableOpacity has no onPress, outer navigates). Implies a "nearest/new job offer" with serviceName, distance km, amount.
- Upcoming Jobs: 2 hardcoded rows: "AC Repair / 123 Main St, Apt 4B / 2:00 PM / 2.5 km", "Plumbing Fix / 456 Oak Ave / 4:30 PM / 1.8 km". Not tappable. "See all" -> `/(serviceBoy)/jobs`.
- Quick actions: My Jobs -> `/(serviceBoy)/jobs`; Earnings -> `/(serviceBoy)/earnings`; **History -> null (no-op)**; **Support -> null (no-op)**.
- Toggle text: title `Go Online`/`Go Offline` (the action), subtitle 'Start receiving job requests' / 'You will stop receiving new jobs'; status text 'Online - Ready for jobs' / 'Offline'.
**Realtime/third party:** distance ("2.5 km") implies device GPS + distance calc (`serviceBoyApi.updateLocation(latitude, longitude)` and slice `currentLocation`); push notifications for new jobs and the notification badge.
**Definitions needed (UNCLEAR, not in code):** period definitions of today/thisWeek (calendar week? rolling 7 days?)/thisMonth; whether `earnings.today` includes tips; whether `pendingPayout` = completed-not-yet-paid. `pendingJobs` appears to mean jobs in status `assigned` (awaiting accept) since the tab badge and alert treat it as "new jobs" - (but home labels "Pending" under earnings stats). `todayJobs` unused.

### 2.2 `(serviceBoy)/jobs.tsx` - JobsScreen ("My Jobs")
**Job row fields (local `Job`):** `id, serviceName, customerName, customerPhone (displayed under the name), address (string, 2 lines max), scheduledDate: string (mock RELATIVE WORDS: 'Today','Tomorrow','Yesterday','2 days ago'), scheduledTime: string ('2:00 PM'), status, amount: number (`$${amount}`, no decimals), distance: string ('2.5 km' - preformatted string)`.
(Redux `Job` is much richer: bookingId, vendorId, vendorName, serviceDescription, customerEmail, serviceAddress, coordinates, duration, instructions, notes, beforePhotos[], afterPhotos[], completionPhotos[], jobNotes, issues[], startedAt, completedAt, customerSignature, assignedAt - **none of which are displayed or have UI**, field naming differs: `address` vs `serviceAddress`.)
- scheduledDate/Distance as pre-formatted strings => backend either returns ISO + coordinates and client formats, or returns these strings. UNCLEAR; relative words ("Today/Yesterday/2 days ago") require client formatting from ISO. Distance requires current location (client/server computed).
**Tabs (state `activeTab`, ids):** `'active'` label `Active ({count})` where active = status !== 'completed' (so includes assigned, accepted, on_way, arrived, in_progress and would include cancelled); `'history'` label "History" = status === 'completed' (cancelled jobs would appear in Active - bug/UNCLEAR). Header subtitle `{activeJobs.length} active jobs today` (counts ALL active, not only today - label/data mismatch). No search/sort/filter. Order: as returned.
**Empty state:** title "No jobs yet"; text active: "New jobs will appear here when assigned"; history: "Completed jobs will appear here".
**Status badge config (label, icon):** assigned -> "New" (flash), accepted -> "Accepted" (checkmark-circle), on_way -> "On Way" (navigate), arrived -> "Arrived" (location), in_progress -> "In Progress" (construct), completed -> "Completed" (checkmark-done); default -> raw status.
**Buttons per status (ALL have NO onPress handlers - UI only):**
- `assigned`: **Decline**, **Accept** -> intended assigned->accepted (api `acceptJob`; Decline has no API).
- `accepted`: **Start Navigation** (navigate icon) -> presumably opens map app/turn-by-turn and moves to `on_way` (UNCLEAR what status it sets; api has generic `updateJobStatus(jobId,status)`).
- `on_way`, `arrived`, `in_progress`: **NO buttons at all** (renders `null`). So there is NO UI for "I've arrived", "Start job", "Complete job", before/after photos, notes, issue report, signature, cancel. These flows exist only in the slice (`acceptJob`, `startJob` sets 'started', `addBeforePhoto`, `addAfterPhoto`, `addCompletionPhoto`, `addJobNotes`, `reportIssue(issue string)`, `completeJob({jobId, signature?})`, `updateJobStatus`) and api.ts and docs (2.3-2.6) but are **missing from the UI**; backend should still implement them per docs/api/slice, but exact screen design is unknown (UNCLEAR).
- `completed`: green "Completed" badge in footer.
- Call button (phone icon, per card) - no handler; implies `tel:` link / dialer. (Docs: call/message customer.) No message button.
- Card tap (`activeOpacity .7`) - no handler; no job-details screen (docs structure planned `jobs/[id].tsx`, `jobs/history.tsx`, not present). No map view.
- Header back arrow.
**State transitions evidenced by UI/slice/docs:** `assigned` -> `accepted` -> `on_way` -> `arrived` -> `in_progress` (slice name `started`) -> `completed`; plus `cancelled`; Decline: assigned -> (back to vendor; no status). Vendor-side booking status mirrors: assigned -> in_progress -> completed.

### 2.3 `(serviceBoy)/earnings.tsx` - EarningsScreen
**NOTE: uses delivery-app vocabulary** (Deliveries, Delivery Fee, ORD-001) - incongruent with a service-job app. Also INCONSISTENT with home.tsx numbers.
**Data (all hardcoded in-file; not from Redux `earnings`):**
`earningsSummary = { today:{total:125.50, deliveries:8, tips:32.00}, week:{total:876.00, deliveries:45, tips:178.50}, month:{total:3240.00, deliveries:189, tips:645.00} }`.
`recentEarnings: EarningEntry{ id, orderNumber:'ORD-001', amount:number, tip:number, date:string('10:30 AM' | 'Yesterday') }` x5 (same list regardless of selected period).
**Period selector** state `selectedPeriod: 'today'|'week'|'month'`, labels "Today", "This Week", "This Month". Selected summary drives: "Total Earnings" = `total`; "Deliveries" = `deliveries` (count of completed jobs); "Tips" = `tips`; "Avg/Order" = `total / (deliveries || 1)` (computed); breakdown "Delivery Fee" = `total - tips` (computed, i.e. total INCLUDES tips), "Tips" = `tips`.
**Recent Earnings list:** per entry: `orderNumber`, `date`, `amount` (`$x.toFixed(2)`), optional `+$tip tip` if tip > 0. "See All" no handler (needs paginated earnings history; api `getEarningsHistory({period})` exists).
**Payout:** "Available Balance" = `currentStats.total` of the SELECTED period (bug-like: balance changes with period; mock). "Withdraw" button - no handler. Implies payout/withdraw API + bank details (profile "Bank Details" has no screen) - **no payout endpoint in `serviceBoyApi`**; third-party payment/payout provider implied.
**Inconsistencies:** earnings.today mock here 125.50 / 8 deliveries vs home mockEarnings.today 185.50 / 5 jobs; week 876.00 matches; month 3240 matches profile "$3,240 Earned" (profile labels it "Earned" while it equals the month figure, while home `total` = 15680). `Earnings` slice type has no `tips`, `pendingPayout` is never shown, and has no per-entry history type -> backend must add: tips, per-period job counts, earnings entries (jobId/orderNumber/amount/tip/date), payout balance. Entry identifier `orderNumber` "ORD-001" vs jobs have only `id` / bookingId - UNCLEAR what to show (booking reference number).
Back arrow `router.back()` on a tab root.

### 2.4 `(serviceBoy)/profile.tsx` - ProfileScreen
**Displayed:** avatar initials = `user.name.split(' ').map(n=>n[0]).join('')` (fallback 'SB'); `user?.name || 'Service Boy'`; `user?.email || 'serviceboy@vegaoperation.com'` (from auth, not serviceBoySlice.profile). Stats HARDCODED literals: "234" label "Deliveries", "4.8" "Rating", "$3,240" "Earned" (should map to completedJobs, rating, earnings; "Earned" period UNCLEAR - equals month figure). Local-only: `notificationsEnabled` default true.
**Menu items (all `onPress={() => {}}` no-ops except where noted):**
- Card: Edit Profile (no handler).
- Account: Personal Information; Vehicle Information (`car-outline`); Documents; Bank Details - no screens/no data. (Vehicle info is not in `ServiceBoyProfile` type: fields id, vendorId, name, email, phone, avatar?, address, documents[], status, isOnline, rating, completedJobs, joinedAt - **no vehicle fields, no bank fields** -> UNCLEAR what data they hold.)
- Preferences: Push Notifications (Switch, local state); Service Area (subtitle "Downtown, Midtown" hardcoded; no screen; service-boy type has no service area field); Working Hours (subtitle "9 AM - 9 PM" hardcoded; no field).
- Support: Help Center, Contact Support, Terms & Conditions (no-ops).
- Log Out -> `dispatch(logout()); router.replace('/(auth)/login')`.
- No Change Password, no language setting.
Version "Version 1.0.0".
Docs: FEATURES.md Service Boy profile text matches this code (and was copy-pasted into the Vendor profile section incorrectly).

---------------------------------------------------------------------
## PART 3. State slices / types - declared data model (what the store expects)

### vendorSlice.ts (state fields)
profile (VendorProfile: id, businessName, ownerName, email, phone, address, logo?, documents[], status pending|approved|rejected|suspended, rating, totalReviews, createdAt), locations (ServiceLocation: id, vendorId, name, address, coordinates{lat,lng}, serviceRadius km, operatingHours[{day,open,close,isOpen}], isActive), services (Service: see 1.3), serviceBoys (VendorServiceBoy: id, vendorId, name, email, phone, avatar?, status active|inactive, isOnline, rating, completedJobs, assignedJobs, createdAt), bookings (Booking: see 1.2), categories (Category: id,name,icon?,description?), stats (VendorStats), selected*, `isStoreOpen` (default true), isLoading, error, serviceRequests, selectedServiceRequest, serviceableAreas, availableAreas. Reducers imply CRUD for locations/services/service boys, status updates for bookings, store open flag. **Locations/operating hours have NO screen** (only slice+api+docs); profile "Operating Hours" subtitle "Mon-Sun: 9AM - 10PM" is hardcoded.
**UI-vs-slice differences:** UI has no `Booking.userId/vendorId/serviceId/serviceBoyId/paymentStatus/notes/coordinates/createdAt`; ServiceBoy UI has `joinedAt` while slice has `createdAt`; `isStoreOpen` is not part of `VendorProfile` (stored separate) - backend must persist it (e.g. `Vendor.isOpen`).

### serviceBoySlice.ts: see 2.2 (Job), 2.1 (stats, earnings). `currentLocation {latitude, longitude}` in state; `isOnline` default false (vs vendor store default true). `completeJob` payload: `{ jobId, signature?: string }` (signature stored as string - base64/URL UNCLEAR). Photos stored as URL string arrays (`photoUrl`) -> upload API must return URL (api.ts passes `photoUrl` string, i.e. client expects to upload file elsewhere first - **no upload endpoint**).

### vendorRequest.ts (types): ServiceableArea, RequestedService, VendorContactInfo, VendorBusinessInfo (businessType individual|company|partnership, registrationNumber?, gstNumber?, address, city, state, pincode, logo?, documents?), VendorListingRequest (status pending|under_review|approved|rejected, reviewedAt/By, rejectionReason, notes, vendorId), AdditionalServiceRequest, ApprovedVendor, ApprovedService, LocationSearchParams, LocationBasedSearchResult, VendorRegistrationFormData (4-step: contact, business, areas, services), AdditionalServiceFormData. Registration is consumed by the auth/registration screens (outside this scope) - note `gstNumber` implies India while all currency in UI is `$` and mock areas are US.

---------------------------------------------------------------------
## PART 4. api.ts comparison

### vendorApi endpoints and UI usage
| Endpoint | Used by a screen? |
|---|---|
| GET /vendor/profile | No (UI reads `auth.user`) |
| PUT /vendor/profile | No (Edit Store Profile has no screen) |
| POST /vendor/submit-approval {documents} | No (registration outside scope) |
| GET/POST/PUT/DELETE /vendor/locations, PATCH /vendor/locations/:id/toggle | No screen exists (Store Location no-op, `locations` route missing) |
| GET /vendor/services | Needed by services.tsx (not yet wired) |
| POST /vendor/services | NOT used - UI uses request/approval flow instead |
| PUT /vendor/services/:id | needed by Edit (no handler yet) |
| DELETE /vendor/services/:id | needed by trash icon (no handler) |
| PATCH /vendor/services/:id/toggle | needed by Switch |
| GET /vendor/service-boys | needed (team + assign modal) |
| POST /vendor/service-boys | FAB (screen missing) |
| PUT /vendor/service-boys/:id | Edit button (missing) |
| DELETE /vendor/service-boys/:id | no UI |
| GET /vendor/bookings?status= | needed; UI filters client-side and needs counts for all statuses |
| GET /vendor/bookings/:id | no UI (no details screen) |
| PATCH /vendor/bookings/:id/accept | Accept button |
| PATCH /vendor/bookings/:id/reject {reason} | Reject button (UI has no reason input) |
| PATCH /vendor/bookings/:id/assign {serviceBoyId} | Assign modal |
| GET /vendor/dashboard, GET /vendor/stats | needed by home (response must match VendorStats + recent bookings + pending count) |

**Data/actions the screens need that vendorApi LACKS:**
- store open/close toggle (home) - no endpoint (`isStoreOpen`); auto-accept orders setting; push/email notification preferences; operating hours; commission display.
- change password (no `changePassword` anywhere in api.ts).
- service requests: list `my requests`, create request, resubmit (no endpoints in vendorApi; admin side has approve/reject for services only).
- categories list for vendors and vendor serviceable/available areas list (add-service-request).
- reviews list (Home "View Reviews" / "Reviews" pill) and reports (Reports pill, hidden `reports` route).
- booking `track` (service boy live location), reschedule/cancel booking (docs), service-boy availability for assign modal (`available|busy`), recent bookings feed + week variant of dashboard stats, revenue growth % for badge.
- message/call service boy (3rd party / chat).

### serviceBoyApi endpoints and UI usage
| Endpoint | Status |
|---|---|
| GET /service-boy/profile, PUT /service-boy/profile | not used (Edit Profile no-op) |
| PATCH /service-boy/status {isOnline} | needed by home toggle (currently Redux only) |
| POST /service-boy/location {latitude,longitude} | implied by distance badges/Track; no screen sends it |
| GET /service-boy/jobs/assigned, /jobs/completed | needed by jobs tabs Active/History (note UI Active = everything not completed) |
| GET /service-boy/jobs/:id | no details screen |
| PATCH .../accept; PATCH .../status {status}; PATCH .../start; PATCH .../complete {signature?, notes?} | accept needed; start/complete/status have no UI buttons |
| POST .../photos/before, /photos/after {photoUrl}; POST .../notes; POST .../issues {issue} | no UI; **no completion-photo endpoint** though slice has `addCompletionPhoto` / `completionPhotos` and docs 2.5 "completion proof photos" |
| GET /service-boy/earnings, /earnings/history?period= | needed by earnings screen (history shape unknown) |
| GET /service-boy/stats | needed by home |

**Missing from serviceBoyApi:** decline job (Decline button), on-way / arrived transitions (only generic `updateJobStatus` with status string), cancel job with reason (docs 2.4), upload file endpoint (photos take URL strings), payout/withdraw + bank details, notifications list/count (bell badge "2"), job details/instructions/notes, request additional support, request customer review (docs 2.6), documents upload, change password, vehicle info, service area / working hours settings, push-token registration, notification preference.

---------------------------------------------------------------------
## PART 5. Docs vs code disagreements (summary)
1. FEATURES.md "Vendor Portal > Profile Screen" describes service-boy profile (Deliveries, Vehicle Information, Bank Details...) - code vendor profile is store-oriented (Store Settings, Order Settings (auto-accept/prep time/delivery), Notifications, Support, Account & Security with Change Password). FEATURES.md says Terms "Terms & Privacy" in some portals - vendor/service-boy code says "Terms & Conditions".
2. FEATURES.md vendor "Services Management" says FAB adds new service; actual FAB opens request-for-approval flow (not documented in those sections). PLATFORM_FEATURES screen structure (`dashboard.tsx`, `services/add.tsx`, `locations/`, `bookings/[id].tsx`, `service-boys/add.tsx`, `reports.tsx`, `jobs/[id].tsx`, `jobs/history.tsx`) does not match actual files (`home.tsx`, `services.tsx` flat, etc.); none of the planned detail/add screens exist.
3. PLATFORM_FEATURES job states list `started`; jobs.tsx uses `in_progress`; booking state `in_progress` exists on vendor side (see Vocabulary).
4. FEATURES.md Jobs Screen lists action buttons only for Assigned/Accepted/Completed - consistent with code; docs requirement list (2.4-2.6: on the way, arrived, started, completed, cancel w/ reason, before/after/completion photos, notes, issues, support request, signature, close ticket, review request) is entirely unimplemented in UI.
5. Docs list vendor "Reports & Analytics" (booking stats, revenue, service/service-boy performance) - no screen; Reports pill no-op.
6. Docs list vendor operating hours/locations, business logo/images, documents upload/approval status - no UI.
7. Docs FEATURES Earnings screen uses "Deliveries"/"Delivery Fee"/"order number" (delivery-app) - kept consistent with code but conflicts with the service-job domain (jobs, booking).
8. Docs home says vendor "Today / Week" and service boy "Week / Month" tabs - exist visually but do nothing.
9. Home "Active Services"/"Team Members" label vs `totalServices`/`totalServiceBoys` field names.
10. Home mock earnings (185.50 today, 5 jobs) vs Earnings screen (125.50 today, 8 'deliveries') vs profile ("$3,240" earned, "234 deliveries"; totalJobs 234 on home vs completedJobs 220) - 234 shown as completed in profile but home stats say completedJobs 220 and `earnings.completedJobs.total` 234. Rating 4.8 consistent.
11. Vendor rating: home `averageRating` 4.6 vs profile hardcoded "4.6 (256 reviews)" vs vendor `totalBookings` 456.
12. Currency: all `$`; docs mention nothing; vendorRequest has GST (India).
13. Team screen "Online/Offline" filter is by `isOnline`, but Assign modal uses `available|busy`, and status `active|inactive` is separate - three different availability notions; mock "Sam Wilson" is inactive+offline in team yet "available" in the assign modal.
14. Alert message style differs: change-password errors have no trailing period; add-service-request errors have trailing periods.
15. Tab badges hardcoded (vendor 5, service boy 3) and home notification badge "2".

---------------------------------------------------------------------
## PART 6. Backend entities / operations required (distilled to match this UI)
Entities: Vendor (businessName, ownerName, email, phone, address, logo, documents, status, rating, totalReviews, isStoreOpen, autoAccept, notification prefs, operating hours, commission%), ServiceLocation, Category, Service (price, duration minutes, category, isActive, bookingsCount, rating, areas), ServiceRequest (pending/approved/rejected, rejectionReason, reviewedAt/By, notes, serviceId), ServiceableArea, ServiceBoy (vendorId, status active/inactive/suspended, isOnline, rating, completedJobs, assignedJobs, joinedAt, location), Booking (status 6 values, customer, service, scheduledDate/time, address, amount, serviceBoy, paymentStatus), Job/JobTicket (status chain, photos before/after/completion, jobNotes, issues[], startedAt/completedAt, signature, assignedAt, distance), Earnings (today/week/month/total/pendingPayout, tips, per-period job counts, entries), Payout/Withdrawal + bank details, Stats (vendor + service boy incl. onTimeRate), Notifications.
Key operations: login/logout; change password; vendor dashboard stats (+recent bookings, pending count, week variant, growth %); store open toggle; bookings list with status counts / accept / reject(reason) / assign(serviceBoy) / track; services list/toggle/edit/delete; service-request create/list/resubmit; team list/add/edit/deactivate/delete + availability for assignment; service boy: online toggle, location updates, jobs active/history, accept/decline, status transitions (on_way, arrived, in_progress/started, completed), photo upload (before/after/completion), notes, issue report, signature, cancel with reason; earnings summaries + history + withdraw; profile edit; push notifications.
Third-party/realtime implied: GPS/maps/navigation ("Start Navigation", distance km, Track), phone dialer (Call buttons), messaging (Message), camera + file upload storage (photos), signature capture, push notifications (new job, booking pending, request reviewed), payout/payment provider (Withdraw, pendingPayout), real-time job/booking status sync.
