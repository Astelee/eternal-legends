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
// Wander targets are deterministic per 10 s slot (a hash of nodeId + slot),
// so every player in a shared multiplayer run sees the same positions
// without any shared server state. A target is either a PatrolPos point
// from the data (within 5 cells of the spawn) or a pseudo-random point in
// the 5-cell box around the spawn. The 5-cell radius keeps the wander
// inside the 160-unit mob arrival radius (8 cells), so walking up to a
// wandered monster still triggers its battle — the server's arrival check
// measures against the spawn FixX/FixY, and a player standing at the mob
// is at most 5 cells (100 units) from it.

const WANDER_SLOT_MS = 10_000;
const WANDER_MAX_CELLS = 5;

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
    x: Math.floor((Number(row && row.FixX) || 0) / 20),
    y: Math.floor((Number(row && row.FixY) || 0) / 20),
  };
}

function withinWanderBox(spawn, point) {
  return Math.max(Math.abs(point.x - spawn.x), Math.abs(point.y - spawn.y)) <= WANDER_MAX_CELLS;
}

// Small deterministic hash (FNV-1a over the decimal text) so the wander
// target for a node in a slot is stable across sessions and restarts.
function hashSlot(nodeId, slot) {
  const text = `${Number(nodeId) || 0}:${Math.floor(Number(slot) || 0)}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function wanderCandidates(row) {
  const spawn = spawnCell(row);
  const fromPatrol = parsePatrolPoints(row)
    .filter((point) => withinWanderBox(spawn, point)
      && !(point.x === spawn.x && point.y === spawn.y));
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

// The wander target for one node at one moment. Returns null when the node
// cannot wander (not a small mob, or no candidate differs from where it
// already is).
function wanderTargetForNode(row, nowMs = Date.now(), current = null) {
  if (!isWanderableCampaignNode(row)) return null;
  const { spawn, candidates } = wanderCandidates(row);
  if (!candidates.length) return null;
  const slot = Math.floor((Number(nowMs) || 0) / WANDER_SLOT_MS);
  const start = hashSlot(Number(row.Id), slot) % candidates.length;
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

module.exports = {
  WANDER_SLOT_MS,
  WANDER_MAX_CELLS,
  isWanderableCampaignNode,
  parsePatrolPoints,
  wanderTargetForNode,
  wanderRefreshEntries,
  wanderEntriesForSession,
  recordWanderEntriesSent,
};
