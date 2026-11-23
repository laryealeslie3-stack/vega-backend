# Admin Portal Audit (D:\Workspace\vega)

Scope read completely: all 11 files in `src/app/(admin)/`, `src/store/slices/adminSlice.ts`, `src/types/vendorRequest.ts`, `src/services/api.ts` (adminApi), `src/styles/adminStyles.ts` (typography/colors only, no data), Admin sections of FEATURES.md and PLATFORM_FEATURES.md.

GLOBAL FACTS
- No screen calls any API. No screen dispatches any admin slice action. The only `state.admin` reads are `dashboardStats` (home.tsx), plus unused-destructured `vendors` (vendors.tsx) and `serviceBoys` (service-boys.tsx). Every list uses a local hardcoded mock array.
- Currency is hardcoded `$` (USD) everywhere. Dates in some screens are display strings ('Today', '2 min ago'), not timestamps.
- Auth: admin is logged in via local hardcoded creds in `src/app/(auth)/login.tsx` (`admin@gmail.com` / `admin`, role `admin`, name `Admin`); then `router.replace('/(admin)/home')`. `useAuth.ts` and `app/index.tsx` also route admin to `/(admin)/home`. `user` from `state.auth` supplies `name`, `email`.
- Routes that exist (11): home, bookings, notifications, settings, service-boys, vendors, vendor-requests, vendor-request-detail, service-requests, add-vendor, _layout.

---------------------------------------------------------------------
## 0. `(admin)/_layout.tsx` (Tabs navigator)
Purpose: bottom tab bar + hidden routes. No data.
- Visible tabs (4): `home` "Home" (home-outline), `vendors` "Vendors" (storefront-outline), `bookings` "Bookings" (calendar-outline), `settings` "Settings" (settings-outline). All `headerShown:false`.
- Hidden (href:null) EXISTING screens: `service-boys`, `notifications`, `vendor-requests`, `vendor-request-detail`, `service-requests`, `add-vendor` (all headerShown false).
- Hidden entries registered for screens that DO NOT EXIST (no file): `users`, `services`, `complaints`, `areas`, `reports` (href:null, header default). Expo Router will warn about missing routes. These correspond to unbuilt features: User Management, Service/Category management, Complaints, Service Areas, Reports.
- UNREACHABLE: `service-boys` has no inbound navigation anywhere in admin UI (grep: no `router.push('/(admin)/service-boys')`). Only reachable by deep link. (The `(vendor)/service-boys` links are a different portal.)

---------------------------------------------------------------------
## 1. `(admin)/home.tsx` - Dashboard
Data source: `useAppSelector(state.admin.dashboardStats)` falling back to hardcoded `stats` object (slice initial is `null`, so ALWAYS the mock today). `user?.name || 'Admin'` for greeting.

### Displayed data (exact field names, from `DashboardStats`)
Mock defaults: totalUsers 1250, totalVendors 45, totalServiceBoys 156, totalServices 320, totalBookings 3420, activeBookings 89, completedBookings 3200, cancelledBookings 131, totalRevenue 125000, todayRevenue 4580, weekRevenue 28500, pendingVendors 8, openComplaints 12, todayBookings 24, weekBookings 156, todayCompleted 18, weekCompleted 134.
USED on screen: todayRevenue, weekRevenue, todayBookings, weekBookings, todayCompleted, weekCompleted, totalVendors, totalServices, pendingVendors, openComplaints.
NOT displayed (in type/mock only): totalUsers, totalServiceBoys, totalBookings, activeBookings, completedBookings, cancelledBookings, totalRevenue.

Header: "Hi, {user.name || 'Admin'}" / "Welcome to Admin Panel". Notification bell with badge text HARDCODED `3` (not derived from notifications; happens to equal the 3 unread mock notifications). Search bar placeholder "Search vendors, bookings, services..." (uncontrolled TextInput, no state, no handler, no submit) + filter icon button (no handler).

Overview card (title "Overview"), Today/Week toggle state `activeTab: 'today'|'week'` (default 'today'; labels "Today", "Week"):
- Revenue card (wide): value `${revenue.toLocaleString()}`; label "Today's Revenue" / "This Week's Revenue". Growth badge HARDCODED strings `'+12%'` (today) / `'+8%'` (week), always green up-arrow; NOT computed, no period-over-period baseline defined (today vs yesterday? week vs last week? UNCLEAR - no code). Backend must supply growth % (or both baselines). Negative growth styling does not exist.
- "Bookings" card: today/week bookings count. Tappable -> `/(admin)/bookings`.
- "Completed" card: today/week completed count. Not tappable.
- "Vendors" card: `totalVendors` (all-time, not toggled). Tappable -> `/(admin)/vendors`.
- "Services" card: `totalServices` (all-time). Not tappable.
- "Today"/"Week" definition (calendar day / rolling 7 days / Mon-Sun) UNCLEAR; timezone UNCLEAR. "Revenue" definition UNCLEAR (gross booking amount? platform commission? only completed/paid?). Does `todayBookings` count created-today or scheduled-today? UNCLEAR.

"Needs Attention" section: rendered only if `pendingVendors > 0 || openComplaints > 0`:
- Vendor Requests alert (only if pendingVendors>0): title `{pendingVendors} Vendor Requests`, subtitle "Awaiting approval" -> `/(admin)/vendor-requests`. (Count source = vendor LISTING REQUESTS with status pending, but vendor-requests screen also has 'under_review'; whether pendingVendors includes under_review UNCLEAR.)
- Service Requests alert (ALWAYS shown): title HARDCODED "2 Service Requests", subtitle "New services pending" -> `/(admin)/service-requests`. No field in DashboardStats for it (needs e.g. `pendingServiceRequests`). Mock service-requests screen has 2 pending, matching.
- "Add Vendor Manually" alert (always): "Create with temp credentials" -> `/(admin)/add-vendor`.
- Open Complaints alert (if openComplaints>0): `{openComplaints} Open Complaints`, "Need resolution". onPress NOT defined (dead; target `complaints` screen does not exist).

"Recent Activity" (4 HARDCODED static rows; "See all" button has no handler/target):
1. dot success - "**New booking** - AC Repair by John Smith" - "2 min ago"
2. dot #F59E0B - "**Quick Fix Services** applied for approval" - "15 min ago"
3. dot primary - "**Booking completed** - Plumbing #00234" - "1 hour ago"
4. dot danger - "**New complaint** - Service delay reported" - "2 hours ago"
Slice type `RecentActivity {id, type:'booking'|'vendor_registration'|'complaint'|'service_added', title, description, timestamp}`; screen does NOT read `recentActivities`. Relative-time rendering must be client-side from `timestamp`, or backend supplies strings (UNCLEAR). Colour mapping implied by types: booking new=green, vendor application=amber, completed booking=blue, complaint=red; "booking completed" has no matching `type` in the slice enum.

Commented-out (dead) code: Quick Actions row (Approve Vendors, Categories, Service Areas, Reports, Promotions, Complaints), avatar, filter modal. `quickActions` array is still defined but not rendered. These hint at planned features: categories, service areas, reports, promotions (NOT in docs/api), complaints.

Backend ops: GET dashboard stats (with today/week splits + growth), GET recent activities, GET unread notification count, GET pending service-request count.

---------------------------------------------------------------------
## 2. `(admin)/bookings.tsx` - Bookings list (tab)
Purpose: read-only list of ALL bookings platform-wide. 100% local mock (does not read `state.admin.bookings`).

Local interface `Booking`: `id:string, serviceName, customerName, vendorName, serviceBoyName, status:'pending'|'confirmed'|'in_progress'|'completed'|'cancelled', scheduledDate:string, scheduledTime:string, amount:number, address:string`.
Mock: 5 rows (ids '1'-'5'); `scheduledDate` are relative words 'Today'|'Tomorrow'|'Yesterday' (NOT ISO dates), `scheduledTime` like '2:00 PM' (string). Backend should return ISO date+time; relative labels computed client-side (UNCLEAR which).
Displayed per card: icon derived from serviceName substring (ac->snow, plumb->water, clean->sparkles, electric->flash, pest->bug, else construct); `serviceName`; booking number `#{id.padStart(5,'0')}` (so display id = zero-padded to 5 chars; with real ids/UUIDs that would break - backend needs numeric booking number or a `bookingNumber` field); status badge; `customerName`; `vendorName`; `address` (1 line); calendar `scheduledDate`; clock `scheduledTime`; `${amount}` (green, no decimals formatting).
`serviceBoyName` is in the data but NOT displayed.
Header: "Bookings" / "Track and manage all bookings" (but no manage actions exist).
Search: placeholder "Search bookings..."; matches case-insensitive substring on `serviceName` OR `customerName` only (not vendor/id/address). Client-side.
Filter pills (id->label): `all`->"All", `pending`->"Pending", `in_progress`->"Active", `completed`->"Done". Filter = exact equality on status. CONSEQUENCES: `confirmed` and `cancelled` bookings appear only under "All"; "Active" means only `in_progress` (not confirmed). No `cancelled` or `confirmed` filter. Filter icon button next to search: no handler.
Status config (label/colour): pending "Pending" #F59E0B; confirmed "Confirmed" primary; in_progress "In Progress" #3B82F6; completed "Completed" success; cancelled "Cancelled" danger.
Card tap: `TouchableOpacity` with NO onPress -> no booking detail screen exists. No actions (assign, cancel, refund, status change) in UI.
Empty state: title "No bookings found", text "Try adjusting your search or filters".
No pagination/sort/date filter/pull-to-refresh.
Backend ops: GET list of all bookings (status filter, search, pagination).

---------------------------------------------------------------------
## 3. `(admin)/notifications.tsx` - Notifications (hidden route, from home bell)
Local interface `Notification { id:string; type:'booking'|'vendor'|'complaint'|'system'|'payment'; title:string; message:string; time:string; isRead:boolean; actionRoute?:string }`. 8 hardcoded mocks held in local `useState` (not persisted, not Redux).
Mock content (type | title | message | time | isRead | actionRoute):
1 booking | "New Booking" | "John Smith booked AC Repair service for tomorrow at 10:00 AM" | "2 min ago" | false | '/(admin)/bookings'
2 vendor | "Vendor Application" | "Quick Fix Services has applied for vendor registration" | "15 min ago" | false | '/(admin)/vendors' (note: would be more logically vendor-requests)
3 complaint | "New Complaint" | "Customer reported service delay for booking #00456" | "1 hour ago" | false | none
4 payment | "Payment Received" | "Payment of $125 received for booking #00432" | "2 hours ago" | true | none
5 booking | "Booking Completed" | "Plumbing service #00234 has been completed successfully" | "3 hours ago" | true | none
6 vendor | "Vendor Approved" | "Home Solutions vendor account has been activated" | "5 hours ago" | true | none
7 system | "System Update" | "New features have been added to the admin dashboard" | "Yesterday" | true | none
8 complaint | "Complaint Resolved" | "Complaint #00123 has been marked as resolved" | "Yesterday" | true | none
Types and icon/bg/colour: booking calendar/#EEF4FF/primary; vendor storefront/#E8F5E9/success; complaint alert-circle/#FEE2E2/error; payment card/#FEF3E7/#F59E0B; system settings/#F3E8FF/#8B5CF6.
Behaviour:
- Filter tabs: `all` "All" and `unread` "Unread ({unreadCount})" (default all).
- `unreadCount` computed client-side = count !isRead. Header mark-all button (checkmark-done icon) shown only when unreadCount>0 -> sets all isRead=true (local; needs backend "mark all read").
- Tap a card: mark that id read (needs backend "mark read"), then if `actionRoute` present `router.push(actionRoute)`. `actionRoute` is a client route string; backend would need to send a type/entity id and let the client map route (UNCLEAR how). Only 2 of 8 have routes.
- Grouping into sections "Today" / "Yesterday" / "Older" by parsing the `time` STRING: contains 'min' or 'hour' -> Today; exactly 'Yesterday' -> Yesterday; else Older. Backend must give timestamp; grouping/relative text must be client-computed (UNCLEAR - code currently depends on server-style strings; any "3 days ago" string would go to Older, "1 hour ago" to Today, but "1 day ago" would go to Older not Yesterday).
- Empty state: title "No notifications"; subtitle "You're all caught up!" (unread filter) / "You don't have any notifications yet" (all).
- No delete, no pagination, no pull-to-refresh, no per-type filter, no notification preferences.
- Home bell badge "3" is hardcoded and independent.
Third-party/realtime: implies push notifications and live feed; Settings has "Push notifications enabled" subtitle (see Settings). Notification types needed server-side: booking created/completed, vendor application, vendor approved, complaint created/resolved, payment received, system announcements. Note NO notification for service-request submitted though it exists as a feature.
Unused by api.ts: no `adminApi` notification endpoints exist at all.

---------------------------------------------------------------------
## 4. `(admin)/settings.tsx` - Settings (tab)
Data: `user.name` (fallback 'Admin User'), `user.email` (fallback 'admin@vegaoperation.com'), initials `getInitials(name)` (first letter of up to 2 words, uppercase; fallback 'A').
EVERY item (label | subtitle | control | behaviour):
Profile card (tap, no handler): avatar initials, name, email, badge "Administrator", edit pencil icon (no handler; no edit-profile screen exists). Fields implied: name, email (no phone/avatar shown).
Section "Preferences":
1. "Notifications" | "Push notifications enabled" | Switch, local state `notificationsEnabled` default `true` (subtitle is STATIC - does not change when toggled). Not persisted.
2. "Dark Mode" | "Use dark theme" | Switch, local `darkMode` default `false`. Does nothing (no theme wiring). Not persisted.
3. "Language" | "English (US)" | chevron, onPress `() => {}` no-op.
Section "Admin Tools" (all chevron, all `onPress={() => {}}` no-op, NO screens):
4. "User Management" | "Manage all users"
5. "Commission Settings" | "Configure platform fees"
6. "Analytics" | "View detailed reports"
7. "Platform Settings" | "App configuration"
Section "Support" (all no-op):
8. "Help Center" | "FAQs and guides"
9. "Contact Support" | "Get help from our team"
10. "Terms & Privacy" | "Legal information"
"Log Out": `dispatch(logout()); router.replace('/(auth)/login')` (local only; no `authApi.logout` call).
Footer: "VegaOperation Admin", "Version 1.0.0" (hardcoded).
IMPORTANT: There are NO settings fields for platform fee, tax, commission rate, cancellation window, booking rules, payment settings etc. - only menu rows that link nowhere. Commission/platform fee values, defaults and structure are NOT defined anywhere in code (UNCLEAR: percentage vs flat; per-vendor vs global; per-category). The only backend hooks: `adminApi.getSettings()` GET /admin/settings and `updateSettings(data)` PUT /admin/settings with `unknown` payload (shape undefined). Backend must design these; the UI gives only: pushNotificationsEnabled(bool), darkMode(bool), language("English (US)").

---------------------------------------------------------------------
## 5. `(admin)/service-boys.tsx` - Service Boys (hidden, UNREACHABLE)
Local interface `ServiceBoy { id; name; email; phone; vendorName; status:'active'|'inactive'|'suspended'; assignedOrders:number; completedOrders:number; rating:number; isOnline:boolean }`. 5 mocks (Mike Johnson/Quick Fix, David Lee/CleanPro, Chris Martin/Pro Plumbers inactive, Sam Wilson/Ace Electric suspended rating 3.9, Tom Brown/Home Helpers). Reads `state.admin.serviceBoys` but ignores it.
Header "Service Boys", subtitle `{onlineCount} online now` (onlineCount = count isOnline, computed over ALL mocks, not filtered). Back button -> router.back().
Card: avatar initials (all words' first letters, not sliced), green online dot if isOnline, `name`, `vendorName`, status badge (capitalised status string), 3 stats: `assignedOrders` labelled "Active", `completedOrders` "Completed", `rating` "Rating" (shown raw number; rating 0 displays 0 - vendors screen shows '-', inconsistent). `email` and `phone` are in data but not displayed. Card tap: no handler (no detail screen).
Per-card buttons "Call", "Message", "Track": NO handlers. Implies: tel: dialer using phone, in-app/SMS messaging, and LIVE LOCATION TRACKING on a map (serviceBoyApi.updateLocation sends lat/long from the service boy app; no admin endpoint to read it).
Search: placeholder "Search service boys..."; matches `name` only. Filter pills: `all` "All", `active` "Active", `inactive` "Inactive" (exact status equality). `suspended` rows appear only under "All" - no Suspended filter. Filter icon button no-op.
FAB "+" (bottom-right): no handler; implies create service boy from admin (no form, no api; adminApi has no createServiceBoy). Docs say "FAB to add new service boy".
Empty: "No service boys found" / "Try adjusting your search or filters".
Admin actions to suspend/activate (docs 3.4) are NOT in UI; slice has `updateServiceBoyStatus` and adminApi has `updateServiceBoyStatus`, unused.
Mismatch: screen uses `assignedOrders`, `completedOrders`; slice `ServiceBoyData` uses `completedJobs`, `totalReviews`, `vendorId`, `avatar`, `joinedAt` and has no `assignedOrders`. Field names differ.

---------------------------------------------------------------------
## 6. `(admin)/vendors.tsx` - Vendors (tab) [compact]
Local `Vendor { id; name (owner); businessName; email; status:'active'|'inactive'|'pending'|'suspended'; totalBookings; rating; services }` 5 mocks. Slice `Vendor` differs (ownerName, status 'pending|approved|rejected|suspended', totalServices, totalServiceBoys, totalRevenue...).
Search placeholder "Search vendors..." (name OR businessName). Filters: all/active/pending/inactive (labels "All","Active","Pending","Inactive"); pending pill shows count badge. `suspended` has colour but no filter. Card: avatar first letter of businessName coloured by status, businessName, name, status badge, stats Services/Bookings/Rating (rating>0 else '-'). Pending cards show "Reject" and "Approve" buttons: NO handlers (no reason prompt here). Card tap no handler. FAB "+" no handler (add-vendor exists but not linked from here; only from home). Empty "No vendors found".
Status-vocabulary conflict: vendors.tsx pending/active/inactive/suspended vs slice pending/approved/rejected/suspended vs vendor-requests pending/under_review/approved/rejected.

## 7. `(admin)/vendor-requests.tsx` [compact]
List of `VendorListingRequest` (type file below), 4 mocks (statuses pending, under_review, approved, rejected). Header "Vendor Requests", subtitle `{pendingCount} pending, {inReviewCount} in review`. Search "Search by business, owner, or city..." (businessName, ownerName, city) with clear (x). Filters `all|pending|under_review|approved|rejected` labels "All","Pending","In Review","Approved","Rejected". Card: business initial, businessName, ownerName, status badge, "{city}, {state}", "{n} service area(s)", "{n} service(s) requested", "Submitted {Mon D, YYYY}" (en-US), "Review >". Tap -> `router.push({pathname:'/(admin)/vendor-request-detail', params:{ requestId }})`. Empty "No requests found". Back button.

## 8. `(admin)/vendor-request-detail.tsx` [compact]
Param `requestId` read but IGNORED (always shows mockRequest id '1'). Shows: status card (labels 'Pending Review','Under Review','Approved','Rejected'; "Submitted {long date + time}"), Business Information (businessName, businessType capitalised, address, "City" = "{city}, {state} {pincode}", Registration No., GST Number if present), Contact (ownerName, email, phone, alternatePhone), Serviceable Areas (chips of area.name, count), Requested Services (categoryName badge, serviceName, `${price}`, description, duration formatted "{m} min"/"{h}h {m}m"), Documents (file NAMES list e.g. 'business_license.pdf', 'insurance.pdf'; tap on a doc = no handler, eye icon implies view/download -> file storage needed). Note: rejectionReason, reviewedBy, reviewedAt, notes are NOT shown for already-reviewed requests here.
Actions (only if status pending or under_review): "Reject" -> modal "Reject Request" with text "Please provide a reason for rejecting this vendor request. This will be shared with the vendor." placeholder "Enter rejection reason...", buttons "Cancel"/"Confirm Rejection"; validation `!rejectionReason.trim()` -> Alert('Error','Please provide a reason for rejection.'); success after 1s fake -> Alert('Rejected','Vendor request has been rejected.') [OK -> router.back()]. "Approve Vendor" -> Alert('Approve Vendor', `Are you sure you want to approve "${businessName}"? This will create a vendor account and make their services available on the platform.`) [Cancel/Approve] -> Alert('Success','Vendor has been approved successfully!') [OK -> back]. Loading label 'Processing...'. Backend: approve = create vendor account + publish services + (implied) notify; reject with reason shared with vendor (email/notification implied). No UI to move pending -> under_review; who sets `under_review` is UNCLEAR.

## 9. `(admin)/service-requests.tsx` [compact]
List of `AdditionalServiceRequest`, 4 mocks (ids 'sr1'..'sr4'; pending x2, approved, rejected). Header "Service Requests", subtitle `{pendingCount} pending approval`. Search "Search services or vendors..." (serviceName, vendorName, categoryName), clear x. Filters all/pending/approved/rejected. Card: category icon (by name substring), serviceName, vendorName, status badge (Pending/Approved/Rejected), categoryName, `${price}`, duration, areas joined by ', ', submitted date. Tap -> "Service Details" modal (category, price, duration, description, areas chips; rejected shows "Rejection Reason" box; pending shows Reject / "Approve Service"). Pending cards also have quick Reject/Approve buttons. Approve: Alert('Approve Service', `Are you sure you want to approve "${serviceName}" from ${vendorName}?`) -> Alert('Success','Service has been approved and is now visible on the platform.'). Reject modal "Reject Service": "Please provide a reason for rejecting this service request." validation Alert('Error','Please provide a reason for rejection.'); success Alert('Rejected','Service request has been rejected.'). Mock timeouts only; list not updated after action. Images field (`images?`) never displayed. Approved/rejected reviewedBy/reviewedAt not shown. Empty "No requests found".

## 10. `(admin)/add-vendor.tsx` [compact]
Manual vendor creation with temp credentials (from home "Add Vendor Manually").
Fields: Full Name * (ownerName), Email Address * (email; hint "This will be used as the login username"), Phone Number * (phone), Business Name * (businessName), Business Description (optional, multiline), Service Categories * (multi-select chips), Serviceable Areas * (multi-select list).
Validation (in order; each `Alert.alert('Error', msg)`):
1. `!ownerName.trim()` -> 'Please enter the vendor owner name'
2. `!email.trim() || !email.includes('@')` -> 'Please enter a valid email address'
3. `!phone.trim() || phone.length < 10` -> 'Please enter a valid phone number'
4. `!businessName.trim()` -> 'Please enter the business name'
5. no category -> 'Please select at least one service category'
6. no area -> 'Please select at least one serviceable area'
Hardcoded option lists (must come from backend): categories `{id:'1',name:'Home Cleaning',icon:'home-outline'}, {id:'2','Office Cleaning','business-outline'}, {id:'3','Car Cleaning','car-outline'}`; areas `{id:'1' Manhattan, '2' Brooklyn, '3' Queens, '4' Bronx, '5' Staten Island; city 'New York', state 'NY'}`. (Note vendor-request mock uses category names 'AC Services','Plumbing','Electrical' - category set mismatch.)
Submit "Create Vendor Account": client generates 10-char temp password from `ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789` (Math.random, client-side - insecure; should be server-generated), fake 1.5s delay, success modal "Vendor Created!" / "The vendor account has been created successfully." showing Email and Temporary Password, "Copy Credentials" (clipboard text `Email: {email}\nTemporary Password: {pwd}`; Alert('Copied!','Credentials copied to clipboard')), warning "Please share these credentials with the vendor securely. They should change the password on first login.", "Done" -> back. Info note: "A temporary password will be generated automatically. The vendor should change it upon first login." Implies: server creates user (role vendor) + vendor profile with mustChangePassword flag; return temp password once; NO email/SMS sending shown (admin shares manually). No service/price entry, no business address, no documents, no logo, no registration/GST here (vs VendorRegistrationFormData). Initial vendor status after creation UNCLEAR (presumably approved).

---------------------------------------------------------------------
## 11. `src/store/slices/adminSlice.ts` (shapes the backend likely mirrors)
Entities + enums: `User{id,name,email,phone,avatar?,status:'active'|'inactive'|'suspended',totalBookings,joinedAt}`; `Vendor{id,businessName,ownerName,email,phone,address,logo?,documents:string[],status:'pending'|'approved'|'rejected'|'suspended',totalServices,totalServiceBoys,totalBookings,totalRevenue,rating,totalReviews,createdAt}`; `ServiceBoyData{id,vendorId,vendorName,name,email,phone,avatar?,status:'active'|'inactive'|'suspended',isOnline,completedJobs,rating,totalReviews,joinedAt}`; `ServiceCategory{id,name,description?,icon?,servicesCount,isActive}`; `ServiceData{id,vendorId,vendorName,categoryId,categoryName,name,description,price,duration,images[],status:'pending'|'approved'|'rejected',isActive,totalBookings,rating,createdAt}`; `AdminBooking{id,userId,customerName,customerPhone,vendorId,vendorName,serviceId,serviceName,serviceBoyId?,serviceBoyName?,status:'pending'|'confirmed'|'assigned'|'in_progress'|'completed'|'cancelled',scheduledDate,scheduledTime,address,totalAmount,paymentStatus:'pending'|'paid'|'refunded',createdAt}`; `Complaint{id,bookingId,userId,userName,vendorId,vendorName,serviceBoyId?,serviceBoyName?,type:'service_quality'|'delay'|'behavior'|'damage'|'other',description,status:'open'|'investigating'|'resolved'|'closed',priority:'low'|'medium'|'high',resolution?,createdAt,resolvedAt?}`; `ServiceArea{id,name,city,state,coordinates?{lat,lng},radius?,isActive,vendorsCount}`; `DashboardStats` and `RecentActivity` as above; plus vendorListingRequests, additionalServiceRequests, serviceableAreas (master list).
Reducers all unused by screens except nothing dispatched. Reducers imply flows: approve/suspend/reactivate vendor, approve/reject service, CRUD categories, update booking status, complaint status+resolution (note: `resolvedAt` set for 'resolved'/'closed'), CRUD/toggle service areas, approve/reject vendor listing request (requestId, vendorId, reviewedBy, rejectionReason), approve/reject additional service request (serviceId).
Inconsistencies: `AdminBooking.status` includes `'assigned'`, screen bookings.tsx does not. `AdminBooking.totalAmount` vs screen `amount`; `paymentStatus` has no UI. Vendor listing `status` has `under_review`; slice `Vendor.status` has no it. `approveVendor`/`rejectVendor` (pendingVendors list) duplicates the vendorListingRequest workflow - two parallel vendor-approval models. `updateVendorRequestStatus.status` could set 'under_review'.

## 12. `src/types/vendorRequest.ts`
- `ServiceableArea{id,name,city,state,pincode?,coordinates?{lat,lng},radius? (km)}`
- `RequestedService{id,categoryId,categoryName,serviceName,description,price,duration(minutes),images?[]}`
- `VendorContactInfo{ownerName,email,phone,alternatePhone?}`
- `VendorBusinessInfo{businessName,businessType:'individual'|'company'|'partnership',registrationNumber?,gstNumber?,address,city,state,pincode,logo?,documents?:string[]}`
- `VendorListingRequest{id,contactInfo,businessInfo,serviceableAreas[],requestedServices[],status:'pending'|'under_review'|'approved'|'rejected',submittedAt,reviewedAt?,reviewedBy?,rejectionReason?,notes?,vendorId?}`
- `AdditionalServiceRequest{id,vendorId,vendorName,categoryId,categoryName,serviceName,description,price,duration,images?,serviceableAreaIds[],serviceableAreas[],status:'pending'|'approved'|'rejected',submittedAt,reviewedAt?,reviewedBy?,rejectionReason?,notes?,serviceId?}`
- `ApprovedVendor`, `ApprovedService`, `LocationSearchParams`, `LocationBasedSearchResult`, `VendorRegistrationFormData` (4-step: contact, business, areas, services), `AdditionalServiceFormData` (user/vendor side).
- GST number field + 'pincode' + 'state' imply India-style data, while all money is `$` and sample data is US (currency/locale UNCLEAR).

## 13. `src/styles/adminStyles.ts`
No data. Constants only: PRIMARY_PURPLE '#4d43fe', gradient header ['#E8F4FD','#D6EBFA','#F5F9FC'], fonts (Manrope via FONTS_USER). Not backend relevant.

---------------------------------------------------------------------
## 14. adminApi vs screens

### adminApi endpoints NO screen uses (all of them - nothing calls the API)
Dashboard: GET /admin/dashboard, GET /admin/activities. Users: GET /admin/users(page,limit,search), GET /admin/users/:id, PATCH /admin/users/:id/status. Vendors: GET /admin/vendors(status,page,limit), GET /admin/vendors/pending, GET /admin/vendors/:id, PATCH approve/reject(reason)/suspend(reason)/reactivate. Service boys: GET /admin/service-boys(vendorId,page,limit), GET /:id, PATCH /:id/status. Services: GET /admin/services, PATCH approve/reject. Categories CRUD. Bookings: GET /admin/bookings(status,vendorId,page,limit), GET /:id, PATCH /:id/status. Complaints: GET list/:id, PATCH status(resolution). Service areas: GET/POST/PUT/PATCH toggle. Reports: GET /admin/reports/bookings|revenue|vendors (startDate,endDate). Settings: GET/PUT /admin/settings.
Of these, ones whose SCREEN does not exist at all: users, categories, services (admin catalog), complaints, service areas, reports, platform settings/commission.

### Data/actions screens need that adminApi LACKS
- Vendor listing requests (vendor-requests list, detail by id, approve -> creates vendor, reject w/ reason, under_review set) - adminApi only has `/admin/vendors/pending` (generic Vendor), no `/admin/vendor-requests*`.
- Additional service requests (list, approve -> returns serviceId, reject w/ reason) - adminApi `approveService/rejectService` cover `/admin/services/:id` only; no separate request resource.
- Create vendor manually (add-vendor) with temp password - missing (`POST /admin/vendors`).
- Create service boy (FAB) - missing.
- Notifications: list, unread count, mark read, mark all read, (push registration/token) - missing entirely.
- Dashboard growth % and pending service request count - not in DashboardStats nor endpoint.
- Master lists for add-vendor: categories (exists `getCategories`) and serviceable areas master list (exists `getServiceAreas` /admin/areas, but slice also has separate `serviceableAreas` master list vs `serviceAreas` - two overlapping models).
- Global search (home search bar) - missing.
- Service boy live location / track, call, message - missing.
- Admin profile edit / change password / logout API usage (authApi.logout exists, not called).
- Document viewing (vendor docs) - no file URL/download endpoint.
- Order/Booking assign, cancel, refund from admin - docs list them; `updateBookingStatus` only.
- Promotions (appears only in commented quick actions) - nothing.
- adminApi.getBookings has no `search`/date params; getUsers has search; getServiceBoys no search/status; getVendors has no search.
- Response wrapper: `api` returns `{data, success, message}` where `data` is the whole parsed JSON body (so server response is nested as data.data if server also wraps). UNCLEAR contract for the server envelope.

---------------------------------------------------------------------
## 15. Docs vs code

FEATURES.md "Admin Portal" describes: home dashboard (greeting, bell with badge count, search + filter, Today/Week, stat cards Revenue(growth %), Bookings, Completed, Vendors, Services; Needs Attention: pending vendor approvals + open complaints; Recent Activity: bookings, vendor applications, completed, complaints) - matches code, but docs omit Service Requests alert, Add Vendor Manually alert, vendor-requests / service-requests / add-vendor / vendor-request-detail screens entirely. Bookings (filters All/Pending/Active/Done, 5 statuses) matches. Vendors (filters All/Active/Pending/Inactive, Reject/Approve, FAB) matches UI but FAB/buttons do nothing. Service Boys matches UI (Call/Message/Track are placeholders). Notifications section matches. Settings matches (Admin tools: User Management, Commission Settings, Analytics, Platform Settings).
FEATURES.md project structure lists only 6 admin screens; actual has 11 + 5 phantom registered routes (users, services, complaints, areas, reports).
PLATFORM_FEATURES.md 3.x requires (all unchecked, not in UI): User management (list/search/details/activate-deactivate/booking history); vendor suspend/reactivate, details, performance metrics; service-boy details/assignments/suspend-activate; categories CRUD; service review + "Feature/highlight services"; booking filters by status/DATE/vendor/service, details, escalations, cancellation reports, refund requests; complaints (assign, track, communicate, close); service areas CRUD/enable; platform settings (commission rates, booking rules, notifications, payment settings); analytics/platform health indicators; revenue metrics.
PLATFORM_FEATURES.md planned admin screen tree (dashboard.tsx, users/, vendors/pending.tsx, [id].tsx, services/categories, bookings/[id], complaints, areas, settings, reports) differs from real file layout (home.tsx, flat files, no details, no complaints/areas/reports/users).
PLATFORM_FEATURES.md Phase 6 lists push notifications, real-time updates, payment integration (third-party).
FEATURES.md adminSlice lists only dashboard stats, vendors, service boys, bookings; code slice has far more (users, services, categories, complaints, areas, requests).
Docs state "Settings > Notifications toggle: Push", no SMS/email toggles for admin (user portal has those).

## 16. Third-party / realtime implied
- Push notifications (settings toggle + notification feed + bell badge). Possibly realtime (live feed, online status `isOnline`, "online now" counter).
- Live GPS tracking/maps for service boys ("Track" button; serviceBoyApi.updateLocation). Map-based service areas (coordinates/radius, 'map-outline' icons).
- Phone call (Call button) and messaging (Message button).
- File storage/viewing for vendor documents, logos, service images.
- Email/SMS for vendor credentials and rejection reasons ("shared with the vendor") - not explicitly implemented; temp credentials shared manually.
- Payments: payment-received notification, `paymentStatus`/refund, revenue figures; commission/platform fee. No gateway named.
- Reports/export: `getBookingReport/getRevenueReport/getVendorReport`, "Analytics - View detailed reports"; no export UI.
- Clipboard (expo-clipboard) used locally only.

## 17. Status vocabularies (conflicts)
- Booking (screen): pending, confirmed, in_progress, completed, cancelled. Booking (slice): + assigned; paymentStatus pending/paid/refunded. Filter "Active" = in_progress only.
- Vendor (screen vendors.tsx): active, inactive, pending, suspended. Vendor (slice): pending, approved, rejected, suspended. Vendor request: pending, under_review, approved, rejected. Three different models; need one canonical state machine (suggest: request pending->under_review->approved/rejected; vendor active/inactive/suspended).
- Service boy: active/inactive/suspended (both screen and slice); plus separate `isOnline` boolean.
- Service request: pending/approved/rejected (type, screen). Slice ServiceData: pending/approved/rejected (+isActive).
- Complaint: open/investigating/resolved/closed; priority low/medium/high; type service_quality/delay/behavior/damage/other (no UI).
- User: active/inactive/suspended (no UI).
- Notification types: booking, vendor, complaint, system, payment. RecentActivity types: booking, vendor_registration, complaint, service_added (different vocabulary, "completed booking" and "service request" not representable).
- Transitions defined by UI: vendor request pending|under_review -> approved (creates vendor) or rejected (reason required, non-empty after trim; no min length); service request pending -> approved (serviceId assigned) or rejected (reason required). No UI for any other transition (booking, vendor suspend, service-boy status, complaint).

## 18. Other inconsistencies / UNCLEAR list
1. Home "2 Service Requests" hardcoded and pendingVendors source ambiguous (includes under_review?).
2. Growth '+12%'/'+8%' hardcoded; baseline undefined.
3. Notification bell badge hardcoded '3'.
4. Notification grouping relies on time-string text; backend must send timestamp.
5. Booking id display `#{id.padStart(5,'0')}` assumes short numeric ids.
6. `scheduledDate`/`scheduledTime` are display strings; date format UNCLEAR (timezone).
7. Bookings has no detail screen; vendors/service-boys/bookings card taps do nothing.
8. Vendors tab Approve/Reject do not collect a reason; vendor-requests flow requires reason - two approval paths.
9. `rating` display: vendors shows '-' when 0; service-boys shows 0.
10. Service-boys reachable by no link; vendor FAB and service-boy FAB have no screens.
11. Home complaints alert has no onPress; `complaints` route not built.
12. Category lists differ: add-vendor (Home/Office/Car Cleaning) vs vendor request mocks (Home Cleaning, AC Services, Plumbing, Electrical, Car Cleaning).
13. Currency symbol `$` hardcoded; GST/pincode suggests other locale - UNCLEAR.
14. Language "English (US)"; dark mode, notification toggle not persisted/wired - backend persistence of admin preferences UNCLEAR (could remain client-only).
15. Temp password generated client-side; should be server-side.
16. Settings has no actual commission/fee/tax/cancellation-window fields; these only exist as doc requirements ("Manage commission rates", "Set booking rules", "Manage payment settings").
17. `adminApi` contract: response envelope, pagination shape (`page`,`limit`), and filter params are not defined by UI (all filtering is client-side now). Backend can support server-side search/status filtering using ids: bookings status `all|pending|in_progress|completed`; service boys `all|active|inactive`; vendors `all|active|pending|inactive`; vendor requests `all|pending|under_review|approved|rejected`; service requests `all|pending|approved|rejected`; notifications `all|unread`.
