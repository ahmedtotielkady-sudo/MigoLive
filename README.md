# MigoLive

MigoLive is an Android/Capacitor client backed by the MigoLive API and MongoDB Atlas.

## Data ownership

- MongoDB through the authenticated API is the authoritative source for registered accounts, sessions, wallet balances and transactions, server-managed agencies and memberships, agency recharge ledger entries, gifts that use the API gift flow, server-backed rooms and direct messages, game rounds handled by server game endpoints, owner policies, announcements, and audit records.
- The Android client may keep a local presentation cache for faster rendering. A local cache is not proof that a write succeeded and must never override a confirmed server value.
- A feature is not considered synchronized merely because it appears in the UI or is stored in localStorage. Each write must be committed by its API route, and cross-device updates must be verified through authenticated reads or realtime events.
- Existing local-only accounts and historical local balances are not automatically migrated to MongoDB. They require a controlled, audited migration before they can be treated as server accounts or credited balances.
- Never put MongoDB credentials, JWT secrets, owner claim phrases, or provider tokens in frontend files or Git.

## Backend

The API is in `backend/`. Railway should use the repository `ahmedtotielkady-sudo/MigoLive`, branch `feature/permanent-dark-server-wallet`, root directory `/backend`, start command `npm start`, and health check `/api/health`.

Required Railway variables:
- `MONGODB_URI`
- `JWT_SECRET` (at least 32 characters)
- `CORS_ORIGINS`
- `NODE_ENV=production`

Optional voice variables are documented in [backend/DEPLOYMENT.md](backend/DEPLOYMENT.md).

## Development

- Backend tests: `cd backend && npm install && npm test`
- Backend local run: `cd backend && npm start`
- Android web assets and build instructions remain in the root workflow.

## Production readiness

Do not claim the entire app is server-backed until every client write path is routed through the API and tested with separate accounts/devices. The current backend contains authenticated account/session, wallet, agency, gifts, rooms, messaging, realtime, owner controls, and game API modules, but individual client screens still need integration and end-to-end verification. Local-only historical data must not be silently merged into production wallets.
