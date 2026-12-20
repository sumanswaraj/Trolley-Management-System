# API contract

POST routes accept JSON up to 32 KiB. The manager-only import endpoint accepts up to 1 MiB. UI routes use an HttpOnly, SameSite=Strict session cookie; secure cookies are enabled for HTTPS deployments. Sessions expire after eight hours. Cross-origin browser mutations are rejected. Login uses salted scrypt hashes. Readers use a separate HMAC identity without UI sessions.

| Route                      | Method | Purpose / permission                                                                                                                         |
| -------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| /api/health                | GET    | Database health check                                                                                                                        |
| /api/login                 | POST   | username, password                                                                                                                           |
| /api/logout                | POST   | End current session                                                                                                                          |
| /api/me                    | GET    | Current authenticated user                                                                                                                   |
| /api/state                 | GET    | Plant masters/fleet, all open movements, recent history and permitted audit snapshot                                                         |
| /api/users                 | GET    | Admin: metadata only, no password fields                                                                                                     |
| /api/users                 | POST   | Admin supplies username, name, password (12+ characters) and a required role. Creating an Admin also requires confirmAdmin=true              |
| /api/users/deactivate      | POST   | Admin: id; revoke sessions, retain history                                                                                                   |
| /api/locations             | POST   | Admin/Supervisor: id, name, external boolean                                                                                                 |
| /api/products              | POST   | Admin/Supervisor: id, name, category, unit (default pcs)                                                                                     |
| /api/trolleys              | POST   | Admin/Supervisor: id, type, capacity, unit (default pcs), location                                                                           |
| /api/locations/:id/label   | GET    | Authenticated SVG QR encoding LOC: followed by the location ID                                                                               |
| /api/scan?code=            | GET    | Authenticated asset or tag lookup returns id. Location QR lookup returns kind=location and id. Ambiguous codes return 409.                   |
| /api/trolleys/:id/label    | GET    | Authenticated: SVG QR encoding the exact trolley ID                                                                                          |
| /api/movements             | POST   | Authenticated, scoped source: trolley, destination, product or null, batch, qty, expected (epoch ms), version, key, optional exceptionReason |
| /api/movements/:id/approve | POST   | Independent permitted approver; optional reason, required for exceptions                                                                     |
| /api/movements/:id/reject  | POST   | Independent permitted approver; optional reason                                                                                              |
| /api/movements/:id/receive | POST   | Authenticated, scoped destination; In Transit -> Received                                                                                    |
| /api/policies              | GET    | Admin/Supervisor: enforcement, routes, compatibility; scopes visible to Admin                                                                |
| /api/policies/settings     | POST   | Admin: enforce_routes, enforce_categories, scope_operations booleans                                                                         |
| /api/policies/categories   | POST   | Admin/Supervisor: trolley_type, category                                                                                                     |
| /api/policies/routes       | POST   | Admin/Supervisor: source, destination, category, requires_quality boolean                                                                    |
| /api/policies/scopes       | POST   | Admin: user_id, location, can_depart, can_receive booleans                                                                                   |
| /api/history               | GET    | Authenticated: paged movements                                                                                                               |
| /api/audit                 | GET    | Admin/Supervisor: paged audit                                                                                                                |
| /api/reports/summary       | GET    | Authenticated: requested/received/rejected counts and request-to-receipt duration                                                            |
| /api/readers               | GET    | Admin: reader/tag metadata and latest observations, no credentials                                                                           |
| /api/readers               | POST   | Admin: id, name, location; credential returned once                                                                                          |
| /api/readers/rotate        | POST   | Admin: id; new credential returned once, old credential invalidated                                                                          |
| /api/readers/deactivate    | POST   | Admin: id; preserves observations                                                                                                            |
| /api/tags                  | POST   | Admin: tag, trolley; conflicting reassignment is denied                                                                                      |
| /api/reader-events         | POST   | HMAC reader identity: eventId, tag, observedAt; see READER_INTEGRATION.md                                                                    |

History/audit query parameters: limit (1–100; default 50), before (exclusive ID cursor), from/to (inclusive epoch milliseconds), trolley (exact ID). Responses contain items and nextCursor. No nextCursor means the matching history has ended. Summary queries accept from/to; default is the last 30 days. Daily grouping is UTC and the mean duration includes approval wait.

Location changes only after receipt. Capacity mismatches are rejected. Outside destinations, quality routes and policy exceptions wait for independent approval. Exception approvals require a reason. Scoped operations are enforced by the service when enabled. See PLANT_POLICY.md for the current approval-role matrix and default enforcement semantics.

Mutations execute in transactions. Unique request keys deduplicate matching movement retries and reject different payload reuse. Trolley versions reject stale commands. A partial unique index prevents simultaneous open movements. Reader events are deduplicated separately and never modify movement state.

Errors return error plus requestId with 400, 401, 403, 404, 409, 413, 415, 429 or 503 status as applicable. No operational-history deletion endpoint exists. SQL triggers protect history/request snapshots and audit rows; infrastructure owners can still modify database files.

Current UI roles include Admin, Plant Manager, Supervisor, Operator, Quality User, Store User. Location permissions restrict mutations; fleet visibility remains plant-wide. SSO, data visibility scopes and multi-stage approvals are not implemented.

## Plant operations

Plant Managers share Supervisor permissions. The existing reader and user administration endpoints remain Admin only.

| Route                       | Method | Purpose                                                                                                                                                                                                                                                                               |
| --------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| /api/masters/import         | POST   | Managers preview or commit a batch of 1–500 rows. Supply kind (locations, products or trolleys), mode (create or upsert), rows with string field values and commit=false. For commit=true send the same input with the returned reviewToken. Check applied and counts for row errors. |
| /api/masters/edit           | POST   | Managers edit type, capacity, active status or a JPEG photo with the current trolley version. Reactivation requires inspection.                                                                                                                                                       |
| /api/asset-photo            | GET    | Fetch the asset photo by id.                                                                                                                                                                                                                                                          |
| /api/trolleys/status        | POST   | Managers set a stationary asset to Maintenance, Operational or Inactive.                                                                                                                                                                                                              |
| /api/products/details       | POST   | Managers update part and packaging metadata by id.                                                                                                                                                                                                                                    |
| /api/locations/area         | POST   | Managers assign a plant area by id.                                                                                                                                                                                                                                                   |
| /api/inspections            | POST   | Managers and Quality Users inspect a stationary product and batch at a specific asset version.                                                                                                                                                                                        |
| /api/movements/{id}/correct | POST   | Independent approvers request correction with a reason. Resubmit with revision set to the original request ID.                                                                                                                                                                        |
| /api/deadlines              | GET    | List arrival, holding and return deadlines.                                                                                                                                                                                                                                           |
| /api/follow-up              | POST   | Raise an alert, verify a load or mark a personal notice read. Managers can send reminders. Managers and Quality Users can acknowledge, resolve or reopen alerts. A different reviewer must resolve a load mismatch.                                                                   |
| /api/reports/data           | GET    | Supply kind and optional format (csv, xlsx or pdf). Omit format for JSON. Kinds include daily, history, exceptions, locations, products, utilization, returns, outside, overdue, pm and analytics.                                                                                    |

History and movement downloads accept q, trolley, from, to, location, product, operator, state, movement_type and movementType (destination group). Audit accepts q, trolley (entity), operator, action, from and to. Report timestamps are UTC. The movement request accepts optional returnDue for a future external return, movement_type, remarks, revision and completed. Immediate receipt applies only to policy-compliant routes with both location permissions.

## Station scans

Read the location QR through `GET /api/scan?code=LOC%3A...`. For the next asset, send its QR or tag with `GET /api/scan?code=...&station=...`, using the registered location ID as station. The server returns the asset ID and action (depart or receive), plus the movement ID for a receipt. Lookup does not write a movement.

Include `station` in the departure request. A station departure cannot also confirm arrival. For a receipt, send both `station` and `scannedTrolley` (the resolved asset ID) alongside the judgement to the returned movement's receive endpoint. The server rechecks the station, version, state and permissions when saving. Existing manual requests can omit the station fields. Movement history includes the receiver's name when available.
