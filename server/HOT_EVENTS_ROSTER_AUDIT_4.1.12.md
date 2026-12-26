# Normal event roster — client 4.1.12

As of 2026-11-22. This roster combines the user-provided event-list screenshots with the 4.1.12 release catalog and localization. Screenshots show names that are available in that client view; they do not prove every event was live on the official server. The official character was level 5, so level-gated panels may be hidden.

## Roster behavior restored

- Removed the synthetic one-hour rotation from both event paths. The New Active roster now returns every configured `t_s_activity` row together and derives each row’s open/closed state from its configured calendar window. The `special-events-rotation.json` timer state was removed.
- Hot Events now returns all release-catalog package groups together, instead of assigning each issue a fabricated hourly slot. The package roster includes ActiveTypes 131, 141, 150, 1001, 1002, 1003, and 1004. Season Pass remains gated on local season context. Package limits and claim state remain account-specific.
- The static package catalog does not contain the official server’s live activation switch. The local roster is a release-catalog roster, not a claim that those groups are active on the official server.
- The quest/event task names below are identified, but the release’s `FunnyBagData` localization strings alone do not carry an event activation window, task progress, or reward instance. Those task panels are not yet wired as complete claimable events locally.

## What the client can display, and where the roster comes from

The pinned `js/bundle_release-6938732abd.js` confirms that Hot Events are **server-fed**, not an exhaustive client-side schedule. The client reads packet 4475 (`U_C_SUM_ACTIVE_TEMP`) into event rows and packet 4476 (`U_C_SUMACTIVE_DATA`) into character-specific progress/claim state. Each row can carry its active ID/type, localized title and detail, visible/open/close dates, ordering, packages, reward items, and condition rows. The player snapshot separately carries progress and per-package status/countdowns/claim counts. Packet 8586 (`C_SUMACTIVE_GATE`) requests a package claim or refresh.

The client has four top-level Hot Events categories (`mainType`):

| `mainType` | Client category | What the client loads |
|---:|---|---|
| 0 | Regular events | Standard rotating event rows |
| 2 | New-server events | Server-opening event rows |
| 3 | Wonderland | Colorful Wonderland event rows |
| 4 | Returning-player events | Return/recall event rows |

The regular feed includes the release catalog from `t_s_activitygiftpackage` (15 displayed groups across its 155 package rows; 14 groups when the season pass has no active local season) and any active realm-local calendar entries created in Admin Ultra. It does not load the official server’s live event roster. In particular, the release has no `FunnyBagData` task/reward schedule table, and only two rows in `t_s_activity`; the 78 translated `FunnyBagData.title*` strings describe possible objective types, not which events are active or their required values/rewards. A full live roster therefore cannot be recovered from UI assets or English strings alone. It must come from the event template/status packets for the relevant server and character.

### Local admin event roster view — 2026-11-22

Manage Events keeps the 17 locally handled event systems and now uses one normal roster for those systems, all 38 client event-operation routes, and the release-backed activity rows. In the current release data that is 107 entries: 17 systems, 36 additional route rows (Memory Flips and Wish Recruitment are represented by their system rows), and 54 additional release-activity rows (Memory Flips is merged into its system row). Search and category filters cover the combined roster, and only handlers that enforce the saved schedule expose Manage.

The **Event calendar & rewards** panel creates and edits realm-local Hot Events entries with a calendar start/end window, announcement, and up to 12 item or currency rewards. Active entries are appended to the native 4475 Hot Events feed and settled by the existing 8586 claim path; rewards are validated against release item templates, and each character can claim each entry once. Calendar edits and cancellations refresh connected clients' roster and claim-state packets. Memory Flips (`t_s_memorycard`, request 8682, state/message 4300/4301) now uses the same saved calendar window in its native handler. Its optional custom pool accepts 10–12 item rewards (the final row is the special reward); an empty pool preserves all 45 release rows (35 normal / 10 special). Existing boards keep their persisted reward snapshots; newly initialized/refreshed boards use the current pool. Cancelling a managed Memory Flips entry closes that native event until it is scheduled again.

The calendar has a month view and a 12-month year view. It displays the seven Hot Events package types, both configured `t_s_activity` windows, the monthly Daily Recharge Streak pattern, all 26 dated `t_s_season` rows across Seasons 1 and 2, and all ten recurring `t_s_activityschedule` rows. Dates are drawn only where release or Admin data defines them; recurring schedules remain text timetables, and package groups without official dates remain unscheduled. The Hot Events groups have a **Manage** action. It stores one realm-local schedule per release group, limits that group's native feed row to the saved window, and appends one separately identified reward package while preserving the original release offers. The extra package uses the same `C_SUMACTIVE_GATE` request, exact-once local claim ledger, item/currency grant helpers, and native status refresh as the existing local calendar path. Cancelling restores the unscheduled release feed and removes only the added package. Season Pass groups remain unmanageable until a local season is active, so calendar overrides cannot bypass their current gate. Other release-owned systems remain read-only until their own claim handlers and persisted ledgers are verified. Each row's **Draft mail** action still only prefills the realm-local campaign form.

Targeted event validation on 2026-11-22 passed 63/63 tests. Coverage included the Admin calendar API, native Memory Flips schedule/reward/cancel behavior, Hot Events claim paths, Wish Recruitment, local recharge, online and sign-in rewards, Seven Target, Growth Fund, limited-time gifts, and observed multiplexed event response paths. Selected safe fallback responses are tested as non-mutating; unsupported routes remain unavailable rather than being credited with fabricated schedules or rewards.

The client-discovery inventory exposes 37 multiplexed event routes plus the native Memory Flips route 8682, and 14 UI resource families (171 UI pack files). This includes Water Music/Synodic Month, Colorful Wonderland, Shopping Festival, Carnival, Super Sign-in, and other event panels that were absent from the earlier 16-system server roster. The normal roster now includes every discovered route, but showing a route is not feature activation: Carnival's 5 daily-challenge, 47 luck-draw, and 38 point-exchange rows do not define an active schedule or player claim ledger; Wonderland's UI and crisis tables do not define its live draw pool/window. Remaining route schedules and settlements are queued for one-at-a-time evidence review and stay non-mutating until their complete contract is available.

### Client event-operation types found in the bundle

These are the client’s multiplexed `C_CCCACTIVE_CLIENTOP` route IDs, not proof that every event is live. The local server has specific handlers for some routes and currently returns empty or inactive states for several others.

| Route ID | Client feature name | Local 4.1.12 data/handler coverage |
|---:|---|---|
| 18 | Recharge Crowd Funding / Public Chairs | Empty-state handler |
| 30 | Foison Horn | No activity schedule found |
| 31 | Golden Sheep | No activity schedule found |
| 38 | Super Sign-in Card | No activity schedule found |
| 122 | Selection Gift Pack | Empty-state handler |
| 123 | Shopping Blind Box | No local event schedule |
| 124 | Super Group Buy | No local event schedule |
| 125 | Festival Discount | No local event schedule |
| 126 | Free Charge | No local event schedule |
| 127 | Exchange Center | No local event schedule |
| 128 | Crazy Shop | No local event schedule |
| 129 | Shopping Festival | Dedicated UI assets and release localization; no local live schedule |
| 130 | First Pay Add-on | No local event schedule |
| 131 | Angelic Benediction | Active client route is now recognized and gets a typed, non-mutating unavailable response; three release package rows exist, but no local draw schedule |
| 132 | Star Wish / Nebula | No local live schedule |
| 133 | Spring Festival / Synodic Month | Client declares the route but has no sender call site. It is named in the server route table and safely declined; the overview itself is server-pushed by response 4983. No local activation/task/reward schedule exists. |
| 134 | Star-Moon Remains | Empty-state handler |
| 135 | Day Password | Typed no-mutation fallback; no event password schedule or redemption ledger |
| 136 | Daily First Recharge | Typed no-mutation fallback; generic recharge rows do not define this event's schedule or claim ledger |
| 137 | Daily Sign-in | Typed no-mutation fallback; the separate Seven-day Sign-in ledger is not this event |
| 138 | New Moon | Typed no-mutation fallback; no event task schedule or progress ledger |
| 139 | Full Moon Invasion | Typed no-mutation fallback; no invasion schedule, attack settlement, or reward ledger |
| 140 | Crescent Moon Gift | Typed no-mutation fallback; no event gift catalog or purchase ledger |
| 141 | Wish Recruitment | Local handler uses `t_s_wishgacha*` release tables and per-character state; it does not represent the official live event schedule |
| 142 | Arcane Feast | No multiplexed route handler |
| 143 | Arcane Corridor | Empty-state handler |
| 144 | Server Subscribe | No local live schedule |
| 145 | Server Gathering | No local live schedule |
| 146 | Charm | No local event schedule |
| 147 | Phantom Color / Colorful Wonderland | Empty-state handler; crisis collections have release tables, but the draw pools/windows remain server-fed |
| 148 | Recharge Rank | Empty-state handler |
| 149 | Treasure Gachapon / Secret Gashapon | Native Gachapon UI route. Op 0 returns empty template/player bootstrap (866/867); ops 1–5 are blocked by the typed no-mutation fallback because the local release has no event window, draw odds/pool, or claim ledger |
| 150 | Recall / Regress | Empty-state handler |
| 151 | Element Shine | No local event schedule |
| 200 | Charge Lottery | Empty-state handler |
| 201 | Lucky Blind Box | No multiplexed route handler |
| 202 | Super Gift Group | No multiplexed route handler |

### Current route audit — 2026-11-22

The pinned client bundle directly sends Angelic Benediction (`activeType=131`) through request 9645 using `cccactive.AngelBlessingOpReq`. The server route catalog previously omitted 131, so those requests bypassed the typed activity fallback. The route name and decoder are now registered; the server logs the real request shape and returns its existing no-mutation notice. A draw remains disabled because this release has no active draw window, pool, or settlement schedule. The three `ActiveType=131` activity gift package rows are separate package data and do not define the draw.

Wish Recruitment (`activeType=141`) is already wired locally through its release pool, per-character draw/progress/shop state, and native response packets. Its local offer window is a local implementation detail and does not indicate that the official event is live. The remaining multiplexed feature enums without active sender call sites were not promoted to server routes based only on enum presence.

### Synodic Month / Water Music family audit — 2026-11-22

The client ships one Synodic Month FUI package and two atlases, plus themed background art. Its model opens the overview only after it receives `U_C_SPRING_FESTIVAL_TOTAL_TEMP_INFO` (4983) with an `openTime`; that packet sets the client `isOpen` flag. The client declares multiplexed route 133 but the pinned bundle has no sender call site for it. The server now names route 133 and safely records/declines any request instead of classifying it as an unknown operation.

The child operations 135–140 are already recognized with their native protobuf request shapes and receive explicit non-mutating unavailable responses. Those are Day Password, Daily First Recharge, Daily Sign-in, New Moon, Full Moon Invasion, and Crescent Moon Gift. The mapped release has no dedicated Synodic activation window, password/task schedule, sign-in rewards, invasion settlement, or gift-pack purchase ledger. Its two `t_s_activity` rows describe Daily Recharge Streak and Lord Privilege Card; generic `t_s_daycharge` and the separate `t_s_sevensignin` rows do not define the Synodic tabs and are not substituted. The family remains inactive locally until an event schedule and its matching reward/claim rules are provided.

### Release UI assets found

All of the named visual families below are already in `res/release/UI`; these are local UI and art assets, not evidence of event activation or server-side reward data.

| UI family | Pack files | Contents present |
|---|---:|---|
| Funny / Hot Events | 52 | 2 FUI packages, 50 atlases including English and Portuguese variants |
| Synodic Month / Water Music | 3 | 1 FUI package, 2 atlases; the event overview is server-pushed, with no dedicated local schedule/task/reward tables |
| Colorful Wonderland | 45 | 2 Wonderland FUI packages, 2 WonderlandFace FUI packages, 41 atlases |
| Daily Recharge | 2 | 1 FUI package, 1 atlas |
| Wish Recruitment | 15 | 1 FUI package, 14 atlases/localized sheets |
| Shopping Festival | 15 | 1 FUI package, 14 atlases/localized sheets |
| Plane Crisis | 6 | 1 FUI package, 5 atlases |
| Active Countdown | 3 | 1 FUI package, 2 atlases |
| Season Activity | 3 | 1 FUI package, 2 atlases |
| New Server Events | 4 | 1 FUI package, 3 atlases |
| 7-Day Login | 2 | 1 FUI package, 1 atlas |
| Seven Target | 3 | 1 FUI package, 2 atlases |
| Super Sign-in | 2 | 1 FUI package, 1 atlas |
| Carnival | 16 | 1 FUI package, 15 atlases |

Conclusion from the scan: **yes, we can enumerate the client-supported event families and their UI assets locally. The complete roster of events active on a given official server is only present in that server’s 4475/4476 data feed.** Our current local server serves the release package subset and a few explicit event states, but it does not yet have enough local schedule/reward data to faithfully synthesize the rest.

### Read-only official roster capture

The official client’s decoded 4475 roster can be captured with [`HOT_EVENTS_CAPTURE.md`](HOT_EVENTS_CAPTURE.md) and [`../tools/capture_official_hot_events.js`](../tools/capture_official_hot_events.js). The capture deliberately omits 4476, which contains character-specific progress and claim state. It records only packets seen after installation, so revisit each Hot Events category while it is active. The resulting JSON is the input needed to compare the official live roster against local assets and begin wiring those templates into the local server.

## Event panels visible in the screenshots

| English name | Portuguese label | Confidence / source |
|---|---|---|
| Star-Moon Ruin | Ruínas Estrela e Lua | Exact localized title; `StarMoonRuinsView.title` |
| Recharge Gift Pack | Presente de Recarga | Exact localized title; `feedback.FeedBackFrame.title` |
| Cumulative Recharge Reward | Recompensa de recarga cumulativa | Exact panel title in screenshot; live countdown/progress visible; `lzu8jcp2xgds6mip1-n15_xgds` |
| Lucky Exchange | Troca da Sorte | Exact localized title; `luckyExchange.str1` |
| Super Exchange | SuperTroca | Exact localized title; `allmainexchange.str1` |
| Bounty Quest (likely) | Ordem de recompensa | Likely label based on Bounty Quest objective strings; exact panel title not located; `funny.datas.FunnyBagData.title26 / title47` |
| Sylph Arena | Arena dos Silfos | Exact localized title; `PetChallengeFrame.title` |
| Tower of Kings | Torre dos Reis | Exact name in official client strings; `funny.datas.FunnyBagData.title105` |
| Sylph Upgrade | Promoção Silfo | Task objective confirms Sylph upgrade; exact panel label not located; `funny.datas.FunnyBagData.title56` |
| Sylph Enchantment | Encantamento de Silfo | Task objective confirms Sylph enchantment; exact panel label not located; `funny.datas.FunnyBagData.title57` |
| Double Gold, Limited-Time Hunt! | Ouro em Dobro, Caçada por Tempo Limitado! | Literal translation; exact English banner not located; `Screenshot only` |
| Dungeon Drops | Drops de Masmorra | Literal translation; exact English panel title not located; `Screenshot only` |
| 7-Day Login | 7-Dia Login | Exact localized title; `welfareWnd.tabTitle.sevenLogin` |
| Guard Expedition | Expedição de Guardas | Exact localized title; `GuardExpeditionaryWnd.name` |
| Train Mount | Treine a Montaria | Task objective confirms training mounts; exact panel title not located; `funny.datas.FunnyBagData.title21` |
| Pet Feed | Ração para Pet | Literal translation; exact English panel title not located; `Screenshot only` |
| Arcane Gold | Moeda de Ouro Arcana | Literal translation; exact English panel title not located; `Screenshot only` |
| Special Exchange-I | Troca Especial-I | Literal translation; exact English panel title not located; `Screenshot only` |
| Premium Year Blessing Wand | Varinha Premium da Benção do Ano | Literal translation; exact English panel title not located; `Screenshot only` |
| Devotion | Devoção | Exact localized name; `welfareWnd.tabTitle.DegreeActivity / FunnyBagData.title13` |
| Multiplayer Arena | Arena MP | Task objective gives the English name; `funny.datas.FunnyBagData.title30` |
| The Spire | O Pináculo | Exact localized game name; `HigherGradeOpenTipView.content22 / FunnyBagData.title518` |
| Jewel Upgrade | Melhoria de Joias | Task objective gives the English name; `funny.datas.FunnyBagData.title502` |
| Total Recharge Days (likely) | Total de Dias de Recarga | Likely label; exact title not found, but Recharge Days label exists; `ServiceDayChargeView.nextChargeCount` |
| Total Days of … (clipped) | Total de Dias de … | Not enough of the screenshot to identify; `Screenshot only` |

The selected Recharge Gift Pack panel in the screenshots/video still shows “Cumulative Recharge Reward”, an event countdown, and cumulative recharge progress. That is the only event with direct active/countdown evidence in the provided images. Other tabs are observed labels only; mark live activation **unknown**. The final “Total Days of …” tab is clipped and remains unidentified.

### Spanish aliases from the latest video capture

| Canonical English name | Spanish label shown | Localization cross-check |
|---|---|---|
| Recharge Gift Pack | Recargar paquete de regalo | `feedback.FeedBackFrame.title` |
| Cumulative Recharge Reward | Recompensa de recarga total | `lzu8jcp2xgds6mip1-n15_xgds` |
| Star Wish | Deseo de la Nebulosa | `Funny.Nebula.TabTitle` |
| Lucky Exchange | Canjeo de la suerte | `luckyExchange.str1` |
| Selection Gift Pack | Paquete Personalizado | `Funny.ChoiceBundle.TabTitle` |
| Stamina Consumption | Consumo de Aguante | `funny.datas.FunnyBagData.title505` |
| Solo Arena | Arena individual | `funny.datas.FunnyBagData.title29` |
| Defeat Riotous Sylph Elite | Derrota a Sílfide élite rebelde | `funny.datas.FunnyBagData.title194` |
| Dragon Tattoo Upgrade | Mejorar los tatuajes de dragón | `funny.datas.FunnyBagData.title509` |

These Spanish labels are aliases of the same event families already listed above, not extra event types.

## Seasonal festival panel family found in localization

The latest screenshot matches the official `SynodicMonthWnd` localization family. The 4.1.12 client contains three themed variants, which reuse several tabs:

| Theme | Event title | English tabs in the client |
|---|---|---|
| Water Music Festival | `SynodicMonthWnd.title2` | Event Overview; Password Contract; Daily First Recharge; Daily Check-in; Water Melody Quest; Water Melody Invasion; Water Melody Pack |
| Syzygy Moon | `SynodicMonthWnd.title0` | Event Overview; Password Contract; Daily First Recharge; Daily Check-in; New Moon Quest; Full Moon Invasion; Crescent Moon Pack; Dinah's Gift |
| Christmas | `SynodicMonthWnd.title1` | Event Overview; Password Contract; Daily First Recharge; Daily Check-in; Christmas Quest; Dinah's Gift; Christmas Gift Pack |

The provided Water Music screenshot is direct evidence that this event family appeared in the captured client. The other themed variants are present in localization but their activation on the official server is unknown. Their client strings do not include the event task schedule or reward state.

## Colorful Wonderland event family

The latest screenshot maps to these 4.1.12 English names:

| English name | Portuguese label | Confidence / evidence |
|---|---|---|
| Colorful Wonderland | Colorido Terra das Maravilhas | Exact title: `topToolBar.wonderland.title` |
| Cosmos Wardrobe | Guarda-Roupa Cósmico | Exact pool name in `wonderland.help` |
| Cosmos Garden | Jardim Cósmico | Exact pool name in `wonderland.help` |
| Wonderland Void | Vazio da Terra das Maravilhas | Exact name in invite/entry strings |
| Wonderland Shop | Loja da Terra das Maravilhas | Screenshot label; `wonderland.shop.help` confirms a post-event exchange shop |
| Wonderland Guide / Manual | Guia da Terra das Maravilhas | Screenshot label; client also has `wonderland.manual.help` and `wonderland.void.help` (“Void Guide”) |
| Domain Rhythm | Ritmo do Domínio | Literal translation; exact English title not found |
| Fortune Dye | Tingimento da Sorte | Literal translation from the visible right panel; exact English title not found |
| Fashion Dye draw | Tingimento de Moda x1 / x10 | Screenshot button text; `wonderland.help` confirms Colorful Crystal draws from the two pools |

The image shows a six-day countdown and a Colorful Crystal draw cost. Localization confirms the event and the two draw pools, but no live activation schedule, pool reward table, or local event-progress handler was found in the static release assets.

### Alternate labels in the latest video capture

The image also shows Spanish labels **Armario de Infinitos Vankasa**, **Bestiario de Infinitos**, **Claves Secretas**, **Mirage del Milagro**, **Tienda del Milagro**, and **Manual del Milagro**, alongside Chinese tabs. These exact Spanish phrases do not occur in the local 4.1.12 language file, so they are screenshot-only aliases for now. Where the Chinese tabs overlap the 4.1.12 strings, the release names are **Cosmos Wardrobe** (万象衣橱), **Cosmos Garden** (万象兽园), **Wonderland Void** (奇境虚空), Wonderland Shop (奇境商店), and Wonderland Manual (奇境手册). 秘境节拍 remains unresolved. I’m keeping these as one Wonderland-family entry rather than counting each translated tab as a separate event.

## Official 4.1.12 Hot Events package catalog

Source: `res\release\config\t_s_activitygiftpackage-cd331d8ffe.json` (155 rows). This table is catalog coverage only.

| ActiveType | Local roster label | Rows | Issues | Purchase rows | Non-purchase rows |
|---:|---|---:|---|---:|---:|
| 131 | Angel Guardian Gift Packs (literal label inference) | 3 | — | 3 | 0 |
| 141 | Wish Recruitment Gifts | 56 | 1, 2, 3, 4 | 52 | 4 |
| 150 | Return Gifts | 9 | 1 | 8 | 1 |
| 1001 | Covenant Gifts | 84 | 1, 2, 3, 101, 102, 103 | 78 | 6 |
| 1002 | Season Battle Pass | 1 | — | 1 | 0 |
| 1003 | Guard Recruitment Order | 1 | — | 1 | 0 |
| 1004 | Return Battle Pass | 1 | 1 | 1 | 0 |

Total: 155 rows, 144 product-backed purchase rows, 11 non-purchase rows. The ActiveType 131 name is an inference; its package rows have no English name.

## Recurring activity timetable

Source: `res\release\config\t_s_activityschedule-d7a4647c42.json`. Times are copied from the English release strings; timezone behavior is not encoded in this table.

| ID | Official English name | Release schedule text |
|---:|---|---|
| 1 | World Boss | Appearance time: 11:30-12:30 / 21:00-22:00 |
| 2 | Altar of Ennoblement | Availability: 12:00-14:00 / 17:00-19:00 / 21:00-23:00 |
| 3 | Amethyst Mine | Availability: 20:30-21:00 |
| 4 | Battleground | Opens at the hours: 13:00-23:00 |
| 5 | Arena | Availability: 12:00-13:00 / 20:00-21:00 |
| 6 | Defend the Sylph Atoll | Starting at 01:00, opens every three hours |
| 7 | Guild Chamber | Opened daily by the Guild leader |
| 8 | Battle of the Braves | Opened by the Guild leader every Sunday |
| 9 | Guild Battle | Opens every Tuesday, Thursday, Saturday, and Sunday |
| 10 | Treasure Mine | Availability: 09:00-10:59 / 21:00-22:59 |

This is a separate roster from Hot Events package tabs. It covers the recurring combat/activity timetable, not temporary recharge, exchange, or progression-task panels.

## Special event records

Source: `res\release\config\t_s_activity-f20f845fe7.json` (2 configured rows). These are the entries sent by the New Active panel.

| ActiveId | English name | Configured window |
|---:|---|---|
| 1 | Daily Recharge Streak | `1|00:00:00` to `14|23:59:59` (TimeType 1) |
| 10001 | Lord Privilege Card | `2026-06-01 00:00:00` to `2036-06-30 23:59:59` (TimeType 4) |

The roster now sends these entries together. Daily Recharge Streak uses its configured day-of-month window; Lord Privilege Card uses its configured absolute dates. No hourly slot or `startedAtMs` is used.

## Official event task templates

The 4.1.12 language file contains 94 `funny.datas.FunnyBagData.title*` keys: 78 have an English objective string and 16 are literally `DONT TRANSLATE`. These are task-objective strings, not proof that all 94 tasks are scheduled or active. The screenshot-matched objective families include Bounty Quest, Sylph Arena, Tower of Kings, Sylph upgrade/enchantment, mount training, Devotion, multiplayer Arena, Spire, Jewel Upgrade, and Guard Expedition. The catalog also includes first-clear tasks for Forgotten Catacombs and Tormented Necropolis.

### English objective strings

| Template ID | Official English objective |
|---:|---|
| 1 | During the event, Stables reaches Lv. {0} to receive: |
| 2 | During the event, send Rose x{0} to other players daily to receive: |
| 3 | During the event, offline time reaches {0} day(s) to receive: |
| 4 | During the event, reach Lv. {0} to receive: |
| 5 | During the event, refine all attributes of {0} piece(s) of equipment to Lv. {1} to receive: |
| 6 | During the event, synthesize Lv. {1} Gem x{0} to receive: |
| 7 | During the event, Honor reaches {0} to receive: |
| 8 | During the event, capture {0} Astral(s) of {1} rarity to receive: |
| 9 | During the event, cumulatively spend [color=#FF0000]{0} Balens[/color] to receive: |
| 10 | During the event, complete one-time recharge of {0}–{1} Balens to receive: |
| 11 | During the event, collect {0} x{1} to receive: |
| 13 | During the event, Devotion reaches {0} to receive: |
| 14 | During the event, log in to the game to receive: |
| 15 | During the event, VIP players log in daily to receive: |
| 16 | During the event, stay online for {0} to receive: |
| 17 | Returning Lords can claim the gifts below: |
| 18 | During the event, recharge {0} Balens to receive: |
| 19 | During the event, recharge any amount of Balens to receive: |
| 20 | During the event, complete one-time spending of {0}–{1} Balens to receive: |
| 21 | During the event, train your mounts {0} time(s) to receive: |
| 22 | During the event, consume Soul Crystal x{0} to receive: |
| 23 | During the event, capture Astrals {0} time(s) to receive: |
| 26 | During the event, complete Bounty Quest {0} time(s) to receive: |
| 27 | During the event, refresh Mystery Shop {0} time(s) to receive: |
| 28 | During the event, engulf {1} x{0} to receive: |
| 29 | During the event, complete {0} single-player Arena challenge(s) to receive: |
| 30 | During the event, complete multiplayer Arena {0} time(s) to receive: |
| 31 | During the event, defeat {0} player(s) in Battleground to receive: |
| 34 | During the event, Sylph Battle Rating reaches {0} to receive: |
| 37 | During the event, Sylph Battle Rating ranks No. {0} to receive: |
| 38 | During the event, Sylph Battle Rating ranks No. {0}–{1} to receive: |
| 39 | During the event, Character Battle Rating ranks No. {0} to receive: |
| 40 | During the event, Character Battle Rating ranks No. {0}–{1} to receive: |
| 41 | During the event, Character Level ranks No. {0} to receive: |
| 42 | During the event, Character Level ranks No. {0}–{1} to receive: |
| 43 | During the event, Guild reaches Lv. {0} and all members will receive: |
| 44 | During the event, Guild reaches Lv. {0} and Guild Master will receive: |
| 45 | During the event, Guild reaches Lv. {0}–{1} and all members will receive: |
| 46 | During the event, Guild reaches Lv. {0}–{1} and Guild Master will receive: |
| 47 | During the event, complete Bounty Quests to obtain points. Consume {0} points to receive: |
| 48 | During the event, own or equip Lv. {0} Gem x{1} to receive: |
| 49_01 | During the event, be the first {0} to clear Forgotten Catacombs Level {1} to receive: |
| 49_02 | During the event, be the first {0} to clear Tormented Necropolis Level {1} to receive: |
| 50 | During the event, Stables reaches Lv. {0} or above to receive: |
| 51 | During the event, refresh {0} Treasure Map of {1} rarity to receive: |
| 53 | During the event, reach Lv. {0}–{1} to receive: |
| 54 | During the event, reach over Lv. {0} to receive: |
| 56 | During the event, upgrade Sylph {0} time(s) to receive: |
| 57 | During the event, enchant Sylph {0} time(s) to receive: |
| 58 | Game Test Participant Benefits: |
| 59 | During the event, reach Lv. {0} to receive: |
| 105 | During the event, complete Tower of Kings {0} time(s) daily to receive: |
| 106 | During the event, spin Blessing Wheel {0} time(s) daily to receive: |
| 107 | During the event, Blessing Wheel reaches {0} Blessing daily to receive: |
| 109 | During the event, consume Fate Stone x{0} to receive: |
| 110 | During the event, complete Sylph Arena {0} time(s) daily to claim the rewards |
| 111 | During the event, complete Amethyst War {0} time(s) daily to receive: |
| 113 | During the event, participate in Sky Trail {0} time(s) to receive: |
| 116 | During the event, Honor reaches {0} or above to receive: |
| 117 | During the event, complete {0} Treasure Map battle(s) to receive: |
| 193 | Defeat Riotous Sylph Minion x{0} in Defend Sylph Atoll: |
| 194 | Defeat Riotous Sylph Elite x{0} in Defend Sylph Atoll: |
| 501 | During the event, obtain {0} Clothing Engulf EXP to receive: |
| 502 | During the event, consume {0} Jewel Shards for Jewel Upgrade to receive: |
| 503 | During the event, consume {0} Realm Drills for Realm Engrave to receive: |
| 505 | During the event, consume {0} Stamina to receive: |
| 506 | During the event, consume {0} Energy in Guild Battle to receive: |
| 507 | During the event, own {0} piece(s) of Sylph equipment of {1}-level or higher to receive: |
| 508 | During the event, consume {0} Insignia to upgrade Honor Level to receive: |
| 509 | During the event, consume {0} Dragonglass to upgrade Dragon Tattoo to receive: |
| 516 | During the event, consume {0} of {1} to receive: |
| 517 | During the event, complete the Sylph campaign {0} times to get: |
| 518 | During the event, complete the spire {0} time(s) to receive: |
| 519 | Leave comment {0}times during the event，can get： |
| 520 | During the event, you can obtain the following rewards by stargazing {0} times: |
| 522 | During the event, consume {0} reward earning attempts for the Guard Expedition to receive: |
| 523 | During the event, enhance Guard Equipment {0} times to receive: |
| 524 | During the event, spend {0} energy in Sky Trail to get: |

English strings: 78. `DONT TRANSLATE` placeholders: 16 (template IDs 12, 32, 33, 35, 36, 52, 100, 101, 102, 103, 104, 108, 112, 114, 115, 185).

### Local wiring status

- Base systems exist for some objectives (for example Mount, Bounty Quest, Sylph, stamina, and Dragon Tattoo code paths), but that is not the same as event-specific progress tracking and claim handling.
- No generic server tracker was found that consumes every `FunnyBagData` objective, persists event progress, and settles every reward.
- The next step for full quest support is a task-template-to-game-action mapping with per-event activation windows and claim state; do not infer these from localization strings alone.

## Live status limitations

- Official active/inactive state was not available in the static release files.
- Screenshots establish visible labels and, for the selected Recharge Gift Pack, countdown/progress at screenshot time.
- The level-5 official character can hide additional panels; the remaining list may expand with a higher-level official character or more screenshots.

## Colorful Wonderland / Crisis family audit — 2026-11-22

- The pinned 4.1.12 client has a Phantom Color draw UI and a separate Crisis Collection panel. The Colorful Wonderland family has 45 UI assets and 37 `t_s_crisiscollect` fashion/mount sets. The 7 `t_s_crisisevent` rows and 85 `t_s_crisismap` nodes belong to the separate Plane Crisis/Crisis Campaign family, not Phantom Color.
- The client sends Phantom Color operations through multiplexed route 147. Operation 5 requests `PhantomColorTotalTempInfo`, which supplies `openTime`, `endTime`, `storeEndTime`, draw-item IDs/costs, draw rewards, reward weights, and store data. The client considers the panel open/active only when the corresponding timestamps are supplied and valid. Local handling returns an empty snapshot for draw configuration and records, so this route remains a safe fallback.
- Plane Crisis/Crisis Campaign request 9077 is a distinct map/battle route. Its release map nodes do not provide a local shared-room handoff or multiplayer battle settlement contract; the existing typed fallback makes no progress, item, or currency changes. Plane Crisis is listed separately in the roster.
- Crisis Collection request 9079 is a separate operation (`CrisisCollectReq` with `op` and `id`), not one of the 37 multiplexed client-operation IDs. It returns 37 `CrisisCollectTotalInfo` rows with `collectId`, `hasActive`, and `status`. The client interprets `hasActive` as a comma-separated list of completed suit IDs; `status` values order unclaimed-complete (`1`), incomplete (`0`), and claimed (`2`). MasterType 1 rows are fashion sets, MasterType 2 rows are mount sets, and MasterType 3 milestones count claimed MasterType 1/2 sets.
- The local character records can represent fashion collection ownership (`unlockedFashionIds`) and owned mounts (`mountAvatars`), and the release rows specify explicit rewards. Several MasterType 3 rewards include pseudo-item `-400` (Balens). The client gates this collection under the Phantom Color event window, but the local release does not supply that window. Keep reward claims non-mutating until a managed activation window and exact-once claim ledger are connected.
- Manage Events inventory now reports this distinction alongside route 147, rather than treating the presence of crisis UI/configuration as an active draw or claim service.

### Clothing and mount collection completeness — 2026-11-24

- Compared all `t_s_crisiscollect` requirements against the mapped 4.1.12 `t_s_itemtemplate` and `t_s_mounttemplate` catalogs and their `res/animation/icon` files. The table contains 37 rows: 8 clothing sets, 9 mount sets, and 20 progress milestones. All 53 required fashion/mount pieces have templates and local icon art; all positive reward item IDs also resolve to local templates. No missing piece or reward resource was found in the pinned local release.
- The active release map selects `t_s_crisiscollect-285ef3ed28.json` (37 rows). The repository also has a 19-row historical copy (`t_s_crisiscollect-d40f45c7f6.json`) that omits IDs 20–37; it is not selected by the 4.1.12 release map and should not be used as the current roster.
- The extra sets in this snapshot are the four mount sets Lake Ink Feather Casket (ID 20), Three Ghost Clouds (21), Twin Heron Casket (22), Triple Crown Wolf King Chest (23), and four clothing sets Ice-Snow Festival (24), Iris Festival (25), Dark Angel's Love (26), and Fallen Light Angel (27). The collection milestones are IDs 10–19 and 28–37.
- This is a completeness check of the local 4.1.12 release only. It does not prove that the local files match the newer official client release. Route 9079 now reports owned clothing pieces from unlocked Fashion Book styles or available clothing items, and owned mount pieces from activated mounts or available mount cards. It keeps every claim status at incomplete because the local server still lacks a managed Phantom Color window and exact-once claim ledger; milestone progress therefore remains unclaimed until that settlement path is built.

## Plane Crisis family audit — 2026-11-22

- Plane Crisis has 6 client UI assets and release-backed `t_s_crisisevent` (7 rows) plus `t_s_crisismap` (85 nodes). Those tables describe events, thresholds, and map nodes, but no local shared-room or battle settlement service was found.
- Client request 9077 (`C_CRISIS_CAMPAIGN`) uses the typed safe fallback already documented in `CLIENT_REQUEST_AUDIT.md`. It changes no map progress, attempts, items, or currency. Do not activate the map from its resources alone.

## Daily Recharge family audit — 2026-11-22

- Release `t_s_activity` configures ActiveId 1 as a monthly event from day 1 at 00:00:00 through day 14 at 23:59:59. The 3 `t_s_daycharge` rows set daily thresholds; `t_s_dayschargeaward` contains 42 rows (14 days × 3 types), with separate normal and continuous rewards.
- The pinned client requests `NewActiveClientReq` on route 9984 with ActiveId 1. The server returns `PlanInfoMsg` (272) and accepts native claims through the same route. Claim validation checks the configured threshold, event window, day/type, and separate normal/continuous claim ledgers. A database transaction wraps settlement; successful claims push player, bag, VIP, and updated PlanInfo state.
- Completed local USD purchases are recorded by `local-shop.js` in cents per day and pushed back to the Daily Recharge panel. The verification simulation used the November day-1 threshold, granted the configured release items, and rejected a duplicate claim with `daily-recharge-award-already-claimed`.
- The event is inactive outside its release window; on 2026-11-22, the monthly day-1-to-14 window is closed. Admin Events currently reports the state but does not override the release window or award rows. Any future calendar editor must feed the same window and reward overrides into both the native state response and claim validator before those controls are exposed.

## Wish Recruitment family audit — 2026-11-22

- The client uses multiplexed route 141 (`WishRecruitInfoReq`). Local handling uses release configuration 1 / GroupId 3, persists selection, draw progress, pity, free-draw day, shop purchases, gift claims, and progress-reward claims, and returns native template/state/reward packets. Release inputs include 5 configurations, 72 progress reward rows, and 32 shop rows, plus the configured gacha-control and weighted reward tables.
- Supported operations are initialization (0), featured-reward selection (1), progress-reward claim (2), single/ten draw (3/4), free gift (11), and shop exchange (12). The handler gates operations by level and validates release IDs, costs, limits, bag capacity, and claim state before committing inventory or progress.
- Operations 5–10 are not activated: there is no release sign-in schedule, local paid-pass settlement, or server-side source for the pass task progression those operations require. Paid gift rows are rejected because the external payment service is not available. The client receives a specific no-change response for these cases.
- The local template currently advertises a fixed 2020–2099 window. This is a local convenience window, not a release-backed live schedule, and it is not yet controllable from the Admin calendar. The roster now labels route 141 as partially implemented and exposes the disabled operation range instead of counting the whole route as complete.

## Shopping Festival family audit — 2026-11-22

- The client shows its Shopping Festival category only when the server reports active type `SHOP_FESTIVAL`. The UI inventory has 15 resources (one FUI package and 14 atlases/localized sheets), but no local activation window or event-specific purchase ledger was found.
- Route 129 is a category/UI label in the discovery list, not an active sender or server route in the pinned bundle. The child operations are separate: Shop Blind Box (123), Super Group Buy (124), Festival Discount (125), Exchange Center (127), and Crazy Shop (128). Their current local routes return safe empty/unavailable states because there is no local event schedule and settlement configuration. Free Charge and First Pay Add-on are separate discoveries and are not proof of Shopping Festival purchase rows.
- The general shop catalog and Hot Events gift-package catalog do not identify which offers belong to a live Shopping Festival cycle. Do not activate the category or accept purchases until an explicit local event window, offer set, limits, and purchase ledger are connected.

## Active Countdown family audit — 2026-11-22

- The family has 3 UI assets. The pinned client displays its countdown in the Space scene and consumes a server-pushed model containing begin/end time, event UUID/type, localized descriptions, open/closed state, and a flag. A second server-pushed notification starts or hides the countdown view.
- No matching local sender/producer or release-backed countdown schedule/reward table was found in the server. The UI resources do not define a claim or purchase action. Keep the family listed as resource-only until an actual event source and its settlement behavior are defined.

## Season Activity family audit — 2026-11-22

- The release contains 26 `t_s_season` schedule rows for seasons 1 and 2. The native state handler selects rows by `OpenTime`, `CloseTime`, `Activation`, season, and activity type, then sends `SeasonModuleStateRes` (815). Season Pass uses the active schedule's `LinkId` to select task/reward/shop rows and sends its native progress state.
- The served Admin Events catalog reports Season 2 with 6 active activity types on 2026-11-22. Its LinkId 102 pass/shop cycle is active through November 26; Peak Arena opens November 26, and the main Season 2 window ends December 27. The client shop operation 9078 is separately gated by the selected season shop window.
- The local Season Pass implements task progress, normal/premium reward claims, shop purchases, and saved per-character state. The Admin calendar reports these release windows but does not edit their duration or release rewards; an override must update both native state and every affected claim/shop validator.

## Official 4.2 Hot Events feed and progress — 2026-12-06

- The editable Admin roster now supplies the 11 names observed in the official Hot Events sidebar. Each scheduled row is rendered through the native 4475 feed, while character progress and package claim state are sent through 4476 and claims use 8586.
- Fix: buildHotEventPanelFeed referenced an undefined ordering variable while appending scheduled official rows. Any active official schedule threw before the roster/status response could be built. It now assigns order from the active-row count.
- Native official status rules now distinguish task milestones (status=3 before threshold, 1 when claimable, 2 after claim), token exchanges (1 when affordable and under cap, otherwise 3), and display-only previews (3). Task finishValue is populated from cycle-scoped character progress. Existing local release/calendar package status remains unchanged.
- Captured progress and rewards are wired for Stamina Consumption (150/300/450 stamina), Solo Arena (3/5/8 completions), Defeat Riotous Sylph Elite (1/3/5 wins), Dragon Tattoo Upgrade (20/50/100/200 successful upgrades), and Clothing Devour (500/1500/2500/4000 EXP). Black Gold Quill Pen and Special Exchange II validate and consume their configured token per offer before granting the listed reward.
- Seven of the eleven official references have local reward/progress or exchange settlement. Arcane Feast, Angel’s Blessing, Recharge Gift Pack, and Light Up Wartune remain preview-only until their local recipe/payment/reward-pool settlement or action mapping is verified. Their claims stay disabled; no rewards are invented.
- The visible panel now has only three blank detail pages: Arcane Feast, Angel’s Blessing, and Recharge Gift Pack. Light Up Wartune displays preview content but its claim/action mapping is still not verified. The older `getAppellIsActive` renderer exception appears in the 08:29–08:34 client log before the 10:37 restart; no new occurrence appears in the 10:39 post-restart trace. Do not equate that render fix with Light Up reward settlement.
- Native progress-task package statuses are `1=claimable`, `2=claimed`, and `3=locked/incomplete` in the bundled 4.2 client. The previous Hot Events implementation inverted 1 and 2 for progress-backed official rows, making Stamina Consumption look claimed as soon as its threshold was met. Status generation and regression coverage now preserve `1` until a successful claim and switch to `2` only after the claim ledger is updated.
- node --test server/hot-events-panel.test.js passes 15/15, including official milestone progress/status and token exchange checks. A build against each realm’s saved Admin schedule produced 11 active entries, with 7 backed by settlement and 4 preview-only. Client behavior still requires a hard refresh and in-game confirmation after the cluster is started.

### Recharge Gift Pack spend progress — 2026-12-06

- The release-backed Recharge Gift Pack purchase SKUs exist at $0.99, $1.99, $4.99, $9.99, $19.99, $29.99, $49.99, and $99.99 as `ProductType=8`; each has `Para1`–`Para4=0`, so those rows define product prices but no event rewards.
- The official 4.2 bundle uses cumulative package `point` thresholds, package IDs, item/count fields, and a per-user `UserRebateMsg` claim-state list. No Recharge Gift Pack package reward rows or official claim settlement were captured. Do not copy rewards from Wish Recruitment, Covenant Gifts, Return Gifts, or Angel’s Blessing.
- Recharge Gift Pack now has eight cycle-scoped cumulative spend milestones using cent values `99, 199, 499, 999, 1999, 2999, 4999, 9999`. Successful local USD-priced purchases advance the active Admin-scheduled cycle and refresh client Hot Events status. Rows without captured reward items stay preview/locked and cannot be claimed; live progress and client rendering still need a post-restart check.

## Light Up Wartune level reward — 2026-12-07

- The panel requirement is a character-level gate, not a gameplay-action counter: during the scheduled event, characters from level 1 through 160 can claim the listed package once. Local package status uses the existing 8586 claim flow, schedule-cycle ledger, item grant path, and bag overflow mail; claims outside the level range, outside the event window, or after the first claim are rejected.
- The package uses the seven item IDs shown by the official panel. Item 2124070 was missing from the active 4.1.12 item table, so its official 4.2.0.2 item-template row and matching title 218 (“Light the World”) are added to the active local release tables. The existing title-card item-use path can then consume the card and unlock that title.
- The local cluster is restarted and health-checked after the wiring. Client claim and title-card use still need live gameplay confirmation.
