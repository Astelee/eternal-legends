# Season Hall Minesweeper: implementation audit

Audit date: 2026-11-09

## Shipped-client protocol evidence

The current release client identifies `C_CROSS_ROOM_OP` as request 9087 and
uses `com.road.yishi.proto.room.CrossRoomReq`. Its `op` values are:

| Op | Client name | Meaning in the client |
| --- | --- | --- |
| 1 | `CREATE_ROOM` | Create a Mine Sweeper room |
| 2 | `INVITE_PLAYER` | Invite an `armyKey` to the room |
| 3 | `KICK_PLAYER` | Remove a player by `armyKey` |
| 4 | `PLAYER_READY` | Mark this player ready |
| 5 | `CANCEL_READY` | Revoke ready state |
| 6 | `START` | Start the room's mini-game |
| 7 | `EXIT_ROOM` | Leave the room |
| 8 | `JOIN_ROOM` | Join by room id |
| 9 | `GET_INVITE_LIST` | Request incoming room invitations |
| 10 | `INVITE` | Send the preformatted Mine Sweeper invite message |
| 11 | `SELECT` | Toggle reward-attempt use on |
| 12 | `CANCEL_SELECT` | Toggle reward-attempt use off |

The only declared room type in this client build is `HAPPY_LANDMINES = 1`.
The expected room packets are response 836 (`CrossRoomRsp`), room state 848
(`CrossRoomMsg`), kick 837, invite list 838, and invite 841. The current client
transitions from the room panel to `HappyLandminesWnd` only after a successful
op 6 response. During the mini-game it sends request 9089 with
`MineGameStepReq { rowInt }`; the server-to-client packets are 852
(`MineGameStateMsg`), 853 (`MineGameStepResultMsg`), and 854 (`MineGameOverMsg`).

## Current backend state

`server/index.js` handles 9081 (`C_CHAT_HALL_ENTER`) and responds with packet
860. It has no handlers for 9087, 9088, or 9089. No server tests currently
exercise the Cross Room or Mine Sweeper request flow. The coordinator has no
Cross Room or Mine Sweeper room storage/API, so independent realm processes
cannot currently share room membership or game state.

## Game-rule evidence and limits

The legacy [Wartune 8.3 developer guide](https://wartune.dolygames.com/wartune-patch-8-3-new-game-hall-minesweeper-dimension-crisis-dev-guide/)
describes Mine Sweeper as a four-player party mini-game: a lead creates a room,
invites players, the party readies before entry, and the party clears when at
least one player reaches the final point. It also says the reward attempt is
consumed when the stage starts, is limited to one per day, and can still be
played to help after the attempt is used. The shipped 4.1.7 client confirms the
room/game packet contract above, but no Mine Sweeper board-generation table or
reward-template table is present in `res/release/config`.

The coordinator-backed room lifecycle and authoritative board generation must
therefore be implemented from the client packet contract. Any locally chosen
board dimensions, mine distribution, or reward item ids must be recorded as
local rules until verified against release data or observed client traffic.

## Next implementation requirements

1. Persist rooms and player membership at the coordinator so both configured
   realms observe the same room, readiness, and game state.
2. Implement requests 9087 and 9089 and pushes 836-841, 848, and 852-854 with
   the shipped protobuf types.
3. Enforce the four-player cap, leader controls, ready-to-start flow, player
   path choices, mine hits, completion, and daily reward-attempt accounting.
4. Add integration coverage that creates a room on one realm, joins and readies
   from the other, starts the same game, submits a step, and observes updates
   on both clients.
