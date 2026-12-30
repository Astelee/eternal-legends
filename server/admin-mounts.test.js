'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  MOUNT_MAX_STAR_LEVEL,
  adminMountSummary,
  adminMaxRefineAllMounts,
  mountSoulScoreFor,
} = require('./admin-mounts');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

function configMap() {
  const filename = fs.readdirSync(DATA_DIR)
    .find((entry) => entry.startsWith('release-config-map-') && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
}

function table(name) {
  const map = configMap();
  const mapped = map[`res/release/config/${name}.json`];
  const filename = mapped ? path.basename(mapped)
    : fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

const mountTemplates = table('t_s_mounttemplate');
const options = { mountTemplates };

const USER_ID = 7002;

function mountEntry(templateId, overrides = {}) {
  return {
    mountTempId: templateId,
    isExist: overrides.isExist ?? true,
    activeDate: '2026-01-01 00:00:00',
    expairDate: overrides.expairDate ?? '2000-01-01 00:00:00',
    param1: 0,
    param2: 0,
    starLevel: overrides.starLevel ?? 0,
    blessing: overrides.blessing ?? 0,
  };
}

function account(mountAvatars = []) {
  return {
    userId: USER_ID,
    grade: 160,
    gameState: { gold: 2000000000, mountAvatars, mountSoulScore: 0 },
  };
}

test('refinement cap is 5 stars and the real table has 12 unrefinable mounts', () => {
  assert.equal(MOUNT_MAX_STAR_LEVEL, 5);
  const unrefinable = mountTemplates.filter((row) => Number(row.StarItem) <= 0)
    .map((row) => Number(row.TemplateId)).sort((a, b) => a - b);
  assert.deepEqual(unrefinable, [1000, 1006, 2001, 3001, 4001, 5001, 6001, 7001, 9001, 9002, 9003, 9004]);
  const refinable = mountTemplates.filter((row) => Number(row.StarItem) > 0);
  assert.equal(refinable.length, 475);
  for (const row of refinable) {
    assert.ok(Number(row.StarPower) >= 0, `${row.TemplateId} StarPower`);
    assert.ok(Number(row.StarSoulScore) >= 0, `${row.TemplateId} StarSoulScore`);
  }
});

test('summary reports owned mounts, maxed, unrefinable, expired and inactive', () => {
  const dex = account([
    mountEntry(1002, { starLevel: 2, blessing: 1 }),
    mountEntry(1003, { starLevel: 5, blessing: 0 }),
    mountEntry(1000, { starLevel: 0 }),
    mountEntry(1004, { starLevel: 3, expairDate: '2020-01-01 00:00:00' }),
    mountEntry(1005, { starLevel: 1, isExist: false }),
  ]);
  const summary = adminMountSummary(dex, options);
  assert.equal(summary.totalOwned, 4);
  assert.equal(summary.maxedCount, 1);
  assert.equal(summary.refinableCount, 3);
  assert.equal(summary.cannotRefineCount, 1);
  assert.equal(summary.expiredCount, 1);
  assert.deepEqual(summary.inactiveTemplateIds, [1005]);
  const byId = new Map(summary.mounts.map((mount) => [mount.templateId, mount]));
  assert.equal(byId.get(1002).starLevel, 2);
  assert.equal(byId.get(1002).refinable, true);
  assert.equal(byId.get(1002).isMaxed, false);
  assert.equal(byId.get(1003).isMaxed, true);
  assert.equal(byId.get(1000).refinable, false);
  assert.equal(byId.get(1004).expired, true);
});

test('max-refine-all sets every owned refinable mount to 5 stars and recomputes the soul score', () => {
  const dex = account([
    mountEntry(1002, { starLevel: 2, blessing: 1 }),
    mountEntry(1003, { starLevel: 5, blessing: 0 }),
    mountEntry(1000, { starLevel: 0 }),
    mountEntry(1004, { starLevel: 3, expairDate: '2020-01-01 00:00:00' }),
    mountEntry(1005, { starLevel: 1, isExist: false }),
  ]);
  const soulBefore = mountSoulScoreFor(dex.gameState, options);
  const result = adminMaxRefineAllMounts(dex, options);
  assert.equal(result.ok, true);
  assert.equal(result.maxed.length, 1);
  assert.equal(result.maxed[0].templateId, 1002);
  assert.equal(result.maxed[0].starLevelBefore, 2);
  assert.equal(result.maxed[0].blessingBefore, 1);
  assert.equal(result.maxed[0].starLevel, 5);
  assert.equal(result.maxed[0].blessing, 0);
  assert.equal(result.alreadyMax.length, 1);
  assert.equal(result.alreadyMax[0].templateId, 1003);
  assert.equal(result.cannotRefine.length, 1);
  assert.equal(result.cannotRefine[0].templateId, 1000);
  assert.equal(result.expired.length, 1);
  assert.equal(result.expired[0].templateId, 1004);
  // Nothing consumed, nothing else touched.
  assert.equal(dex.gameState.gold, 2000000000);
  assert.equal(dex.gameState.mountAvatars.find((entry) => entry.mountTempId === 1000).starLevel, 0);
  assert.equal(dex.gameState.mountAvatars.find((entry) => entry.mountTempId === 1004).starLevel, 3);
  assert.equal(dex.gameState.mountAvatars.find((entry) => entry.mountTempId === 1005).starLevel, 1);
  // Soul score counts the new stars (1002: StarSoulScore 40 * 5) and the
  // expired mount's old stars stay as they were.
  assert.ok(result.mountSoulScoreAfter > soulBefore);
  assert.equal(result.mountSoulScoreAfter, mountSoulScoreFor(dex.gameState, options));
  assert.equal(dex.gameState.mountSoulScore, result.mountSoulScoreAfter);
  const after = adminMountSummary(dex, options);
  assert.equal(after.maxedCount, 2);
  assert.equal(after.mounts.find((mount) => mount.templateId === 1002).isMaxed, true);
});

test('max-refine-all is idempotent', () => {
  const dex = account([
    mountEntry(1002, { starLevel: 5, blessing: 0 }),
    mountEntry(1003, { starLevel: 5, blessing: 0 }),
  ]);
  const first = adminMaxRefineAllMounts(dex, options);
  assert.equal(first.maxed.length, 0);
  assert.equal(first.alreadyMax.length, 2);
  const soul = dex.gameState.mountSoulScore;
  const second = adminMaxRefineAllMounts(dex, options);
  assert.equal(second.maxed.length, 0);
  assert.equal(second.alreadyMax.length, 2);
  assert.equal(dex.gameState.mountSoulScore, soul);
});

test('a mount with an unknown template is reported and skipped, not a failure', () => {
  const dex = account([
    mountEntry(1002, { starLevel: 1, blessing: 0 }),
    mountEntry(8273, { starLevel: 5, blessing: 0 }),
  ]);
  const result = adminMaxRefineAllMounts(dex, options);
  assert.equal(result.ok, true);
  assert.equal(result.maxed.length, 1);
  assert.equal(result.maxed[0].templateId, 1002);
  assert.equal(result.unknownTemplate.length, 1);
  assert.equal(result.unknownTemplate[0].templateId, 8273);
  assert.equal(dex.gameState.mountAvatars.find((entry) => entry.mountTempId === 8273).starLevel, 5);
});
