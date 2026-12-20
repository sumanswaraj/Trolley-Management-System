# MongoDB storage

Use Node.js 24+ with a MongoDB 8 replica set or Atlas cluster that supports transactions. The application uses the official driver and keeps users, sessions, plant data, movements, inspections, jobs, photos, policy settings, reader observations and audit entries in native collections prefixed with `st_`.

## Connect an installation

1. Back up the current database. Use a dedicated, empty database for this version. Older MongoDB schemas, SQLite files and the hosted D1 demo are separate. No records are imported automatically.
2. Give an application account read and write access to that database, including index creation. Use TLS, restrict network access, and store the connection string in a private environment variable or ignored `.env`. Never commit the URI. Use driver-compatible percent encoding for credentials.
3. Set `MONGODB_URI` to the replica set or Atlas connection string. Include the database in the URI or specify `MONGODB_DB`. The names test, local, admin and config are reserved here. Set `ADMIN_PASSWORD` for the first startup and keep `DEVICE_ENCRYPTION_KEY` stable if using readers.
4. Run `npm ci --omit=dev --ignore-scripts` and `node --env-file=.env server.mjs`. Check the startup log for `"storage":"mongodb"`, check `GET /api/health`, and sign in. An invalid MongoDB configuration stops startup. Both MongoDB variables must be empty to use SQLite.
5. Use MongoDB backups or Atlas snapshots. The SQLite backup script only covers SQLite. Restore the matching reader encryption key separately.

Each API request reads a snapshot. Mutations serialize on a shared counter inside a majority-committed transaction. This keeps fleet-wide limits consistent across app processes but limits write throughput. Unique indexes protect request keys, sessions and active movements. The app only appends audit and reader event records. For database-level tamper protection use restricted collection permissions and independent immutable backups. Login throttling is per process.

## Local test

Use an isolated development machine with Docker. This single-node replica set has no authentication and binds the published port to loopback. Keep production data and credentials out of it.

```sh
docker run -d --name trolley-mongo --ulimit nofile=16384:16384 -p 127.0.0.1:27030:27017 mongo:8.0 --replSet rs0 --bind_ip_all
docker exec trolley-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
docker exec trolley-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary'
```

Wait for the last command to return true. For a Node process on the host, use this example in `.env`.

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27030/trolley?directConnection=true&replicaSet=rs0
```

For Docker Compose, use an address reachable from the app container. Loopback inside that container refers to the app itself.

## Automated checks

Run `npm ci --ignore-scripts` and install Playwright Chromium. Use a disposable replica set for the following commands. Tests create and drop randomly named databases starting with `trolley_test_`. The ordinary production URI is ignored by test fixtures. File migration and backup checks always run on SQLite.

```sh
export TEST_MONGODB_URI='mongodb://127.0.0.1:27030/trolley_test?directConnection=true&replicaSet=rs0'
npm run test:mongo
npm run test:browser
unset TEST_MONGODB_URI
npm test
```

The MongoDB-specific check runs two servers against the same database, races departures and receipts, verifies rollback and then reopens the application to check persistence.
