# Vega CUSTOMER ("user") portal - UI audit for backend build

Scope read completely: every file under `src/app/(user)/` (25 files: 19 screens + 6 layouts), `src/config/bookingFlows.ts`, `src/config/pricing.ts`, `src/store/slices/userSlice.ts`, `src/services/api.ts`, `docs/USER_PORTAL_FEATURES.md`, `FEATURES.md` (User Portal + state sections), UI components `ServiceCard`, `BannerCarousel`, `SelectableCard`, `SwipeableTabs` (headers only, props).
Method: the app uses ONLY hardcoded mock data. No screen calls an API. No screen reads `userSlice` (only `profile.tsx` reads `authSlice`).

## 0. Executive findings (read this first)

### 0.1 Screen inventory (user portal)
Real screens (19): `home`, `location`, `services`, `vendors`, `bookings`, `profile`, `chat/[cleanerId]`, `booking/home/cleaning-type`, `booking/home/home-size`, `booking/home/home-extras`, `booking/car/car-type`, `booking/car/car-service`, `booking/car/car-extras`, `booking/office/office-size`, `booking/office/office-service`, `booking/office/office-extras`, `booking/choose-cleaner`, `booking/schedule`, `booking/confirmation` (that is 19 screens; the first 7 are top-level + 12 in booking flow). Layouts (6): `(user)/_layout`, `booking/_layout`, `booking/home/_layout`, `booking/car/_layout`, `booking/office/_layout`, `chat/_layout`. Total files = 25.

### 0.2 Reachability (what a user can actually navigate to)
- Entry: `src/app/(auth)/login.tsx` lines 81 and 109 do `router.replace('/(user)/location')`.
- `location` -> `home` (replace). Bottom tab bar shows ONLY `home` ("Home") and `bookings` ("Booking"). `location, services, vendors, profile, booking` are `href: null` (hidden).
- `profile` is UNREACHABLE: the profile icon button on `home.tsx` (`styles.profileButton`) has NO onPress. No other file links to `/(user)/profile`.
- `services` is UNREACHABLE: no file links to `/(user)/services`.
- `vendors` is reachable from home (location row, and "Find Vendors Near You" card) but vendor tap/"View Services" do nothing (console.log only).
- `home` service cards -> booking flows (3 flows).

### 0.3 Biggest inconsistencies / bugs that change backend contract
1. **Pricing logic is NOT centralized.** `pricing.ts` constants are only partly used. Each flow computes its own numbers inline (see section 3). The three flows disagree with `pricing.ts` on every number except extras partly.
2. **Home flow price ignores cleaning type, bedrooms, bathrooms.** `home-extras.calculateTotal = HOME_CLEANING_PRICING.serviceBase (190) + extras + footageSurcharge`. The `calculateHomeCleaningPrice()` function in pricing.ts (multiplier x, bedroom/bathroom surcharges) is NEVER called. UI shows "+$20" etc. for bedrooms/bathrooms and "+75%"/"+100%" for cleaning types, but they do not enter the total.
3. **Office flow price is lost at choose-cleaner.** `office-extras` does NOT forward `basePrice`; `choose-cleaner` reads `params.basePrice` for office and falls back to `OFFICE_CLEANING_PRICING.serviceBase` (170). The `servicePrice` the user saw is ignored; baseEstimate = 170 + footageSurcharge(0) + extrasTotal.
4. **Schedule -> Confirmation param names do not match.** schedule sends `selectedDate` (id like `thu`), `dateLabel`, `selectedTime` (id like `2pm`), `timeLabel`; confirmation reads `scheduledDate`, `scheduledTime` (never sent -> renders " at "), and `cleanerRating` (never sent -> renders " rating").
5. **Confirmation recomputes total** = `parseInt(cleanerPrice) + 50` (platformFee hardcoded 50, no tax), ignoring `totalAmount`/`platformFee`/`tax` params sent from choose-cleaner (PLATFORM_FEE=5, tax 8%). Currency symbol switches from `$` (flow) to `₹` (confirmation).
6. **No create-booking step exists.** There is no payment/checkout/review-order screen. `confirmation.tsx` is a static success screen; booking ID is generated client-side (`VOP` + last 8 digits of `Date.now()`). Docs themselves list "Create Booking API" as TODO.
7. **Mixed currency**: `$` in home, booking flows, vendors; `₹` in services, bookings, profile, confirmation. Addresses mix India (schedule default "Mumbai, 400001"; phones `+91`) and New York (home "Manhattan, New York"; vendors NY boroughs). UNCLEAR which is the target market/currency.
8. **Hardcoded values in screens that should be dynamic**: schedule summary card ("Standard Cleaning", "2 Bedrooms • 7 Bathrooms"), chat header initials "MB", chat booking banner, confirmation subtitle "Your home cleaning has been scheduled successfully" (for all 3 categories), chat id from confirmation is hardcoded `'michael'`.
9. `booking/_layout.tsx` declares `Stack.Screen` names `cleaning-type`, `home-size`, `extra-services` which do not exist at that level (real files are under `home/`, and `home-extras` not `extra-services`); `home` nested stack is not declared. Harmless at runtime but wrong.
10. Docs vs code disagree widely (section 9).

### 0.4 Backend entities / operations required (summary)
Entities: User/Profile, Auth, ServiceCategory(home/car/office), Service/Pricing config (base price, multipliers, surcharges, extras, per category), Vendor (+ServiceableArea, VendorService), Cleaner/ServiceBoy (public profile, rating, reviews, availability, arrival ETA), Review, Booking (+selected options, extras, status history), Schedule/Availability (dates, time slots), Address, Payment/Wallet, ChatThread/Message, QuoteRequest (enterprise office), Notification, Promotion.
Operations: list/get services+pricing, list vendors (by city, category, search, sort), list cleaners for a quote (with price calc), cleaner availability (dates+slots), create booking, list my bookings (upcoming/previous), get booking, cancel booking, rate booking, chat list/messages/send (+realtime), create quote request, profile get/update, wallet balance/add money, addresses CRUD, notifications, offers, location persistence.

### 0.5 api.ts gap (see section 11)
`api.ts` defines ONLY: `authApi` (login/register/logout/refresh/forgot/reset), `vendorApi`, `serviceBoyApi`, `adminApi`. There is NOTHING for the customer portal (no `userApi`, `bookingApi`, `servicesApi`, `chatApi`, ...). `API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'https://api.vegaoperation.com'` (`src/utils/constants.ts`). Responses wrapped as `{data, success, message?}`; auth is `Authorization: Bearer <token>`.

---

## 1. Layouts and navigation

### 1.1 `(user)/_layout.tsx`
- Expo Router `Tabs` with custom tab bar. Visible tabs: `home` (label "Home", icons `home`/`home-outline`) and `bookings` (label "Booking", icons `receipt`/`receipt-outline`). Accent `#022096`, active bg `#E9EEFD`.
- Hidden (`href: null`): `location`, `services`, `vendors`, `profile`, `booking`.
- `chat` directory is not declared as a Tabs.Screen (auto-registered, hidden by the custom bar filter which only shows home/bookings).

### 1.2 `booking/_layout.tsx`, `booking/home|car|office/_layout.tsx`, `chat/_layout.tsx`
Stack, `headerShown:false`, `animation:'slide_from_right'`, gestures on. `confirmation` has `gestureEnabled:false` (cannot swipe back). Chat stack animation slide_from_right. (See bug 0.3-9 for booking/_layout.)

### 1.3 `config/bookingFlows.ts`
Type `ServiceCategory = 'home' | 'car' | 'office'`. Each flow `totalSteps: 6`, `steps: {route,title,step}`:
- HOME: 1 `/(user)/booking/home/cleaning-type` "Cleaning Type"; 2 `.../home/home-size` "Home Size"; 3 `.../home/home-extras` "Extra Services"; 4 `/(user)/booking/choose-cleaner` "Choose Cleaner"; 5 `/(user)/booking/schedule` "Schedule"; 6 `/(user)/booking/confirmation` "Confirmation".
- CAR: 1 `car/car-type` "Car Type"; 2 `car/car-service` "Service Type"; 3 `car/car-extras` "Extra Services"; then 4/5/6 same shared screens.
- OFFICE: 1 `office/office-size` "Office Size"; 2 `office/office-service` "Service Type"; 3 `office/office-extras` "Extra Services"; then 4/5/6.
- `getStepInfo(category, n)` -> `{current:n,total:6,progress:n/6,subtitle:'Step n of 6'}`. `schedule` and `confirmation` screens: schedule uses getStepInfo(...,5) subtitle only (no ProgressBar rendered on schedule); confirmation shows no step.
- `SERVICE_ENTRY_ROUTES`: home -> `/(user)/booking/home/cleaning-type`; car -> `/(user)/booking/car/car-type`; office -> `/(user)/booking/office/office-size`.

---

## 2. Screens (top level)

### 2.1 `location.tsx` - Enable Location (onboarding)
Purpose: ask for foreground location permission after login.
Data shown (all static text): title "Enable Location"; subtitle "We need your location to show you the best services available in your area"; bullets "Find services near you", "Get accurate arrival times", "See local pricing & offers"; footer "Your location data is secure and only used to improve your experience".
Actions:
- "Enable Location" button: `Location.requestForegroundPermissionsAsync()`; if status !== 'granted' -> `Alert.alert('Permission Denied','Location permission is required to show services near you. Please enable it in your device settings.',[Cancel, Try Again])`. If granted -> `getCurrentPositionAsync({accuracy: Balanced})`, takes `coords.latitude`, `coords.longitude`, ONLY `console.log('User Location:', {latitude, longitude})` (comment: "you can use AsyncStorage or Redux here") -> button text "Location Enabled" -> after 500ms `router.replace('/(user)/home')`. On exception `Alert.alert('Error','Unable to get your location. Please try again.',[OK])`.
- "Skip": `Alert.alert('Skip Location','Without location access, we may not be able to show services available in your area. Are you sure you want to continue?',[Cancel,'Continue Anyway' -> replace('/(user)/home')])`.
Backend implication: lat/lng is NEVER sent or stored. Docs ask for "Location Storage, Reverse Geocoding, Manual Location Entry" (not built). Needed: store user coordinates, reverse geocode -> city, "services available in your area" (serviceable-area lookup).
Forms/validation: none.

### 2.2 `home.tsx` - Home
Purpose: banner, 3 service cards, vendors link.
Hardcoded data:
- Location label "Your Location" / "Manhattan, New York" (static string, not from location screen). Tapping this row -> `router.push('/(user)/vendors')`.
- Profile icon button: NO handler.
- `BANNER_IMAGES`: 4 x `assets/images/banner.png` (same image). Auto-slide every 3000 ms (`setInterval`), pagination dots. Not from API; docs say "Dynamic Banners fetch from API".
- `SERVICES` (type `Service`): `{id, name, price:number (all-inclusive), image, type: ServiceCategory, includes: string[], badge?: string, rating:number, bookings:string}`:
  - id `car`: name "Car Cleaning", price = `CAR_CLEANING_PRICING.basePrice` = 99, includes `['Sedan/Hatchback','Exterior Wash','Interior Vacuum']` (only `includes[0]` rendered), badge "Best Value", rating 4.7, bookings "5K+".
  - id `office`: "Office Cleaning", price 199, includes `['Up to 1000 sq ft','Standard Cleaning','All Areas']`, no badge, rating 4.6, bookings "2K+".
  - id `home`: "Home Cleaning", price 219, includes `['1 BR / 1 BA','Standard Cleaning','All Rooms']`, badge "Most Popular", rating 4.9, bookings "15K+".
  - Layout: first row car + office, second row home.
  - Card text: `${price}` + "all inclusive", `{rating}`, `{bookings} bookings`, `includes[0]`. Badge "Most Popular" red `#EF4444`/flame icon; any other badge green `#10B981`/ribbon icon.
- Static sections: "Why booking through our platform matters?" card (no onPress), "Find Vendors Near You / Browse verified service providers in your area" (-> vendors), "Reliable & Dependable / Maintaining integrity with verified standards" with 3 cards ("Trusted & Verified Taskers", "Expertly trained for great service", "Safe, Reliable Always Consistent"), footer logo + "Cleaning Made Simple".
Actions: tap service card -> `router.push({pathname: SERVICE_ENTRY_ROUTES[type], params:{serviceCategory:type, currentStep:'1', totalSteps:'6'}})`.
Backend: service categories with display price, rating, bookings count (displayed as string like "15K+"), badge, "includes" text; banners; user location/city. Docs additionally want: active booking banner, quick re-book, personalized recs (not in code). FEATURES.md claims search bar, active-booking card, popular services, "Why Choose Us" (4 bullets) - NOT in code.
Inconsistency: card prices 99/199/219 do not equal `calculateAllInclusive(serviceBase)` (211/189/97) - see section 3.

### 2.3 `services.tsx` - Services list (unreachable)
Local interfaces: `Service {id, name, category, categoryId, vendor, price, originalPrice?, duration:string, rating, reviews, description, isPopular}`; `Category {id,name,icon,color,bg,count}`.
Categories (static): `'1' Home Cleaning (icon home-outline, #0891B2, bg #E0F7FA, count 5)`, `'2' Office Cleaning (business-outline, #3B82F6, #EFF6FF, count 4)`, `'3' Car Cleaning (car-outline, #F59E0B, #FEF3E7, count 4)`.
Services (13, all `vendor:'VegaClean Pro'`, price in ₹):
1 Deep Home Cleaning 1499 (orig 1999) "3-4 hrs" 4.9/312 popular; 2 Regular Home Cleaning 799 "2-3 hrs" 4.8/245 popular; 3 Kitchen Deep Cleaning 599 "1-2 hrs" 4.7/156; 4 Bathroom Deep Cleaning 449 "1 hr" 4.8/189; 5 Move-in/Move-out Cleaning 2499 (2999) "5-6 hrs" 4.9/98; 6 Full Office Cleaning 2499 (2999) "3-4 hrs" 4.9/187 popular; 7 Daily Office Cleaning 999 "1-2 hrs" 4.8/234; 8 Carpet & Upholstery Cleaning 1299 "2-3 hrs" 4.7/145; 9 Post-Event Office Cleaning 1799 "2-3 hrs" 4.8/76; 10 Premium Car Wash 599 (799) "45 mins" 4.8/298 popular; 11 Interior Deep Cleaning 999 "1-2 hrs" 4.9/178 popular; 12 Exterior Polish & Wax 1299 "1-2 hrs" 4.7/134; 13 Full Car Detailing 2499 (2999) "3-4 hrs" 4.9/156. (Each has a `description` string, see file.)
UI: search `TextInput` placeholder "Search services..." (filters `name` OR `category` contains, case-insensitive); category chips (tap toggles; null = all); "Popular Services" horizontal list + "All Services" header shown only when no category and no search; empty state title "No services found", text "Try adjusting your search or filter". Filter icon button: no handler. Popular card tap: no handler. Service card tap: no handler. "Book Now": if `categoryId==='1'` -> `router.push('/(user)/booking/home/cleaning-type')` (no params); else only `console.log('Book service:', name)`.
Backend: services catalog w/ category, vendor name, price, originalPrice, duration (free-text string), rating, review count, description, isPopular. This is a DIFFERENT model from the 3-flow parametric pricing (home flow price $219 vs ₹1499 here). UNCLEAR whether this catalog is a real feature or legacy; screen is unreachable.

### 2.4 `vendors.tsx` - Vendors Near You
Types: `ServiceableArea {id,city,state,zipCode}`; `VendorService {id,name,category,price:number,duration:string,rating}`; `Vendor {id,businessName,ownerName,description,rating,totalReviews,totalBookings,services:VendorService[],serviceableAreas:ServiceableArea[],categories:string[],isVerified:boolean,yearsInBusiness:number,responseTime:string}`.
Mock vendors (currency `$`): v1 SparkleClean Pro (John Smith, 4.9, 312 reviews, 1520 bookings, verified, 12 yrs, "< 1 hour", cats Home+Office, services s1 Deep Home Cleaning 150 "3-4 hrs" 4.9; s2 Regular Home Cleaning 80 "2 hrs" 4.8; s3 Office Cleaning 200 "3 hrs" 4.9; areas Manhattan 10001, Brooklyn 11201, Queens 11101); v2 Elite Auto Detailing (Mike Johnson, 4.8, 245, 890, verified, 8, "< 2 hours", Car; s4 Premium Car Wash 60; s5 Interior Detailing 120; s6 Full Car Detailing 250; areas Manhattan, Bronx 10451); v3 Green Clean Solutions (Sarah Williams, 4.7, 189, 678, verified, 5, "< 30 mins", Home+Office; s7 Eco Deep Clean 180; s8 Green Office Clean 220; areas Brooklyn, Staten Island 10301); v4 Quick Shine Services (David Lee, 4.6, 156, 534, NOT verified, 3, "< 1 hour", Home+Car; s9 Quick Home Clean 70; s10 Express Car Wash 40; areas Manhattan, Queens, Bronx); v5 Corporate Clean Co. (Emily Brown, 4.8, 278, 1200, verified, 15, "< 2 hours", Office; s11 Daily Office Maintenance 100; s12 Deep Office Cleaning 300; areas Manhattan, Brooklyn).
`availableLocations` (picker): l1 Manhattan NY 10001, l2 Brooklyn NY 11201, l3 Queens NY 11101, l4 Bronx NY 10451, l5 Staten Island NY 10301. Default selected = Manhattan. Matching is by `area.city === selectedLocation.city` (area ids a1..a5 differ from location ids l1..l5).
Filters/sort: category chips `['All','Home Cleaning','Office Cleaning','Car Cleaning']` (vendor.categories includes the chosen string); search (placeholder "Search vendors or services...") matches `businessName`, `description`, or any `services[].name`, case-insensitive; sort ids `'rating' | 'reviews' | 'price'` (labels "Rating","Reviews","Price"), default `rating`: rating desc, totalReviews desc, min service price asc. Result text "{n} vendors found".
Card shows: initials (first letters of first two words of businessName), name, verified check, `rating` + `({totalReviews})`, `{totalBookings}+ bookings`, description (2 lines), category badges (icons/colors per category), "Responds {responseTime}", "{yearsInBusiness} years", "Starting from $" + min(services.price).
Actions: card tap -> only `console.log('Navigate to vendor:', id)`; "View Services" no handler (vendor detail NOT built). Location selector opens modal ("Select Your Location" / "Choose your area to see available vendors and services"). Empty state: "No vendors found" / "Try changing your location or adjusting filters" + "Change Location" button.
Backend: vendors list filter by city (or lat/lng/zip), category, search, sort; vendor detail (not built). `ownerName` is in model but not displayed.

### 2.5 `bookings.tsx` - My Booking
Header title "My Booking", right action "Need Help?" (icon headset-outline, onPress `() => {}`). `SwipeableTabs`: "Upcoming" and "Previous".
Booking shape (local interface, differs from userSlice):
`{id, serviceName, category (string 'Home Cleaning'|'Office Cleaning'|'Car Cleaning'), vendorName, serviceBoyId?, serviceBoyName?, serviceBoyPhone?, status, scheduledDate:string (display text 'Today'|'Tomorrow'|'Jan 20'...), scheduledTime:string ('2:00 PM'), address, amount:number (₹), paymentStatus:'pending'|'paid', rating?:number, createdAt:'YYYY-MM-DD', serviceDetails?:string}`.
Status enum (exact): `'pending' | 'confirmed' | 'assigned' | 'on_way' | 'arrived' | 'in_progress' | 'completed' | 'cancelled'`.
Badge labels: Pending, Confirmed, Assigned, "On the way", Arrived, "In Progress", Completed, Cancelled. Docs order: Pending -> Confirmed -> Assigned -> On the Way -> Arrived -> In Progress -> Completed (cancelled branch; code gives no transition rules).
Tab split (client-side): Upcoming = status NOT in ['completed','cancelled']; Previous = ['completed','cancelled']. Server should return both sets or accept status filter.
Mock data (6): 1 Deep Home Cleaning on_way, Rahul Kumar (sb1, +91 98765 43210), Today 2:00 PM, "123 Main St, Apt 4B", 1499, pending, details "2 Bedrooms, 2 Bathrooms • Deep Cleaning"; 2 Premium Car Wash confirmed, Vikram Patel sb2, Tomorrow 10:00 AM, 599, "Sedan • Interior + Exterior"; 3 Full Office Cleaning assigned, Amit Singh sb3, Jan 20 3:00 PM, "456 Tech Park, Floor 3", 2499, "Medium Office • Standard Cleaning"; 4 Regular Home Cleaning completed, Priya Sharma sb4, Jan 10 9:00 AM, 799, paid, rating 5; 5 Interior Deep Cleaning completed, Vikram Patel sb5 (note: same person different id), Jan 5 11:00 AM, "Parking Level B2", 999, paid, rating 4; 6 Daily Office Cleaning cancelled, no service boy, Jan 3 4:00 PM, "789 Business Center", 999, paymentStatus 'pending'.
Card: category icon, serviceName, vendorName, status badge, "{scheduledDate} at {scheduledTime}", address, "Total ₹{amount}". "Chat" button only if upcoming AND serviceBoyId AND serviceBoyName -> `router.push({pathname:'/(user)/chat/[cleanerId]', params:{cleanerId: serviceBoyId, cleanerName: serviceBoyName || 'Service Provider'}})`.
Detail modal ("Booking Details"): status card (+ date), Service (name + serviceDetails), Service Provider (initials, name, phone text; chat button if upcoming), Location (address), Payment (Total Amount `₹{amount}`, Payment Status badge "Paid"/"Pending"), "Your Rating" 5 stars (only if status==='completed' && rating). Footer if upcoming: "Chat with Provider" (if provider) and "Cancel Booking" ONLY when `status==='pending'` (no onPress handler, no confirmation, no reason, no policy text).
Empty states: Upcoming: title "No upcoming bookings", text "You don't have any upcoming bookings yet", button "Book a Service" -> `/(user)/home`; Previous: "No previous bookings" / "Your completed bookings will appear here".
Not present (docs/FEATURES claim): track button/live location, call button, Rate & Review for unrated completed, pull-to-refresh, pagination, reschedule, invoice, report issue. Phone is shown as text only (no tel: link).
Backend: GET my bookings (+detail), cancel (pending only per UI), rating submit (UI missing), chat link by service boy id, live status updates (statuses imply realtime).

### 2.6 `profile.tsx` - Profile (unreachable)
Data: from `authSlice.user`: `name`, `email`, `phone` (fallbacks 'User', 'user@example.com', '+91 98765 43210'); avatar = initials of name (fallback 'U'). Mock `userStats = {totalBookings:24, completedServices:21, savedAmount:2450, walletBalance:500}` displayed as "Bookings", "Completed", "Saved ₹2450", wallet "₹500". Fields not in `UserProfile` of userSlice: `completedServices`, `savedAmount`.
Actions (all no-op unless noted): back; settings icon; edit (create-outline); wallet card; "Add Money"; Account menu: "Saved Addresses" (sub "Home, Work, Other"), "Payment Methods" (sub "Cards, UPI, Wallet"), "Offers & Coupons" (sub "3 active offers"), "Favorites" (sub "Saved services"); Preferences: "Notifications" Switch (local state `notificationsEnabled`, default true, not persisted), "Language" (sub "English"), "Dark Mode" (sub "Off"); Support: "Help Center", "Chat Support" (sub "Available 24/7"), "Terms & Conditions", "Privacy Policy"; "Log Out" -> `dispatch(logout()); router.replace('/(auth)/login')`; footer "VegaOperation" "Version 1.0.0".
Backend implied: profile get/update, wallet balance + add money, saved addresses, payment methods, offers count, favorites, notification preference, language, support chat. FEATURES.md says stats = "Total Bookings, Reviews Given, Member Since" and toggles Push/SMS/Email - code differs (Bookings/Completed/Saved; single toggle).

### 2.7 `chat/[cleanerId].tsx` - Chat
Route params: `cleanerId` (string, serviceBoyId or 'michael'), `cleanerName` (default 'Michael Brown'). `cleanerId` is read but never used (not used to load anything).
Message model: `{id:string, text:string, sender:'user'|'cleaner', timestamp:Date, status?:'sent'|'delivered'|'read'}`. Seven hardcoded demo messages (starting "Hi! I saw you booked me for a Standard Cleaning on Thursday...").
Input: multiline TextInput, placeholder "Type a message...", `maxLength={500}`, send disabled when `!inputText.trim()`; sends `text.trim()`, status `'sent'`. Attach (add-circle-outline), emoji, call (call-outline), banner "View": all no-op.
Simulated reply after 2000 ms with typing indicator. Auto-reply rules (client mock, not backend): text contains time|when|arrive -> "I'll arrive at 2:00 PM sharp! I'll send you a message when I'm on my way."; cancel|reschedule -> "No problem! You can reschedule through the app up to 24 hours before the appointment. Let me know if you need any help!"; pay|price|cost -> "You'll pay after the service is complete. The price is locked in based on what you selected, so no surprises!"; thank -> "You're welcome! See you on Thursday! 😊"; else "Got it! Is there anything else you'd like me to know before the cleaning?". (Implied business rules: reschedule up to 24h before; pay after completion; price locked.)
Display: date headers "Today" / "Yesterday" / `toLocaleDateString([], {weekday:'long', month:'short', day:'numeric'})`; time `toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})`; ticks: 'read' = checkmark-done blue `#60A5FA`, else single check.
Hardcoded: avatar "MB", status "Online" (green dot), banner "Standard Cleaning • Thu, Oct 15 at 2:00 PM".
Backend: chat thread keyed by booking (and/or service boy), list+send messages, delivery/read status, online presence, typing, push notifications, image attachments (button exists), voice/phone call to cleaner. No chat list screen exists.

---

## 3. Pricing logic (copy exactly) - CRITICAL

### 3.1 `config/pricing.ts` constants
`PLATFORM_FEE = 5`; `TAX_RATE = 0.08`.
`calculateAllInclusive(servicePrice) = Math.round((servicePrice + 5) * 1.08)`.
`getPriceBreakdown(servicePrice) -> {servicePrice, platformFee:5, subtotal: servicePrice+5, tax: Math.round(subtotal*0.08*100)/100, total: Math.round(subtotal + tax)}`.
HOME: `basePrice 219` (comment "$190 service + $5 platform + $24 tax (rounded)" - arithmetic wrong: real = 211), `serviceBase 190`; cleaningTypes `standard 1.0 'Standard Cleaning'`, `deep 1.75 'Deep Cleaning'`, `moveinout 2.0 'Move-In/Move-Out'`; bedrooms `studio 0, '1' 0, '2' 20, '3' 40, '4' 60, '5+' 80`; bathrooms `'1' 0, '2' 15, '3' 30, '4' 45, '5+' 60`; footage `standard 0 'Standard' 'Under 2,500 sq. ft.'`, `large 50 'Large' '2,500 - 4,000 sq. ft.'`, `verylarge 100 'Very Large' '4,001 - 6,000 sq. ft.'`, `estate 175 'Estate' '6,001 - 10,000 sq. ft.'`; extras `oven 20 'Inside Oven'`, `refrigerator 20 'Inside Refrigerator'`, `windows 30 'Interior Windows'`, `laundry 25 'Laundry'`, `cabinets 35 'Inside Cabinets'`, `garage 40 'Garage Cleaning'`.
`calculateHomeCleaningPrice({cleaningType,bedrooms,bathrooms,footage,extras[]})` = `getPriceBreakdown(Math.round(190*multiplier + bedroomSurcharge + bathroomSurcharge + footage.price + sum(extras)))`. NOT USED by any screen.
CAR: `basePrice 99`, `serviceBase 85`; carTypes `sedan 0 'Sedan/Hatchback'`, `suv 20 'SUV/Crossover'`, `truck 25 'Pickup Truck'`, `van 30 'Minivan/Van'`, `luxury 40 'Luxury Vehicle'`; serviceTypes `exterior 1.0 'Exterior Wash'`, `interior 1.2 'Interior Clean'`, `full 1.8 'Full Detail'`, `premium 2.5 'Premium Detail'`; extras `wax 25 'Hand Wax'`, `engine 30 'Engine Bay Clean'`, `headlights 20 'Headlight Restoration'`, `odor 25 'Odor Removal'`. Only `serviceBase` and `basePrice` are used by screens (home card + choose-cleaner fallback).
OFFICE: `basePrice 199`, `serviceBase 170`; sizes `small 0 'Small' 'Up to 1,000 sq. ft.'`, `medium 50 'Medium' '1,001 - 3,000 sq. ft.'`, `large 100 'Large' '3,001 - 5,000 sq. ft.'`, `enterprise 200 'Enterprise' '5,000+ sq. ft.'`; serviceTypes `standard 1.0`, `deep 1.5`, `sanitization 1.75 'Sanitization Service'`; extras `carpets 50`, `windows 40`, `kitchen 30`, `restrooms 35`. NOT used except `basePrice` (home card) and `serviceBase` (choose-cleaner fallback).
Check of "basePrice" vs formula: home calculateAllInclusive(190)=211 (vs 219), car (85)=97 (vs 99), office (170)=189 (vs 199). Constants disagree with their own formula.

### 3.2 What the screens ACTUALLY compute (inline constants; these differ from pricing.ts)

HOME FLOW
- `cleaning-type` ids: `standard` (default selected), `deep` (badge "+75%"), `moveinout` (badge "+100%"). No price calculated.
- `home-size`: bedrooms options `studio(Base), 1(Base), 2(+$20), 3(+$40), 4(+$60)` (NO "5+" option although pricing.ts has `5+ 80`); default `'1'`. Bathrooms `1(Base),2(+$15),3(+$30),4(+$45),5+(+$60)`; default `'1'`. Footage ids `standard`(default, "Base", 'Under 2,500 sq. ft.'), `large`(+$50), `verylarge`(+$100), `estate`(+$175), `custom` ("Custom Quote", "Over 10,000 sq. ft.", priceLabel 'Quote' - selectable but no quote flow; surcharge 0). Info text: "Prices shown are estimates. Your final price will be confirmed after selecting extras and choosing a cleaner."
- `home-extras`: extras list (only 4): `oven` "Inside Oven" 20 ("Deep cleaning inside your oven, removing grease and buildup"), `refrigerator` "Inside Refrigerator" 20 ("Clean shelves, drawers, and interior surfaces"), `windows` "Interior Windows" 30 ("Clean all interior window surfaces and frames"), `laundry` "Laundry" 25 ("Wash, dry, and fold one load of laundry"). (pricing.ts also has cabinets/garage; FEATURES.md has Dishes, Cabinets, Balcony, Light Organizing - not in code.)
  `estimatedTotal = 190 + extrasTotal + footageSurcharge` where `footageSurcharge` looked up by matching `footageName` against pricing.ts `footage[*].label` ('Custom Quote' -> 0). Cleaning type, bedrooms, bathrooms DO NOT affect price.
  Info text: "Any additional work after booking will require your approval before charges are applied." (implied: post-booking add-on approval flow).
- Params pushed to `choose-cleaner`: `...params` (cleaningType, bedrooms, bedroomLabel, bathrooms, bathroomLabel, footage, footageName, serviceCategory) + `serviceCategory:'home'`, `selectedExtras` (JSON string of `[{id,name,price}]`), `extrasTotal`, `footageSurcharge`, `estimatedTotal` (all strings).

CAR FLOW
- `car-type` ids (UI): `compact` "Small / Compact" mult 1, `sedan` "Sedan" mult 1.15 badge "+$15" (DEFAULT selected 'sedan'), `suv` "SUV / Crossover" 1.35 "+$35", `large` "Large SUV / Van / Truck" 1.5 "+$50". (pricing.ts has sedan/suv/truck/van/luxury with +0/20/25/30/40 - different. Docs say Sedan/SUV/Hatchback/Luxury.) Badge text implies fixed $ surcharge but the number is a multiplier on service price.
- `car-service`: ids `exterior` "Exterior Wash" base 35 "30-45 mins"; `interior` "Interior Cleaning" 55 "45-60 mins"; `full` "Full Cleaning" 79 "1-1.5 hours" (popular, default selected); `detailing` "Full Detailing" 149 "3-4 hours". Price shown = `Math.round(basePrice * carPriceMultiplier)`; each has an `included[]` list. Bottom "Starting at ${calculatedPrice}". (pricing.ts: serviceBase 85, mult 1/1.2/1.8/2.5 - unused/different.)
- `car-extras`: `leather` 50, `odor` 40, `headlight` 35, `petHair` 30, `wax` 60 ("Hand Wax & Polish"), `engine` 45 ("Engine Bay Detailing"); total = `parseInt(basePrice||'299') + extrasTotal`. Info: "All services are performed by certified auto detailing professionals with eco-friendly products."
- Params to `choose-cleaner`: `serviceCategory:'car'`, `carType`, `carTypeName`, `serviceType`, `serviceTypeName`, `basePrice` (already multiplied), `selectedExtras`, `extrasTotal`, `estimatedTotal`. (`carPriceMultiplier` is dropped.)

OFFICE FLOW
- `office-size` ids: `small` "Small Office" 149 ("Home offices, startups, small teams (5-10 people)", "Up to 2,000 sq ft"); `medium` 299 (default selected; "Growing teams, co-working spaces (10-30 people)", "2,000 - 5,000 sq ft"); `large` 549 ("Corporate offices, multiple departments (30-75 people)", "5,000 - 15,000 sq ft"); `enterprise` "Enterprise / Complex" basePrice 0, `showQuote:true`, "15,000+ sq ft", badge "Get Quote". (Differs from pricing.ts sizes small/medium/large/enterprise with 0/50/100/200 and sq-ft bands 1000/3000/5000.)
  Restrooms counter: default 2, min 1, max 20; `restroomSurcharge = count > 2 ? (count-2)*25 : 0`; label "First 2 included • +$25 per additional"; text "+${surcharge} for {count-2} additional restroom{count>3?'s':''}". Bottom "Estimated base price ${basePrice+restroomSurcharge}". For enterprise button becomes "Request a Quote".
  Params to `office-service`: `serviceCategory:'office'`, `officeSize`, `officeSizeName`, `officeSqft`, `restroomCount`, `restroomSurcharge`, `basePrice` (strings).
- `office-service`: ids `standard` mult 1 "2-3 hours" (default); `deep` 1.5 "4-6 hours"; `disinfection` "Sanitization & Disinfection" 1.8 "3-5 hours"; `moveinout` "Move-In/Move-Out" 2 "6-8 hours". Price = `Math.round((basePrice + restroomSurcharge) * multiplier)`. (pricing.ts has no moveinout and calls it `sanitization 1.75`.) Pushes `...params`, `serviceType`, `serviceTypeName`, `serviceDuration`, `servicePrice`.
- `office-extras`: `carpet` 150, `windows` 75 ("Window Cleaning (Interior)"), `upholstery` 100, `floor` 200 ("Floor Waxing & Polishing"), `hvac` 125 ("HVAC Vent Cleaning"), `electronics` 50 ("Electronics Sanitization"), `supplies` 40 ("Restocking Supplies"), `recycling` 35 ("Recycling Management"). Total = `parseInt(servicePrice||'299') + extrasTotal`. Info: "All our cleaning professionals are background-checked and trained for commercial spaces."
  Pushes to choose-cleaner: `serviceCategory:'office'`, `officeSize`, `officeSizeName`, `officeSqft`, `serviceType`, `serviceTypeName`, `serviceDuration`, `servicePrice`, `selectedExtras`, `extrasTotal`, `estimatedTotal` - **`basePrice` NOT forwarded (bug 0.3-3)**.

### 3.3 `choose-cleaner` price math
`baseServicePrice`: car -> `parseInt(params.basePrice || 85)`; office -> `parseInt(params.basePrice || 170)` (always 170 due to bug); home -> 190.
`baseEstimate = baseServicePrice + parseInt(footageSurcharge||0) + parseInt(extrasTotal||0)`.
Per-cleaner price (pre-fee): michael `Math.round(baseEstimate*0.90)` discount 10; james `Math.round(baseEstimate*0.95)` discount 5; emma `baseEstimate` (no discount); robert `Math.round(baseEstimate*0.88)` discount 12.
Displayed card price = `calculateTotal(cleaner.price).total` where `subtotal = price + 5; tax = Math.round(subtotal*0.08*100)/100; total = Math.round(subtotal + tax)`.
Example home default (190, no extras): michael 171 -> 190; james 181 -> 201; emma 190 -> 211; robert 167 -> 186.
Bottom text: "Total with {firstName}" and "${cleanerPrice} + ${platformFee} fee + ${tax.toFixed(0)} tax" and big `${total}`.
The cleaner "discount" is an unexplained percentage cut of the base (a cleaner-specific rate multiplier). Backend must define how cleaner price relates to service base (UNCLEAR: discount vs. markup; comment says "before cleaner markup").

---

## 4. Booking flow screens (details)

### 4.1 `home/cleaning-type.tsx` (step 1/6)
Header "Select Cleaning Type", subtitle "Step 1 of 6", back -> `router.replace('/(user)/home')`. Heading "What type of cleaning do you need?" / "Choose the service that best fits your needs". Uses `SelectableCard` (props title, description, selected, badge, badgeColor '#D97706', expandedContent). Options:
- `standard` "Standard Cleaning" - "Regular maintenance cleaning to keep your home fresh and tidy." included: Dusting all surfaces; Vacuuming & mopping floors; Bathroom cleaning & sanitizing; Kitchen surface cleaning; Making beds; Trash removal.
- `deep` "Deep Cleaning" - "Thorough top-to-bottom cleaning for a spotless home." badge "+75%"; included: Everything in Standard; Inside cabinet cleaning; Appliance deep clean; Wall spot cleaning; Baseboard cleaning; Light fixture cleaning.
- `moveinout` "Move-In/Move-Out" - "Complete cleaning for empty homes during transitions." badge "+100%"; included: Everything in Deep; Inside all closets; Inside all drawers; Garage sweep; Window tracks; All appliances inside/out.
Default selected `standard`. Continue -> push `home/home-size` params `{serviceCategory:'home', cleaningType}`. No validation. Settings icon: no-op.

### 4.2 `home/home-size.tsx` (step 2/6) - see 3.2. Back `router.back()`. Continue -> `home/home-extras` params `{cleaningType, bedrooms (id), bedroomLabel, bathrooms (id), bathroomLabel, footage (id), footageName, serviceCategory:'home'}`. No validation (all have defaults). Sections "Number of Bedrooms", "Number of Bathrooms", "Home Square Footage".

### 4.3 `home/home-extras.tsx` (step 3/6) - see 3.2. Multi-select toggle, optional (subtitle "Customize your cleaning with these add-ons (optional)"). Summary card: cleaning type name + "{bedroomLabel||'2'} BR, {bathroomLabel||'7'} BA" (odd fallbacks 2/7), plus "{footageName} Home (+${surcharge})" when footageName != 'Standard'. Bottom "Estimated Total ${total}".

### 4.4 `car/car-type.tsx`, `car/car-service.tsx`, `car/car-extras.tsx` - see 3.2. car-type back -> `router.replace('/(user)/home')`; heading "What size is your vehicle?", note "Not sure about your vehicle size? Choose the closest match or contact us for help." Params: car-type -> car-service `{serviceCategory:'car', carType, carTypeName, carPriceMultiplier (string)}`; car-service -> car-extras `{...params, serviceType, serviceTypeName, basePrice}`. Header titles: "Vehicle Size", "Select Service", "Extra Services".

### 4.5 `office/office-size.tsx` + Request Quote modal
Quote modal (shown when enterprise selected and "Request a Quote" pressed). Fields (NO state bound, NO validation, nothing submitted):
- "Approximate Square Footage" - text, placeholder "e.g., 25,000 sq ft"
- "Number of Floors" - `keyboardType="number-pad"`, placeholder "e.g., 3 floors"
- "Number of Restrooms" - number-pad, "e.g., 12 restrooms"
- "Special Requirements (Optional)" - multiline, placeholder "Kitchen facilities, server rooms, medical areas, etc."
- "Preferred Contact Method" - two buttons Phone (appears active) / Email (no handlers, not togglable)
- "Submit Quote Request" -> `handleQuoteSubmit` only sets local flag, shows "Quote Request Sent!" / "Our team will review your requirements and contact you within 24 hours with a custom quote." for 2000 ms then closes. No data captured (the fields are uncontrolled).
Info texts: quote: "For large or complex facilities, we'll provide a custom quote based on your specific needs. Our team will contact you within 24 hours." normal: "Price includes all common areas. Special requirements can be added in the next step." Back -> `router.replace('/(user)/home')`.
Backend: QuoteRequest entity {squareFootage, floors, restrooms, specialRequirements, preferredContact ('phone'|'email'), user} + SLA "within 24 hours". Email/phone come from user profile (UNCLEAR - not asked in form).

### 4.6 `choose-cleaner.tsx` (step 4/6)
Params consumed (all strings, optional): `serviceCategory, cleaningType, bedroomLabel, bathroomLabel, footageName, footageSurcharge, carType, carTypeName, serviceType, serviceTypeName, basePrice, officeSize, officeSizeName, selectedExtras, extrasTotal, estimatedTotal` (estimatedTotal read but NOT used for math).
Summary card: icon by category; text car: `{serviceTypeName||'Car Wash'} • {carTypeName||'Sedan'}`; office: `{serviceTypeName||'Office Cleaning'} • {officeSizeName||'Small Office'}`; home: `{cleaningTypeName} • {bedroomLabel||'1'} BR, {bathroomLabel||'1'} BA`; "+N extra(s)"; `${baseEstimate}`; "Edit" -> `router.back()`.
Cleaner object (hardcoded 4): `{id, name, initials, avatarColor, rating:number, reviews:number, jobsCompleted:number (NOT displayed), price, discount?:number, badge?:string, arrivalTime:string, nextAvailable:Date, topReview?:{author,text,rating}}`:
- `michael` Michael Brown MB #3B82F6 rating 4.7 reviews 156 jobs 312 discount 10 badge "Budget Friendly" arrival "30-45 min" nextAvailable now+2h; topReview Sarah M. 5 "Great job! Very thorough and professional. Will definitely book again."
- `james` James Wilson JW #10B981 4.8, 98, 267, discount 5, no badge, "45-60 min", now+4h; David K. 5 "Excellent attention to detail. Left my place spotless!"
- `emma` Emma Davis ED #8B5CF6 4.9, 234, 489, no discount, badge "Top Rated", "60-90 min", now+6h; Lisa T. 5 "Emma is amazing! She transformed my kitchen. Worth every penny."
- `robert` Robert Chen RC #F59E0B 4.6, 67, 145, discount 12, badge "New Pro", "20-30 min", now+1h; Mark R. 4 "Fast and efficient. Good value for the price."
Badge strings used with styling: 'Top Rated', 'New Pro'; others default style ('Budget Friendly'). FEATURES.md lists "Premium" badge (not in code).
Sort options (exact ids/labels): `price`/"Price" (asc; DEFAULT), `rating`/"Rating" (desc), `availability`/"Soonest" (asc nextAvailable). Default selected cleaner: `'michael'`.
Card text: "Arrives {arrivalTime} • Available {h:mm AM/PM of nextAvailable}", "({reviews} reviews)" opens Reviews modal: title "{name}'s Reviews", big rating, 5 stars (rounded), "Based on {reviews} reviews", list = topReview + 3 hardcoded reviews common to all (Jennifer L. 5 "Very professional and on time. Highly recommend!"; Mike S. 4 "Good work overall. Would book again."; Anna P. 5 "Thorough cleaning, paid attention to all the details I mentioned.").
Continue ("Continue to Schedule", disabled if none selected) -> push `schedule` params `{...params, cleanerId, cleanerName, cleanerPrice (pre-fee price), platformFee:'5', tax (string, 2-dec number), totalAmount}`.
Backend: GET cleaners for (category, location, selections) with computed price, discount, badge, ETA, next available, rating/review count, jobs completed, avatar color/initials/photo, reviews list (paginated), quote totals. Real-time availability (docs).

### 4.7 `schedule.tsx` (step 5/6)
Params typed: `cleanerName?`, `cleanerPrice?` (default '279'), `serviceCategory?`; all other params are forwarded via spread.
Hardcoded data:
- `dateOptions` (4 only): `{id:'thu',day:'Thu',date:15,month:'Oct',slots:2}`, `fri 16 slots 3`, `sat 17 slots 4`, `sun 18 slots 3`. Default selected `thu`. Header "{cleanerName}'s Available Dates". (FEATURES.md claims next 7 days.)
- `timeSlots`: ids/labels `9am '09:00 AM'`, `10am '10:00 AM'`, `11am '11:00 AM'`, `12pm '12:00 PM'`, `2pm '02:00 PM'`, `3pm '03:00 PM'`, `4pm '04:00 PM'` (available:false), `5pm '05:00 PM'` (available:false). NO 1 PM slot. Default selected `2pm`. Disabled slots are greyed and not tappable. Slot availability is the same for every date (not per-date).
- Summary card hardcoded "Standard Cleaning" / "2 Bedrooms • 7 Bathrooms" and `${cleanerPrice}` "estimate" (not the real selections).
- Address: `useState('123 Main Street, Apartment 4B, Mumbai, 400001')`; the address card is a TouchableOpacity with NO onPress and `setAddress` is never called -> NOT editable. "Use current location" button: no handler. (Docs: Address Selection / saved addresses / map picker to be built.)
- Special Instructions (Optional): multiline TextInput, placeholder "Any specific requirements or instructions...", no maxLength, no validation.
- Bottom: "{Day}, {date} {Mon} at {time}" + Continue (size medium). Settings circle button in the summary card: no handler. No validation anywhere (cannot be invalid).
Continue -> push `confirmation` params `{...params, selectedDate (id), dateLabel ('Thu, 15 Oct'), selectedTime (id), timeLabel ('02:00 PM'), address, instructions}`.
Backend: availability endpoint (dates + slots per cleaner), booking lead-time rules (docs: "Buffer Time", "Express/same-day"), address, instructions. `date` has no year -> backend needs real ISO dates.

### 4.8 `confirmation.tsx` (step 6/6) - success screen
Params typed: `cleaningType, cleanerName, cleanerPrice, cleanerRating, scheduledDate, scheduledTime, address, bedroomLabel, bathroomLabel, selectedExtras` (see bug 0.3-4: `cleanerRating`, `scheduledDate`, `scheduledTime` never supplied).
Computed on client: `bookingId = 'VOP' + Date.now().toString().slice(-8)`; `platformFee = 50`; `totalAmount = parseInt(cleanerPrice||'0') + 50` (toLocaleString). Payment text "Pay after service completion" (icon wallet-outline) -> implies pay-on-completion (cash/card/wallet UNCLEAR; userSlice has `paymentMethod: 'cash'|'card'|'wallet'`).
Displayed: "Booking Confirmed!" / "Your home cleaning has been scheduled successfully" (always 'home'); Booking ID with copy icon (no handler); Service Details (Service Type name via cleaningType else 'Standard Cleaning' default; "{bedroomLabel} Bedrooms, {bathroomLabel} Bathrooms" always (broken for car/office); Add-ons = names of selectedExtras joined ", "; Scheduled "{scheduledDate} at {scheduledTime}"; Service Address); Your Cleaner (initials of cleanerName, name, "{cleanerRating} rating", Call button (no handler), Chat button); Payment Summary (Service Charge `₹{cleanerPrice}`, Platform Fee `₹50`, Total Amount); "What's Next?" steps: 1 "Confirmation SMS" - "You'll receive booking details via SMS" (check icon), 2 "Cleaner Arrives" - "Track your cleaner on the day of service", 3 "Service Completed" - "Pay and rate your experience". Instructions text collected in schedule is not shown.
Actions: Chat -> `router.push({pathname:'/(user)/chat/[cleanerId]', params:{cleanerId:'michael', cleanerName}})` (cleanerId hardcoded); "Track Booking" -> `router.replace('/(user)/bookings')`; "Back to Home" -> `router.replace('/(user)/home')`.
Backend (missing): POST create booking with {category, selections, extras, cleanerId, date, timeSlot, address(+coords), instructions, price breakdown} returning booking id (server-generated, format `VOP########` today), SMS confirmation, call masking/phone number of cleaner.

---

## 5. Enumerations / state machines (exact strings)
- ServiceCategory: `'home' | 'car' | 'office'` (display names "Home Cleaning", "Office Cleaning", "Car Cleaning"; services.tsx category ids '1','2','3').
- Booking status: `'pending' | 'confirmed' | 'assigned' | 'on_way' | 'arrived' | 'in_progress' | 'completed' | 'cancelled'` (identical in `bookings.tsx` and `userSlice.UserBooking.status`). Intended order (FEATURES.md): pending -> confirmed -> assigned -> on_way -> arrived -> in_progress -> completed; cancelled terminal. Mapping to existing vendor/serviceBoy flows: vendor `accept/reject/assign`; serviceBoy `accept/start/complete/updateJobStatus(status)`.
- Payment status: bookings.tsx `'pending'|'paid'`; userSlice adds `'refunded'`. Payment method (userSlice only): `'cash'|'card'|'wallet'`.
- Home cleaningType ids: `standard|deep|moveinout`. Footage ids: `standard|large|verylarge|estate|custom`. Bedrooms ids: `studio|1|2|3|4` (UI) [+`5+` in pricing.ts]. Bathrooms ids: `1|2|3|4|5+`.
- Car type ids (UI): `compact|sedan|suv|large` (pricing.ts: `sedan|suv|truck|van|luxury`). Car service ids (UI): `exterior|interior|full|detailing` (pricing.ts: `exterior|interior|full|premium`). Car extras ids (UI): `leather|odor|headlight|petHair|wax|engine`.
- Office size ids: `small|medium|large|enterprise`. Office service ids (UI): `standard|deep|disinfection|moveinout` (pricing.ts: `standard|deep|sanitization`). Office extras (UI): `carpet|windows|upholstery|floor|hvac|electronics|supplies|recycling` (pricing.ts: `carpets|windows|kitchen|restrooms`).
- Home extras (UI): `oven|refrigerator|windows|laundry` (pricing.ts also `cabinets|garage`).
- Cleaner sort: `price|rating|availability`. Vendor sort: `rating|reviews|price`.
- Message sender `'user'|'cleaner'`; message status `'sent'|'delivered'|'read'`.
- userSlice only: Notification type `'booking'|'promotion'|'system'|'reminder'`; Promotion discountType `'percentage'|'fixed'`.
- ID mismatches between UI and pricing.ts mean the backend must pick ONE canonical id set (UNCLEAR which).

## 6. userSlice (intended data model; no screen uses it)
`ServiceCategory {id,name,icon,color,servicesCount}`; `UserService {id,vendorId,vendorName,vendorRating,categoryId,categoryName,name,description,price,duration:number(minutes),images:string[],rating,reviewsCount,isPopular}`; `UserBooking {id,serviceId,serviceName,serviceImage?,vendorId,vendorName,serviceBoyId?,serviceBoyName?,serviceBoyPhone?,status,scheduledDate,scheduledTime,address,coordinates?{lat,lng},notes?,totalAmount,paymentMethod,paymentStatus,rating?,review?,createdAt}`; `SavedAddress {id,label,address,landmark?,coordinates{lat,lng},isDefault}`; `UserProfile {id,name,email,phone,avatar?,addresses[],walletBalance,totalBookings,createdAt}`; `Promotion {id,title,description,code,discountType,discountValue,minOrderAmount,maxDiscount?,validUntil,image?}`; `UserNotification {id,type,title,message,bookingId?,isRead,createdAt}`; state also `searchQuery`, `recentSearches` (max 10, de-duplicated, newest first), `selectedCategory/Service`, `activeBooking`.
Reducers imply operations: set/update profile; categories; services; featured; bookings add(unshift)/update/cancel (status->'cancelled')/rate({bookingId,rating,review?}); addresses add/update/remove with single-default rule (setting isDefault clears others); promotions; notifications markRead/markAllRead; recent searches.
Field naming differences vs screens: slice `totalAmount` vs screen `amount`; slice has no `category` string / `serviceDetails` / `createdAt` format; `duration` number minutes vs services.tsx string "3-4 hrs"; `paymentStatus` has 'refunded'.
No cancellation reason, fee, or rules exist in the slice or UI. Only implied rules: cancel button only for `pending`; chat text says "reschedule ... up to 24 hours before" (never enforced).

## 7. Third-party / realtime / device integrations implied
- Device location: `expo-location` foreground permission + coordinates (location.tsx). Maps: none rendered (docs list Google/Apple Maps, live tracking - not built).
- Phone calls: call buttons in chat header and confirmation (no handler); phone shown in bookings modal. Need call masking or `tel:`.
- Chat: realtime (typing indicator, read receipts, online status, attachments, emoji). Docs: WebSocket/Firebase, push (FCM).
- Payments: "Pay after service completion"; wallet card + "Add Money" + "Payment Methods (Cards, UPI, Wallet)" in profile; docs: Razorpay/Stripe, UPI, invoices, tipping. Currently no payment UI.
- SMS: confirmation SMS text on confirmation screen (backend to send).
- Promo codes/offers: "Offers & Coupons - 3 active offers" (profile), `Promotion` in userSlice, docs "Apply Coupon" - NO coupon input anywhere in booking flow.
- Ratings/reviews: cleaner reviews modal (read-only, hardcoded); booking rating displayed (read-only); no rating entry UI.
- Push notifications: profile toggle; `UserNotification` in slice; no screen.
- Wallet: balance display only.
- Banners: static images.

## 8. Docs vs code disagreements
USER_PORTAL_FEATURES.md vs code:
- Car types doc "Sedan/SUV/Hatchback/Luxury", code `compact/sedan/suv/large`. Car services doc "Basic/Premium/Interior/Exterior", code `exterior/interior/full/detailing`.
- Doc claims "Special Instructions ... Medium (to build)": already exists in schedule. Doc lists "Address Selection" as to-build: schedule address is a static non-editable string.
- Doc 3.4 "Dynamic pricing based on service selections" marked implemented - true only partly (home ignores type/bedrooms/bathrooms; office loses base).
- Doc 6.1 "Auto-response simulation" matches. Doc 4.1 "Status tracking (pending -> completed)" matches.
- Doc endpoints use `/api/...` paths (e.g. `/api/bookings`, `/api/cleaners`, `/api/wallet/balance`, `/api/chats`, `/api/offers/apply`, `/api/auth/refresh-token`, `/api/reviews`); `api.ts` uses non-prefixed paths (`/auth/refresh`, not `/api/auth/refresh-token`) with base URL `API_BASE_URL`. Auth naming differs: docs `refresh-token` + `verify-otp`; api.ts `refresh`, no verify-otp.
- Doc says tab/booking flow 6 steps; FEATURES.md says "4-Step Wizard" with progress 25/50/75/100%.
FEATURES.md (User Portal) vs code:
- Accent color doc `#0891B2` cyan; code `#022096` (services/profile headers use cyan gradient `#E0F7FA,#B2EBF2,#F5FFFE`).
- Home Screen: doc says search bar, active booking card (service boy, track, call), popular services, 4 "Why Choose Us" bullets; code has none (3 reliability cards instead).
- Home size: doc bedrooms "Studio, 1-4, 5+ (Quote)", bathrooms "1-4, 5+ (Quote)"; code bedrooms studio..4 (no 5+), bathrooms 1..5+ priced +$60 (not quote). Footage doc: Standard Under 1,000 free; Large 1,000-2,000 +₹500; Very Large 2,001-3,000 +₹1,000; Estate 3,001-5,000 +₹1,750; Custom >5,000; code: 2,500 / 4,000 / 6,000 / 10,000 thresholds, +$50/100/175.
- Extras doc: Oven +₹200, Refrigerator +₹200, Windows +₹300, Laundry +₹250, Dishes +₹150, Cabinets +₹350, Balcony +₹200, Light Organizing +₹400 (8 items, ₹ x10); code: 4 items in $ (20/20/30/25).
- Cleaner step doc: badges "Budget Friendly, Top Rated, Premium"; code "Budget Friendly","Top Rated","New Pro". Doc "Jobs completed" shown, code does not display it. Doc "Available time slots" on card; code shows only next available.
- Schedule doc "next 7 days" vs 4 hardcoded; doc "time grid 9 AM-5 PM" (code skips 1 PM; 4 PM and 5 PM disabled).
- Confirmation doc "Payment summary (service + platform fee)": code uses ₹ and platformFee 50 vs pricing PLATFORM_FEE 5 and 8% tax.
- Bookings doc tabs "Active / Past", code "Upcoming"/"Previous"; doc Track, Call, Cancel, "Rate & Review" - absent (Cancel shown only in modal for pending, no handler).
- Profile doc: stats "Total Bookings, Reviews Given, Member Since"; "Personal Information"; toggles Push/SMS/Email; "Contact Support", "Report an Issue"; "Transaction history link". Code: Bookings/Completed/Saved; single Notifications switch; "Favorites", "Offers & Coupons", "Dark Mode", "Chat Support", "Help Center".
- Services doc: "Popular services toggle", "price in ₹"; code has Popular horizontal list (no toggle), prices in ₹.
- Docs "userSlice ... Wallet balance" - present in UserProfile.walletBalance.

## 9. Currency / locale inconsistencies (summary)
`$` : home.tsx cards, all booking-flow screens, choose-cleaner, schedule, vendors, `ServiceCard` default `currency='$'`, `pricing.ts` comments. `₹` : services.tsx, bookings.tsx (card + modal), profile.tsx, confirmation.tsx. `formatCurrency` helper default 'USD'. Phone numbers `+91`. Schedule default address Mumbai; home location Manhattan NY; vendors NY. UNCLEAR final market.

## 10. Data fields reference (exact names used in UI code)
- Service cards (home): `id,name,price,image,type,includes,badge,rating,bookings`.
- Vendor: see 2.4. Service (services.tsx): see 2.3.
- Booking (bookings.tsx): see 2.5.
- Cleaner (choose-cleaner): see 4.6.
- DateOption `{id,day,date,month,slots}`; TimeSlot `{id,time,available}`.
- Route params keys (strings) across flow: `serviceCategory,currentStep,totalSteps,cleaningType,bedrooms,bedroomLabel,bathrooms,bathroomLabel,footage,footageName,carType,carTypeName,carPriceMultiplier,serviceType,serviceTypeName,serviceDuration,servicePrice,basePrice,officeSize,officeSizeName,officeSqft,restroomCount,restroomSurcharge,selectedExtras(JSON [{id,name,price}]),extrasTotal,footageSurcharge,estimatedTotal,cleanerId,cleanerName,cleanerPrice,platformFee,tax,totalAmount,selectedDate,dateLabel,selectedTime,timeLabel,address,instructions`.
- Booking create payload (suggested minimal, from what the UI collects): category; selections (home: cleaningType, bedrooms, bathrooms, footage; car: carType, serviceType; office: officeSize, restroomCount, serviceType); extras[]; cleanerId; date; time slot; address; instructions; price breakdown (cleanerPrice, platformFee, tax, total).

## 11. Endpoints the user portal needs that `api.ts` does NOT define
`api.ts` exports only `api`, `authApi`, `vendorApi`, `serviceBoyApi`, `adminApi` (+ `setAuthToken`/`getAuthToken`). Missing (derived from UI; not exhaustive of docs list):
1. Auth gaps for customer: verify-otp / phone verification (docs), social login, guest "skip" (docs), `GET /auth/me` - UNCLEAR (login/register exist: `authApi.login(email,password,role)`, `register({email,password,name,phone,role})`).
2. Catalog/pricing: list service categories (+ display price, rating, bookings count, badge, includes); get pricing config per category (home/car/office: multipliers, surcharges, extras, fees, tax); (optional) services list (services.tsx catalog) + popular.
3. Banners: `GET banners`.
4. Location: save user location/coords; reverse geocode/serviceable area check; list serviceable cities (vendors location picker).
5. Vendors: list vendors by city/zip/category/search/sort; vendor detail + vendor services.
6. Quote/cleaners: list available cleaners for given selections (price, discount, badge, ETA, nextAvailable, rating, reviews, jobsCompleted); cleaner reviews list; cleaner availability (dates + slots).
7. Booking: create booking; list my bookings (filter upcoming/previous); booking detail; cancel booking (pending only per UI); reschedule (docs); rate/review booking; invoice (docs); report issue (docs); live tracking (status updates, cleaner location/ETA).
8. Enterprise office: submit quote request.
9. Chat: list threads; get messages; send message; read/delivered status; online/typing realtime channel; attachments; push.
10. Profile: get/update profile; stats (total bookings, completed, saved amount); avatar upload; account delete.
11. Wallet/payments: balance; add money; transactions; payment methods CRUD; initiate/verify payment; set default method.
12. Addresses: CRUD + default (and coordinates, landmark, label Home/Work/Other).
13. Offers: list; apply coupon (with minOrderAmount, maxDiscount, validUntil); referral.
14. Notifications: list; mark read/all read; delete; preferences (push/SMS/email); device token registration.
15. Support: help center/FAQ, support chat/tickets.
Cross-portal needs: vendor `acceptBooking/rejectBooking/assignServiceBoy` and serviceBoy job status updates must emit the customer-visible status enum (section 5) and notify the user.

## 12. UNCLEAR items (quote)
- Which pricing is authoritative: `pricing.ts` (`cleaningTypes.deep.multiplier 1.75`, bedrooms +20/40/60/80...) or inline screen constants (car-type multiplier `1.15`, car-service `basePrice: 35`, office `basePrice: 149` etc.). Home flow total in code: `return basePrice + extrasPrice + footagePrice;` ignores type/beds/baths while UI badges say "+75%" and "+$20".
- Whether total shown to user includes tax: choose-cleaner includes 8% tax and $5 fee (`calculateTotal`), confirmation: `const platformFee = 50; const totalAmount = parseInt(params.cleanerPrice || '0') + platformFee;`.
- Meaning of cleaner `discount` (10/5/12%) and who sets cleaner price (`price: Math.round(baseEstimate * 0.90)`).
- Cleaner == ServiceBoy? bookings.tsx uses `serviceBoyId` and passes it to chat as `cleanerId`; booking flow selects a "cleaner" (`michael`, `james`...). No vendor is chosen in the booking flow (vendor assignment/"assign service boy" exists in vendorApi). UNCLEAR whether customer picks a service boy directly or a vendor assigns.
- Pay timing/method: "Pay after service completion" vs wallet/cards in profile vs `paymentMethod` in slice.
- Cancellation rules (fee/time window): none defined; chat mock mentions "reschedule through the app up to 24 hours before".
- Enterprise office/home custom quote follow-up: home `custom` footage proceeds to booking with surcharge 0 (no quote path); office enterprise opens quote modal.
- Booking time zone / real dates: schedule has no year; bookings store display strings (`'Today'`, `'Jan 20'`).
- `services.tsx` and `vendors.tsx` catalogs (₹ / $ different vendors: "VegaClean Pro" vs "SparkleClean Pro") conflict with the 3-flow parametric model.
