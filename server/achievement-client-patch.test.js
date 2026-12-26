'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  achievementAwardBootstrap,
  localAwardRows,
  patchAchievementClientBundle,
} = require('./achievement-client-patch');

function currentAchievementRows() {
  const root = path.resolve(__dirname, '..');
  const assetMap = JSON.parse(fs.readFileSync(
    path.join(root, 'server/data/release-config-map-4.1.12.json'), 'utf8',
  ));
  const filename = path.join(root, assetMap['res/release/config/t_s_achievement_award.json']);
  return JSON.parse(fs.readFileSync(filename, 'utf8')).t_s_achievement_award;
}

test('both shipped bundles send correctly ordered claims and repaint the task rows', () => {
  const supplementalRows = localAwardRows(currentAchievementRows());
  const counts = new Map();
  for (const row of supplementalRows) {
    const key = `${row.Type1}:${row.Type2}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  assert.equal(supplementalRows.length, 70);
  for (let type2 = 5; type2 <= 14; type2 += 1) assert.equal(counts.get(`1:${type2}`), 5);
  for (let type2 = 2; type2 <= 5; type2 += 1) assert.equal(counts.get(`2:${type2}`), 5);

  const sandbox = { window: {} };
  vm.runInNewContext(achievementAwardBootstrap(supplementalRows), sandbox);
  const existingLevelRows = [{ Id: 1, Type1: 1, Type2: 1 }];
  const awardMap = new Map([[1, new Map([[1, existingLevelRows]])]]);
  const personalGrowth = sandbox.window.__localAchievementMergeAwardRows({ mDataMap: awardMap }, 1);
  assert.equal(personalGrowth.get(1).length, 1, 'existing release rows are not duplicated');
  assert.equal(personalGrowth.get(5).length, 5, 'client fallback materializes the five Mount tasks');
  const journey = sandbox.window.__localAchievementMergeAwardRows({ mDataMap: new Map() }, 2);
  assert.equal(journey.get(2).length, 5, 'client fallback materializes empty Journey categories');

  for (const filename of ['bundle_release-ad60bfe795.js', 'bundle_release-6938732abd.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js', filename), 'utf8');
    const patched = patchAchievementClientBundle(source, currentAchievementRows());
    assert.ok(patched.includes('window.__localAchievementMergeAwardRows=function(config,type1)'),
      `${filename}: injects missing categories into the live client config map`);
    assert.ok(patched.includes('getAchievementAwardByType1(t){const e=I_t.Instance.getConfigMap("t_s_achievement_award");return window.__localAchievementMergeAwardRows(e,t)}'),
      `${filename}: category totals and task rows use the injected config`);
    assert.ok(patched.includes('"Maze Explorer 1"'),
      `${filename}: source-provided task definitions are embedded in the served client`);
    assert.ok(patched.includes(
      'tg.Instance.sendReq(2,this._info.Type1,this._info.Type2,e)',
    ), `${filename}: task claim sends type1, type2, then id`);
    assert.ok(!patched.includes(
      'onClickReceiveBtnHandler(){tg.Instance.sendReq(2,this._info.Type1,this._info.Type2,this._info.Id)}',
    ), `${filename}: duplicate task claim click is gated while pending`);
    assert.ok(patched.includes(
      'onClickReceiveBtnHandler(){tg.Instance.sendReq(2,this._info.Id,this._info.Type1,this._info.Type2)}',
    ), `${filename}: summary milestone claim protocol remains unchanged`);
    assert.ok(patched.includes(
      'this.taskList.numItems=this._achievementAwards.length,this.taskList.refreshVirtualList()',
    ), `${filename}: virtual task rows repaint after server updates`);
    assert.ok(patched.includes(
      'i&&i.delete(t.id);rn.Instance.sendNotification(Ss.INFO_UPDATE)',
    ), `${filename}: server list response clears pending claims before repaint`);
    assert.equal(patchAchievementClientBundle(patched, currentAchievementRows()), patched,
      `${filename}: patch is safe to apply more than once`);
  }
});
