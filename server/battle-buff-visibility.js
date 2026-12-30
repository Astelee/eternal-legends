'use strict';

// Client buff-bar visibility for battle buffers.
//
// Root cause (Diego, 2026-12-30): he cast the Brutality rune and the buff
// never appeared as active anywhere on the character — not for him, and
// not for an online opponent in PvP. The server was sending the buffer
// and applying the effect (damage went up ~1.8x), but the client never
// rendered it. The 4.2.1.0 bundle explains why — three of its rules, all
// in the battle buff path, conspire against the values the server sent:
//
// 1. `readBufferII` (AttackOrderMsg) maps the protocol straight through:
//    `processType = seeType`, `currentTurn = curTurn`,
//    `countWay = curRound`. `fC.ADD = 0`, `fC.EFFECTIVE = 1`,
//    `fC.REMOVE = 2`.
// 2. `BaseSkill.bufferProcess` adds the buffer, and the same skill action
//    then calls `getCurrentRole().refreshBufferTurn()` ->
//    `cleanOutTurnBuffer()`, which REMOVES every buffer with
//    `currentTurn == 0 || countWay == 0`. The cast path sent
//    `curRound: 0`, so the Brutality buffer (and the pet Tension stacks,
//    which had the same value) was added and deleted in the same action
//    — it never survived long enough to render.
// 3. The buff bar (`__reFreshBuffer` / `updateBufferData`) and the
//    click-a-role detail panel (`getBuffersWithFiller`) only list buffers
//    with `currentTurn > 0 && Icon && AttackData in {1, 2}`. The
//    BattlePrepareMsg path sent `curTurn: -1` for every passive aura
//    (hero Cosmos DefaultSkills, pet auras, monster passives), so none of
//    them ever rendered either — the ae20b80 auras and the a0e4630 monster
//    passives were present in the packet but invisible on screen.
//
// The client never decrements `currentTurn` itself: a buff's remaining
// turns are whatever the server last sent, and it disappears only when
// the server sends it again with `curTurn: 0` (or `seeType: 2` / REMOVE).
// So the server must (a) send displayable values at creation, (b) refresh
// the remaining turns on later actions, and (c) send a `curTurn: 0`
// removal when the effect ends (expiry, dispel, ...). That is what
// `battleClientBufferSync` does: it diffs the statuses the server
// currently holds against the buffers it has already told the client
// about (`battle.sentClientBuffers`) and emits the refresh/removal
// entries for this action's AttackOrderMsg. Because the order is the same
// packet the PvP opponent receives through the mirrored/shared order,
// the refresh/removal reaches both clients.
//
// Displayable values, per the client rules above:
// - timed buff: `curTurn` = remaining turns (ValidCount at cast,
//   counting down), `curRound` = the template's CountWay (never 0),
//   `maxTurn` = ValidCount.
// - permanent aura: `curTurn` = PERMANENT_BUFF_TURNS (99 — the client
//   never counts down, so it reads as "always on"), `curRound` = the
//   template's CountWay (never 0).
// - `bufferId` must be unique per (role, buffer): the client keys
//   updates by id (`copyBufferData` overwrites the existing entry), so a
//   reused id merges two different buffs into one. Cast buffers used to
//   derive the id from `battle.turn * 1000 + index`, which collided
//   between the skill's own buffers and the talent-effect buffers of the
//   same action; they now use a battle-scoped counter instead.
//   BattlePrepareMsg buffers keep `bufferId = templateId` (one per role
//   per template, deduped by the `seen` set there).

const PERMANENT_BUFF_TURNS = 99;

// First cast/stack buffer id. Above every template id in
// t_s_skillbuffertemplate (largest is ~50,000,001), so a counter id can
// never collide with a BattlePrepareMsg buffer id (= templateId).
const FIRST_CLIENT_BUFFER_ID = 100000000;

// The template's CountWay, but never 0: the client treats countWay == 0
// as "no triggers left" and deletes the buffer at the next turn refresh.
// -1 means "not trigger-counted" (duration governed by turns instead).
function clientBufferCountWay(template) {
  const countWay = Number(template && template.CountWay);
  if (Number.isFinite(countWay) && countWay !== 0) return countWay;
  return -1;
}

// Unique client buffer id for this battle (cast/stack buffers only).
function nextClientBufferId(battle) {
  const next = Math.max(
    FIRST_CLIENT_BUFFER_ID,
    Number(battle && battle.nextClientBufferId) || FIRST_CLIENT_BUFFER_ID,
  );
  if (battle) battle.nextClientBufferId = next + 1;
  return next;
}

// Remaining turns of a live status at the current round, for the client
// tooltip ("Turnos: X"). A status is live for rounds
// `castRound .. expiresRound` inclusive, i.e. `validCount` rounds.
function statusRemainingTurns(status, round) {
  const expiresRound = Number(status && status.expiresRound);
  if (!Number.isFinite(expiresRound)) return null;
  // BattlePrepareMsg statuses are permanent (expiresRound is
  // Number.MAX_SAFE_INTEGER): they never count down.
  if (expiresRound >= Number.MAX_SAFE_INTEGER) return null;
  return Math.max(0, expiresRound - Math.max(0, Number(round) || 0) + 1);
}

// One client-buffer entry for a status refresh/removal. `curTurn` is the
// remaining turns (0 = remove). Fields the client ignores for a refresh
// (damage, unSkillIds) are left empty; the id is what makes the client
// update the existing entry instead of adding a duplicate.
function statusClientBuffer(status, curTurn) {
  return {
    bufferId: Number(status.clientBufferId),
    templateId: Number(status.templateId),
    sourceId: Number(status.sourceId) || 0,
    targetId: Number(status.targetId) || 0,
    curTurn,
    execFrame: 0,
    seeType: 0,
    exeWay: Number(status.clientExeWay) || 1,
    pressedNum: Math.max(1, Number(status.clientPressedNum) || 1),
    damage: [],
    maxTurn: Math.max(1, Number(status.clientMaxTurn) || curTurn || 1),
    unSkillIds: [],
    isPermanent: false,
    curRound: Number(status.clientCountWay) || -1,
    maxRound: Number(status.clientCountWay) || -1,
    level: 1,
  };
}

// Diff the battle's live statuses against the buffers the client already
// shows, and return the AttackOrderMsg buffer entries that keep the
// client's buff bar in sync for this action:
// - a live status whose remaining turns changed since it was last sent
//   gets a refresh (same bufferId, updated curTurn);
// - a status the client shows but the server no longer holds (expired,
//   dispelled, ...) gets a removal (curTurn 0 — the client's
//   processBuffer deletes it on `currentTurn == 0`).
// Permanent statuses (no finite expiresRound) never change and are
// skipped. Statuses without a clientBufferId were never sent to the
// client, so there is nothing to refresh or remove. Buffer ids already
// present in this action's `currentBuffers` (e.g. the cast that just
// created the status) are skipped to avoid a duplicate entry.
// Statuses are grouped by (targetId, templateId): the client shows one
// icon per (template, target), so a stacking buff (pet Tension: one
// server status per stack) refreshes as a single entry whose pressedNum
// is the live stack count and whose remaining turns are the newest
// stack's. `battle.sentClientBuffers` (Map keyed
// `${targetId}:${bufferId}`) is the server's record of what the client
// shows; it is created lazily per battle and updated here for every entry
// emitted or already present.
function battleClientBufferSync(battle, currentBuffers = []) {
  if (!battle || typeof battle !== 'object') return [];
  const round = Math.max(0, Number(battle.round) || 0);
  const sent = battle.sentClientBuffers instanceof Map
    ? battle.sentClientBuffers
    : (battle.sentClientBuffers = new Map());
  const present = new Set(
    (Array.isArray(currentBuffers) ? currentBuffers : [])
      .map((buffer) => `${Number(buffer.targetId) || 0}:${Number(buffer.bufferId) || 0}`),
  );
  // Record what this action already sends, so a later action diffs
  // against it (the cast's own buffers are the client's ground truth
  // from this action on).
  for (const buffer of Array.isArray(currentBuffers) ? currentBuffers : []) {
    const key = `${Number(buffer.targetId) || 0}:${Number(buffer.bufferId) || 0}`;
    sent.set(key, {
      templateId: Number(buffer.templateId),
      targetId: Number(buffer.targetId) || 0,
      sourceId: Number(buffer.sourceId) || 0,
      bufferId: Number(buffer.bufferId),
      lastCurTurn: Number(buffer.curTurn),
      maxTurn: Number(buffer.maxTurn),
      countWay: Number(buffer.curRound),
      exeWay: Number(buffer.exeWay) || 1,
      pressedNum: Number(buffer.pressedNum) || 1,
    });
  }
  const out = [];
  const groups = new Map();
  for (const status of Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : []) {
    const bufferId = Number(status && status.clientBufferId) || 0;
    if (!bufferId) continue;
    const remaining = statusRemainingTurns(status, round);
    if (remaining === null || remaining < 1) continue;
    const groupKey = `${Number(status.targetId) || 0}:${Number(status.templateId) || 0}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { statuses: [], templateId: Number(status.templateId) || 0, targetId: Number(status.targetId) || 0 };
      groups.set(groupKey, group);
    }
    group.statuses.push(status);
  }
  const liveKeys = new Set();
  for (const group of groups.values()) {
    // The newest stack sets the remaining turns and the buffer id;
    // pressedNum is the live stack count (for a single-instance buff
    // both are just itself).
    const rep = [...group.statuses].sort(
      (a, b) => Number(b.expiresRound) - Number(a.expiresRound),
    )[0];
    const remaining = statusRemainingTurns(rep, round);
    const bufferId = Number(rep.clientBufferId) || 0;
    if (!bufferId) continue;
    const key = `${group.targetId}:${bufferId}`;
    liveKeys.add(key);
    if (present.has(key)) continue;
    const last = sent.get(key);
    if (last && Number(last.lastCurTurn) === remaining
      && Number(last.pressedNum) === group.statuses.length) continue;
    out.push(statusClientBuffer({
      ...rep,
      clientPressedNum: group.statuses.length,
    }, remaining));
    sent.set(key, {
      templateId: group.templateId,
      targetId: group.targetId,
      sourceId: Number(rep.sourceId) || 0,
      bufferId,
      lastCurTurn: remaining,
      maxTurn: Number(rep.clientMaxTurn) || remaining,
      countWay: Number(rep.clientCountWay),
      exeWay: Number(rep.clientExeWay) || 1,
      pressedNum: group.statuses.length,
    });
  }
  for (const [key, shown] of sent) {
    if (liveKeys.has(key) || present.has(key)) continue;
    // The client no longer has a live status for this buffer: tell it to
    // drop the icon. The status object is gone, so rebuild the entry
    // from the sent record.
    out.push(statusClientBuffer({
      clientBufferId: shown.bufferId,
      templateId: shown.templateId,
      sourceId: shown.sourceId,
      targetId: shown.targetId,
      clientMaxTurn: shown.maxTurn,
      clientCountWay: shown.countWay,
      clientExeWay: shown.exeWay,
      clientPressedNum: shown.pressedNum,
    }, 0));
    sent.delete(key);
  }
  return out;
}

// --- Client display predicates, mirroring the 4.2.1.0 bundle exactly ---
// Used by the tests to prove a server-sent buffer actually renders; keep
// them in sync with the bundle (BaseRoleInfo.addBuffer,
// BaseRoleInfo.cleanOutTurnBuffer, BufferListController.__reFreshBuffer,
// BaseRoleInfo.getBuffersWithFiller).

// The buff bar / role-detail list shows a buffer only when it has a
// positive remaining-turn count, an icon in the template, and an
// AttackData of 1 (buff) or 2 (debuff).
function clientBufferDisplays(buffer, template) {
  if (!buffer || !template) return false;
  if (!(Number(buffer.curTurn) > 0)) return false;
  if (!template.Icon) return false;
  const attackData = Number(template.AttackData);
  return attackData === 1 || attackData === 2;
}

// cleanOutTurnBuffer deletes a buffer at the next turn refresh when
// currentTurn == 0 or countWay == 0. A buffer survives only when both
// are non-zero.
function clientBufferSurvivesTurnRefresh(buffer) {
  if (!buffer) return false;
  return Number(buffer.curTurn) !== 0 && Number(buffer.curRound) !== 0;
}

// The template lookup in addBuffer: without a row in
// t_s_skillbuffertemplate the client warns "[BaseRoleInfo]前后端buff信息
// 不一致" and drops the buffer entirely.
function clientBufferTemplateExists(template) {
  return Boolean(template);
}

module.exports = {
  PERMANENT_BUFF_TURNS,
  FIRST_CLIENT_BUFFER_ID,
  clientBufferCountWay,
  nextClientBufferId,
  statusRemainingTurns,
  statusClientBuffer,
  battleClientBufferSync,
  clientBufferDisplays,
  clientBufferSurvivesTurnRefresh,
  clientBufferTemplateExists,
};
