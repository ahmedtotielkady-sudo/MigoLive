# MigoLive — Server Authority & Duplicate Audit (2026-12-07)

This audit is based on the current `main` snapshot reviewed on 2026-12-07. It is a verified implementation gap register, not a claim that the migration is complete.

## Canonical architecture rule

MongoDB and authenticated backend services are the sole authority for accounts, roles, wallet balances and ledger entries, rooms and seat leases, gifts and recipient statistics, messages, agencies and memberships, recharge approvals, announcements, app policy, device controls, and audit records. The Android/WebView client may retain only presentation state and the minimum session/device credentials needed to authenticate. A client cache must never authorize a business action, calculate a financial result, or be used as a fallback source of truth.

## Confirmed server-backed foundations

- Auth register/login/current-user endpoints and device/session enforcement.
- Wallet reads, transfers, admin credit/debit/adjustment, and transaction idempotency.
- Server-priced gift catalog and gift-send transaction endpoint.
- Room create/list/join/leave/settings/roster endpoints and Socket.IO presence, seat, mic, and room chat handlers.
- Direct-message history and send endpoints.
- Agency, membership, invitation/request, ledger, recharge and reporting routes.
- Owner user/device/audit, announcement, app-settings, app-update, and maintenance routes.
- LiveKit token and ICE configuration routes.

The existence of a route is not proof that every UI action uses it or that production acceptance tests pass.

## Confirmed migration gaps

1. `index.html` still loads and writes the large `mygo` object in localStorage. It includes users, balances, rooms, gift/transaction arrays, agency and shipping-agency state, host applications, referrals, VIP plans, notifications, audit/security events, and other business records.
2. Startup can restore a signed-in account from `mygo_session` and local `DB.users`; this makes local account data part of the authentication presentation path. The canonical session must instead be revalidated through `GET /api/auth/me`.
3. Host onboarding, referrals, VIP plans/subscriptions, and the local security/backup screens are explicitly marked or implemented as local-only.
4. Gift sending still contains a local settlement path (debit sender, credit recipients, and calculate agency shares in the client) when the room is not server-backed. This must be removed/disabled, not used as an offline fallback.
5. Some notification and event records are appended to local `DB.notes`, `DB.events`, and `DB.audit`; persistent history and owner audit records must be server-backed.
6. Local agent and shipping-agency routines still mutate local user balances and ledgers. These must be removed from business execution and use the canonical agency/wallet API only.
7. `backend/DEPLOYMENT.md` is stale: it describes only a small subset of routes, repeats `GET /api/users/:uid`, and still labels other implemented modules as local-only. It must be reconciled with actual route mounts and current branch/deployment configuration.
8. The root `package.json` still describes the product as a “local-only Android application”, which is inaccurate and should be corrected.

## Duplicate / overlap findings

- `api-bridge.js` registered the exact same `owner:member-updated` Socket.IO listener twice. One registration has been removed in this branch.
- `index.html` subscribes to `agency:gifts-updated` from two separate screen contexts: the agency overview and the host-performance view. These serve different active screens, but they are repeated subscriptions on a long-lived socket and should be consolidated into one shared realtime dispatcher with screen-scoped cleanup.
- `backend/server.js` mounts two routers at `/api/rooms`: `rooms.js` and `room-details.js`. Their route patterns are complementary (collection/actions vs room detail/presence), so this is not a duplicate endpoint; preserve the split unless a route inventory proves an actual collision.
- Keep one canonical implementation per business domain: `wallet.js` for coin ledger operations, `gifts.js` for gift transactions/catalog, `agencies.js` for agency workflows, `rooms.js` + `room-details.js` + `realtime.js` for room state/realtime. Do not add parallel routes or client-side settlement logic.

## Required migration sequence

1. Replace local startup/session restoration with server revalidation; retain only token/device identity in secure device storage.
2. Make room lists, room creation/join/leave, seat/mic state, settings and room chat fail closed when server authority is unavailable; no local room membership mutation.
3. Route every gift send, gift effect record and agency/host statistic through one idempotent server transaction and realtime event; delete local settlement fallback.
4. Move notifications, announcements, event history, user preferences, referrals, host applications and VIP plans/subscriptions to canonical MongoDB models/routes, or remove the UI until those APIs exist.
5. Route every recharge, agent/distributor action and commission through the agency ledger and wallet transaction in one MongoDB transaction.
6. Route owner actions, moderation, user/device/version policy, audit and app settings exclusively through owner-authorized APIs.
7. Remove the `mygo` business database and local fallback only after migration/import tooling, data reconciliation and regression tests are complete. Never silently discard un-migrated records.
8. Add API/UI coverage for duplicate requests, retries, reconnects, cross-account/agency access, offline behavior, and concurrent updates. Run backend tests and Android build before merge.

## Release gates

- No client-side coin balance mutation or game/gift/recharge settlement.
- No UI action reports success until the server confirms it.
- Idempotency keys required for every financial mutation.
- Server authorization and agency-scope checks tested for every privileged route.
- No duplicate route handlers or repeated long-lived socket subscriptions.
- Cross-device tests verify identical balances, roles, room presence, gifts and statistics.
- Do not merge or deploy until backend checks and Android build pass.
