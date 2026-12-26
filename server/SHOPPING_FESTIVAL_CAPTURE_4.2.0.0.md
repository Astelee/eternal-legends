# Shopping Festival live UI capture (4.2.0.0)

Observed in the official 4.2 client on 2026-11-25. This is a visual, read-only capture from one live account and one event cycle. No draw, purchase, claim, or exchange control was submitted. The live countdowns below are evidence of that cycle only; they are not a year-round schedule.

## Parent page: Shopping Festival Carnival

- The game-home Shopping Festival icon opens a parent page titled **Shopping Festival Carnival**. The observed countdown was about 4 days 22 hours.
- Its Free Order explanation says that daily consumption increases the chance of two free purchase opportunities: one Balens purchase and one draw-item purchase per day. After a free order triggers, the Balens or exchange items are returned by email.
- The page links to Shopping Blind Box, Crazy Purchase, Group Purchase, Lucky Discount, and Exchange Center.

## Shopping Blind Box

- The observed countdown was about 2 days 22 hours. The UI displayed progress floors at 50, 100, 200, 300, and 500; the account showed 14 total draws.
- Draw buttons were shown for 1, 10, and 50 draws. The 50-draw button displayed a 10% discount. The displayed event-currency costs were 1, 10, and 45 respectively. These are visual observations, not an authoritative price table.
- The read-only reward preview showed, among other entries: Cooking Master's Wings (0.05%, pool entry at 300 draws), Cooking Master's Armor (0.12%, 200), Cooking Master's Hat (0.13%, 150), Cooking Master's Blade (0.13%, 150), Moonbaji Card (0.02%, 50), Shopping Ticket bundles (200 at 0.47%, 50 at 1.10%, 20 at 2.77%), Battle Protection Shard Selection Chest (0.31%), Battle Protection Rank Selection Chest (1.04%), Star Map (4.97%), and White Iron (4.97%).
- An **Extra reward (Outrage will use reward points)** section showed Shopping Ticket milestones at 1,000/2,000/4,000/6,000 points with 0.10%/0.05%/0.03%/0.02% odds. The lower part of the list was clipped, so this is not a complete reward catalog.
- The draw buttons were not used.

## Crazy Purchase and Group Purchase

- Crazy Purchase displayed **Crazy purchase ended** even though product cards remained visible. Examples included Rename Card 599→399 (server limit 0/2, individual limit 1/1), Golden Wand 300→150 (0/10, 2/2), Rosy Heart 1776→666 (0/10, 1/1), Heart of Eternity 1250→350 (0/10, 1/1), Wish Ticket 60→15 (0/20, 10/10), and Golden Wish Ticket 90→30 (0/10, 5/5). These are account/cycle UI values only.
- Group Purchase showed a countdown of about 2 days 22 hours. The visible Value Pack 4 and 5 cards showed server purchase counts 5 and 2, individual purchase limits of 1/1, and current/original prices of 7,350/10,500 and 13,650/21,000. Some reward icons were visible, but their template IDs and complete offer rows were not captured.
- No Purchase button or quantity control was used.

## Exchange Center

- The official panel showed a balance of 50 Shopping Festival tickets and these visible offers: Wings of Winter Fashion (6,750; limit 1), Armor of Winter Fashion (3,300; limit 1), Hat of Winter Fashion (2,250; limit 1), Blade of Winter Fashion (2,250; limit 1), Arcane Storm Raven Card (15,000; limit 1), Sun Moon Chest I and II (300 each; limit 50 each), Emblem of Light Dark (1,800 for 2; limit 30), Emblem of Wind Water (1,800 for 3; limit 30), Emblem of Fire Electro (1,800 for 3; limit 30), Mighty Weapon Shard Optional Chest (Orange) (1,080; limit 50), and Stone of the Divinity (300 for 2; limit 50).
- Exchange controls appeared disabled with the observed balance. No exchange was attempted. These are visual values from one live account, not a server-fed template capture; item template IDs, costs/quantities in the native payload, full inventory, and purchase ledger remain unverified.

## Server implementation boundary

The current local 4.2 release map has no Shopping Festival-specific offer or schedule tables. `server/CLIENT_REQUEST_AUDIT.md` documents the 4.2 client contracts for multiplexed routes 123 (Blind Box), 124 (Super Group Buy), 125 (Festival Discount), 127 (Exchange Center), and 128 (Crazy Shop); they depend on server-fed offers, active windows, player state, prices/limits, and settlement. The parent route 129 is an active-type-gated category and does not itself supply those contracts. The similarly named Carnival tables are for a different feature.

This capture confirms the official client can display live Shopping Festival state, but it does not provide the native response payloads or a reusable schedule. Keep the local child operations non-mutating until their official template/player responses and exact settlement contracts are captured. Do not copy the observed countdown or account purchase counts into the annual roster.

### Remaining capture work

- Read the Lucky Discount panel and the lower portions of the Exchange Center list.
- Capture native server-fed template and player-info responses for the five child routes, plus the parent active-type notice, using a passive protocol observer. Do not submit draw, purchase, exchange, or claim operations.
- Match every captured template ID, cost, limit, and reward against the 4.2 client resources before implementing persistence or settlement.
