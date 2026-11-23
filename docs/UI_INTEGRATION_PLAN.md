# Plan — connecting the mobile app (UI) to the backend

Scope: replace the app's fake data and fake `setTimeout` "API calls" with real backend calls, **changing only what is required**.
Companion: [UI_REQUIREMENTS.md](./UI_REQUIREMENTS.md) (what the backend covers) · app repo `D:\Workspace\vega`.

## 1. Ground rules (to keep changes minimal)

1. **Only data and I/O lines change.** No restyling, no layout, no text, no navigation changes, no new screens.
2. **Map API data to the screen's existing field names.** The backend already returns the shapes the screens use, so screen state and JSX stay as they are.
3. **One step = one commit** on a branch `feature/ui-api-integration`, so any step can be reviewed or reverted alone.
4. **Reuse what exists:** `src/services/api.ts` (client + per-role API objects), the Redux slices and `useAuth`. Add a helper only when two or more screens need it.
5. **No new dependencies** unless a step cannot work without one (none are needed up to step 6).
6. **Backend changes only if a screen truly needs a field it does not get.**
7. After each step: type-check the app, walk the step's acceptance checklist on a device/emulator, then move on.
8. Screens whose backend does not exist yet stay on their mock data (listed in section 4) — nothing is half-wired.

## 2. Steps (in order — each needs the one before it)

| Step | What | App files touched | Backend used | Done when |
|---|---|---|---|---|
| **0** | **Run and connect** (no code): start the backend, set the app's API address, check it from the phone/emulator, create the first admin and the areas the sign-up forms need | `.env.local` (not committed) | `/health`, Swagger | The app can reach `…/api/v1/health` |
| **1** | **Connect and sign in.** API client: base URL, keep tokens, refresh on an expired token, correct `authApi` calls. Wire login, register, forgot-password and logout | `services/api.ts`, `utils/constants.ts`, `(auth)/login.tsx`, `(auth)/register.tsx`, `(auth)/forgot-password.tsx`, the 4 logout buttons (admin settings, vendor/service-boy/customer profile) | `/auth/*` | Real accounts of all 4 roles log in and land on their portal; wrong password and "vendor pending" show the server's message; logout works |
| **2** | **Reference lists + vendor onboarding.** Vendor sign-up and admin "Add New Vendor" read categories and areas from the server and submit for real | `(auth)/vendor-register.tsx`, `(admin)/add-vendor.tsx`, one small shared hook for the two lists | `GET /categories`, `GET /areas`, `POST /vendor/register`, `POST /admin/vendors` | A vendor applies, cannot log in, the admin creates another vendor and sees the credentials dialog with the real account |
| **3** | **Admin portal data.** Vendors list, vendor requests (list, detail, approve/reject), service requests (list, approve/reject), service boys, bookings | `(admin)/vendors.tsx`, `vendor-requests.tsx`, `vendor-request-detail.tsx`, `service-requests.tsx`, `service-boys.tsx`, `bookings.tsx` | `/admin/vendors`, `/admin/vendor-requests`, `/admin/service-requests`, `/admin/service-boys`, `/admin/bookings` | The step-2 application appears, can be approved or rejected with a reason, and the vendor can then log in |
| **4** | **Vendor portal.** Services list and on/off, add service request, my requests (resubmit), team list, change password, profile, Home dashboard and store switch, bookings (accept, reject, assign) | `(vendor)/services.tsx`, `add-service-request.tsx`, `my-service-requests.tsx`, `service-boys.tsx`, `change-password.tsx`, `profile.tsx`, `home.tsx`, `bookings.tsx` | `/vendor/*` | An approved vendor adds a service request, the admin approves it, it shows live; the dashboard shows real numbers |
| **5** | **Service-boy portal.** Home (online switch, stats), jobs (active/history, accept, decline, start navigation), profile | `(serviceBoy)/home.tsx`, `jobs.tsx`, `profile.tsx` | `/service-boy/*` | Online switch persists; jobs assigned by a vendor appear and can be accepted/declined |
| **6** | **Customer portal.** (6a) location + profile · (6b) pricing options and quote for the **home** flow · (6c) choose vendor · (6d) schedule slots + address · (6e) confirmation creates the booking · (6f) My Bookings · (6g) car and office flows | `(user)/location.tsx`, `profile.tsx`, `booking/home/*`, `choose-cleaner.tsx`, `schedule.tsx`, `confirmation.tsx`, `bookings.tsx`, then `booking/car/*`, `booking/office/*` | `/me/*`, `/pricing/*`, `/bookings/*`, `/vendors/:id/availability` | A customer books a home cleaning end to end and the vendor and service boy see it; status changes show in My Bookings |
| **7** | **Hardening and walkthrough.** Expired-token behaviour, network errors, loading states where a call was added, full four-role walkthrough, lint and type-check | only fixes found while testing | all | Written walkthrough passes on a device |

**Where we start: steps 0 and 1.** Every other step needs a signed-in session, and they are the smallest, lowest-risk changes.

## 3. How each screen will be changed (pattern)

```
before:  const [items] = useState(MOCK_ARRAY)           // or  setTimeout(() => fake success, 1500)
after:   const [items, setItems] = useState([])
         useEffect(() => { vendorApi.getServices().then(r => r.success && setItems(r.data)) }, [])
```
* Keep the screen's variable names, types, filters, search and styles untouched.
* Buttons that already have a handler keep it; the handler's fake `setTimeout` becomes the real call, keeping the existing success/failure `Alert` texts, with the server `message` shown on failure.
* Buttons that currently do nothing stay as they are unless the plan lists them (for example the vendors-list **Approve** button is wired; **Reject** stays because that screen has no reason box).
* Where a screen reads a field the API does not send (for example `businessType` on the vendor-request screens), add an optional-chaining guard (`?.`) so it does not crash — nothing more.

## 4. What stays on mock data (backend not built or no decision yet)

| Screen / feature | Reason |
|---|---|
| Admin Home dashboard, admin notifications, admin Settings fields | Backend not built (definitions pending, D8/D21) |
| Service-boy earnings, vendor "reviews"/"reports" | Backend not built (D17) |
| Customer chat, wallet, payment methods, offers, favourites, notifications | Backend not built |
| Customer cancel booking, payment | You said later (D4, D5) |
| "Skip" (guest) on the login screen | Decision pending (D10) — behaviour unchanged |
| Google / Facebook buttons | Backend for Google is ready; the app needs `expo-auth-session` and client ids — an optional later step |
| Customer `services.tsx` and `vendors.tsx` catalogues | Unclear if real features (D20); `vendors.tsx` can get a basic list later |
| Session kept after app restart | App has no storage library; in memory only (optional later: secure storage) |

## 5. Decisions needed before step 6 (customer booking flows)

1. **Option ids and prices:** the server owns them (home: `standard | deep | moveinout`, car sizes `sedan | suv | truck | van | luxury`, ...). The car and office screens must show the server's options instead of their own lists. OK to change them to read `GET /pricing/{category}`?
2. **"Choose Cleaner" becomes "Choose vendor":** the list shows vendors with their own prices (you decided the vendor assigns the service boy). The discount percentage on the cards goes away.
3. **Currency:** all remaining ₹ labels become $ (you decided USD).

## 6. Risks and how they are handled

| Risk | Mitigation |
|---|---|
| Access token lasts 10 minutes and the app never refreshed | Step 1 adds automatic refresh in the API client (one place) |
| Phone cannot reach `localhost` | Step 0 gives the correct address per target (emulator, phone on the same Wi-Fi, web) |
| Backend rejects what the screen allows (e.g. customer password of 4–7 characters is rejected, the screen allows 4+) | The server message is shown; no screen change — your decision was 8 characters |
| Screens crash on fields the API does not send | `?.` guards (section 3) |
| Large diffs | One step per commit; reviewable and revertible |

## 7. Test routine per step

1. Backend: `npm run dev` (database migrated, admin created).
2. App: `npx expo start`, open on emulator/phone/web.
3. Walk the step's "done when" checklist; check the server log and Swagger for the calls.
4. `npx tsc --noEmit` (and `npx expo lint` if available) in the app.
5. Commit the step.

## 8. Progress

| Step | Status | Notes |
|---|---|---|
| 0 Run and connect | Done | `.env.local` in the app repo (git-ignored) holds `EXPO_PUBLIC_API_URL`; per-target addresses are written inside it |
| 1 Connect and sign in | **Done** (branch `feature/ui-api-integration`, uncommitted) | Changed 9 files (about 117 lines added, 74 removed). Verified by running the app's own `api.ts` against the live backend: 19 checks passed, including login for each role, server error messages, automatic refresh of an expired access token, and three simultaneous calls sharing one refresh |
| 2 Reference lists + vendor onboarding | Next | |
| 3 – 7 | Not started | |

Step 1 notes: the customer sign-up screen now requires 8 characters (matching the server rule you chose); the 4 hard-coded demo accounts are gone, so use real accounts (the app README's "Demo Credentials" table is now outdated); the "Skip" (guest) button is unchanged.
