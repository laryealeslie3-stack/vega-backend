# Vega Backend — Documentation

| Document | What it answers | Audience |
|---|---|---|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | What are the parts, how do they talk, how is it deployed, which decisions were made and why, which best practices apply | Developers, reviewers, technical stakeholders |
| [DESIGN.md](./DESIGN.md) | API conventions and error codes, roles, authentication and token design, data model, domain rules (vendor, service request, booking, pricing), database-function conventions, configuration | Developers, API consumers (mobile team) |
| [WORKFLOWS.md](./WORKFLOWS.md) | Step-by-step sequence diagrams of every main flow, status mapping between roles, admin operations, developer and release workflow | Everyone |
| [UI_REQUIREMENTS.md](./UI_REQUIREMENTS.md) | Every mobile screen's needs and whether the backend covers them (done / partial / pending / needs a decision) | Product owner, developers |
| [APP_API_BACKLOG.md](./APP_API_BACKLOG.md) | What the latest `vega` app still needs from the backend (done / pending, by phase) and the app-side fixes | Product owner, developers |
| [UI_API_GUIDE.md](./UI_API_GUIDE.md) | **Screen-by-screen integration guide**: each screen's endpoints, parameters, real response examples, how the data fills the UI, state management, error handling, `api.ts` helper gaps | Frontend developers |
| [generated/api-types.ts](./generated/api-types.ts) | **Generated** TypeScript types of every request and response | Frontend developers |
| [generated/endpoints.md](./generated/endpoints.md) | **Generated** list of all endpoints | Developers |
| [generated/database.md](./generated/database.md) | **Generated** tables, ER diagrams per domain, views and function catalogue | Developers |
| [ui-audit/](./ui-audit) | Raw findings from reading each screen (exact fields, messages, mock data) | Developers |

Reading order for a newcomer: ARCHITECTURE → WORKFLOWS → DESIGN, then the generated references when you need detail.

## Keeping the documents current

* `generated/*` come from the real code and a real, migrated database: run **`npm run docs:gen`** after changing routes or migrations (it takes about 10 seconds and needs no setup).
* The three hand-written documents describe decisions and flows; update them when a flow or a rule changes.
* `UI_REQUIREMENTS.md` is updated each time a screen's backend support changes.
* Live API documentation is always available at `/docs` (Swagger UI) and `/docs/json` (OpenAPI).
* Diagrams use [Mermaid](https://mermaid.js.org); they render on GitHub, GitLab and in VS Code (Markdown preview).

## Glossary (terms used consistently across all documents)

| Term | Meaning |
|---|---|
| **Customer** | A person who books services. Role value `user` |
| **Vendor** | A business that provides services and employs service boys. Role `vendor` |
| **Service boy** | A vendor's field worker who performs the jobs. Role `serviceBoy` |
| **Admin** | Platform operator. Role `admin` |
| **Portal** | The part of the mobile app for one role |
| **Category** | A kind of service: Home, Office, Car Cleaning (`home`, `office`, `car` slugs for bookable flows) |
| **Service area** | A place (city/neighbourhood) vendors can serve; may have coordinates and a radius |
| **Option** | One selectable choice in a booking flow (a cleaning type, a car size, an extra...) with a price and text |
| **Platform default** | The admin-set price and text of an option |
| **Override** | A vendor's own price/text for an option, or switching it off |
| **Quote** | The server-computed price of chosen options, per vendor |
| **Booking** | A customer's order for a vendor at a time slot; has a status and a code `VOP########` |
| **Slot** | A bookable time window of a day (default 09:00–17:00, no 13:00) |
| **Job** | A booking as seen by its assigned service boy |
| **Service request** | A vendor's proposal to add a service, approved by an admin |
| **Migration** | A numbered SQL file in `db/migrations`, applied in order |
| **`fn_*` / `v_*`** | Database functions and views — the only way the API touches data |
