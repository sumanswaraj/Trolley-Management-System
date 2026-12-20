# Smart Trolley Management System

Version 0.4.0 is a runnable full-stack plant pilot with a responsive UI, authenticated Node.js API, MongoDB or SQLite storage, configurable plant policies and a signed reader-observation interface. Code is separated into views, controllers, services, validation, security, database access and versioned migrations.

## Server installation

[Download the server ZIP](https://github.com/sumanswaraj/Trolley-Management-System/raw/refs/heads/offline-downloads/Smart-Trolley-Server.zip) · [Production setup and module integration](docs/PRODUCTION.md)

The server ZIP includes the MongoDB configuration template, application source, lockfile and HTTPS deployment files. Start with `npm run start:production`. Review grants in Plant rules. New production databases require assigned location rights for operator movements.

## Offline downloads

[Download the HTML preview, Windows x64 package or Node.js package](https://github.com/sumanswaraj/Trolley-Management-System/tree/offline-downloads). The self-contained test launches with sample data in memory. Closing it discards changes. For persistent use, follow the installation steps below.

To rebuild and verify all three downloads on Linux, install development dependencies, Chromium for Playwright, curl, zip and unzip. Run `npm run build:offline`. Outputs and SHA-256 checksums go to `dist/offline`.

## Upload plant records

Open **Configure → Bulk upload** as an Admin, Plant Manager or Supervisor. Download a CSV template for locations, products or assets. Examples are in [sample-csv](sample-csv). Use up to 500 rows per file and register locations before importing assets.

Choose **Load columns**, check the mapping, then select **Preview import**. Existing IDs are protected by default. Select **Update matching IDs** to edit metadata while keeping blank fields unchanged. Review the proposed changes before selecting **Apply import**. A row error or stale preview prevents the entire batch from being applied. Newly registered assets need a passing commissioning check.

## Locations and QR labels

Use **Locations → Add location** for each physical station or bay. Select a location to see the assets there, arriving and departed. The initial location comes from asset registration. Receipt confirms a new location. **QR label** on Trolley fleet and Locations opens a printable label and an SVG download. Scan a location using **Scan QR / tag**, or use the camera on **Move / scan** to set the destination. A location code starts with `LOC:`. Scanning alone never changes inventory.

### Record a handover

Open **Station scan** at the source. Scan the location label once, then the trolley label. Select the next location and confirm departure. At the destination, scan its location label and the same trolley, then confirm receipt. The app matches both actions to one movement number. The station stays selected for the next trolley until you switch stations or leave the workflow. This works with any locations in Plant setup. The existing manual flow is still available.

## Movements and reports

- Each Kanban column opens and closes from its heading. Each column shows up to four compact cards. **Show more** reveals full details and any remaining assets within that column. **Show less** returns to the compact view. On Overview, hover, click or tap a fleet slice or movement day to inspect counts. The legend also works with a keyboard.
- The header **Refresh** button and switching views preserve departure entries during the current session. A changed trolley requires review before submission. Use **Discard draft** to start again. A full browser reload or sign-out clears the draft.
- **User management** requires an explicit role and a separate confirmation for Admin access.

- **Movement history** displays ten records per page. Use **More filters** to narrow by date, operator, location, asset, product, movement type or state. CSV, Excel and PDF include all matching rows within the export limits.
- **Reports** includes daily movements, history, exceptions, fleet utilization, occupancy, batches, overdue assets, outside plant, returns, maintenance and analytics. The date range applies to requests. Arrival and return performance use actual receipt dates. Current plant reports show the live snapshot. For more than 2,000 PDF rows or 20,000 movement requests, narrow the date range.
- **Scan QR / tag** shows the current load, recent receipts and inspection results. Managers can edit an asset or put it into maintenance. **Alerts** includes issue review, product mismatches and personal notifications. Reminders appear in the app.
- Back up the database and configuration before updating. SQLite migration 006 applies on startup. MongoDB uses the same workflows with native collections and transactions.

## Connected private demo

Open https://smart-trolley-demo.swarajminiscience199.chatgpt.site and sign in with the same ChatGPT account. The demo uses a persistent hosted D1 database and 24 sample trolleys. Switch sample roles in the demo toolbar to try independent approvals. It uses managed Site identity; sample actors are not real production logins. Real reader provisioning and user administration remain in the full Node installation. The hosting adapter source is included under deploy/hosted-demo.

## Run on Windows, Linux or macOS

1. Install Node.js 24 or later.
2. Copy .env.example to .env. Set a unique ADMIN_PASSWORD with at least 12 characters.
3. Run `npm ci --omit=dev --ignore-scripts` to install the pinned dependencies.
4. Run `node --env-file=.env server.mjs`. On Windows, you can double-click start-windows.cmd; it installs production dependencies if missing.
5. Open http://127.0.0.1:8080 and sign in as admin with your configured password.
6. Add locations and products in Plant setup. Register a trolley or bin and complete its commissioning check. Create named accounts for operators and independent reviewers.
7. Configure compatibility, routes and location rights in Plant rules before enabling enforcement.

ADMIN_PASSWORD bootstraps the first account only; changing it after initial setup does not reset an existing password. Reader provisioning additionally requires DEVICE_ENCRYPTION_KEY; manual/QR workflows work without it.

## Choose storage

With both MongoDB variables empty the Node app uses `data/trolley.sqlite`. To use MongoDB, set `MONGODB_URI` in your private `.env` before starting the app. The URI must point to a replica set or Atlas cluster with a dedicated database. The optional `MONGODB_DB` overrides the database name. See [MongoDB setup and testing](docs/MONGODB.md). Startup logs the selected backend. Changing storage does not migrate existing data.

## Included features and packages

- Responsive desktop navigation and phone trolley cards; fleet search and shared state.
- Named users, salted scrypt passwords, server permissions, sessions, deactivation and session revocation.
- Capacity units, trolley/product compatibility, allowed routes, quality release and location-scoped operations.
- Transactional departures, independent approvals, reasoned exceptions and physical receipt confirmation.
- Idempotent requests, version conflicts, one-open-movement protection, retained movement history and append-only audit.
- Camera QR scanning with native detection and self-hosted jsQR fallback; USB/manual IDs; QR labels generated by qrcode.
- Per-reader HMAC credentials, encrypted secrets, tag mappings, observation history, rotation/revocation and replay deduplication.
- Paged histories, complete movement CSV export and reports based on real events.
- Docker/Compose, Windows launcher, backup script, integration/browser tests, formatting checks, CI and operational documentation.

The original supplied demo is preserved as public/prototype.html for reference. It is not served by the operational app, so its simulated roles/CDN scripts cannot run within an authenticated workspace.

## Plant operations

SQLite applies migration 005 automatically. Back up the SQLite database before upgrading. Existing assets keep their status. Newly registered assets, including those created by API clients, stay inactive until a supervisor or administrator submits a passing inspection through `POST /api/operations` with action `inspect`. Trolleys require label, wheels, brake, frame, slots and clean. Bins require label, body and clean. Each value must be `OK` or `NG`.

- Use Scan QR / tag to find an asset by ID, camera or registered tag. Confirm unloading only after removing the entire load.
- A failed daily inspection opens a repair ticket and blocks movement. A label-only fault on an active asset generates a re-tag alert. Verify the displayed inspection criteria against the manufacturer's standards before use.
- Supervisors or administrators take repair jobs and enter work and test results. The reporter accepts or reopens a repair. After two hours a supervisor or administrator can verify it. A technician cannot sign off their own work. Job photos are compressed and stored in the selected database, visible to signed-in plant users.
- Set a preventive maintenance interval in days at registration or in Maintenance. Work blocks departures once started. Independent sign-off by a manager or Quality User schedules the next cycle. The monthly report groups work by UTC due month.
- Plant rules defaults to unlimited transit and 2% receipt tolerance. Review these settings before rollout. Holds require a Quality User or administrator. Rejection creates a return request for independent approval. A loaded faulty asset needs an available matching spare at the receiving location.
- Daily check progress uses the browser's local date. The hosted D1 demo has a separate frontend and schema and does not include these Node features.

## Workflow

Identify a trolley, choose destination and declare the load. Policy-compliant internal departures begin immediately. Outside, quality and exception requests wait for independent approval. Operational location changes only after receipt is confirmed. Reader observations are evidence of scans and do not silently move trolleys. See docs/PLANT_POLICY.md and docs/READER_INTEGRATION.md for configuration and physical-integration boundaries.

## Validation

Run `npm ci --ignore-scripts` for development tooling, then:

    npm run check
    npm run format:check
    npm test
    npx playwright install chromium
    npm run test:browser
    npm run test:load

Browser tests support CHROMIUM_EXECUTABLE_PATH when using an existing compatible browser. See docs/VALIDATION.md for measured results and their limits.

## Deployment and recovery

Set ADMIN_PASSWORD in .env and run `docker compose up --build -d` for a local pilot. The database persists in the trolley-data volume. The supplied port is localhost-only. The additional compose.production.yaml/deploy.Caddyfile template supports HTTPS on a confirmed DNS hostname. Follow docs/OPERATIONS.md for deployment, monitoring, backups and restore drills. Back up the reader wrapping key separately from the database.

Use a single app instance with SQLite. MongoDB requires a replica set or a compatible managed deployment. PostgreSQL/HA, managed SSO/MFA/password recovery, durable offline device queues, physical RFID drivers and production rollout require further implementation/validation. No enterprise SLA is claimed. See docs/ARCHITECTURE.md, docs/API.md and IMPLEMENTATION_PLAN.md for the remaining release work.
