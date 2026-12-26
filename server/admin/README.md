# Local Admin Web Files

This folder contains our server-owned administration pages. The files were authored and maintained in this repository; `Wartune-Ultra-Panel-ADM` was used only to understand compatible feature ideas.

## Public assets

All seven admin HTML, CSS, and JavaScript files are in `public/`. `server/index.js` maps the fixed URLs below into that directory, so existing bookmarks, stylesheet paths, scripts, and same-origin API calls keep working:

- `/admin` and `/admin.html` serve the classic panel.
- `/admin-ultra` and `/admin-ultra.html` serve Ultra.
- `/admin.css`, `/admin.js`, `/admin-ultra.css`, `/admin-ultra-overrides.css`, and `/admin-ultra.js` serve their assets.

The page and static asset routes are restricted to loopback, matching the existing local admin API boundary. Keep panel calls same-origin.

## Ultra server functions

- `GET /api/admin/inventory` returns sanitized currencies, up to 2,000 saved inventory rows, and the 50 most recent mailbox messages for a validated realm-local account/character pair.
- `POST /api/admin/mail-batch` sends catalog item attachments through the existing item delivery mail helper. The same route proxies to the selected configured realm when `realmId` is supplied.
- `POST /api/admin/mail-notice` sends a validated text-only native mail message through `createNoticeMail`, persists it to the selected realm, logs only message-length metadata, and refreshes active sessions.
- `GET /api/admin/dashboard` and `/api/admin/monitoring` report configured realm health, local process metrics, online sessions, and event-log counts.
- `GET /api/admin/catalog?section=store` returns every USD recharge row with its local settlement availability, configured reward summary, and any activity choices. Other catalog sections read release-backed event, Benefits, and New Server Event data without changing official schedules.
- `POST /api/admin/store-simulation` performs an idempotent, realm-local purchase simulation through the existing Admin Coin wallet and local shop settlement code. It updates online sessions with native Player, Bag, VIP, pass, Star, and First Recharge state as applicable. It never contacts a payment provider.
- Redemption codes are stored per realm in `admin_redeem_codes` with one claim per local character. The Ultra tool can create, deactivate, and administratively redeem codes; the bundled client does not yet have a confirmed player redemption request for this store.
- `POST /api/admin/topup-simulation` applies local Balens or Bound Balens through the existing grant rules and records an audit event. This does not call an external payment provider.
- `GET/POST /api/admin/campaigns` saves realm-local mail campaign drafts. Sending is an explicit, confirmed action through the existing mail/grant helpers; a realm-wide draft is limited to 1,000 characters and is committed as one database transaction. Sending cannot be replayed.
- `GET /api/admin/event-calendar`, `POST /api/admin/event-calendar/save`, and `POST /api/admin/event-calendar/cancel` manage realm-local Hot Events calendar entries, existing release groups, and native Memory Flips. The calendar exposes month and full-year views from release-backed dates, with recurrence patterns shown as timetables. The normal event roster combines local server systems, all 38 discovered client operation routes, and release activities; route rows retain their implemented/partial/fallback/empty/unavailable status. A linked Hot Events group is shown only during its saved start/end window and gains one additional, exact-once package through the native Hot Events feed and claim route. Memory Flips uses the same saved window for its native state and request handler; an empty custom pool keeps the release rewards, while a 10–12 item pool applies to newly created boards. Calendar changes refresh connected clients. Separate local entries remain supported. Other event systems are read-only until their own schedule and settlement contracts are verified.

Realm-scoped APIs accept `realmId` and proxy through the configured local realm directory. Keep code-claim and campaign recipients bound to the realm-local account/character pair.

Existing grants and Admin Coin ledger routes remain the source of truth for currency operations. Admin Coins are stored in SQL; this panel does not process real-money payments. Implement new modules only when the local server has a real, persisted operation for them.

Recharge settlement is row-level. USD Balens (including `FreePoint`-tagged rows), configured monthly passes, Growth Fund, release-backed gift packs, scheduled Welfare Pass cards, active Lord Privilege Cards, Star Coin products, and the Guardian of Angels product's release-defined VIP XP have local rules. In-game and admin purchases use the local Admin Coin wallet instead of a payment provider. Balens, VIP XP, and Star Points follow their release fields; the separate `FreePoint` value is surfaced as uncredited because the client has no matching local currency balance or settlement path. The Guardian of Angels simulation grants only the VIP XP in its recharge row; it does not activate the separate Angelic Benediction draw/entitlement.
