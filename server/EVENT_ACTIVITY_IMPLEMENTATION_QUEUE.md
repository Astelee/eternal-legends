# Event Activity Implementation Queue

Work through this list in order. For every entry, inspect the pinned client sender and protobuf shape, release configuration, existing server state/handler, and the in-game claim/update path. Mark an entry complete only after the relevant code path and targeted validation pass. Client assets alone do not prove a live schedule or reward contract; when local evidence is insufficient, document the precise missing contract and keep the route non-mutating.

## Current work

1. **Top-up rows tagged with `FreePoint`** — implemented in the native Admin Coin purchase route and Admin Store catalog. Targeted unit and encrypted WebSocket purchase checks pass; the Admin Store API reports all 33 rows available. The supervisor has loaded the change; client refresh remains pending.
2. **Calendar management for existing Hot Events groups** — implemented and covered by targeted feed/claim integration checks. Each release group can be scheduled, gains one additional claimable reward package, preserves its original offers, and restores the default feed when cancelled. The supervisor has loaded the change; client refresh remains pending.
3. **Five unspendable skill points at max level** — fixed: the reported grade-160 character has all 21 class skills at rank 5 (105 total), while the former level formula awarded 110. The award cap is now 105; the persisted tree and spent-point ledger remain intact. Targeted unit/protocol checks pass and the supervisor has loaded the change; refresh or reconnect the client to see zero available points.
4. **Manage Events annual roster** — implemented: the Admin roster includes all 26 `t_s_season` windows, both configured New Active records, the monthly Daily Recharge Streak pattern, all ten recurring `t_s_activityschedule` timetables, Hot Events groups, and Memory Flips. The calendar has month and 12-month views. All 50 client event-operation routes are surfaced in the normal searchable roster; Memory Flips and Wish Recruitment are represented by their server-system rows, and the other 48 routes show their exact implemented/partial/fallback/empty/unavailable status. Existing release groups and Memory Flips are editable where their native handlers enforce the saved window. Other release-owned schedules remain read-only until their claim paths support the override.
5. **Missing client route schedules and settlement** — queued for one-at-a-time review in the route order below. A route can be activated only after its client operation, schedule source, reward pool, persistence/claim ledger, and response path are verified. Until those pieces exist, its normal-roster row stays visible and non-mutating; a generic calendar entry or mail campaign does not activate the client event.

6. **WTU historical event catalog and dated exchange list** — added to the normal searchable roster as reference-only data: 227 unique event names from the historical occurrence index and 85 dated event/exchange entries from the Events index. The source excludes weekly currency-named Exchange events from its occurrence counts, so its dated exchange entries are kept as a separate evidence stream. Neither source schedules or activates gameplay.
7. **Vanilla UI package inventory** — Admin now enumerates the matching `.fui` packages and associated art files present in `res/release/UI`. Reconcile each historical event family with its exact UI package, release tables, client request path, and server settlement. Do not infer activation from artwork alone.
8. **WTU event-site evidence pass** — in progress: Calendar, month-by-month Events, Updates, and Guard Patrol reference pages are checked. The 4.1 release notes exposed local Guard Expedition, Guard Patrol, Guild Maze, and Sky Trial systems that were missing from the Admin roster; those four rows are now listed with accurate full/partial coverage. Continue checking event-specific pages against the pinned client and local release before using their reward details. Site dates remain historical, and the page's future projections are not activation schedules.
9. **Missing vanilla event panels/assets** — after the route and reward contract for a family is established, list missing local files and build our own supporting art/UI for the Admin or game panel using the site's example images as visual references. Do not copy the screenshots as game assets or invent event behavior from a picture.

Event roster validation (2026-11-22): the targeted event suites passed 63/63 checks across Hot Events, Memory Flips, Wish Recruitment, recharge, online rewards, daily and seven-day sign-in, Seven Target, Growth Fund, limited-time gifts, Admin calendar APIs, and multiplexed-route responses. The live cluster was restarted after the changes; both realms report healthy with empty `changedSourceFiles`. The live Admin APIs return 17 local systems, 38 client routes, 55 release activities including 26 season windows and 10 recurring timetables. This verifies implemented flows and selected safe fallback paths; it does not activate or prove settlement for routes whose local schedule/reward contract is absent.

WTU reference catalog import (2026-11-23): the Calendar page's historical occurrence index and Events page's dated event list now supplement the normal roster, alongside a filesystem inventory of vanilla release UI packages. Every imported WTU row is reference-only unless it joins an existing local system row by name. The source warns that future projections are estimates; old event dates are not copied into active realm schedules.

WTU site reconciliation details live in `server/WTU_EVENT_ROSTER_RECONCILIATION.md`. The 4.1 notes were checked against the client/release and surfaced these existing systems: Guard Expedition (9058, wired), Guard Patrol (9091, wired), Guild Maze (9098, partial settlement), and Sky Trial (8636/8559, partial progression). The site's Global 4.2 summary is beyond the capture date and was not applied to this pinned client.

Runtime validation (2026-11-23): the supervised two-realm cluster restarted cleanly. RageZone, RageZone1, and the coordinator are healthy; both realms report empty `changedSourceFiles`. The live Admin API reports 21 roster systems, 38 client routes, 1,888 release rows, 40 vanilla UI packages / 278 package and art files, 227 historical calendar names, 85 dated references, and 235 merged calendar references. The roster, discovery, and Guard Expedition checks pass (6 targeted tests); this does not prove live-client settlement for every event family.

## Event UI and release-data families

Review each family in this order, then update its row in the Manage Events roster with the verified server coverage and schedule status.

1. Funny / Hot Events — complete: local release-group windows and additional rewards use the native feed/claim path.
2. Memory Flips — wired to the Admin event calendar: request 8682 uses the saved start/end window and optional custom item pool; an empty pool keeps all 45 release rows (35 normal / 10 special). Existing in-progress boards retain their saved reward snapshot. Client refresh after calendar edits is automatic; live gameplay confirmation remains pending.
3. Synodic Month / Water Music — audited: local safe fallbacks are wired; activation remains unavailable because the mapped release has no dedicated schedule/task/reward tables or claim ledger. The separate seven-day sign-in and generic recharge data are not substitutes.
4. Colorful Wonderland — local 4.1.12 collection flow is source-wired: the release map selects the 37-row `t_s_crisiscollect-285ef3ed28.json` (8 clothing sets, 9 mount sets, and 20 milestones, IDs 10–19 and 28–37). A separate 19-row `t_s_crisiscollect-d40f45c7f6.json` is an older unselected copy and omits IDs 20–37; do not use it to judge current catalog completeness. Every one of the 53 clothing/mount pieces resolves to its mapped release template and bundled icon/art; every configured reward resolves (Balens use pseudo-item `-400`). The added sets are Lake Ink Feather Casket, Three Ghost Clouds, Twin Heron Casket, Triple Crown Wolf King Chest, Ice-Snow Festival, Iris Festival, Dark Angel's Love, and Fallen Light Angel. Request 9079 reports native ownership/status and claims configured set or reached-milestone rewards with per-character duplicate protection. Static comparison against the official 4.2 encrypted config archive shows all 37 selected local rows are identical to official; no additional clothing or mount sets are missing. Both catalogs define only 17 sets, making milestones for 18–21 sets unreachable. Phantom Color draw is separate and remains unavailable without its server-fed schedule/draw pool. Plane Crisis is separate: it has 7 crisis-event rows and 85 map nodes, while route 9077 remains non-mutating without local room/battle settlement.
5. Daily Recharge — audited: active on the release monthly window (days 1–14); three recharge thresholds and 42 normal/continuous award rows are wired to local purchase progress and exact-once claims. Admin editing of its release window/rewards is not connected; see the queued calendar-coverage task.
6. Wish Recruitment — audited: route 141 wires release-backed selection, pity draws, progress rewards, shop exchanges, and free gifts. Sign-in/pass operations 5–10 remain explicit safe fallbacks, and the local 2020–2099 availability window is not an official schedule or admin override.
7. Shopping Festival — routes 123/124/125/127/128 remain non-mutating because local 4.2 has no event-specific offers, schedule, or player settlement ledgers. A visual official 4.2 capture on 2026-11-25 confirmed the parent Carnival page and Blind Box, Crazy Purchase, Group Purchase, Lucky Discount, and Exchange Center tabs; see `SHOPPING_FESTIVAL_CAPTURE_4.2.0.0.md`. The screenshot revealed some live prices, limits, and odds but not native template/player payloads, so it is not enough to implement settlement or a year-round schedule. Capture those response contracts passively before replacing the safe fallbacks.
8. Plane Crisis — audited: 7 event templates and 85 map nodes exist, but the multiplayer room/battle settlement service is absent. Request 9077 remains a non-mutating safe fallback.
9. Active Countdown — audited: the client countdown window is server-pushed (start/end, ID/type, descriptions, state and flag), but no local producer, release schedule, or reward handler exists. The three UI assets alone are not activatable.
10. Season Activity — audited: all 26 release schedule rows drive native module state and now appear in the full-year Admin roster. Season and Season Pass task, reward, and shop handlers are wired. The Admin calendar cannot override these release windows or rewards.
11. New Server Events
12. 7-Day Login
13. Seven Target
14. Super Sign-in
15. Carnival
16. **Treasure Gachapon / Secret Gashapon** — audited: this is the native home-icon flow on multiplexed route 149. Its Gachapon FUI and two atlases are bundled, with templates/art for Ticket (2200006), Ancient Dragon Scale (2200007), Imperial Dragon, Waterstrider Beast, and Forest Guardian rewards. The client uses op 0 for the base template/player bootstrap and ops 1–5 for draws, double/triple progress, cumulative progress, and exchanges. Local code currently returns empty native bootstrap packets 866/867; mutating ops hit the no-mutation unavailable fallback. The official live 4.2 panel was observed on 2026-11-24 with an event countdown, one/five-draw controls, and cumulative draw milestones. The screenshot does not reveal its reward pool or odds, and no local event window, pool, or claim ledger exists; do not infer settlement from UI examples.

## Client event-operation routes

Audit one route at a time in the pinned client. All entries below are now visible in the normal roster. Complete items only when the client sender/protobuf, schedule, rewards, persistence, claim path, and response update are supported; keep insufficiently defined routes as safe no-mutation entries.

1. Route 18 — Recharge Crowd Funding / Public Chairs — audited; retained safe inactive bootstrap because 4.2 has no event schedule, rewards, contribution ledger, or recharge settlement contract (see `CLIENT_REQUEST_AUDIT.md`).
2. Route 30 — Foison Horn — audited; its client activation needs the server-fed package/window and exact-once ledger, absent from local release data (see `CLIENT_REQUEST_AUDIT.md`).
3. Route 31 — Golden Sheep — audited; no local event window, contribution rule, reward pool, or claim ledger (see `CLIENT_REQUEST_AUDIT.md`).
4. Route 38 — Super Sign-in Card — audited; the local seven-day sign-in table is a different system and cannot supply this route's card prices/rewards (see `CLIENT_REQUEST_AUDIT.md`).
5. Route 122 — Selection Gift Pack — audited; official 4.2 activity-gift data has no ActiveType 122 offer rows, and purchases require dynamic offers plus payment settlement (see `CLIENT_REQUEST_AUDIT.md`).
6. Route 123 — Shopping Blind Box — audited; missing route-specific draw pool/odds/window and guarantee ledger (see `CLIENT_REQUEST_AUDIT.md`).
7. Route 124 — Super Group Buy — audited; dynamic group offers/member state and payment settlement are absent locally (see `CLIENT_REQUEST_AUDIT.md`).
8. Route 125 — Festival Discount — audited; active discount offers, windows, and purchase settlement are absent locally (see `CLIENT_REQUEST_AUDIT.md`).
9. Route 126 — Free Charge — enum only; no active sender or local recharge-provider settlement (see `CLIENT_REQUEST_AUDIT.md`).
10. Route 127 — Exchange Center — audited; missing route-specific offer/currency data, schedule, and purchase ledger (see `CLIENT_REQUEST_AUDIT.md`).
11. Route 128 — Crazy Shop — audited; server-fed stock and purchase state have no local source or settlement contract (see `CLIENT_REQUEST_AUDIT.md`).
12. Route 129 — Shopping Festival — parent category only; it depends on server-pushed activation and separate child routes (see `CLIENT_REQUEST_AUDIT.md`).
13. Route 130 — First Pay Add-on — enum only; `t_s_firstpay` is the separate First Pay rewards feature, not route-130 activation/payment data (see `CLIENT_REQUEST_AUDIT.md`).
14. Route 131 — Angelic Benediction — audited; package rows do not define a draw pool or event schedule (see `CLIENT_REQUEST_AUDIT.md`).
15. Route 132 — Star Wish / Nebula — audited; no local live window or reward pool.
16. Route 133 — Spring Festival / Synodic Month — audited; server-pushed overview has no local event activation/task/reward schedule.
17. Route 134 — Star-Moon Remains — audited; safe empty-state only, with no claim ledger.
18. Route 135 — Day Password — audited; no event password schedule or redemption ledger.
19. Route 136 — Daily First Recharge — audited; generic recharge state does not define event-specific schedule/claims.
20. Route 137 — Daily Sign-in — audited; separate seven-day sign-in state is not this event's ledger.
21. Route 138 — New Moon — audited; no event task schedule or progress ledger.
22. Route 139 — Full Moon Invasion — audited; no invasion schedule, combat settlement, or reward ledger.
23. Route 140 — Crescent Moon Gift — audited; no event gift catalog or purchase ledger.
24. Route 141 — Wish Recruitment — wired for release-backed pool operations; sign-in/pass operations still require missing schedule/task/payment contracts (see `CLIENT_REQUEST_AUDIT.md`).
25. Route 142 — Arcane Feast — partially implemented from the official client contract and supplied Wartune Ultra screenshots. Uses the Admin event window, release-backed cooking ingredients/food templates, nine-step progress from unique recipes and completed quests, claim-once task/milestone rewards, and one-for-one ingredient exchange offers. The client derives chest progress from `recipeList.length`; completed quests use non-recipe sentinel IDs so recipe cards stay accurate. Login, devotion, exchange, and Balens-spend progress are wired. Multiplayer-dungeon and Cloud City duel task counters are not yet connected; some pairings and task rewards remain local defaults pending authoritative captures. See `server/arcane-feast.js` and the Arcane Feast handoff in `AGENTS.md`.
26. Route 143 — Arcane Corridor — audited; native empty-state response only, with no local event schedule.
27. Route 144 — Server Subscribe — audited; no local subscription provider or activation schedule.
28. Route 145 — Server Gathering — audited; no local gathering state or live schedule.
29. Route 146 — Charm — audited; no local event schedule/settlement.
30. Route 147 — Phantom Color / Colorful Wonderland — audited against the official 4.2 bundle. Client operations are op 5 bootstrap (responses 819/820/821), op 7 history (826), op 1 fashion/mount draw, op 2 `reqQteReward`, op 3 shop purchase, op 4 draw-item purchase, and op 6 draw-change exchange. Local code only returns the empty bootstrap/history snapshots; mutating operations stay non-mutating. The 4.2 `t_s_activetemplate` has no Phantom Color window, and the archive has no matching event pool, odds, shop offers, or claim ledger. `t_s_crisiscollect` is the separate permanent clothing/mount collection (route 9079), while `t_s_crisisevent`/`t_s_crisismap` power Plane Crisis (route 9077); neither supplies Phantom Color rewards. Keep the event inactive until its server-fed schedule and settlement contract are available. No items were used; see `CLIENT_REQUEST_AUDIT.md`.
31. Route 148 — Recharge Rank — audited against the official 4.2 bundle. The client sends only `RechargeRankPlayerInfoReq.op=0` for the panel snapshot and listens for template/rank responses 864/865; there is no client claim or purchase operation in this controller. Local code returns a blank template and empty ranking. `t_s_recharge` is the product catalog, `t_s_daycharge`/`t_s_dayschargeaward` are daily recharge rewards, and `t_s_consortiapverank` is the guild APV ranking; none defines this event's window, rank thresholds, recharge attribution, awards, or claim ledger. Keep the panel inactive rather than fabricate ranks or rewards; see `CLIENT_REQUEST_AUDIT.md`.
32. Route 149 — Treasure Gachapon / Secret Gashapon — audited against official 4.2 UI and the client bundle. The native home-icon route has an empty 866/867 bootstrap locally, while draw/progress/exchange ops stay non-mutating. `t_s_gachacontrol`/`t_s_gachaset` are loaded by the 4.2 bundle for Guard/Eudaemon recruitment, and `t_s_secret*` belongs to Domain; neither is this event's pool. UI assets and reward art do not disclose authoritative odds, draw pool, event dates, or claim ledger. Keep inactive until those server-owned inputs are available; no item or currency was consumed.
33. Route 150 — Recall / Regress — audited against the official 4.2 controller and release tables. Wire 9645 operations are op 1 bootstrap, op 2 task claim, op 3 shop purchase, op 4 roulette draw, op 7 invite reward, op 8 check-in, ops 9/10 paid-pass purchase/claim, op 11 free package, op 12 pass-task claim, op 13 face-show toggle, and op 14 rebate claim. The client consumes server-fed eligibility and dates, dynamic shop/roulette/invite lists, and separate recall/regress player states (responses 876–878; task updates 882; roulette history/items 881/883). Official 4.2 release data supplies 23 sign-in/pass reward rows and 194 task definitions, but no activation/cohort, live progress, shop stock, roulette pool, invite ledger, or verified paid-pass settlement. Keep mutations disabled until those server-owned contracts are configured; see `CLIENT_REQUEST_AUDIT.md`.
34. Route 151 — Element Shine — native 4.2 Star-Moon request/bootstrap is wired with `activeType=151`; empty state only, no local event window, draw pool, exchange stock, or claim ledger (see `CLIENT_REQUEST_AUDIT_4.2.0.0.md`).
35. Route 200 — Charge Lottery — audited against the official 4.2 client model and local release config. The client consumes response 432 for template, draw result, and history ops, plus property-state response 433. Local code returns an empty inactive snapshot/history and an unavailable notice for draw attempts without charging or granting. Neither the official archive nor local 4.1.12 config contains this route's active window, point attribution, draw odds/pool, daily limits, or claim ledger. Do not reuse `t_s_daycharge`/`t_s_dayschargeaward` (daily recharge) or `t_s_skylottery`/`t_s_skylotterydrop` (Sky Trial) to fabricate its contract.
36. Route 201 — Lucky Blind Box — the official 4.2 client sends `ChargePointLotteryMsg` on route 201 and consumes responses 434/435. The local handler now returns an empty native template/history snapshot and closed event state; draw ops are explicitly rejected without consuming items or currency. No local schedule, point source, odds, pool, or claim ledger exists, so do not reuse Charge Lottery (route 200) data.
37. Route 202 — Super Gift Group — the official 4.2 client sends `GroupBuyMsg.op=1` to read offers and `op=2` with `giftId`/`buyNum` to buy. The local handler now returns native inactive offer state 445 and rejects buys with no purchase. There is no local offer schedule or payment provider, so no paid gift or reward is simulated.

## Live official event-panel follow-up (2026-12-06)

The official 4.2.1.0 Hot Events sidebar showed 11 entries: Arcane Feast; Special Exchange 12/04; Devotion 12/03; MP Arena 12/03; The Spire 12/03; Honor Level 12/03; Jewel Upgrade 12/03; Total Recharge Days 12/03; Fluffy Snowball 12/03; Special Exchange-I 12/03; and Sylph Pact Exchange 12/03. The current snapshot is now in the Admin asset-family roster. `MP Arena` maps to the existing historical `Multiplayer Arena` label, not `Solo Arena`. Most other labels also exist in the historical catalog, but historical names and dates do not prove local event schedules or settlement. `Fluffy Snowball` has no exact local/history entry; the older `Snowball Exchange` name is not treated as an alias. Arcane Feast has its separate partial route-142 implementation; Daily Devotion is a separate local system.

The official home shortcut opens **Sky Relic**. Official 4.2.1.0 language maps `TopToolBar.SkyTreasure` to that display name, and the local client already bundles the `SkyTreasure` FUI and 26 atlas files. The historical catalog already contains 22 Sky Relic occurrences. The Admin operation roster now includes native requests 9025–9027 and 9030–9031 with their audited safe-empty statuses. These are not Sky Trial's separate 8636/8559 requests, and their presence does not activate the event.

Sky Relic currency correction (2026-12-07): paid draws use Sky Stone (`2200002`) at 1/10/45 for 1x/10x/50x. Sky Vouchers (`2200003`) are separate: draws may award them, and Relic Exchange spends them.

Official Relic Exchange catalog (2026-12-06; 31 offers compiled from the embedded-client inspection and the later screenshots):

| Offer | Reward quantity | Sky Vouchers | Displayed limit |
| --- | ---: | ---: | --- |
| Refinement Lock | 4 | 1 | Event 20/20 |
| Mount Essence | 1 | 12 | Event 50/50 |
| Pure Dragonglass | 5 | 15 | Event 30/30 |
| Holy Grail | 1 | 400 | Event 1/1 |
| Tara Temple Crusade | 1 | 30 | Event 1/1 |
| Domain Key | 1 | 100 | Daily 1/1 |
| Wings of Sacred Sagittarius | 1 | 240 | Event 1/1 |
| Hat of Sacred Sagittarius | 1 | 160 | Event 1/1 |
| Blade of Sacred Sagittarius | 1 | 160 | Event 1/1 |
| Armor of Sacred Sagittarius | 1 | 200 | Event 1/1 |
| Gold Chest | 100 | 1 | Unlimited |
| Extreme Stamina Potion | 1 | 7 | Daily 10/10 |
| The Empire Crusade | 1 | 15 | Event 1/1 |
| Medallion | 1 | 50 | Event 1/1 |
| Sagittarius Celestial Patrol Title Card | 1 | 200 | Event 1/1 |
| Navia Iceborn Civilization Title Card | 1 | 200 | Event 1/1 |
| Star Sand | 10 | 10 | Event 30/30 |
| Vulcan Pack | 1 | 6 | Event 100/100 |
| Star Map | 10 | 20 | Event 20/20 |
| Star Fire | 10 | 5 | Event 50/50 |
| Spirit of the Dragon Soul | 1 | 2 | Event 50/50 |
| Reward Selection Chest | 1 | 5 | Event 10/10 |
| Advanced Vulcan Gift Pack | 1 | 18 | Event 100/100 |
| White Iron Lucky Bag | 1 | 30 | Event 50/50 |
| Sun Moon Chest I | 1 | 10 | Event 10/10 |
| Sun Moon Chest II | 1 | 10 | Event 10/10 |
| Star Unicorn Card | 1 | 540 | Event 1/1 |
| Sagittarius Celestial Patrol Avatar Frame | 1 | 30 | Event 1/1 |
| Navia Iceborn Civilization Avatar Frame | 1 | 30 | Event 1/1 |
| Battle protection shard selection chest | 1 | 20 | Event 50/50 |
| Battle protection rank selection chest | 1 | 2 | Event 100/100 |

The first embedded-client pass captured the initial 21 offers; the additional user-provided screenshots exposed these 10 further offers at the bottom of the same exchange list. Limits above are transcribed as displayed; the scan does not infer whether the counter represents remaining stock or purchases made. This confirms the official UI catalog, but does not supply a local activation schedule, player stock/counters, or verified voucher-consumption and reward-delivery settlement. No exchange was made.

Live official Score Ranking Rewards check (2026-12-06): the panel has separate This Round's Score Ranking and Total Score Ranking tabs. The visible current third-round thresholds are rank 1: 3,000 points; rank 2: 2,000; rank 3: 1,000; ranks 4–10: 500; ranks 11–50: 200. Total-score thresholds are rank 1: 12,000; rank 2: 10,000; rank 3: 8,000; ranks 4–10: 4,000. The panel lists the 1st, 2nd, and 3rd round tabs; only the current third-round rewards rendered in this live view. Its Help text says draws earn score, score <= 0 does not qualify, and an unqualified score falls to the next lower reward tier. Both round and total rewards are shown at the event end and mailed. The top total-score bundle visibly includes Colored Ribbons ×1, Divine Bound Balens Seed ×36 (20 Bound Balens per seed, 10-hour harvest), Relic Star Title Card ×1 (30-day title), Sky Voucher ×800, PATK Potential Crystal ×3, Battle protection shard selection chest ×5, and Mighty Weapon Shard Optional Chest (Orange) ×5. This is now official rule/reward evidence, not local implementation.

1. **Sky Relic / Sky Treasure — temporary local test build** — requests 9025–9027 and 9030–9031 use a seven-day, one-time local calendar window and persist draws, voucher use, pity counts, records, exchange counters, and round/total ranking snapshots. The local test score is one point per draw and the three round windows are equal divisions of the temporary event; these are local test rules, not official conversions or boundary data. Fashion/Mount pools and all 31 offers use the captured UI data. Ranking Record shows this realm's current round standings plus its completed round histories; the history does not import official rankings. Rank reward tiers, lower-tier score fallback, and exact-once end-of-period mail settlement are wired. Probability disclosure display values include `%` while draw weights remain numeric. Keep the feature temporary until the official free cadence, score-per-draw conversion, exchange counter/bind semantics, and exact round boundaries are confirmed.
2. **Fluffy Snowball** — queued for client-route and release-data identification. Do not reuse the historical Snowball Exchange entry without evidence that it is the same event.
3. **Current dated Hot Events tabs** — queued for one-by-one progress/claim mapping. Confirm which existing local subsystems cover Multiplayer Arena, The Spire, Honor Level, Jewel Upgrade, Total Recharge Days, Special Exchange variants, and Sylph Pact Exchange; the generic Hot Events package feed alone does not establish their event-specific progress or settlement.
