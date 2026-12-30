'use strict';

// Unit tests for server/battle-buff-visibility.js.
//
// The client rules these tests encode come from the 4.2.1.0 bundle
// (see the module header for the exact call sites):
// - the buff bar / role-detail panel lists a buffer only when
//   `currentTurn > 0 && Icon && AttackData in {1, 2}`;
// - `cleanOutTurnBuffer` deletes a buffer at the next turn refresh when
//   `currentTurn == 0 || countWay == 0`;
// - `addBuffer` drops a buffer whose template id has no row in
//   t_s_skillbuffertemplate.
// Run: node --test server/battle-buff-visibility.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PERMANENT_BUFF_TURNS,
  clientBufferCountWay,
  nextClientBufferId,
  statusRemainingTurns,
  battleClientBufferSync,
  clientBufferDisplays,
  clientBufferSurvivesTurnRefresh,
  clientBufferTemplateExists,
} = require('./battle-buff-visibility');

test('clientBufferCountWay never returns 0 (the client deletes countWay-0 buffers)', () => {
  assert.equal(clientBufferCountWay({ CountWay: -1 }), -1);
  assert.equal(clientBufferCountWay({ CountWay: 1 }), 1);
  assert.equal(clientBufferCountWay({ CountWay: 0 }), -1);
  assert.equal(clientBufferCountWay({}), -1);
  assert.equal(clientBufferCountWay(null), -1);
  assert.equal(clientBufferCountWay({ CountWay: 'bogus' }), -1);
});

test('nextClientBufferId is unique per battle and above every template id', () => {
  const battle = {};
  const ids = [nextClientBufferId(battle), nextClientBufferId(battle), nextClientBufferId(battle)];
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every((id) => id >= 100000000), `ids must be >= 1e8 (got ${ids.join(',')})`);
  assert.ok(ids[0] < ids[1] && ids[1] < ids[2], 'ids increase');
  // A second battle starts its own counter; ids still never collide with
  // BattlePrepareMsg buffer ids (= templateId, at most ~50,000,001).
  const other = {};
  assert.ok(nextClientBufferId(other) >= 100000000);
});

test('statusRemainingTurns counts the cast round and the expiry round', () => {
  // Cast at round 0 with ValidCount 2: live rounds 0-1, expiresRound 1.
  assert.equal(statusRemainingTurns({ expiresRound: 1 }, 0), 2);
  assert.equal(statusRemainingTurns({ expiresRound: 1 }, 1), 1);
  assert.equal(statusRemainingTurns({ expiresRound: 1 }, 2), 0);
  assert.equal(statusRemainingTurns({ expiresRound: Number.MAX_SAFE_INTEGER }, 5), null);
  assert.equal(statusRemainingTurns({}, 0), null);
});

test('clientBufferDisplays mirrors the buff-bar filter', () => {
  const iconTemplate = { Icon: '/buff_atk.png', AttackData: 1 };
  assert.equal(clientBufferDisplays({ curTurn: 2 }, iconTemplate), true);
  // The old prepare-path value (-1) hid every passive aura.
  assert.equal(clientBufferDisplays({ curTurn: -1 }, iconTemplate), false);
  assert.equal(clientBufferDisplays({ curTurn: 0 }, iconTemplate), false);
  // No icon in the template (Cosmos DefaultSkills before the icon fix,
  // dispel/heal rune buffers): never listed.
  assert.equal(clientBufferDisplays({ curTurn: 2 }, { Icon: '', AttackData: 1 }), false);
  assert.equal(clientBufferDisplays({ curTurn: 2 }, { Icon: null, AttackData: 1 }), false);
  // Debuffs (AttackData 2) list; anything else does not.
  assert.equal(clientBufferDisplays({ curTurn: 2 }, { Icon: '/debuff_chaos.png', AttackData: 2 }), true);
  assert.equal(clientBufferDisplays({ curTurn: 2 }, { Icon: '/buff_atk.png', AttackData: 3 }), false);
  assert.equal(clientBufferDisplays({ curTurn: 2 }, null), false);
});

test('clientBufferSurvivesTurnRefresh mirrors cleanOutTurnBuffer', () => {
  // The old cast-path value (curRound 0) deleted the Brutality buffer in
  // the same action that added it.
  assert.equal(clientBufferSurvivesTurnRefresh({ curTurn: 1, curRound: 0 }), false);
  assert.equal(clientBufferSurvivesTurnRefresh({ curTurn: 1, curRound: -1 }), true);
  assert.equal(clientBufferSurvivesTurnRefresh({ curTurn: 2, curRound: 1 }), true);
  assert.equal(clientBufferSurvivesTurnRefresh({ curTurn: 0, curRound: -1 }), false);
  assert.equal(clientBufferSurvivesTurnRefresh(null), false);
});

test('clientBufferTemplateExists mirrors the addBuffer template lookup', () => {
  assert.equal(clientBufferTemplateExists({ Id: 9210 }), true);
  assert.equal(clientBufferTemplateExists(undefined), false);
  assert.equal(clientBufferTemplateExists(null), false);
});

function runeStatus(overrides = {}) {
  return {
    templateId: 9210,
    sourceId: 1,
    targetId: 1,
    attackType: 20,
    valuePercent: 80,
    expiresRound: 1,
    clientBufferId: 100000001,
    clientMaxTurn: 2,
    clientCountWay: -1,
    clientExeWay: 3,
    clientPressedNum: 1,
    ...overrides,
  };
}

test('sync refreshes a live buff when its remaining turns change', () => {
  const battle = { round: 0, activeSkillBuffers: [runeStatus()] };
  // The cast action already sent the buffer with curTurn 2.
  let out = battleClientBufferSync(battle, [{
    bufferId: 100000001, templateId: 9210, sourceId: 1, targetId: 1,
    curTurn: 2, maxTurn: 2, curRound: -1, exeWay: 3, pressedNum: 1,
  }]);
  assert.deepEqual(out, [], 'the cast itself needs no refresh');
  // Next round: 1 turn left, nothing new sent yet -> one refresh.
  battle.round = 1;
  out = battleClientBufferSync(battle, []);
  assert.equal(out.length, 1, `expected one refresh (got ${JSON.stringify(out)})`);
  assert.equal(out[0].templateId, 9210);
  assert.equal(out[0].bufferId, 100000001, 'the refresh reuses the cast buffer id');
  assert.equal(out[0].curTurn, 1, 'remaining turns count down');
  assert.equal(out[0].targetId, 1);
  assert.notEqual(out[0].curRound, 0, 'the refresh must not carry curRound 0');
  // Same round again, nothing changed -> silent.
  out = battleClientBufferSync(battle, []);
  assert.deepEqual(out, [], 'no duplicate refresh for unchanged remaining turns');
});

test('sync removes a buff when its status expires', () => {
  const battle = { round: 0, activeSkillBuffers: [runeStatus()] };
  battleClientBufferSync(battle, [{
    bufferId: 100000001, templateId: 9210, sourceId: 1, targetId: 1,
    curTurn: 2, maxTurn: 2, curRound: -1, exeWay: 3, pressedNum: 1,
  }]);
  // Round 2: the 2-turn buff expired; the filter dropped the status.
  battle.round = 2;
  battle.activeSkillBuffers = [];
  const out = battleClientBufferSync(battle, []);
  assert.equal(out.length, 1, `expected one removal (got ${JSON.stringify(out)})`);
  assert.equal(out[0].templateId, 9210);
  assert.equal(out[0].bufferId, 100000001, 'the removal targets the cast buffer id');
  assert.equal(out[0].curTurn, 0, 'curTurn 0 is what makes the client delete it');
  // The removal is sent once.
  assert.deepEqual(battleClientBufferSync(battle, []), [], 'no duplicate removal');
});

test('sync removes a buff when it is dispelled mid-fight', () => {
  const battle = { round: 0, activeSkillBuffers: [runeStatus()] };
  battleClientBufferSync(battle, [{
    bufferId: 100000001, templateId: 9210, sourceId: 1, targetId: 1,
    curTurn: 2, maxTurn: 2, curRound: -1, exeWay: 3, pressedNum: 1,
  }]);
  // A Purge dispelled it in round 0: the status is gone while still
  // within its duration, so the icon must disappear now, not at expiry.
  battle.activeSkillBuffers = [];
  const out = battleClientBufferSync(battle, []);
  assert.equal(out.length, 1);
  assert.equal(out[0].curTurn, 0);
});

test('sync skips permanent statuses and statuses never sent to the client', () => {
  const battle = {
    round: 3,
    activeSkillBuffers: [
      // A permanent status (e.g. a monster passive aura): permanent, so
      // the sync never refreshes it.
      { ...runeStatus(), templateId: 80702, expiresRound: Number.MAX_SAFE_INTEGER, clientBufferId: 80702 },
      // A server-only status (e.g. a talent rage marker): no client
      // buffer was ever sent for it.
      { ...runeStatus(), templateId: 9210, clientBufferId: 0 },
    ],
  };
  assert.deepEqual(battleClientBufferSync(battle, []), []);
});

test('sync groups pet stacks into one icon with the live stack count', () => {
  const stack = (expiresRound, clientPressedNum) => ({
    templateId: 722201,
    sourceId: 0x10000001,
    targetId: 1,
    attackType: 16,
    valueAdd: 5,
    expiresRound,
    clientBufferId: 722201,
    clientMaxTurn: 3,
    clientCountWay: -1,
    clientExeWay: 3,
    clientPressedNum,
  });
  const battle = {
    round: 1,
    activeSkillBuffers: [
      stack(2, 1),
      stack(3, 2),
      stack(3, 3),
    ],
  };
  // The last action sent the stack buffer with pressedNum 3, curTurn 3.
  battleClientBufferSync(battle, [{
    bufferId: 722201, templateId: 722201, sourceId: 0x10000001, targetId: 1,
    curTurn: 3, maxTurn: 3, curRound: -1, exeWay: 3, pressedNum: 3,
  }]);
  // Round 2: the oldest stack (expiresRound 2) is still live, so the
  // icon stays at 3 stacks; the newest stack has 2 turns left.
  battle.round = 2;
  let out = battleClientBufferSync(battle, []);
  assert.equal(out.length, 1);
  assert.equal(out[0].templateId, 722201);
  assert.equal(out[0].curTurn, 2, 'remaining turns follow the newest stack');
  assert.equal(out[0].pressedNum, 3, 'pressedNum is the live stack count');
  // Round 3: the oldest stack expired (2 live) -> refresh to 2 stacks.
  battle.round = 3;
  battle.activeSkillBuffers = battle.activeSkillBuffers.filter((s) => s.expiresRound >= 3);
  out = battleClientBufferSync(battle, []);
  assert.equal(out.length, 1);
  assert.equal(out[0].pressedNum, 2, 'the icon drops to 2 stacks when one expires');
  assert.equal(out[0].curTurn, 1);
  // Round 4: all stacks expired -> one removal, not three.
  battle.round = 4;
  battle.activeSkillBuffers = [];
  out = battleClientBufferSync(battle, []);
  assert.equal(out.length, 1, 'one removal for the whole stack icon');
  assert.equal(out[0].curTurn, 0);
  assert.equal(out[0].pressedNum, 2, 'the removal keeps the last shown stack count');
});

test('sync records what the action sends and skips ids already in the order', () => {
  const battle = { round: 0, activeSkillBuffers: [runeStatus()] };
  // The status is live and its buffer is already in this order (the
  // cast) — the sync must not emit a second copy.
  const out = battleClientBufferSync(battle, [{
    bufferId: 100000001, templateId: 9210, sourceId: 1, targetId: 1,
    curTurn: 2, maxTurn: 2, curRound: -1, exeWay: 3, pressedNum: 1,
  }]);
  assert.deepEqual(out, []);
  // The sent map now knows about it: a later action in the same round
  // with no new information stays silent.
  assert.deepEqual(battleClientBufferSync(battle, []), []);
});

test('PERMANENT_BUFF_TURNS displays (positive) and survives the refresh', () => {
  assert.ok(PERMANENT_BUFF_TURNS > 0, 'permanent auras need a positive curTurn to render');
  assert.equal(
    clientBufferDisplays(
      { curTurn: PERMANENT_BUFF_TURNS },
      { Icon: '/buff_atk.png', AttackData: 1 },
    ),
    true,
  );
  assert.equal(
    clientBufferSurvivesTurnRefresh({ curTurn: PERMANENT_BUFF_TURNS, curRound: -1 }),
    true,
  );
});
