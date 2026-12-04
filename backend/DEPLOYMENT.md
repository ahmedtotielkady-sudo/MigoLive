# MigoLive API deployment checklist

## Railway API service
- Repository: `ahmedtotielkady-sudo/MigoLive`
- Branch: `feature/permanent-dark-server-wallet`
- Root directory: `/backend`
- Build command: leave empty; Railway installs `backend/package.json`.
- Start command: `npm start`
- Health check: `/api/health`
- Required private Railway variables:
  - `MONGODB_URI`: MongoDB Atlas URI for the `migolive` database.
  - `JWT_SECRET`: unique random secret of at least 32 characters.
  - `CORS_ORIGINS`: exact browser origins, comma-separated.
  - `NODE_ENV=production`
- Optional voice variables: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `TURN_URLS`, `TURN_SHARED_SECRET`, `TURNIX_API_TOKEN`. Keep all secrets in Railway Variables only.

## Current production endpoint
The API bridge currently targets `https://migolive-api-production.up.railway.app/api`. Verify this domain and the API service deployment after changing the Railway source branch. Do not point the Android client to a new domain without updating and testing the bridge.

## API modules present in this branch
- Authentication and sessions: `/api/auth`
- Wallet and immutable transaction ledger: `/api/wallet`
- Agency registry, memberships, requests, recharge and agency ledger: `/api/agencies`
- Gift catalog and gift sending: `/api/gifts`
- Game policy and game rounds: `/api/game-control`, `/api/games`
- Rooms and room details: `/api/rooms`
- Direct messages: `/api/messages`
- Public user lookup: `/api/users`
- Owner administration, audit, devices, announcements, settings, maintenance and app update policies.
- Socket.IO realtime events are attached by `backend/realtime.js`.

## Important integration boundaries
- The existence of a route does not mean every client screen uses it. The frontend must call these APIs for each create/update/delete/charge/send/settle action.
- Local-only historical accounts, agency records, room data and balances are not automatically imported into MongoDB. Migration needs account matching, duplicate handling, balance reconciliation and an audit trail.
- Recharge approval, agency operations, gifts and games must be verified against the exact frontend flow and the deployed API version. Never accept local-only success as a committed wallet change.
- MongoDB transactions require an Atlas replica-set or supported sharded deployment.
- Never expose MongoDB credentials, JWT secrets, owner claim phrases, or voice-provider tokens in the client or Git.

## Verification after deployment
1. `GET /api/health` returns HTTP 200 and `database: connected`.
2. Register/login with a test account and verify `GET /api/auth/me`.
3. Read the wallet, perform an idempotent test transfer, and verify the transaction ledger.
4. Create a test agency and exercise its membership and request endpoints using separate manager and host accounts.
5. Verify gift records, room membership, direct messages, and game rounds from a second device/account.
6. Confirm realtime events reconnect and refresh server-backed state.
7. Run `cd backend && npm test` and the Android build workflow before merging or publishing.
