# Trolley Management Software server installation

The server runs the authenticated Node application against a persistent MongoDB database. The HTML preview and the Windows and Node demo launchers use sample records. Keep those downloads off the production server.

## Prepare a staging installation first

1. Use Node.js 24 or the included Dockerfile. Provide a dedicated database on an authenticated MongoDB replica set or Atlas deployment. Restrict access to the application network, require TLS and grant the application account read/write and index creation on that database only. Back up existing records. This release uses collections prefixed with `st_`. Migrating an earlier system requires a reviewed mapping and a restore drill.
2. In the server ZIP, copy `.env.example` to `.env`. In the Git checkout, copy `.env.production.example` instead. Restrict the file to the service owner or inject variables from a secret manager. Existing process environment variables take precedence. Fill in `MONGODB_URI`, `MONGODB_DB` and a unique random `ADMIN_PASSWORD` for the first launch. Keep `SECURE_COOKIE=true`. Set a separate stable `DEVICE_ENCRYPTION_KEY` if using signed readers. Store that key separately from database backups.
3. Run `npm ci --omit=dev --ignore-scripts`, then `npm run start:production` under a service manager. This command loads the private .env and refuses startup without MongoDB settings and secure session cookies. Serve the loopback port through an HTTPS reverse proxy that preserves Host, enforces rate and body limits, and restricts network access. The app uses root-relative paths. Assign it a dedicated hostname.
4. Alternatively, set `TROLLEY_DOMAIN` and run `docker compose -f compose.yaml -f compose.production.yaml up --build -d` for the bundled Caddy HTTPS proxy. This requires a hostname and certificate issuance. The base compose file alone is for local use.
5. Check the startup event for `"storage":"mongodb"`, verify `GET /api/health` and sign in through HTTPS as `admin`. Bootstrap runs once. Changing the environment password does not change an existing account. Create individual accounts, verify a second administrator and retire shared credentials. Back up the database and test restoring it with sessions revoked.

## Access and locations

- Admins manage users, location grants, policies and reader credentials. Use named accounts and grant the minimum required role. Deactivating a user revokes their sessions.
- A new production MongoDB installation starts with **Restrict operations by assigned location** enabled. Existing installations retain their settings. Check **Plant rules** and assign departure and receipt rights by location before giving operators access. Admins bypass location restrictions. Signed-in users can view fleet and location records across the plant. These grants control operations, not visibility across separate tenants.
- In **Locations → Add location** register a stable ID for each bay or station. A shared parking area can use one ID and a bay capacity. For exact bay tracking, give each bay its own ID. Add the products and assets, choose each initial location and complete commissioning checks.
- Generate labels through **QR label** in Locations or Trolley fleet. Print the labeled sheet or download the QR graphic as SVG. Location labels encode `LOC:` followed by the location ID. Keep that prefix reserved for locations. Trolley and bin codes use the permanent asset ID.
- **Scan QR / tag** displays the location inventory or the asset record. A location scan in **Move / scan** sets the destination for review. Departure removes the asset from on-site occupancy. The source remains its last confirmed location until receipt. Only a confirmed receipt adds it to the destination. QR codes identify records and confer no access rights.

## Record movements at a station

1. Print one location QR for each existing location and attach it at the physical handover point. Use unique IDs even if two stations have similar names. Print the asset QR once for each trolley or bin.
2. Open **Station scan**. Scan the source location QR, then the trolley QR or its assigned tag. Confirm the station shown on screen, choose the destination and enter the load and expected arrival. Only **Record movement** saves the departure. A pending request stays at the source until approved.
3. At the destination, scan that location QR and the trolley. The server looks up its one open movement and checks the destination and user permissions. The receiver verifies the load and confirms the arrival. A wrong station, missing permission or pending approval blocks the action. Use the existing exception, hold or rejection process if there is a discrepancy.
4. The station stays selected for the next trolley. Use **Change station** when moving to a different point. The station applies to this workflow on this device. Sign out on shared devices. The app also retains the manual movement workflow for authorized users.
5. Check **Movement history** for the movement number, route, requester, dates and receiver. Scans are inputs to an operator-confirmed record. They do not provide continuous physical tracking or proof that a label was scanned on site.

## Integration with other modules

Use the authenticated HTTP API in docs/API.md. Use stable record IDs, never display names as keys. The existing identity model uses named accounts and eight-hour sessions. Coordinate the identity provider, account mapping and role boundaries with the other module before connecting it. There is no preconfigured SSO or generic machine token. Keep credentials server-side. Do not grant other modules write access to the collections.

- Authenticate with `POST /api/login` over HTTPS, retain the secure session cookie, check `GET /api/me` and sign out using `POST /api/logout`. Use a separate cookie jar per identity. The browser API expects same-origin requests.
- Read `GET /api/state` for locations, trolleys and active movements. Join on trolley ID and location ID. Separate in-transit assets from parked stock. Use `GET /api/scan?code=LOC%3AASM-01` for a location lookup.
- Use the movement API with a fresh idempotency key per operation and the current asset version. Reuse the same key and payload for retries after a lost response. Refresh after conflicts and preserve independent approval and receipt checks. Reader events have their own signed interface in docs/READER_INTEGRATION.md.

Before go-live, test denied actions with unassigned accounts, approval separation, session revocation, duplicate retries, real phone scans, printed label readability, backups and integration behavior against staging. Set alerts for errors and backup failures. Review docs/OPERATIONS.md and docs/MONGODB.md.
