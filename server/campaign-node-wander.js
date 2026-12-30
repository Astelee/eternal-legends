'use strict';

// Campaign-map monsters wander near their spawn point; bosses stand still.
//
// Diego's report (2026-12-30): in the original Wartune the weaker monsters
// on each map point walk around near where they spawn — he noticed it since
// the tutorial, where even there they stand frozen. Only the Bosses stay
// put. The client moves a campaign node only when it receives a
// CampaignNodePosRefershListMsg (packet 4253) with a new posX/posY: its
// __nodePosRefershHandler walks the node view to the new cell
// (s.move(posX, posY)). The server never sent one, so every monster stood
// frozen at its FixX/FixY.
//
// Wander targets advance along the mob's route in data order, one stop
// per 10 s slot (slot % stops): the PatrolPos points in the order the
// data lists them, or the ring offsets clockwise for mobs with no patrol
// data. The index depends only on the slot, so every player in a shared
// multiplayer run still sees the same positions without any shared
// server state — but the mob now strolls its route instead of jumping
// between random far points. That matters since 2026-12-30: the client
// applies a 4253 refresh by WALKING the node along a path (see
// campaign-node-walk-client-patch.js), and a random target every slot
// would march the mob back and forth across the whole route instead of
// letting it patrol. A target equal to the mob's current cell is skipped
// (the next stop is picked), and a mob with a single stop still walks
// back to its spawn so it never freezes on that one cell.
// from the data — the mob's real patrol route, which the original walks in
// full (up to 26 cells from the spawn in the shipped data: e.g. the
// Elemental Forest mobs patrol 12–17 cells out, node 225103 patrols 26) —
// or, for nodes with no usable patrol points (most tutorial mobs ship with
// an empty PatrolPos), a pseudo-random point on a 2–3 cell ring around the
// spawn. Diego clarified (2026-12-30): the weaker monsters exist all over
// the map, right up to the final Boss, and they all have to walk — the
// wander is per node, around each mob's own point, not just near the map
// entry. The four Elemental Forest mobs (227102/227103 before the Cylon,
// 227105/227106 past it, near the Chaotic Gate) all wander their routes.
//
// The patrol route is NOT clamped to the spawn any more. The first version
// of this module (611e8bb) kept every target within 5 cells of the spawn
// because the server's arrival check measured the player's distance to the
// node's FixX/FixY with a 160-unit radius: a mob 17 cells out would have
// looked reachable but never started its fight. The arrival check now
// measures against the mob's current position instead (see
// campaignNodeArrivalDistance below): the player standing at the wandered
// mob is within the radius of where the mob actually stands, so the fight
// still triggers wherever the mob is on its route.

const WANDER_SLOT_MS = 10_000;
const CAMPAIGN_NODE_CELL_SIZE = 20;

function hasReleaseCampaignComposition(value) {
  return String(value || '').split('|').some((group) => {
    const [rawId, rawCount] = String(group || '').split(',');
    const templateId = Number(rawId);
    const count = rawCount === undefined ? 1 : Number(rawCount);
    return Number.isInteger(templateId) && templateId > 0 && Number.isFinite(count) && count > 0;
  });
}

// Only the weaker monsters wander: MasterType 42 small mobs (soldiers, no
// hero composition). Bosses never move — MasterType 41 final bosses,
// MasterType 66 symbiosis bosses and any node with a hero composition stay
// exactly where the data puts them. Entry nodes, chests, portals and NPCs
// (no soldier composition) do not wander either.
function isWanderableCampaignNode(row) {
  if (!row || Number(row.MasterType) !== 42) return false;
  if (Number(row.NodeState) !== 1) return false;
  if (!hasReleaseCampaignComposition(row.Soldiers)) return false;
  if (hasReleaseCampaignComposition(row.Heros)) return false;
  return true;
}

function parsePatrolPoints(row) {
  const points = [];
  for (const group of String(row && row.PatrolPos || '').split('|')) {
    const [rawX, rawY] = String(group || '').split(',');
    const x = Number(rawX);
    const y = Number(rawY);
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x: Math.floor(x), y: Math.floor(y) });
  }
  return points;
}

function spawnCell(row) {
  return {
    x: Math.floor((Number(row && row.FixX) || 0) / CAMPAIGN_NODE_CELL_SIZE),
    y: Math.floor((Number(row && row.FixY) || 0) / CAMPAIGN_NODE_CELL_SIZE),
  };
}

function wanderCandidates(row) {
  const spawn = spawnCell(row);
  // The data's own patrol route, in full: every PatrolPos point except the
  // spawn itself is a stop on the route, however far out it is (the
  // Elemental Forest routes run 12–17 cells from the spawn; some campaigns
  // run 26). Clamping them to a 5-cell box — as the first version did —
  // threw the route away for 289 of the 463 wanderable mobs and left them
  // shuffling on the ring instead of walking where the original walks them.
  const fromPatrol = parsePatrolPoints(row)
    .filter((point) => !(point.x === spawn.x && point.y === spawn.y));
  if (fromPatrol.length) return { spawn, candidates: fromPatrol };
  // No usable patrol points in the data (most tutorial mobs ship with an
  // empty PatrolPos): eight ring offsets around the spawn, radius 2–3
  // cells, so the monster still visibly strolls near where it was born.
  const ring = [];
  for (const [dx, dy] of [[-3, -2], [3, -2], [-3, 2], [3, 2], [0, -3], [0, 3], [-3, 0], [3, 0]]) {
    ring.push({ x: spawn.x + dx, y: spawn.y + dy });
  }
  return { spawn, candidates: ring };
}

// The wander target for one node at one moment: the next stop on its
// route for this slot. Returns null when the node cannot wander (not a
// small mob, or no candidate differs from where it already is).
function wanderTargetForNode(row, nowMs = Date.now(), current = null) {
  if (!isWanderableCampaignNode(row)) return null;
  const { spawn, candidates } = wanderCandidates(row);
  if (!candidates.length) return null;
  const slot = Math.floor((Number(nowMs) || 0) / WANDER_SLOT_MS);
  const start = ((slot % candidates.length) + candidates.length) % candidates.length;
  for (let step = 0; step < candidates.length; step += 1) {
    const point = candidates[(start + step) % candidates.length];
    if (!current || point.x !== Number(current.x) || point.y !== Number(current.y)) {
      return { x: point.x, y: point.y, spawn };
    }
  }
  // Every candidate is where the mob already stands (a single patrol
  // point): walk back to the spawn so it still visibly moves instead of
  // freezing on that one cell.
  if (current && (Number(current.x) !== spawn.x || Number(current.y) !== spawn.y)) {
    return { x: spawn.x, y: spawn.y, spawn };
  }
  return null;
}

// Position-refresh entries (packet 4253) for every wanderable, uncleared
// node on the map. `currentByNodeId` is an optional Map of nodeId ->
// {x, y} last sent, so a node is never "moved" onto the cell it already
// stands on. Bosses, cleared nodes and non-mob nodes never appear here.
function wanderRefreshEntries(nodes, clearedNodeIds = [], nowMs = Date.now(), currentByNodeId = null) {
  const cleared = new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : []).map(Number));
  const entries = [];
  for (const row of Array.isArray(nodes) ? nodes : []) {
    if (cleared.has(Number(row && row.Id))) continue;
    const current = currentByNodeId ? currentByNodeId.get(Number(row && row.Id)) : null;
    const target = wanderTargetForNode(row, nowMs, current);
    if (!target) continue;
    entries.push({
      mapId: Number(row.CampaignId) || 0,
      nodeId: Number(row.Id) || 0,
      posX: target.x,
      posY: target.y,
      state: Number(row.NodeState) || 1,
    });
  }
  return entries;
}

// The wander entries for one active session, for the server ticker. The
// resolvers supply the visible nodes and cleared ids for the session's
// current map — releaseCampaign for a campaign map, tutorial for the
// tutorial maps — so this stays testable without the server's session
// tables. Wandering pauses while a battle is active (the refresh must not
// clobber the FIGHTING marker the client sets on battle start) and never
// runs for a destroyed socket. The last sent positions live on the
// session (localCampaignWanderCurrent, a Map nodeId -> {x, y}) so a mob
// with a single patrol point still oscillates instead of freezing.
function wanderEntriesForSession(session, account, resolvers, nowMs = Date.now()) {
  if (!session || !account || (session.socket && session.socket.destroyed)) return [];
  const battle = session.localTutorialBattle;
  if (battle && String(battle.state || '') === 'active') return [];
  const current = session.localCampaignWanderCurrent instanceof Map
    ? session.localCampaignWanderCurrent : null;
  if (session.localReleaseCampaign && resolvers && typeof resolvers.releaseCampaign === 'function') {
    const resolved = resolvers.releaseCampaign(session, account);
    if (!resolved) return [];
    return wanderRefreshEntries(resolved.nodes, resolved.clearedNodeIds, nowMs, current);
  }
  if (session.localTutorialStarted && resolvers && typeof resolvers.tutorial === 'function') {
    const resolved = resolvers.tutorial(session, account);
    if (!resolved) return [];
    return wanderRefreshEntries(resolved.nodes, resolved.clearedNodeIds, nowMs, current);
  }
  return [];
}

function recordWanderEntriesSent(session, entries) {
  if (!session || !Array.isArray(entries) || !entries.length) return;
  if (!(session.localCampaignWanderCurrent instanceof Map)) {
    session.localCampaignWanderCurrent = new Map();
  }
  for (const entry of entries) {
    session.localCampaignWanderCurrent.set(Number(entry.nodeId), { x: Number(entry.posX), y: Number(entry.posY) });
  }
}

// Where a node currently stands for one session, in world units: the last
// cell sent to that session on packet 4253, or null when the session has
// not received a wander update for it yet (a fresh session renders every
// node at its FixX/FixY until the first tick moves it).
function wanderedNodeWorldPosition(session, nodeId) {
  const current = session && session.localCampaignWanderCurrent instanceof Map
    ? session.localCampaignWanderCurrent.get(Number(nodeId)) : null;
  if (!current || !Number.isFinite(Number(current.x)) || !Number.isFinite(Number(current.y))) {
    return null;
  }
  return {
    x: Number(current.x) * CAMPAIGN_NODE_CELL_SIZE,
    y: Number(current.y) * CAMPAIGN_NODE_CELL_SIZE,
  };
}

// Distance from a player position to a campaign node, for the arrival
// checks (the position-sync handler and U_C_CAMPAIGN_ARRIVE). A wandered
// mob is fought where it actually stands, not where it was born: the
// distance is the nearer of the spawn (FixX/FixY) and the last-sent wander
// position. Without this, a mob on a far patrol point — 17 cells out in
// the Elemental Forest — would look reachable but never start its fight,
// because the player standing at the mob is ~340 units from its spawn
// while the combat radius is 160. Sessions that never received a wander
// update for the node (or nodes that never wander, like Bosses) measure
// against the spawn exactly as before.
function campaignNodeArrivalDistance(session, node, position) {
  if (!node || !position || !Number.isFinite(Number(position.x))
    || !Number.isFinite(Number(position.y))) return Infinity;
  const spawnDistance = Math.hypot(
    Number(position.x) - Number(node.FixX),
    Number(position.y) - Number(node.FixY),
  );
  const wandered = wanderedNodeWorldPosition(session, Number(node.Id));
  if (!wandered) return spawnDistance;
  return Math.min(spawnDistance, Math.hypot(
    Number(position.x) - wandered.x,
    Number(position.y) - wandered.y,
  ));
}

module.exports = {
  WANDER_SLOT_MS,
  CAMPAIGN_NODE_CELL_SIZE,
  isWanderableCampaignNode,
  parsePatrolPoints,
  wanderTargetForNode,
  wanderRefreshEntries,
  wanderEntriesForSession,
  recordWanderEntriesSent,
  wanderedNodeWorldPosition,
  campaignNodeArrivalDistance,
};
