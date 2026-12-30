# API endpoint catalogue

> Generated from the live OpenAPI spec by `npm run docs:gen` — do not edit by hand.
> 197 endpoints. Interactive version: `/docs` (Swagger UI). Base path `/api/v1` unless shown otherwise.

## Coupons

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/coupons` | Public | Coupons shown to everyone |
| `GET` | `/api/v1/me/coupons` | Bearer | Coupons I can still use |

## Payments

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/bookings/{id}/pay` | Bearer | Pay my booking by card |
| `POST` | `/api/v1/bookings/{id}/payment/check` | Bearer | Ask Stripe whether my booking is paid, and return the booking |
| `GET` | `/api/v1/payments/config` | Public | Can customers pay by card? |
| `POST` | `/api/v1/payments/webhook` | Public | Messages from Stripe |

## Places

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/places/position` | Public | Position of a typed place |
| `GET` | `/api/v1/places/search` | Public | Address suggestions while typing |

## Notifications

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/notifications` | Bearer | My notifications (newest first) |
| `PATCH` | `/api/v1/notifications/{id}/read` | Bearer | Mark one as read |
| `POST` | `/api/v1/notifications/read-all` | Bearer | Mark everything as read |
| `GET` | `/api/v1/notifications/unread-count` | Bearer | Number for the bell badge |

## Chat

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/bookings/{id}/block` | Bearer | Is this chat blocked? |
| `PUT` | `/api/v1/bookings/{id}/block` | Bearer | Block the other side of the chat, or take it back |
| `GET` | `/api/v1/bookings/{id}/messages` | Bearer | Messages of a booking (oldest first) |
| `POST` | `/api/v1/bookings/{id}/messages` | Bearer | Send a message |

## Reports

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/reports` | Bearer | Report a chat, a booking or a review |

## Uploads

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/files/{id}` | Public | Download an uploaded file (public; the id is unguessable) |
| `POST` | `/api/v1/uploads` | Bearer | Upload an image or PDF |
| `DELETE` | `/api/v1/uploads/{id}` | Bearer | Delete one of my uploads |

## Admin: Payments

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/vendor-balances` | Bearer | What Vega owes each vendor, or the vendor owes Vega |
| `POST` | `/api/v1/admin/vendors/{id}/settle` | Bearer | Record that the balance with a vendor was paid |

## Admin: Coupons

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/coupons` | Bearer | All coupons and how often they were used |
| `POST` | `/api/v1/admin/coupons` | Bearer | Add a coupon |
| `DELETE` | `/api/v1/admin/coupons/{id}` | Bearer | Delete a coupon |
| `PUT` | `/api/v1/admin/coupons/{id}` | Bearer | Change a coupon |

## Admin: Flow Steps

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/flow-steps/{category}` | Bearer | Get booking flow configuration for a category |
| `POST` | `/api/v1/admin/flow-steps/{category}` | Bearer | Add a new booking flow step |
| `PUT` | `/api/v1/admin/flow-steps/{category}/reorder` | Bearer | Reorder booking flow steps |
| `DELETE` | `/api/v1/admin/flow-steps/{id}` | Bearer | Delete a booking flow step |
| `PATCH` | `/api/v1/admin/flow-steps/{id}` | Bearer | Update a booking flow step |

## Admin: Settings

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/admin/banners` | Bearer | Add a home page banner (at most 4) |
| `DELETE` | `/api/v1/admin/banners/{id}` | Bearer | Delete a banner and its picture |
| `PUT` | `/api/v1/admin/banners/{id}` | Bearer | Change the picture of a banner |
| `GET` | `/api/v1/admin/dashboard/stats` | Bearer | Home screen figures (totals, today, last 7 days, revenue, growth) |
| `GET` | `/api/v1/admin/settings` | Bearer | Platform settings |
| `PUT` | `/api/v1/admin/settings` | Bearer | Update platform settings (send only what changes) |
| `GET` | `/api/v1/admin/taxes` | Bearer | Sales tax of each city |
| `PUT` | `/api/v1/admin/taxes` | Bearer | Set the sales tax of a city |

## Admin: Reports

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/reports` | Bearer | Reports of customers, vendors and service boys |
| `PATCH` | `/api/v1/admin/reports/{id}/close` | Bearer | Close a report |

## Auth

Register, login (email + Google), token refresh, password reset

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/auth/change-password` | Bearer | Change password (signs out all sessions) |
| `POST` | `/api/v1/auth/forgot-password` | Public | Email a customer a password reset code |
| `POST` | `/api/v1/auth/google` | Public | Log in with Google (customers) |
| `POST` | `/api/v1/auth/login` | Public | Log in with email and password |
| `POST` | `/api/v1/auth/logout` | Public | Log out (revokes the refresh-token session) |
| `POST` | `/api/v1/auth/refresh` | Public | Exchange a refresh token for a new session |
| `POST` | `/api/v1/auth/register` | Public | Register a customer account |
| `POST` | `/api/v1/auth/reset-password` | Public | Set a new password using the emailed code |

## Me

Current user profile, preferences and push tokens

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/me` | Bearer | Current user |
| `PUT` | `/api/v1/me` | Bearer | Update profile |
| `POST` | `/api/v1/me/delete` | Bearer | Delete my account for good |
| `POST` | `/api/v1/me/device-tokens` | Bearer | Register a push-notification device token |
| `POST` | `/api/v1/me/device-tokens/remove` | Bearer | Stop push notifications on this device (when logging out) |
| `PUT` | `/api/v1/me/preferences` | Bearer | Update notification preferences |

## Catalog

Public browsing for customers: categories, areas, services, vendors

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/areas` | Public | List active service areas |
| `GET` | `/api/v1/banners` | Public | Banners of the customer home page, in order |
| `GET` | `/api/v1/banners/{id}/image` | Public | Picture of a banner |
| `GET` | `/api/v1/categories` | Public | List active categories |
| `GET` | `/api/v1/services` | Public | Search services |
| `GET` | `/api/v1/services/{id}` | Public | Service details |
| `GET` | `/api/v1/support` | Public | How to reach support |
| `GET` | `/api/v1/vendors` | Public | List approved vendors |
| `GET` | `/api/v1/vendors/{id}` | Public | Vendor details (customer Vendors screen) |

## Customer

Customer extras: saved location, saved addresses, enterprise office quote requests

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/me/addresses` | Bearer | My saved addresses (default first) |
| `POST` | `/api/v1/me/addresses` | Bearer | Add an address |
| `DELETE` | `/api/v1/me/addresses/{id}` | Bearer | Delete an address |
| `PUT` | `/api/v1/me/addresses/{id}` | Bearer | Edit an address (or make it the default) |
| `GET` | `/api/v1/me/favorites/vendors` | Bearer | My favourite vendors |
| `DELETE` | `/api/v1/me/favorites/vendors/{id}` | Bearer | Remove a vendor from my favourites |
| `PUT` | `/api/v1/me/favorites/vendors/{id}` | Bearer | Add a vendor to my favourites (safe to repeat) |
| `GET` | `/api/v1/me/location` | Bearer | The saved location and the service area it falls in |
| `PUT` | `/api/v1/me/location` | Bearer | Save the device location (after the permission is granted) |
| `GET` | `/api/v1/me/stats` | Bearer | Profile screen numbers |
| `GET` | `/api/v1/quote-requests` | Bearer | My quote requests |
| `POST` | `/api/v1/quote-requests` | Bearer | Request a custom quote (enterprise office) |

## Bookings

Customer booking flow: prices, slots, quote, place and view bookings

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/availability` | Public | Time slots of a day for a service, or for a category at a location |
| `GET` | `/api/v1/bookings` | Bearer | My bookings (Upcoming / Previous tabs) |
| `POST` | `/api/v1/bookings` | Bearer | Place a booking |
| `GET` | `/api/v1/bookings/{id}` | Bearer | Booking details |
| `PATCH` | `/api/v1/bookings/{id}/cancel` | Bearer | Cancel my booking |
| `PATCH` | `/api/v1/bookings/{id}/reschedule` | Bearer | Move my booking to another time slot |
| `POST` | `/api/v1/bookings/{id}/review` | Bearer | Rate a completed booking |
| `POST` | `/api/v1/bookings/coupon` | Bearer | The price of a booking with a coupon |
| `POST` | `/api/v1/bookings/quote` | Public | Price a booking and list the vendors that can do it |
| `GET` | `/api/v1/pricing/{category}` | Public | Options and prices for a booking flow (home / car / office) |
| `GET` | `/api/v1/pricing/{category}/flow` | Public | Booking flow steps configuration for a category |
| `GET` | `/api/v1/services/{id}/pricing` | Public | A vendor service's own options and prices |
| `GET` | `/api/v1/vendors/{id}/availability` | Public | Time slots of a vendor for a day (schedule screen) |
| `GET` | `/api/v1/vendors/{id}/pricing/{category}` | Public | A vendor's own options, prices and descriptions for a category |
| `GET` | `/api/v1/vendors/{id}/reviews` | Public | A vendor's reviews |
| `GET` | `/api/v1/vendors/{id}/reviews/summary` | Public | Rating average and how many 1-5 star reviews a vendor has |

## Vendor: Pricing

Per-vendor prices, descriptions and included lists that override the platform defaults

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/vendor/pricing/{category}` | Bearer | My options for a category (platform defaults with my overrides) |
| `PUT` | `/api/v1/vendor/pricing/{category}` | Bearer | Set several options at once (price and/or on-off) |
| `DELETE` | `/api/v1/vendor/pricing/{category}/{key}` | Bearer | Go back to the platform default for one option |
| `PUT` | `/api/v1/vendor/pricing/{category}/{key}` | Bearer | Set my price / description / included list / duration for one option, or switch it off |

## Vendor: Bookings

Vendor Bookings screen: list, accept, reject, assign service boy

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/vendor/bookings` | Bearer | My bookings (optionally by status) |
| `GET` | `/api/v1/vendor/bookings/{id}` | Bearer | Booking details |
| `PATCH` | `/api/v1/vendor/bookings/{id}/accept` | Bearer | Accept a pending booking (pending → confirmed) |
| `PATCH` | `/api/v1/vendor/bookings/{id}/assign` | Bearer | Assign a service boy (confirmed → assigned) |
| `GET` | `/api/v1/vendor/bookings/{id}/assignable-service-boys` | Bearer | Service boys for the Assign dialog, marked available or busy |
| `PATCH` | `/api/v1/vendor/bookings/{id}/cash-received` | Bearer | The customer paid this completed booking in cash |
| `PATCH` | `/api/v1/vendor/bookings/{id}/reject` | Bearer | Reject a pending booking |
| `GET` | `/api/v1/vendor/bookings/counts` | Bearer | Counts for the filter chips (All / Pending / Confirmed / ...) |

## Vendor

Vendor registration and the vendor portal (profile, locations, services, service boys)

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/vendor/change-password` | Bearer | Change password (signs out all sessions) |
| `GET` | `/api/v1/vendor/dashboard` | Bearer | Home screen: stats + recent bookings |
| `GET` | `/api/v1/vendor/documents` | Bearer | My documents (licence, insurance ...) |
| `POST` | `/api/v1/vendor/documents` | Bearer | Attach a document |
| `DELETE` | `/api/v1/vendor/documents/{id}` | Bearer | Remove a document |
| `GET` | `/api/v1/vendor/earnings` | Bearer | My earnings (completed bookings) |
| `GET` | `/api/v1/vendor/locations` | Bearer | List my service locations |
| `POST` | `/api/v1/vendor/locations` | Bearer | Add a service location |
| `DELETE` | `/api/v1/vendor/locations/{id}` | Bearer | Remove a location |
| `PUT` | `/api/v1/vendor/locations/{id}` | Bearer | Update a location radius |
| `PATCH` | `/api/v1/vendor/locations/{id}/toggle` | Bearer | Activate / deactivate a location |
| `GET` | `/api/v1/vendor/profile` | Bearer | My vendor profile |
| `PUT` | `/api/v1/vendor/profile` | Bearer | Update my vendor profile |
| `POST` | `/api/v1/vendor/register` | Public | Submit a vendor application |
| `GET` | `/api/v1/vendor/reviews` | Bearer | Reviews of my store |
| `GET` | `/api/v1/vendor/service-boys` | Bearer | List my service boys |
| `POST` | `/api/v1/vendor/service-boys` | Bearer | Create a service boy |
| `DELETE` | `/api/v1/vendor/service-boys/{id}` | Bearer | Delete a service boy (only if no job history) |
| `GET` | `/api/v1/vendor/service-boys/{id}` | Bearer | Service boy details |
| `PUT` | `/api/v1/vendor/service-boys/{id}` | Bearer | Update a service boy (or deactivate) |
| `GET` | `/api/v1/vendor/service-boys/{id}/location` | Bearer | A service boy's last known location (the Track button) |
| `GET` | `/api/v1/vendor/service-requests` | Bearer | My service requests (My Service Requests screen) |
| `POST` | `/api/v1/vendor/service-requests` | Bearer | Submit a new service for admin approval (Add New Service screen) |
| `GET` | `/api/v1/vendor/service-requests/{id}` | Bearer | Service request details |
| `POST` | `/api/v1/vendor/service-requests/{id}/resubmit` | Bearer | Resubmit a rejected request |
| `GET` | `/api/v1/vendor/services` | Bearer | List my live services |
| `DELETE` | `/api/v1/vendor/services/{id}` | Bearer | Delete a service (only when it has no bookings) |
| `PUT` | `/api/v1/vendor/services/{id}` | Bearer | Edit a live service (name, description, price, duration, areas) |
| `GET` | `/api/v1/vendor/services/{id}/pricing` | Bearer | Option prices of one of my services |
| `PUT` | `/api/v1/vendor/services/{id}/pricing` | Bearer | Change the price and the option prices of one of my services |
| `PATCH` | `/api/v1/vendor/services/{id}/toggle` | Bearer | Switch a service on / off |
| `GET` | `/api/v1/vendor/stats` | Bearer | Stat cards of the Home screen |
| `PATCH` | `/api/v1/vendor/store-status` | Bearer | Open / close the store (the Home screen switch) |

## Service Boy

Service-boy portal: profile, online switch, location, jobs

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/service-boy/earnings` | Bearer | My finished jobs and their value (Earnings screen) |
| `GET` | `/api/v1/service-boy/jobs/{id}` | Bearer | Job details |
| `PATCH` | `/api/v1/service-boy/jobs/{id}/accept` | Bearer | Accept a new job (button: Accept) |
| `PATCH` | `/api/v1/service-boy/jobs/{id}/cash-received` | Bearer | The customer paid this completed job in cash |
| `PATCH` | `/api/v1/service-boy/jobs/{id}/complete` | Bearer | Complete the job (in_progress → completed) |
| `PATCH` | `/api/v1/service-boy/jobs/{id}/decline` | Bearer | Decline a new job (button: Decline) |
| `PATCH` | `/api/v1/service-boy/jobs/{id}/start` | Bearer | Start the job (arrived → in_progress) |
| `PATCH` | `/api/v1/service-boy/jobs/{id}/status` | Bearer | Progress the job: on_way → arrived → in_progress |
| `GET` | `/api/v1/service-boy/jobs/assigned` | Bearer | Active jobs (Active tab) |
| `GET` | `/api/v1/service-boy/jobs/completed` | Bearer | Finished jobs (History tab: completed and cancelled) |
| `POST` | `/api/v1/service-boy/location` | Bearer | Send the device location |
| `GET` | `/api/v1/service-boy/profile` | Bearer | My profile (Profile screen) |
| `PUT` | `/api/v1/service-boy/profile` | Bearer | Edit my profile |
| `GET` | `/api/v1/service-boy/reviews` | Bearer | Reviews customers left for my jobs |
| `GET` | `/api/v1/service-boy/stats` | Bearer | Home screen stats |
| `PATCH` | `/api/v1/service-boy/status` | Bearer | Go online / offline (Home screen switch) |

## Admin: Vendors

Review, approve, reject, suspend vendors

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/vendor-requests` | Bearer | Vendor applications (VendorListingRequest shape) |
| `GET` | `/api/v1/admin/vendor-requests/{id}` | Bearer | Vendor application details |
| `PATCH` | `/api/v1/admin/vendor-requests/{id}/approve` | Bearer | Approve an application (same as approving the vendor) |
| `PATCH` | `/api/v1/admin/vendor-requests/{id}/reject` | Bearer | Reject an application (reason required) |
| `GET` | `/api/v1/admin/vendors` | Bearer | List vendors |
| `POST` | `/api/v1/admin/vendors` | Bearer | Create a vendor account with a temporary password |
| `GET` | `/api/v1/admin/vendors/{id}` | Bearer | Vendor details |
| `PATCH` | `/api/v1/admin/vendors/{id}/approve` | Bearer | Approve a vendor |
| `PATCH` | `/api/v1/admin/vendors/{id}/reactivate` | Bearer | Reactivate a suspended vendor |
| `PATCH` | `/api/v1/admin/vendors/{id}/reject` | Bearer | Reject a vendor (reason required) |
| `PATCH` | `/api/v1/admin/vendors/{id}/suspend` | Bearer | Suspend an approved vendor |
| `GET` | `/api/v1/admin/vendors/pending` | Bearer | Vendors awaiting review |

## Admin: Catalog

Categories, service areas and service approvals

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/areas` | Bearer | List all service areas |
| `POST` | `/api/v1/admin/areas` | Bearer | Create a service area |
| `DELETE` | `/api/v1/admin/areas/{id}` | Bearer | Delete a service area |
| `PUT` | `/api/v1/admin/areas/{id}` | Bearer | Update a service area |
| `PATCH` | `/api/v1/admin/areas/{id}/toggle` | Bearer | Activate / deactivate a service area |
| `GET` | `/api/v1/admin/categories` | Bearer | List all categories (including inactive) |
| `POST` | `/api/v1/admin/categories` | Bearer | Create a category |
| `DELETE` | `/api/v1/admin/categories/{id}` | Bearer | Delete a category (only if it has no services) |
| `PUT` | `/api/v1/admin/categories/{id}` | Bearer | Update a category |
| `GET` | `/api/v1/admin/service-requests` | Bearer | List service requests |
| `GET` | `/api/v1/admin/service-requests/{id}` | Bearer | Service request details |
| `PATCH` | `/api/v1/admin/service-requests/{id}/approve` | Bearer | Approve a service request |
| `PATCH` | `/api/v1/admin/service-requests/{id}/reject` | Bearer | Reject a service request (reason required) |
| `GET` | `/api/v1/admin/services` | Bearer | List live services |

## Admin: Pricing

Platform default options: prices, descriptions, included lists, durations, example car models

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/pricing/{category}` | Bearer | Platform options of a category, including switched-off ones |
| `PUT` | `/api/v1/admin/pricing/{category}/{key}` | Bearer | Create or edit a platform option (price, label, description, included list, duration, example models) |

## Admin: Bookings

All bookings (read-only)

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/bookings` | Bearer | All bookings |
| `GET` | `/api/v1/admin/bookings/{id}` | Bearer | Booking details |
| `PATCH` | `/api/v1/admin/bookings/{id}/cancel` | Bearer | Cancel a booking (admin) |
| `PATCH` | `/api/v1/admin/bookings/{id}/complete` | Bearer | Mark a booking completed (admin) |
| `PATCH` | `/api/v1/admin/bookings/{id}/reassign` | Bearer | Reassign a booking to another service boy or vendor (admin) |
| `PATCH` | `/api/v1/admin/bookings/{id}/restart` | Bearer | Restart a booking (admin) |
| `GET` | `/api/v1/admin/bookings/counts` | Bearer | Booking counts per status (filter chips) |
| `GET` | `/api/v1/admin/quote-requests` | Bearer | Enterprise office quote requests (newest first) |
| `PATCH` | `/api/v1/admin/quote-requests/{id}/status` | Bearer | Mark a quote request as new, contacted or closed |

## Admin: People

Customers and service boys

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/admin/service-boys` | Bearer | List service boys (all vendors) |
| `GET` | `/api/v1/admin/service-boys/{id}` | Bearer | Service boy details |
| `PATCH` | `/api/v1/admin/service-boys/{id}/status` | Bearer | Set a service boy status (active / inactive / suspended) |
| `GET` | `/api/v1/admin/users` | Bearer | List customers |
| `GET` | `/api/v1/admin/users/{id}` | Bearer | Customer details |
| `PATCH` | `/api/v1/admin/users/{id}/status` | Bearer | Suspend / reactivate a customer |

## System

Health check

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/health` | Public | Liveness + database check |

