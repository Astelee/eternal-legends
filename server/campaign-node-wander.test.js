'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  WANDER_SLOT_MS,
  isWanderableCampaignNode,
  parsePatrolPoints,
  wanderTargetForNode,
  wanderRefreshEntries,
  wanderEntriesForSession,
  recordWanderEntriesSent,
  wanderedNodeWorldPosition,
  campaignNodeArrivalDistance,
} = require('./campaign-node-wander');

// Elemental Forest map 2271, real rows: four small mobs (MasterType 42,
// soldiers only), the Cylon boss (MasterType 66, heroes) and the Chaotic
// Gate final boss (MasterType 41, heroes).
function forestNodes() {
  return [
    { Id: 227101, CampaignId: 2271, MasterType: 40, SonType: 2301, NodeState: 1, Heros: 0, Soldiers: 0, FixX: 650, FixY: 4610, PatrolPos: '' },
    { Id: 227102, CampaignId: 2271, MasterType: 42, SonType: 2250, NodeState: 1, Heros: 0, Soldiers: '4131,2|4131,8|4131,3|4131,9', FixX: 1210, FixY: 4130, PatrolPos: '60,206|61,194|73,203' },
    { Id: 227103, CampaignId: 2271, MasterType: 42, SonType: 2250, NodeState: 1, Heros: 0, Soldiers: '4131,2|4131,5|4131,8|4131,3|4131,6|4131,9', FixX: 889, FixY: 3550, PatrolPos: '44,177|55,160' },
    { Id: 227104, CampaignId: 2271, MasterType: 66, SonType: 2258, NodeState: 1, Heros: '3141,8|3142,4', Soldiers: 0, FixX: 1510, FixY: 2890, PatrolPos: '' },
    { Id: 227105, CampaignId: 2271, MasterType: 42, SonType: 2192, NodeState: 1, Heros: 0, Soldiers: '4132,2|4132,8|4132,3|4132,9', FixX: 1829, FixY: 2351, PatrolPos: '91,117|84,102' },
    { Id: 227106, CampaignId: 2271, MasterType: 42, SonType: 2192, NodeState: 1, Heros: 0, Soldiers: '4132,2|4132,5|4132,8|4132,3|4132,6|4132,9', FixX: 1310, FixY: 1671, PatrolPos: '65,83|52,72' },
    { Id: 227107, CampaignId: 2271, MasterType: 41, SonType: 2528, NodeState: 1, Heros: '3143,5|3144,5|3145,5', Soldiers: '', FixX: 1689, FixY: 650, PatrolPos: '' },
    { Id: 227110, CampaignId: 2271, MasterType: 61, SonType: 2334, NodeState: 1, Heros: 0, Soldiers: '4132,2|4132,5|4132,8|4132,3|4132,6|4132,9', FixX: 1970, FixY: 1950, PatrolPos: '' },
  ];
}

test('campaign node wander: only the weaker monsters wander, bosses stand still', () => {
  const nodes = forestNodes();
  const wanderable = nodes.filter(isWanderableCampaignNode).map((row) => Number(row.Id));
  assert.deepEqual(wanderable, [227102, 227103, 227105, 227106],
    'the four small mobs wander; the Cylon (MT66), the Chaotic Gate (MT41), the entry and the tomb do not');
});

test('campaign node wander: targets advance along the patrol route in data order', () => {
  // The client now WALKS the mob to each refresh target along a path
  // (see campaign-node-walk-client-patch.js), so the targets must
  // progress along the route instead of jumping between random far
  // points every slot — random targets would march the mob back and
  // forth across the whole route. The slot alone decides the stop
  // (slot % stops), so every player in a shared run still sees the
  // same positions without any shared server state.
  const nodes = forestNodes();
  const dacia = nodes.find((row) => Number(row.Id) === 227102);
  // Candidates in data order: (61, 194), (73, 203) — the spawn (60, 206)
  // is filtered out. Consecutive slots walk them in that order.
  const base = 1_700_000_000_000;
  const order = [];
  for (let step = 0; step < 6; step += 1) {
    const target = wanderTargetForNode(dacia, base + step * WANDER_SLOT_MS);
    order.push(`${target.x},${target.y}`);
  }
  assert.deepEqual(order,
    ['61,194', '73,203', '61,194', '73,203', '61,194', '73,203'],
    'the mob strolls its route stop by stop, in data order');
  assert.deepEqual(
    wanderTargetForNode(dacia, base + 2 * WANDER_SLOT_MS),
    wanderTargetForNode(dacia, base + 2 * WANDER_SLOT_MS),
    'the same slot still yields the same target for every session');

  // The ring fallback cycles around the spawn in its fixed order too.
  const bear = {
    Id: 1000103, CampaignId: 10001, MasterType: 42, SonType: 2101, NodeState: 1,
    Heros: 0, Soldiers: '2001,5', FixX: 911, FixY: 1170, PatrolPos: '',
  };
  const ring = [];
  for (let step = 0; step < 8; step += 1) {
    const target = wanderTargetForNode(bear, base + step * WANDER_SLOT_MS);
    ring.push(`${target.x},${target.y}`);
  }
  assert.equal(new Set(ring).size, 8, 'the ring is walked all the way around, not re-rolled');
});

test('campaign node wander: patrol points are the mob\'s real route, however far out', () => {
  const nodes = forestNodes();
  const dacia = nodes.find((row) => Number(row.Id) === 227102);
  assert.deepEqual(parsePatrolPoints(dacia),
    [{ x: 60, y: 206 }, { x: 61, y: 194 }, { x: 73, y: 203 }]);
  // Spawn cell is (60, 206): the (73, 203) point is 13 cells away. The
  // first version of the wander clamped every target to a 5-cell box, so
  // this point — and the whole data route — was never used: 289 of the 463
  // wanderable mobs had their patrol points entirely outside the box. The
  // route is walked in full now; the arrival check measures against the
  // mob's current position, so the fight still triggers out there.
  const seen = new Set();
  for (let step = 0; step < 24; step += 1) {
    const target = wanderTargetForNode(dacia, 1_700_000_000_000 + step * WANDER_SLOT_MS);
    seen.add(`${target.x},${target.y}`);
  }
  assert.ok(seen.has('73,203'), 'the far patrol point is walked, not discarded');
  assert.ok(seen.has('61,194'), 'the middle patrol point is walked too');
});

test('campaign node wander: the mobs near the final Boss walk their routes too', () => {
  const nodes = forestNodes();
  // 227105 sits past the Cylon (227104), near the Chaotic Gate (227107):
  // spawn cell (91, 117), patrol (91, 117)|(84, 102) — 15 cells out.
  // Diego's clarification (2026-12-30): the weaker monsters exist all over
  // the map, right up to the final Boss, and they all have to walk — the
  // wander is per node, not just near the map entry.
  const nearBoss = nodes.find((row) => Number(row.Id) === 227105);
  // Thread the last-sent position through the slots, as the ticker does:
  // a mob with a single patrol point oscillates between the point and
  // its spawn instead of freezing on the point.
  const seen = new Set();
  let current = null;
  for (let step = 0; step < 12; step += 1) {
    const target = wanderTargetForNode(nearBoss, 1_700_000_000_000 + step * WANDER_SLOT_MS, current);
    seen.add(`${target.x},${target.y}`);
    current = { x: target.x, y: target.y };
  }
  assert.ok(seen.has('84,102'), 'the mob near the final Boss walks to its far patrol point');
  assert.ok(seen.size > 1, 'it actually moves between stops instead of standing still');

  // The other near-boss mob, 227106: spawn (65, 83), patrol (65, 83)|(52, 72).
  const other = nodes.find((row) => Number(row.Id) === 227106);
  const otherSeen = new Set();
  let otherCurrent = null;
  for (let step = 0; step < 12; step += 1) {
    const target = wanderTargetForNode(other, 1_700_000_000_000 + step * WANDER_SLOT_MS, otherCurrent);
    otherSeen.add(`${target.x},${target.y}`);
    otherCurrent = { x: target.x, y: target.y };
  }
  assert.ok(otherSeen.has('52,72'), 'the second near-boss mob walks its far patrol point too');
});

test('campaign node wander: far patrol routes in other campaigns are walked too', () => {
  // Real rows from the shipped data: node 225103 (map 2251) patrols 26
  // cells out; node 111102 (map 1111) patrols 14 cells out.
  const far26 = {
    Id: 225103, CampaignId: 2251, MasterType: 42, SonType: 2250, NodeState: 1,
    Heros: 0, Soldiers: '4131,2', FixX: 1009, FixY: 829, PatrolPos: '50,41|76,40',
  };
  const far14 = {
    Id: 111102, CampaignId: 1111, MasterType: 42, SonType: 2250, NodeState: 1,
    Heros: 0, Soldiers: '4131,2', FixX: 988, FixY: 1629, PatrolPos: '51,81|35,77',
  };
  assert.equal(isWanderableCampaignNode(far26), true);
  assert.equal(isWanderableCampaignNode(far14), true);
  const seen26 = new Set();
  const seen14 = new Set();
  for (let step = 0; step < 12; step += 1) {
    const now = 1_700_000_000_000 + step * WANDER_SLOT_MS;
    seen26.add(`${wanderTargetForNode(far26, now).x},${wanderTargetForNode(far26, now).y}`);
    seen14.add(`${wanderTargetForNode(far14, now).x},${wanderTargetForNode(far14, now).y}`);
  }
  assert.ok(seen26.has('76,40'), 'the 26-cell patrol point is walked');
  assert.ok(seen14.has('35,77'), 'the 14-cell patrol point is walked');
});

test('campaign node wander: the target is deterministic per slot and moves over time', () => {
  const nodes = forestNodes();
  const dacia = nodes.find((row) => Number(row.Id) === 227103);
  const slot = 1_700_000_000_000;
  assert.deepEqual(wanderTargetForNode(dacia, slot), wanderTargetForNode(dacia, slot),
    'the same slot always yields the same target, so every player in a shared run sees the same spot');
  // Thread the last-sent position through, as the ticker does: 227103 has
  // a single patrol point off its spawn, so it oscillates point <-> spawn.
  const seen = new Set();
  let current = null;
  for (let step = 0; step < 12; step += 1) {
    const target = wanderTargetForNode(dacia, slot + step * WANDER_SLOT_MS, current);
    seen.add(`${target.x},${target.y}`);
    current = { x: target.x, y: target.y };
  }
  assert.ok(seen.size > 1, 'the mob actually moves across slots instead of standing still');
});

test('campaign node wander: a mob with no patrol data still strolls near its spawn', () => {
  const bear = {
    Id: 1000103, CampaignId: 10001, MasterType: 42, SonType: 2101, NodeState: 1,
    Heros: 0, Soldiers: '2001,5', FixX: 911, FixY: 1170, PatrolPos: '',
  };
  assert.equal(isWanderableCampaignNode(bear), true);
  const target = wanderTargetForNode(bear, 1_700_000_000_000);
  assert.ok(target, 'a ring offset is picked');
  // Spawn cell (45, 58); the ring offsets are 2–3 cells out.
  assert.ok(Math.max(Math.abs(target.x - 45), Math.abs(target.y - 58)) <= 5);
  assert.ok(!(target.x === 45 && target.y === 58), 'the target is not the spawn itself');
});

test('campaign node wander: refresh entries skip bosses and cleared nodes', () => {
  const nodes = forestNodes();
  const entries = wanderRefreshEntries(nodes, [227102, 227105], 1_700_000_000_000);
  const ids = entries.map((entry) => entry.nodeId).sort((a, b) => a - b);
  assert.deepEqual(ids, [227103, 227106],
    'cleared mobs stop wandering; bosses never get an entry');
  for (const entry of entries) {
    assert.equal(entry.mapId, 2271);
    assert.equal(entry.state, 1);
    assert.ok(Number.isInteger(entry.posX) && Number.isInteger(entry.posY));
  }
});

test('campaign node wander: a node is never moved onto the cell it already stands on', () => {
  const nodes = forestNodes();
  const dacia = nodes.find((row) => Number(row.Id) === 227103);
  const now = 1_700_000_000_000;
  const first = wanderTargetForNode(dacia, now);
  const current = new Map([[227103, { x: first.x, y: first.y }]]);
  const entries = wanderRefreshEntries(nodes, [], now, current);
  const moved = entries.find((entry) => entry.nodeId === 227103);
  assert.ok(moved, 'the mob still gets an entry');
  assert.ok(!(moved.posX === first.x && moved.posY === first.y),
    'the new target differs from the current cell');
});

test('campaign node wander: a mob with a single patrol point walks back to its spawn', () => {
  const mob = {
    Id: 227103, CampaignId: 2271, MasterType: 42, SonType: 2250, NodeState: 1,
    Heros: 0, Soldiers: '4131,2', FixX: 889, FixY: 3550, PatrolPos: '44,177|47,180',
  };
  // Spawn cell (44, 177); (47, 180) is the only candidate within the box.
  const now = 1_700_000_000_000;
  const first = wanderTargetForNode(mob, now);
  assert.deepEqual({ x: first.x, y: first.y }, { x: 47, y: 180 },
    'first the mob walks to its patrol point');
  const back = wanderTargetForNode(mob, now, { x: 47, y: 180 });
  assert.deepEqual({ x: back.x, y: back.y }, { x: 44, y: 177 },
    'then it walks back to the spawn instead of freezing on the one point');
});

test('campaign node wander: session entries pause during battle and skip destroyed sockets', () => {
  const nodes = forestNodes();
  const resolvers = {
    releaseCampaign: () => ({ nodes, clearedNodeIds: [] }),
    tutorial: () => ({ nodes, clearedNodeIds: [] }),
  };
  const now = 1_700_000_000_000;
  const session = { socket: {}, localReleaseCampaign: { campaignId: 9013, mapId: 2271 } };
  const entries = wanderEntriesForSession(session, { userId: 1 }, resolvers, now);
  assert.deepEqual(entries.map((entry) => entry.nodeId).sort((a, b) => a - b),
    [227102, 227103, 227105, 227106], 'a live campaign session gets the four small mobs');

  recordWanderEntriesSent(session, entries);
  const again = wanderEntriesForSession(session, { userId: 1 }, resolvers, now);
  assert.ok(again.length > 0, 'the next tick still moves the mobs');
  assert.ok(again.every((entry) => {
    const last = session.localCampaignWanderCurrent.get(entry.nodeId);
    return !(last && last.x === entry.posX && last.y === entry.posY);
  }), 'no mob is sent onto the cell it already stands on');

  const fighting = {
    socket: {}, localReleaseCampaign: { campaignId: 9013, mapId: 2271 },
    localTutorialBattle: { state: 'active' },
  };
  assert.deepEqual(wanderEntriesForSession(fighting, { userId: 1 }, resolvers, now), [],
    'wandering pauses while a battle is active');
  const dead = { socket: { destroyed: true }, localReleaseCampaign: { campaignId: 9013, mapId: 2271 } };
  assert.deepEqual(wanderEntriesForSession(dead, { userId: 1 }, resolvers, now), [],
    'a destroyed socket gets nothing');
  const idle = { socket: {} };
  assert.deepEqual(wanderEntriesForSession(idle, { userId: 1 }, resolvers, now), [],
    'a session on no map gets nothing');
});

test('campaign node wander: arrival is measured against the mob\'s current position', () => {
  const nodes = forestNodes();
  // 227105 near the final Boss: spawn (1829, 2351), far patrol cell
  // (84, 102) -> world (1680, 2040), ~340 units from the spawn. A player
  // standing at the wandered mob is ~340 units from the spawn — outside
  // the 160-unit combat radius — so measuring against the spawn alone
  // would never start the fight out there.
  const nearBoss = nodes.find((row) => Number(row.Id) === 227105);
  const session = { socket: {}, localCampaignWanderCurrent: new Map([[227105, { x: 84, y: 102 }]]) };
  assert.deepEqual(wanderedNodeWorldPosition(session, 227105), { x: 1680, y: 2040 },
    'the last-sent cell converts to world units (cell * 20)');
  assert.equal(wanderedNodeWorldPosition(session, 227103), null,
    'a node with no wander update has no wandered position');
  assert.equal(wanderedNodeWorldPosition({}, 227105), null,
    'a session with no wander map has no wandered position');

  // Player standing at the wandered mob: within radius of the mob.
  const atMob = campaignNodeArrivalDistance(session, nearBoss, { x: 1680, y: 2040 });
  assert.ok(atMob <= 160, `at the wandered mob the distance is ${atMob}, inside the 160 combat radius`);
  // Player standing at the spawn: within radius of the spawn.
  const atSpawn = campaignNodeArrivalDistance(session, nearBoss, { x: 1829, y: 2351 });
  assert.ok(atSpawn <= 160, `at the spawn the distance is ${atSpawn}, inside the radius`);
  // Player far from both: outside the radius.
  const far = campaignNodeArrivalDistance(session, nearBoss, { x: 100, y: 100 });
  assert.ok(far > 160, `far from both the distance is ${Math.round(far)}, outside the radius`);
  // No wander update: falls back to the spawn distance exactly.
  const fresh = campaignNodeArrivalDistance({}, nearBoss, { x: 1829, y: 2351 });
  assert.equal(fresh, 0, 'with no wander update the spawn distance is used');
  const freshFar = campaignNodeArrivalDistance({}, nearBoss, { x: 1680, y: 2040 });
  assert.ok(freshFar > 160, 'with no wander update the far patrol point is out of range of the spawn');
  // Missing inputs stay safe.
  assert.equal(campaignNodeArrivalDistance(session, null, { x: 0, y: 0 }), Infinity);
  assert.equal(campaignNodeArrivalDistance(session, nearBoss, null), Infinity);
  assert.equal(campaignNodeArrivalDistance(session, nearBoss, { x: NaN, y: 0 }), Infinity);
});

test('campaign node wander: a tutorial mob on the ring still triggers its fight', () => {
  // Tutorial combat radius is 80; the ring offsets are 2–3 cells
  // (40–60 units). The player at the wandered mob measures ~0 to the
  // wandered position, so the fight triggers.
  const bear = {
    Id: 1000103, CampaignId: 10001, MasterType: 42, SonType: 2101, NodeState: 1,
    Heros: 0, Soldiers: '2001,5', FixX: 911, FixY: 1170, PatrolPos: '',
  };
  const target = wanderTargetForNode(bear, 1_700_000_000_000);
  const session = { socket: {}, localCampaignWanderCurrent: new Map([[1000103, { x: target.x, y: target.y }]]) };
  const atMob = campaignNodeArrivalDistance(session, bear,
    { x: target.x * 20, y: target.y * 20 });
  assert.ok(atMob <= 80, `at the wandered tutorial mob the distance is ${atMob}, inside the 80 tutorial radius`);
});
