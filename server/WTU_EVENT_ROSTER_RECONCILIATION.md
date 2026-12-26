# WTU event roster reconciliation

## Local Hot Events roster cache (2026-12-02)

- Both local realm Admin calendars contain the same saved Hot Events cycle rows. Their `releaseEvents` view reports the configured active/upcoming release-backed groups; the game feed is built from those same `source_active_id` values.
- The bundled client manager previously replaced its event cache only when `SumActivesMsg.dataStamp` was greater than the cached version. Each realm generates this stamp independently, so a reconnect or realm switch can deliver a valid full roster with an equal or lower stamp and leave the prior rows displayed.
- `server/hot-events-tab-client-patch.js` now clears only the generic Hot Events (`mainType=0`) list and map before reading every full roster. Other activity categories remain intact. Existing upcoming-event date filters and tab guards remain in place.
- Regression coverage verifies stale rows are disposed and replaced even when stamps do not increase, other activity modes are preserved, and all Admin-scheduled upcoming cycles are included together. `node --check` and the focused Hot Events tests passed. The patched 4.2.0.3 bundle was fetched from both realm endpoints and contains the roster replacement logic.
- The embedded-browser bridge returned a transport error during this check, so the refreshed live panel still needs visual confirmation after a hard refresh.

Captured 2026-11-23 from the [WTU historical calendar](https://wtu-docs.pages.dev/calendar), its [dated Events index](https://wtu-docs.pages.dev/events), and relevant [Updates](https://wtu-docs.pages.dev/updates) and [Guard Patrol notes](https://wtu-docs.pages.dev/guard-patrol).

## Source boundaries

- The calendar's occurrence index contains 227 names since 2024-03-07. WTU says that index omits weekly currency-named Exchange events.
- The Events index contributes 85 dated event/exchange references from 2025-10-15 through 2026-09-17.
- WTU says future projections are estimates. Imported names, counts, and dates are historical evidence only; they never activate an event or set a realm schedule.
- WTU is a fan-maintained reference. Each event still needs confirmation against this project's pinned client, release configuration, request/response path, and local claim settlement.
- The site's Global 4.2 summary is dated after this capture date and is not used to change the pinned client's event roster.

## Vanilla-client matches added to the normal roster

- **Guard Expedition** — local request 9058 and release-backed stage/milestone rewards. Listed as a per-character daily activity, not a global calendar activation.
- **Guard Patrol** — local request 9091, `t_s_guardpatrol`, `t_s_basecamp`, and the guard UI packages. Listed with its per-character dispatch state and release-defined limits.
- **Guild Maze** — request 9098 and release tables are present. Entry, leave, ranking, and panel snapshots are wired; tile discovery, boss settlement, tasks, and reward claims remain unavailable. The roster reports this as partial.
- **Sky Trial** — 13 layers and 57 portal rows are present. Request 8636 serves panel data and request 8559 handles the release-backed lottery and milestone claims; exploration, boss, sweep, and event-shop settlement remain unavailable. The roster reports this as partial.
- **Season Pass / Peak Arena** — kept under the existing release-owned season rows; no duplicate WTU calendar activation is created.

The Admin resource view also discovers matching `.fui` packages and their associated art files directly from `res/release/UI`. That inventory is separate from the 14 hand-audited resource families and does not imply that a matching UI package has a working server schedule.

## Follow-up order

1. Reconcile the remaining WTU event names and dated exchanges with exact release tables and client senders; attach evidence to each roster row.
2. Work the existing client-route queue in order. Add schedule, persistence, reward, and claim behavior only where the vanilla client contract and local data define it.
3. For families whose client contract is verified but local UI art is missing, build new project-owned UI/art using WTU example images as references. Do not use example screenshots as game assets or infer server behavior from art.
