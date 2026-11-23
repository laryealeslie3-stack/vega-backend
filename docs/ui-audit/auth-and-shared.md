# Audit: auth screens, app shell, shared code, docs (D:\Workspace\vega)

Files read completely: login, register, forgot-password, _layout (auth), vendor-register (lines 1-680 incl. all logic/JSX; remainder is styles), app/index.tsx, app/_layout.tsx, useAuth.ts, api.ts, store/index.ts, hooks.ts, authSlice.ts, uiSlice.ts, constants.ts, helpers.ts, types/vendorRequest.ts, app.json, package.json, eas.json, README.md, FEATURES.md, PLATFORM_FEATURES.md, AGENTS.md, DESIGN_SYSTEM.md, docs/USER_PORTAL_FEATURES.md, components/ui (prop interfaces only). Total about 30 files.

KEY FACT: NO screen calls any API. `authApi`, `vendorApi`, `serviceBoyApi`, `adminApi` and `useAuth()` are never imported by any screen (grep over src confirmed; only useAuth.ts imports authApi). Logout in all portals (admin settings, serviceBoy/user/vendor profile) only does `dispatch(logout())`, with no API call and no navigation in the grep hit lines (not verified beyond that line; other agents cover those screens).

---------------------------------------------------------------
## 1. Login screen  (src/app/(auth)/login.tsx)

### Role selector
NONE. There is no role selector in the UI. FEATURES.md says "Multi-role login system with role selector (User, Admin, Vendor, Service Boy)", "Visual role cards", "Default selection: User portal", "Social login buttons (Google, Apple, Facebook)", "Error message display". The code has none of this (no role cards, no Apple, no inline error). The role is inferred from the email via a hardcoded table (see below). `useAuth.login(email, password, role)` accepts a role param and sends it to the API, but nothing passes one. The backend must therefore either (a) infer role from the account (what the UI implies) or (b) the client must be changed to send a role. UNCLEAR which; the UI form only has email + password.

Role ids used everywhere (type `UserRole` in authSlice.ts): `'admin' | 'serviceBoy' | 'vendor' | 'user' | null`. Exactly these strings (camelCase `serviceBoy`). constants.ts USER_ROLES: ADMIN 'admin', SERVICE_BOY 'serviceBoy', VENDOR 'vendor', USER 'user'.

### Fields
| Label | Placeholder | Required | Keyboard / props |
|---|---|---|---|
| "Email Address" | "Enter your email" | yes (empty check) | keyboardType="email-address", autoCapitalize="none", autoCorrect=false, textContentType="emailAddress", returnKeyType="next" -> focuses password |
| "Password" | "Enter your password" | yes | secureTextEntry toggled by eye icon, textContentType="password", returnKeyType="done" -> submits |
| "Remember me" checkbox | - | optional | local state `rememberMe` (default false). It is NEVER read: not sent, not stored. Pure decoration. |

Other UI text: title "Welcome Back", subtitle "Enter your details below", button "Sign in" (loading text "Signing in..."), "Don't have an account?" + button "Get Started" -> push `/(auth)/register`, link "Forgot your password?" -> push `/(auth)/forgot-password`, divider "Or sign in with", social buttons "Google" and "Facebook", card "Are you a service provider?" / "Apply to become a vendor" -> push `/(auth)/vendor-register`, header button "Skip".

### Validation and exact alert strings (all `Alert.alert('Error', ...)`)
1. `!email || !password` -> "Please enter email and password"
2. email (lowercased and trimmed) not in hardcoded table -> "Invalid email address"
3. password mismatch -> "Incorrect password"
(No email-format regex, no min length, on login. Note email is trimmed/lowercased only for lookup; the empty check uses the raw string, so "   " passes check 1 and then fails with "Invalid email address".)

Backend implication: three distinct error cases are shown today (unknown email vs wrong password vs missing fields). A real API will probably return one error; the UI string comes from `response.message` in useAuth (`loginFailure(response.message || 'Login failed')`) but login.tsx does not use useAuth, so there is no screen yet that shows an API error. UNCLEAR how the API error would be surfaced.

### Hardcoded mock credentials (login.tsx lines 23-28, also README "Demo Credentials")
| email | password | role | name |
|---|---|---|---|
| user@gmail.com | user | user | "User" |
| admin@gmail.com | admin | admin | "Admin" |
| vendor@gmail.com | vendor | vendor | "Vendor" |
| serviceboy@gmail.com | serviceboy | serviceBoy | "Service Boy" |

### Success behaviour (current mock)
`dispatch(setLoading(true))`, after 800 ms `loginSuccess({ user: { id:'1', email: emailLower, name, phone:'+1234567890', role }, token:'dummy-token' })` (user object shape = `{id, email, name, phone, role}`; `avatar?` optional in type). Then `router.replace` by role:
- user -> `/(user)/location`  (NOTE: location permission/selection screen first, not home)
- admin -> `/(admin)/home`
- serviceBoy -> `/(serviceBoy)/home`
- vendor -> `/(vendor)/home`
No token persistence anywhere (Redux memory only; no AsyncStorage/SecureStore installed; STORAGE_KEYS exist in constants but are unused). App restart = logged out. Note `setLoading(true)` is never reset on the failure paths because failure checks happen before it; on success loginSuccess resets it.

### Skip (guest)
"Skip" button (header) dispatches `loginSuccess({user:{id:'guest', email:'guest@vega.com', name:'Guest User', phone:'', role:'user'}, token:'guest-token'})` then `router.replace('/(user)/location')`. So the backend must support (or the client must be changed to handle) a guest/anonymous user with role `user`. UNCLEAR whether guests can book (no gating anywhere in this scope). Not mentioned in FEATURES.md; mentioned in USER_PORTAL_FEATURES.md ("Skip as guest option").

### Social login
Two buttons: "Google" (image https://www.google.com/favicon.ico) and "Facebook" (Ionicons logo-facebook). `TouchableOpacity` with NO onPress: they do nothing. No Apple button in code (FEATURES.md lists Apple). Packages for OAuth are not installed (see section 9).

### Forgot password link
push `/(auth)/forgot-password`.

---------------------------------------------------------------
## 2. Register screen  (src/app/(auth)/register.tsx)  (user/customer sign-up)

Title "Get started free.", subtitle "Free forever. No credit card needed." Header: back button (router.back), "Already have an account?" + "Sign in" (router.replace login).

### Fields
| Label | Placeholder | Required | Keyboard/props |
|---|---|---|---|
| "Your Name" | "Enter your full name" | yes | autoCapitalize="words", autoComplete="name" |
| "Email Address" | "Enter your email" | yes | keyboardType="email-address", autoCapitalize="none", autoComplete="email" |
| "Password" | "Create a password" | yes | secureTextEntry (eye toggle), autoComplete="password-new" |

- NO phone field. NO role choice (always a customer; no role chosen). NO confirm password. NO terms checkbox (only static text "By signing up, you agree to our Terms of Service and Privacy Policy" with non-pressable styled spans). NO OTP/verification.
- `authApi.register` signature expects `{ email, password, name, phone, role }` (phone required, role string) -> MISMATCH with the UI, which collects neither phone nor role. Backend must either make phone optional / default role 'user', or the UI must change. docs/USER_PORTAL_FEATURES.md lists Phone Verification (OTP), Email Verification, Terms acceptance as "needs to be built".

### Validation and exact strings
1. `!name || !email || !password` -> Alert "Error" / "Please fill in all fields"
2. `password.length < 4` -> Alert "Error" / "Password must be at least 4 characters"
(No email format check. No name length check.)
Password strength indicator (visual only, 3 dots): empty -> none; length < 4 "Weak" (#FF3B30); length < 6 "Medium"; else "Strong". Based on length only. Because min allowed is 4, a 4-5 char password is allowed as "Medium". Vendor register requires 6, so password rules DISAGREE between user (min 4) and vendor (min 6).

### Success
Mock only: sets isLoading, after 1500 ms `Alert.alert('Success', 'Account created successfully! Please login with your credentials.', [{text:'OK', onPress: () => router.replace('/(auth)/login')}])`. So registration does NOT auto-login: backend register response is not used to create a session; user is returned to Login. Button text "Sign up" / "Creating account...".

### Social
"Or sign up with" Google, Facebook: no onPress (no-op).

---------------------------------------------------------------
## 3. Forgot password  (src/app/(auth)/forgot-password.tsx)

Flow (2 states in one screen, no further screens):
1. Form state: lock icon, title "Forgot Password?", subtitle "No worries! Enter your email address and we'll send you a link to reset your password." One field "Email Address" (placeholder "Enter your email", keyboardType="email-address", autoCapitalize="none", autoComplete="email"). Button "Send Reset Link" ("Sending..."). Link "Back to Login" (router.replace login). Back arrow router.back().
2. Validation: empty -> Alert "Error" / "Please enter your email address"; regex `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` fails -> Alert "Error" / "Please enter a valid email address".
3. Mock: after 1500 ms sets `emailSent=true` (no API call). Success state: green mail icon, title "Check your email", text "We've sent a password reset link to\n{email}", button "Back to Login" (router.replace login), and "Didn't receive email? Resend" which sets emailSent=false then calls handleResetPassword again (re-validates, another 1500ms mock).
- The flow is LINK based ("password reset link"), not OTP. USER_PORTAL_FEATURES.md says it wants "Email/Phone OTP", "Reset Password Flow - New password entry screen", and POST /api/auth/verify-otp. DOC vs CODE DISAGREE.
- There is NO reset-password screen anywhere (no screen to open the link / enter new password / token). `authApi.resetPassword(token, password)` exists, `POST /auth/reset-password {token, password}`, but nothing calls it. The email link target (deep link scheme is `vegaoperation://` in app.json, web output static) is UNCLEAR: no route for it exists. Backend/email template must decide; app needs a new screen.
- Note: (vendor) has `change-password.tsx` (authenticated change password), not in my scope.
- The UI always shows success whatever the email, so backend should not reveal account existence (UI would show success either way) - but no error path in UI for API failure.

---------------------------------------------------------------
## 4. Vendor register (compact; analysed by someone else)  (src/app/(auth)/vendor-register.tsx)

4-step wizard, header "Become a Vendor", "Step N of 4", mock submit only (2000 ms, no API). Fields: Step1 Full Name*, Email*, Phone* (phone-pad), Password* (min 6). Step2 Business Name*, Business Description* (min 20 chars; counter shows "/500" but maxLength not enforced), Years in Business (number-pad, optional), License/Registration Number (Optional). Step3 service categories multi-select (hardcoded ids '1' Home Cleaning, '2' Office Cleaning, '3' Car Cleaning), min 1. Step4 serviceable areas multi-select (hardcoded ids '1'-'5': Manhattan NY 10001, Brooklyn NY 11201, Queens NY 11101, Bronx NY 10451, Staten Island NY 10301), min 1.
Exact errors: 'Please enter your full name'; 'Please enter a valid email address' (only checks `includes('@')`); 'Please enter a valid phone number' (length < 10); 'Password must be at least 6 characters'; 'Please enter your business name'; 'Please provide a description of at least 20 characters'; 'Please select at least one service category'; 'Please select at least one serviceable area'.
Success: Alert 'Application Submitted!' / 'Thank you for your interest in joining Vega! Our team will review your application and get back to you within 2-3 business days.' -> OK -> replace login. (Promise: 2-3 business day review => backend status `pending`.)
MISMATCH: `src/types/vendorRequest.ts` `VendorRegistrationFormData` expects businessType ('individual'|'company'|'partnership'), registrationNumber, gstNumber, address, city, state, pincode, logo, documents[], alternatePhone, serviceableAreas[], requestedServices[] (with price/duration) that the screen does NOT collect (no address, no documents upload, no business type, no services/prices). Screen's data: ownerName, email, phone, password, businessName, businessDescription, yearsInBusiness, licenseNumber, categoryIds[], areaIds[]. Areas are hardcoded NY areas (`city`, `state`, `zipCode`); the type uses `pincode` and `name`. `api.submitForApproval(documents: string[])` is POST /vendor/submit-approval, which is unrelated to the unauthenticated registration; there is no unauthenticated vendor-register endpoint in api.ts. Also "Already a vendor? Sign in" -> login.
Note vendor password is set at application time (so vendor account must exist in a pending state and login must be refused or flagged until approval - UI has no pending-login message; UNCLEAR).

---------------------------------------------------------------
## 5. Splash / redirect  (src/app/index.tsx) and root layout (src/app/_layout.tsx)

index.tsx: purple (#4d43fe) screen with white Vega logo, 3 animated loading dots, footer "Service Booking Platform" / "Version 1.0.0" (hardcoded; app.json version also 1.0.0). After a fixed 2500 ms timeout: if `isAuthenticated && user` (Redux memory) -> by `user.role`: user `/(user)/home` (NOTE: not `/(user)/location`, which is where login goes), admin `/(admin)/home`, serviceBoy `/(serviceBoy)/home`, vendor `/(vendor)/home`, default (role null) `/(auth)/login`; else `/(auth)/login`. Because there is no persistence, `isAuthenticated` is always false at cold start, so splash always goes to login. No token validation/refresh call at startup. FEATURES.md says splash has "Feature icons preview (Vendors, Bookings, Services)" and "VegaOperation - Service Booking Platform" branding: code has none of the feature icons.

_layout.tsx: Redux Provider, SafeAreaProvider, loads Space Grotesk (300-700) and Manrope (200-800) fonts, `SplashScreen.preventAutoHideAsync()`. Stack screens declared: index, (auth), (admin), (serviceBoy), (vendor). `(user)` is NOT declared in the root Stack (expo-router will auto-register it as a route group, so it works, but it is inconsistent). No route guard: any screen can be opened without auth (no role-protection). No AuthGuard / token check / deep-link handling. Backend note: no "get current user / me" endpoint is defined in api.ts, and startup has no way to restore a session.

(auth)/_layout.tsx: Stack, headerShown false, slide_from_right; screens login, register, vendor-register, forgot-password. No reset-password.

---------------------------------------------------------------
## 6. useAuth.ts: what the client EXPECTS from the backend

```
login(email, password, role: UserRole)  -> authApi.login(email, password, role || '')
  expects response.success && response.data = { user: User, token: string }
  User = { id: string, email: string, name: string, phone: string, role: 'admin'|'serviceBoy'|'vendor'|'user'|null, avatar?: string }
  on success: setAuthToken(token) (in-memory module variable), dispatch loginSuccess, router.replace by role:
     admin -> /(admin)/home, serviceBoy -> /(serviceBoy)/home, vendor -> /(vendor)/home,
     default (INCLUDING 'user') -> /(auth)/login   <- BUG/INCONSISTENCY: a 'user' role would bounce back to login; login.tsx sends user to /(user)/location
  on failure: loginFailure(response.message || 'Login failed')
logout(): authApi.logout() (POST /auth/logout, body {}), errors ignored; then setAuthToken(null), dispatch logout, replace /(auth)/login
getRedirectPath(role): same mapping (no 'user' case)
```
Important wire-format fact from `request()` in api.ts: the HTTP JSON body is wrapped. `request` does `const data = await response.json()` and returns `{ data, success: true }`, so `response.data` IS THE ENTIRE HTTP JSON BODY. Therefore the server must return `{ "user": {...}, "token": "..." }` at the top level (NOT `{success, data:{user,token}}` envelope; if the server sends an envelope, useAuth would see `response.data = {success, data:{...}}` and `response.data.user` would be undefined). Errors: non-2xx must carry JSON `{ "message": "..." }` (client does `throw new Error(data.message || 'An error occurred')`). A non-JSON body (e.g. 204 / empty) makes `response.json()` throw -> the call is reported as failure ("Unexpected end of JSON input"-style message). Thus even logout and every PATCH/DELETE must return a JSON body (e.g. `{}`), else client treats as failure. Auth header: `Authorization: Bearer <token>` once setAuthToken is called. Headers: Content-Type and Accept application/json. Body is only sent if truthy (`body ? JSON.stringify(body) : undefined`). No refresh-token handling: `authApi.refreshToken()` posts `{}` with the same bearer token (no refresh token field), and nothing calls it; no 401 interceptor.
Base URL: `process.env.EXPO_PUBLIC_API_URL || 'https://api.vegaoperation.com'` (no `/api` prefix and no version prefix; paths are as listed below, e.g. https://api.vegaoperation.com/auth/login). USER_PORTAL_FEATURES.md lists `/api/auth/...` paths (e.g. `/api/auth/refresh-token`) which DISAGREE with api.ts (`/auth/refresh`).
No timeout, no retry, no pagination envelope assumptions: list responses are untyped (`api.get(...)` returns `ApiResponse<unknown>`).

---------------------------------------------------------------
## 7. Complete endpoint table from src/services/api.ts

All responses/types are untyped (`unknown`) except where stated; `data` below refers to the request body. Paths are relative to API_BASE_URL. "Role" = which portal the function belongs to (the token's role should be enforced server-side). None are called by any screen today.

### authApi (public / any)
| # | Method | Path | Body / query | Role |
|---|---|---|---|---|
| 1 | POST | /auth/login | `{email, password, role}` (role is a string, `''` if falsy) | public |
| 2 | POST | /auth/register | `{email, password, name, phone, role}` | public |
| 3 | POST | /auth/logout | `{}` | any auth |
| 4 | POST | /auth/refresh | `{}` (uses bearer token) | any auth |
| 5 | POST | /auth/forgot-password | `{email}` | public |
| 6 | POST | /auth/reset-password | `{token, password}` | public |

### vendorApi (role vendor)
| # | Method | Path | Body / query |
|---|---|---|---|
| 7 | GET | /vendor/profile | - |
| 8 | PUT | /vendor/profile | `data` (unknown) |
| 9 | POST | /vendor/submit-approval | `{documents: string[]}` |
| 10 | GET | /vendor/locations | - |
| 11 | POST | /vendor/locations | `data` |
| 12 | PUT | /vendor/locations/:id | `data` |
| 13 | DELETE | /vendor/locations/:id | - |
| 14 | PATCH | /vendor/locations/:id/toggle | `{}` |
| 15 | GET | /vendor/services | - |
| 16 | POST | /vendor/services | `data` |
| 17 | PUT | /vendor/services/:id | `data` |
| 18 | DELETE | /vendor/services/:id | - |
| 19 | PATCH | /vendor/services/:id/toggle | `{}` |
| 20 | GET | /vendor/service-boys | - |
| 21 | POST | /vendor/service-boys | `data` |
| 22 | PUT | /vendor/service-boys/:id | `data` |
| 23 | DELETE | /vendor/service-boys/:id | - |
| 24 | GET | /vendor/bookings[?status=x] | query `status` (NOT url-encoded here) |
| 25 | GET | /vendor/bookings/:id | - |
| 26 | PATCH | /vendor/bookings/:id/accept | `{}` |
| 27 | PATCH | /vendor/bookings/:id/reject | `{reason}` |
| 28 | PATCH | /vendor/bookings/:bookingId/assign | `{serviceBoyId}` |
| 29 | GET | /vendor/dashboard | - |
| 30 | GET | /vendor/stats | - |

### serviceBoyApi (role serviceBoy)
| # | Method | Path | Body / query |
|---|---|---|---|
| 31 | GET | /service-boy/profile | - |
| 32 | PUT | /service-boy/profile | `data` |
| 33 | PATCH | /service-boy/status | `{isOnline: boolean}` |
| 34 | POST | /service-boy/location | `{latitude: number, longitude: number}` |
| 35 | GET | /service-boy/jobs/assigned | - |
| 36 | GET | /service-boy/jobs/completed | - |
| 37 | GET | /service-boy/jobs/:id | - |
| 38 | PATCH | /service-boy/jobs/:jobId/accept | `{}` |
| 39 | PATCH | /service-boy/jobs/:jobId/status | `{status}` (string; JOB_STATUS values: assigned, accepted, on_way, arrived, started, completed, cancelled) |
| 40 | PATCH | /service-boy/jobs/:jobId/start | `{}` |
| 41 | PATCH | /service-boy/jobs/:jobId/complete | `{signature?: string, notes?: string}` |
| 42 | POST | /service-boy/jobs/:jobId/photos/before | `{photoUrl: string}` (a URL string, i.e. the client must upload the image elsewhere first; no upload endpoint exists) |
| 43 | POST | /service-boy/jobs/:jobId/photos/after | `{photoUrl}` |
| 44 | POST | /service-boy/jobs/:jobId/notes | `{notes}` |
| 45 | POST | /service-boy/jobs/:jobId/issues | `{issue}` |
| 46 | GET | /service-boy/earnings | - |
| 47 | GET | /service-boy/earnings/history[?period=x] | query `period` |
| 48 | GET | /service-boy/stats | - |

### adminApi (role admin); query strings built with `buildQueryString` (skips undefined/null, encodeURIComponent on values; param names exactly as typed)
| # | Method | Path | Body / query |
|---|---|---|---|
| 49 | GET | /admin/dashboard | - |
| 50 | GET | /admin/activities | - |
| 51 | GET | /admin/users | `page, limit, search` |
| 52 | GET | /admin/users/:id | - |
| 53 | PATCH | /admin/users/:id/status | `{status}` |
| 54 | GET | /admin/vendors | `status, page, limit` |
| 55 | GET | /admin/vendors/pending | - |
| 56 | GET | /admin/vendors/:id | - |
| 57 | PATCH | /admin/vendors/:id/approve | `{}` |
| 58 | PATCH | /admin/vendors/:id/reject | `{reason}` |
| 59 | PATCH | /admin/vendors/:id/suspend | `{reason}` |
| 60 | PATCH | /admin/vendors/:id/reactivate | `{}` |
| 61 | GET | /admin/service-boys | `vendorId, page, limit` |
| 62 | GET | /admin/service-boys/:id | - |
| 63 | PATCH | /admin/service-boys/:id/status | `{status}` |
| 64 | GET | /admin/services | `categoryId, vendorId, status` |
| 65 | PATCH | /admin/services/:id/approve | `{}` |
| 66 | PATCH | /admin/services/:id/reject | `{reason}` |
| 67 | GET | /admin/categories | - |
| 68 | POST | /admin/categories | `data` |
| 69 | PUT | /admin/categories/:id | `data` |
| 70 | DELETE | /admin/categories/:id | - |
| 71 | GET | /admin/bookings | `status, vendorId, page, limit` |
| 72 | GET | /admin/bookings/:id | - |
| 73 | PATCH | /admin/bookings/:id/status | `{status}` |
| 74 | GET | /admin/complaints | `status, priority` |
| 75 | GET | /admin/complaints/:id | - |
| 76 | PATCH | /admin/complaints/:id/status | `{status, resolution?}` |
| 77 | GET | /admin/areas | - |
| 78 | POST | /admin/areas | `data` |
| 79 | PUT | /admin/areas/:id | `data` |
| 80 | PATCH | /admin/areas/:id/toggle | `{}` |
| 81 | GET | /admin/reports/bookings | `startDate, endDate` (required strings) |
| 82 | GET | /admin/reports/revenue | `startDate, endDate` |
| 83 | GET | /admin/reports/vendors | `vendorId?, startDate, endDate` |
| 84 | GET | /admin/settings | - |
| 85 | PUT | /admin/settings | `data` |

Total: 85 endpoints. Notes:
- There is NO `user` (customer) API group at all in api.ts: no endpoints for customer profile, services listing, bookings create/list/cancel, cleaners, addresses, wallet, chat, notifications, reviews, offers. The user portal endpoints exist only as a wish-list in docs/USER_PORTAL_FEATURES.md (`/api/...` paths). Another agent covers user-portal screens; the backend must define these from the screens.
- No `GET /auth/me`, no admin notifications endpoint (admin has a notifications screen), no vendor-register-application endpoint (public), no vendor change-password endpoint (vendor has change-password.tsx), no image upload endpoint, no admin add-vendor endpoint (admin has add-vendor.tsx; api only has approve/reject), no vendor-request detail via a separate endpoint beyond /admin/vendors/pending and /:id, no `service-requests` endpoints (admin/vendor screens `service-requests`, `add-service-request`, `my-service-requests`; types `AdditionalServiceRequest` exist but no api functions), no service-boy create/list-all endpoint for admin (admin add), no logout-all. (Counted from file names only; other agents verify the screens.)
- Admin "complaints" and "reports" endpoints exist in api.ts but I saw no admin screens named complaints/reports in the file list (admin screens: add-vendor, bookings, home, notifications, service-boys, service-requests, settings, vendor-request-detail, vendor-requests, vendors) = "api defined but no UI".

---------------------------------------------------------------
## 8. Store, constants, helpers, types (data shapes)

authSlice state: `{ user: User|null, token: string|null, isAuthenticated, isLoading, error }`; actions setLoading, loginSuccess({user, token}), loginFailure(string), logout, updateUser(Partial<User>), clearError. In-memory only (no redux-persist, though store ignores 'persist/PERSIST' actions - persist is not installed).
uiSlice: theme 'light'|'dark'|'system' (default 'system'), isDrawerOpen, toasts[{id,type:'success'|'error'|'warning'|'info',message,duration?}], isRefreshing, networkStatus 'online'|'offline' (default 'online'). Client-only; no backend.
store/index.ts reducers: auth, admin, serviceBoy, vendor, user, ui (other slices are covered by other agents).
constants.ts: API_BASE_URL (above); BOOKING_STATUS: pending, confirmed, assigned, in_progress, completed, cancelled; JOB_STATUS: assigned, accepted, on_way, arrived, started, completed, cancelled; VENDOR_STATUS: pending, approved, rejected, suspended; USER_ROLES (above); STORAGE_KEYS: '@auth_token', '@user_data', '@app_theme', '@is_onboarded' (unused); PAGINATION: DEFAULT_PAGE_SIZE 20, MAX_PAGE_SIZE 100 (unused; admin list endpoints take page/limit); TIME_FORMATS: DATE 'MMM DD, YYYY', TIME 'hh:mm A', DATETIME 'MMM DD, YYYY hh:mm A'.
Status vocab inconsistencies: BOOKING_STATUS has no `on_way`/`arrived` though FEATURES.md user "Booking status flow: Pending -> Confirmed -> Assigned -> On the Way -> Arrived -> In Progress -> Completed"; PLATFORM_FEATURES Booking status list = pending/confirmed/assigned/in_progress/completed/cancelled (matches constants). VendorListingRequest.status = 'pending'|'under_review'|'approved'|'rejected' (has `under_review`; VENDOR_STATUS has `suspended` but no `under_review`).
helpers.ts: formatCurrency(value, currency='USD') en-US (USD default, while docs/UI use rupee symbol "₹" in FEATURES.md: currency MISMATCH, USD vs INR; backend must settle currency; vendor-register areas are New York, i.e. US), formatNumber (K/M/B), formatRelativeTime ("Just now", "N min(s) ago", "N hour(s) ago", "N day(s) ago", else toLocaleDateString; accepts Date or ISO string => backend timestamps should be ISO 8601), truncateText, getInitials, isValidEmail regex `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` (only used by forgot-password logic duplicate; helper itself unused), isValidPhone regex `/^\+?[1-9]\d{9,14}$/` after removing spaces/hyphens (unused), generateId, debounce, capitalize, formatOrderStatus (snake_case -> Title Case).
types/vendorRequest.ts (shapes backend should return for vendor listing/approval): ServiceableArea {id, name, city, state, pincode?, coordinates?{lat,lng}, radius?(km)}; RequestedService {id, categoryId, categoryName, serviceName, description, price, duration(minutes), images?[]}; VendorContactInfo {ownerName,email,phone,alternatePhone?}; VendorBusinessInfo {businessName, businessType 'individual'|'company'|'partnership', registrationNumber?, gstNumber?, address, city, state, pincode, logo?, documents?[]}; VendorListingRequest {id, contactInfo, businessInfo, serviceableAreas[], requestedServices[], status 'pending'|'under_review'|'approved'|'rejected', submittedAt, reviewedAt?, reviewedBy?, rejectionReason?, notes?, vendorId?}; AdditionalServiceRequest {id, vendorId, vendorName, categoryId, categoryName, serviceName, description, price, duration, images?, serviceableAreaIds[], serviceableAreas[], status 'pending'|'approved'|'rejected', submittedAt, reviewedAt?, reviewedBy?, rejectionReason?, notes?, serviceId?}; ApprovedVendor {id, businessName, ownerName, logo?, rating, totalReviews, totalBookings, isVerified, joinedAt, services[], serviceableAreas[]}; ApprovedService {id, vendorId, vendorName, vendorLogo?, vendorRating, categoryId, categoryName, serviceName, description, price, duration, images[], serviceableAreaIds[], rating, totalBookings, isActive}; LocationSearchParams {city?, areaId?, areaName?, coordinates?{lat,lng}, categoryId?, serviceName?}; LocationBasedSearchResult {vendors[], services[], totalCount, location}; VendorRegistrationFormData; AdditionalServiceFormData {categoryId, categoryName, serviceName, description, price, duration, images?, serviceableAreaIds[]}. (Whether any screen uses these is for the other agents.)
components/ui (data shapes only): Avatar {source?: string (URL), name?, size?}; Badge {label, variant}; BannerCarousel (banners prop; see user home agent); ServiceCard {name, price: number, currency?}; Input {label, error, leftIcon, rightIcon}; ProgressBar progress 0-1; SelectableCard {title, description, badge, badgeColor}; SwipeableTabs {key,title}. These are presentational; they only reveal that avatars are image URLs and prices are numbers.

---------------------------------------------------------------
## 9. Native capabilities (package.json / app.json)

INSTALLED: expo ~57.0.27, expo-router, expo-location (~57.0.22), expo-clipboard, expo-web-browser, expo-linking, expo-constants, expo-device, expo-font, expo-image, expo-linear-gradient, expo-glass-effect, expo-splash-screen, expo-status-bar, expo-symbols, expo-system-ui, @expo/ui, @expo/vector-icons, react-native-gesture-handler, reanimated 4.5.1, worklets, safe-area-context, screens, react-native-web, @reduxjs/toolkit, react-redux, @react-navigation/native, @expo-google-fonts (manrope, space-grotesk).
app.json: name "VegaOperation", slug "VegaOperation", scheme "vegaoperation" (deep link base: vegaoperation://), android package `com.vegaoperation.app`, plugins only expo-router + expo-splash-screen; NO location permission strings/plugin config for expo-location (no `expo-location` plugin entry, no iOS NSLocation... infoPlist, no Android permissions array), NO iOS bundleIdentifier set, no notification config, no google-services file. owner "sintu009". eas.json: development/preview (APK) / production (app-bundle); `submit.production` empty.

NOT INSTALLED but UI/docs imply or explicitly require:
- Persistent/secure storage: @react-native-async-storage/async-storage, expo-secure-store (docs say High priority; needed for "Remember me", tokens, session restore).
- Social login / OAuth: expo-auth-session, expo-apple-authentication, @react-native-google-signin, Facebook SDK (expo-web-browser is installed and could support an auth-session flow but expo-auth-session is not).
- Push notifications: expo-notifications / FCM (docs: "Push notifications support" in README; FEATURES.md planned; PLATFORM_FEATURES Phase 6; device token registration endpoint is also missing in api.ts).
- Image/file upload: expo-image-picker, expo-file-system, expo-camera (service boy before/after photos, signature capture, vendor documents/logo, avatar upload, vendor service images).
- Maps/tracking: react-native-maps (live tracking, address picker, "service address with map"); expo-location IS installed (used by (user)/location per docs).
- Payments: react-native-razorpay / Stripe SDK (wallet, payment flow). Currency is unresolved (USD vs INR).
- Realtime chat: socket.io-client / firebase (chat screen exists as a simulation: "Auto-response simulation").
- Calendar (expo-calendar), biometrics (expo-local-authentication), signature canvas, PDF/invoice handling (share/print), expo-sms/linking for call (expo-linking is installed; Linking.openURL('tel:') possible).
- Redux persistence (redux-persist) though store config references persist actions.

---------------------------------------------------------------
## 10. Written requirement docs: extracted features and disagreements

### README.md
Features claimed: 4 portals (User, Vendor, Admin, Service Boy); role-based auth (User, Vendor, Admin, Service Boy); location-based service discovery; booking management; service pricing with all-inclusive rates; vendor registration and approval workflow; admin dashboard with analytics; "Push notifications support" (NOT implemented: no package, no code); Manrope font across all portals (code: Space Grotesk for admin/vendor/serviceBoy, Manrope for user). Demo credentials table (matches login.tsx). Colors: Admin #4d43fe, Vendor #34C759, User #022096 (constants.COLORS.user '#022096' matches; FEATURES.md says User accent #0891B2 cyan: DISAGREE; DESIGN_SYSTEM omits User portal and says Service Boy #F59E0B whereas COLORS.serviceBoy is '#FF9500': DISAGREE). Project tree lists (auth) with only login, register, vendor-register (forgot-password exists in code but is not in the tree); lists no user chat/location etc. Mentions Expo SDK 57, RN 0.86.3 (matches package.json).

### AGENTS.md
Tooling conventions only (use expo install, expo-router in src/app, lint/tsc before done). No product features.

### DESIGN_SYSTEM.md
Design tokens only (colors, Space Grotesk, header patterns, tab bar). Portal list: Admin, Vendor, Service Boy only (User portal absent). Says Space Grotesk; user portal code uses Manrope. No backend implications.

### FEATURES.md (stated features per portal; ✓ = visible in a screen file name, verify others with the portal agents)
Auth: multi-role login with role selector (NOT in code), Apple login (NOT in code), "Error message display" (code uses Alert only), splash feature icons (not in code).
User portal (customer): home-cleaning 4-step wizard (cleaning types Standard / Deep +75% / Move-In-Out +100%; bedrooms Studio,1-4,5+(Quote); bathrooms 1-4,5+(Quote); sq ft tiers Standard free, Large +₹500, Very Large +₹1,000, Estate +₹1,750, Custom Quote; add-ons Inside Oven +₹200, Fridge +₹200, Interior Windows +₹300, Laundry +₹250, Dishes +₹150, Inside Cabinets +₹350, Balcony +₹200, Light Organizing +₹400); choose cleaner (sort Price/Rating/Availability; badges Budget Friendly/Top Rated/Premium; slots; discount %; platform fee); schedule (7 days, slot counts per day, 9 AM-5 PM grid, address + "Use current location", special instructions); confirmation (booking ID with copy, summary, cleaner call/chat, payment summary service + platform fee, "What's Next": SMS, cleaner arrives, completed); services office/car; home (location selector, search, ACTIVE BOOKING card with live status/track/call, promo banners, popular services, why choose us); services screen (search, category chips, ratings, duration, Book Now); bookings (Active/Past tabs, Track, Call, Cancel, Rate & Review); profile (stats Total Bookings / Reviews Given / Member Since, Edit Profile, WALLET card with Add Money + transaction history, Personal Information, Saved Addresses, Payment Methods, notification preferences, Push/SMS/Email toggles, Language, Help Center/FAQs, Contact Support, Report an Issue, T&C, Privacy Policy, Logout).
Admin: dashboard (revenue + growth, bookings, vendors, services counts, needs-attention: pending vendors/open complaints, recent activity feed), bookings (search, filters All/Pending/Active/Done), vendors (search, filters All/Active/Pending/Inactive, approve/reject, add FAB), service boys (online count, filters, call/message/track, add FAB), notifications (types booking/vendor/complaint/payment/system, grouping Today/Yesterday/Older, mark all read, unread filter), settings (Profile, Push, Dark mode, Language, Admin Tools: User Management, Commission Settings, Analytics, Platform Settings; Support).
Vendor: dashboard (store online/offline toggle, quick pills Services/Bookings/Team/Reports/Reviews, Today/Week stats, rating card, recent bookings), bookings (filters with counts, Reject/Accept, assign service boy modal, Track), services (search, stats, toggle active, edit/delete, FAB), team (service boys), profile (Personal Info, Vehicle Info, Documents, Bank Details, Push, Service Area, Working Hours, Help, T&C, Logout).
Service Boy: dashboard (online toggle, earnings card, new job alert, performance tabs, upcoming jobs with distance), jobs (Active/History; Decline/Accept; Start Navigation), earnings (Today/Week/Month, Deliveries/Tips/Avg per order, breakdown Delivery Fee/Tips, payout available balance + Withdraw), profile.
Planned (unchecked): push notifications, real-time job tracking with maps, in-app chat, payment gateway, review and rating system, service area management with geofencing, multi-language, dark mode, analytics dashboard, report generation, promotions/discount system, referral program, scheduled/recurring bookings, subscription plans. API integration list unchecked: Authentication, Bookings CRUD, Vendors management, Service boys management, Payments, Notifications, Analytics.
FEATURES.md states currency in ₹ (rupees); helpers.formatCurrency default USD; vendor areas in New York: disagree.
FEATURES.md Service Boy earnings mentions "Deliveries, Tips, Delivery Fee" (delivery-style wording copied from a food app, but domain is cleaning). Vendor profile "Vehicle Information" similarly.
FEATURES.md Splash says "Space Grotesk" typography for whole app; README says Manrope.

### PLATFORM_FEATURES.md (requirements; all boxes unchecked, Phase 2 "Authentication" unchecked)
Vendor: register with required details, submit documents for admin approval, approval status view (pending/approved/rejected), edit profile, logo/images, contact info; multiple service locations with address, coordinates, radius, activate/deactivate, operating hours per location; service CRUD with price, duration, availability slots, activate/deactivate, assign to locations, images, category; bookings (view requests, details, accept, reject with reason, RESCHEDULE, CANCEL, history, filter by status/date/service); service-boy assignment (available list, assign, REASSIGN, availability, track progress, performance metrics); service boy management (add, edit, view, activate/deactivate, job history, ratings); reports and analytics (booking stats, revenue, service performance, service boy performance).
Service Boy: login, profile, online/offline; job dashboard (assigned, today's schedule, upcoming, history, PUSH for new assignments); job details (customer name/contact, address with MAP, date/time, instructions, notes, call/message); status: accept, on_way, arrived, started, completed, cancel with reason; documentation (before/after/completion photos, notes, issues, REQUEST ADDITIONAL SUPPORT); completion (mark completed, optional customer signature, CLOSE TICKET, REQUEST CUSTOMER REVIEW); earnings summary, history, ratings received, performance stats.
Admin: dashboard (totals of users/vendors/service boys, active bookings, revenue, recent activity, PLATFORM HEALTH indicators); user management (list, search/filter, details/activity, activate/deactivate, booking history); vendor management (list, pending, approve, reject with reason, suspend, reactivate, business details, services, performance); service boy management; service and category management (create/edit/delete categories, review listings, approve/reject, FEATURE/HIGHLIGHT services); booking and ticket management (filters by status/date/vendor/service, ESCALATIONS, CANCELLATION REPORTS, REFUND REQUESTS); complaints (view, ASSIGN for resolution, track, COMMUNICATE with parties, close); service areas (define, cities/zones, area settings, enable/disable); platform settings (app settings, COMMISSION RATES, BOOKING RULES, NOTIFICATIONS, PAYMENT SETTINGS); reports and logs (booking/revenue reports, AUDIT LOGS, EXPORT DATA, monitor performance).
Data models given: Vendor {id, businessName, ownerName, email, phone, address, documents[], status, rating, createdAt, updatedAt}; ServiceLocation {id, vendorId, name, address, coordinates, serviceRadius, operatingHours, isActive}; Service {id, vendorId, locationId, categoryId, name, description, price, duration, images[], availability, isActive}; ServiceBoy {id, vendorId, name, email, phone, avatar, status, isOnline, rating, completedJobs}; Booking {id, userId, vendorId, serviceId, serviceBoyId, status, scheduledDate, scheduledTime, address, notes, totalAmount, createdAt}; JobTicket {id, bookingId, serviceBoyId, status, beforePhotos[], afterPhotos[], notes, issues, startedAt, completedAt, customerSignature}.
Disagreements: PLATFORM_FEATURES lists only 3 portals (no User portal; the User/customer portal is not mentioned) while README/FEATURES list 4. Vendor-register collects no address/documents (doc wants documents, address). Vendor "service locations" (/vendor/locations) exists in api.ts and doc but the vendor screens (services, service-boys, bookings, profile, change-password, add-service-request, my-service-requests, home) have NO locations screen. Booking has no `vendorId`-level `locationId`. Platform doc's screen tree (dashboard.tsx, locations/, reports.tsx, users/, complaints.tsx, areas.tsx, reports.tsx) does not match the actual files (home.tsx etc.).

### docs/USER_PORTAL_FEATURES.md (written by "Kiro AI", dated November 2026)
Status legend: checkmark = built, red = "Not Implemented". Contains a backend endpoint wish-list under `/api/...` (see its section "Backend API Endpoints Needed"), which conflicts with api.ts paths (api.ts has NO user endpoints and no `/api` prefix):
Auth: POST /api/auth/login, register, logout, refresh-token (api.ts: /auth/refresh), forgot-password, verify-otp (not in api.ts), reset-password. User: GET/PUT /api/user/profile, DELETE /api/user/account. Services: GET /api/services, /services/:id, /services/categories, /services/pricing. Bookings: GET /api/bookings, /:id, POST, PUT /:id, DELETE /:id, POST /:id/cancel, /:id/reschedule. Cleaners: GET /api/cleaners, /:id, /:id/availability, /:id/reviews. Addresses CRUD. Payments: POST /api/payments/initiate, /verify, GET /history; wallet GET /api/wallet/balance, POST /api/wallet/add-money. Chat: GET /api/chats, /chats/:id/messages, POST messages, WebSocket /ws/chat. Notifications: GET, PUT /:id/read, DELETE /:id. Reviews: POST /api/reviews, GET /my-reviews, PUT /:id. Offers: GET /api/offers, POST /api/offers/apply, GET /api/referral/code, /api/referral/stats.
Auth section needs: API integration, social OAuth (Google/Facebook), biometric login, token refresh/auto-logout on expiry, secure storage (expo-secure-store), better error messages; registration: phone OTP verification (High), email verification (Medium), T&C acceptance (High), privacy policy link, optional avatar upload; forgot password: OTP, reset-password screen, strength indicator (note: register already has a strength indicator); location permission screen (persist location, reverse geocoding, manual entry).

### Documented but NO UI (from the docs; verified against file list only - other agents confirm screens)
Actual user-portal files: booking/(car|home|office)/*, choose-cleaner, confirmation, schedule, bookings, chat/[cleanerId], home, location, profile, services, vendors. Not present as screens: saved addresses, wallet / add money / transaction history, payment methods, payment/checkout/gateway, notifications (user), reviews and ratings (write review, review history), search screen and filters, offers/coupons/apply coupon, referral, help center/FAQ, support chat/tickets, report an issue (user), live tracking map, service progress tracking, chat list, settings (language, dark mode, notification settings), edit profile, account deletion, change password (user), OTP verification (phone/email), reset-password screen, biometric login, invoice download, reschedule, cancel booking (user), recurring bookings, referral, favorites. FEATURES.md profile lists Wallet / Saved Addresses / Payment Methods as menu items (they may be menu rows leading nowhere: verify with user-profile agent).
Admin/other: complaints screen and reports screen (APIs exist, no screens), user management screen (/admin/users API + FEATURES "User Management" menu; no `users.tsx`), commission settings, service areas management screen, categories management screen, vendor "service locations" screen, vendor reports screen and reviews screen (FEATURES quick pills "Reports", "Reviews"), service boy "Support", refunds, audit logs, data export, platform health.
Backend service-boy flows with API but unclear UI: photo upload, signature, notes, issue report (serviceBoy has only home/jobs/earnings/profile).

---------------------------------------------------------------
## 11. Biggest inconsistencies / UNCLEAR list

1. Login has no role selector: backend must determine role from the account. `authApi.login` sends `role` (or `''`); useAuth is unused. UNCLEAR if server should accept/ignore `role`.
2. Login response shape: client needs top-level `{user:{id,email,name,phone,role,avatar?}, token}` (no `{success,data}` envelope). Errors `{message}` with non-2xx; all responses must be JSON (even empty `{}`).
3. useAuth redirects role 'user' to /(auth)/login (no user case) while login.tsx sends user to /(user)/location and splash sends user to /(user)/home.
4. Register UI collects only name, email, password; api.register needs phone + role. No OTP/email verification; password min 4 (user) vs 6 (vendor).
5. Forgot password is link based; no reset-password screen or deep link route exists; docs want OTP + verify-otp endpoint.
6. Social login (Google, Facebook) is buttons only; Apple is documented but absent; no OAuth packages/endpoints.
7. "Remember me" and "Skip" (guest) semantics unspecified: remember me not wired; guest token 'guest-token' with fake id 'guest'.
8. No persistence/refresh: token only in memory; refresh endpoint takes empty body. No refresh token concept in client.
9. API base path: client has no `/api` prefix; docs use `/api/...` and `/auth/refresh-token`. api.ts has 85 endpoints for vendor/serviceBoy/admin but NONE for customers (user portal) and none for photo upload, notifications, OTP, locations by users, chat, wallet.
10. Vendor registration: screen data does not match `VendorRegistrationFormData`; areas hardcoded to New York with zipCode; categories hardcoded ids '1','2','3'; no public submit endpoint; password supplied pre-approval.
11. Currency: ₹ in docs/FEATURES, USD in helpers.formatCurrency and US areas.
12. Doc color/font disagreements (User #0891B2 vs #022096; Service Boy #F59E0B vs #FF9500; Space Grotesk vs Manrope).
13. app.json lacks location permission configuration though expo-location is installed; no bundle identifier for iOS.
14. Root Stack does not register `(user)`; no auth guards on any portal route group.
