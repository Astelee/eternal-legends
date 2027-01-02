'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  DAILY_TARGET_LIST_OPCODE,
  dailyTargetList,
} = require('./daily-target');

const REPO_ROOT = path.join(__dirname, '..');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

// Resolve through the 4.2.1.0 release-config map — the map the live
// server loads for the active client.
function table(name) {
  const map = JSON.parse(fs.readFileSync(
    path.join(DATA_DIR, 'release-config-map-4.2.1.0.json'), 'utf8',
  ));
  const mapped = map[`res/release/config/${name}.json`];
  let filename = mapped ? path.join(REPO_ROOT, mapped) : null;
  if (!filename || !fs.existsSync(filename)) {
    const found = fs.readdirSync(CONFIG_DIR)
      .find((entry) => entry === `${name}.json`
        || (entry.startsWith(`${name}-`) && entry.endsWith('.json')));
    filename = found ? path.join(CONFIG_DIR, found) : null;
  }
  if (!filename) throw new Error(`Missing bundled release config table: ${name}`);
  return JSON.parse(fs.readFileSync(filename, 'utf8'))[name];
}

const dailyTargetRows = table('t_s_dailytarget');
const systemOpenRows = table('t_s_systemopen');
const options = { dailyTargetRows, systemOpenRows, sylphArenaDailyAttempts: 10 };

function utcDayKey(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function soloArenaDayKey(nowMs) {
  const date = new Date(nowMs);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// A fixed "today" (2027-01-02 12:00 UTC) so the day keys are stable.
const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);

function account(gameState = {}) {
  return { userId: 7003, userName: 'Dex', grade: 160, gameState };
}

test('opcode 4883 is U_C_DAILY_TARGET_LIST', () => {
  assert.equal(DAILY_TARGET_LIST_OPCODE, 4883);
});

test('the 19 official daily-target systems are the 19 rows', () => {
  assert.equal(dailyTargetRows.length, 19);
  const systemIds = dailyTargetRows.map((row) => Number(row.SystemID)).sort((a, b) => a - b);
  assert.deepEqual(systemIds, [123, 127, 131, 132, 149, 151, 152, 153, 154, 155, 156, 159, 160, 161, 165, 167, 182, 15101, 15102]);
});

test('a fresh account gets the six mapped goals, all at zero', () => {
  const { list, unmapped } = dailyTargetList(account(), options, NOW);
  const byId = new Map(list.map((entry) => [entry.systemId, entry]));
  assert.deepEqual([...byId.keys()].sort((a, b) => a - b), [127, 151, 152, 153, 154, 15101]);
  // Every mapped goal reports done-today / daily-total.
  assert.deepEqual([byId.get(127).value, byId.get(127).maxValue], [0, 3]);
  assert.deepEqual([byId.get(152).value, byId.get(152).maxValue], [0, 50]);
  assert.deepEqual([byId.get(153).value, byId.get(153).maxValue], [0, 10]);
  assert.deepEqual([byId.get(154).value, byId.get(154).maxValue], [0, 20]);
  assert.deepEqual([byId.get(151).value, byId.get(151).maxValue], [0, 1]);
  assert.deepEqual([byId.get(15101).value, byId.get(15101).maxValue], [0, 1]);
  // Names come from t_s_systemopen (pt-BR).
  assert.equal(byId.get(127).name, 'Lar');
  assert.equal(byId.get(152).name, 'Arena Solo');
  assert.equal(byId.get(154).name, 'Missão de Recompensa');
  assert.equal(byId.get(15101).name, 'Torre dos Reis');
  // The list is sorted by the official TemplateID.
  assert.deepEqual(list.map((entry) => entry.templateId), [1, 10, 11, 12, 13, 15]);
  // The rest are reported as unmapped, not invented.
  assert.ok(unmapped.some((entry) => entry.systemId === 131 && entry.name === 'Catacumbas Esquecidas'));
  assert.ok(unmapped.some((entry) => entry.systemId === 15102 && entry.name === 'O Pináculo'));
});

test('progress comes from the real game state, not a guess', () => {
  const target = account({
    homeTree: { dateKey: utcDayKey(NOW), waterCount: 2 },
    soloArena: { dayKey: soloArenaDayKey(NOW), challengeCount: 7 },
    petChallenge: { dailyDate: '2027-01-02', attemptsUsed: 4, extraAttempts: 0 },
    offerRewardDailyDayKey: '2027-01-02',
    offerRewardDailyCount: 13,
    multiplayerCampaignAttempts: { dayKey: '2027-01-02', campaignCount: 0, campaignMaxcount: 1, counterVersion: 2 },
    spireRewardAttempts: { 8201: { dayKey: '2027-01-02', campaignCount: 0, campaignMaxcount: 1 } },
  });
  // The bounty day key uses the 05:00 reset; 2027-01-02 12:00 UTC is
  // after it, so the stored day key matches.
  const { list } = dailyTargetList(target, options, NOW);
  const byId = new Map(list.map((entry) => [entry.systemId, entry]));
  assert.deepEqual([byId.get(127).value, byId.get(127).maxValue], [2, 3]);
  assert.deepEqual([byId.get(152).value, byId.get(152).maxValue], [7, 50]);
  assert.deepEqual([byId.get(153).value, byId.get(153).maxValue], [4, 10]);
  assert.deepEqual([byId.get(154).value, byId.get(154).maxValue], [13, 20]);
  assert.deepEqual([byId.get(151).value, byId.get(151).maxValue], [1, 1]);
  assert.deepEqual([byId.get(15101).value, byId.get(15101).maxValue], [1, 1]);
});

test('yesterday’s counters read as zero (a new day resets the goals)', () => {
  const target = account({
    homeTree: { dateKey: '2027-01-01', waterCount: 3 },
    soloArena: { dayKey: '2027-01-01', challengeCount: 50 },
    petChallenge: { dailyDate: '2027-01-01', attemptsUsed: 10, extraAttempts: 0 },
    offerRewardDailyDayKey: '2027-01-01',
    offerRewardDailyCount: 20,
  });
  const { list } = dailyTargetList(target, options, NOW);
  const byId = new Map(list.map((entry) => [entry.systemId, entry]));
  for (const systemId of [127, 152, 153, 154]) {
    assert.equal(byId.get(systemId).value, 0, `system ${systemId} resets`);
  }
});

test('a level-46 player sees the mapped original goals (grade gate)', () => {
  const low = account();
  low.grade = 46;
  const { list, unmapped } = dailyTargetList(low, options, NOW);
  const byId = new Map(list.map((entry) => [entry.systemId, entry]));
  // ShowGrades <= 46 among the mapped goals: Lar 12, Arena Solo 16,
  // Masmorra MJ 20, Missão de Recompensa 17, Torre dos Reis 38.
  // (Arena de Silfo needs grade 50.) Five of the original seven
  // appear; Catacumbas Esquecidas (131) and O Pináculo (15102) are
  // reported as unmapped instead of invented.
  assert.deepEqual([...byId.keys()].sort((a, b) => a - b), [127, 151, 152, 154, 15101]);
  assert.ok(unmapped.some((entry) => entry.systemId === 131));
  assert.ok(unmapped.some((entry) => entry.systemId === 15102));
  assert.ok(!unmapped.some((entry) => entry.systemId === 154));
});
