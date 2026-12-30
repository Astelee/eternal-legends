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

test('campaign node wander: patrol points are parsed and clamped to the 5-cell box', () => {
  const nodes = forestNodes();
  const dacia = nodes.find((row) => Number(row.Id) === 227102);
  assert.deepEqual(parsePatrolPoints(dacia),
    [{ x: 60, y: 206 }, { x: 61, y: 194 }, { x: 73, y: 203 }]);
  // Spawn cell is (60, 206): the (73, 203) point is 13 cells away, outside
  // the 5-cell arrival-safe box, so the wander never sends the mob there.
  const target = wanderTargetForNode(dacia, 1_700_000_000_000);
  assert.ok(target, 'a target is picked');
  assert.ok(Math.max(Math.abs(target.x - 60), Math.abs(target.y - 206)) <= 5,
    'the target stays within 5 cells of the spawn');
  assert.ok(!(target.x === 73 && target.y === 203), 'the far patrol point is never used');
});

test('campaign node wander: the target is deterministic per slot and moves over time', () => {
  const nodes = forestNodes();
  const dacia = nodes.find((row) => Number(row.Id) === 227103);
  const slot = 1_700_000_000_000;
  assert.deepEqual(wanderTargetForNode(dacia, slot), wanderTargetForNode(dacia, slot),
    'the same slot always yields the same target, so every player in a shared run sees the same spot');
  const seen = new Set();
  for (let step = 0; step < 12; step += 1) {
    const target = wanderTargetForNode(dacia, slot + step * WANDER_SLOT_MS);
    seen.add(`${target.x},${target.y}`);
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
