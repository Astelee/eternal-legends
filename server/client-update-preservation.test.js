'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const { CLIENT_BUNDLE_BY_ASSET_VERSION, clientBundlePath } = require('./client-asset-compatibility');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');
const { deleteMailMessages } = require('./local-mail');

const indexSource = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');

function verifyBattleProtectionSelectionSurvivesReorder(bundle, realmName) {
  const start = bundle.indexOf('setDefaultItem(){let t=');
  assert.notEqual(start, -1, 'patched selector method exists');
  let depth = 0;
  let end = -1;
  for (let index = bundle.indexOf('{', start); index < bundle.length; index += 1) {
    if (bundle[index] === '{') depth += 1;
    if (bundle[index] === '}' && --depth === 0) {
      end = index + 1;
      break;
    }
  }
  assert.notEqual(end, -1, 'patched selector method has a closing brace');
  const method = bundle.slice(start, end);
  const instance = {
    battleGuardItemList: [
      { templateId: 41001, level: 2 },
      { templateId: 41002, level: 5 },
    ],
    _battleProtectionUserSelectedTemplateId: 41001,
  };
  const store = new Map([['wtu.battleProtection.selectedTemplateId', '41001']]);
  const localStorage = {
    getItem: (key) => store.get(key) || null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const window = { __wtuBattleProtectionSelectedTemplateId: 41001 };
  const selectionPanel = { item1: 'first', item2: 'second' };
  const run = new Function('kZ', 'j1', 'window', 'localStorage',
    `return ({${method}}).setDefaultItem`);
  run(realmName === 'kZ' ? { instance } : undefined,
    realmName === 'j1' ? { instance } : undefined, window, localStorage)
    .call(selectionPanel);
  assert.equal(instance.selectedTemplateId, 41001);
  assert.equal(instance.selectedType, 1);

  instance.battleGuardItemList = [
    { templateId: 41002, level: 6 },
    { templateId: 41001, level: 3 },
  ];
  run(realmName === 'kZ' ? { instance } : undefined,
    realmName === 'j1' ? { instance } : undefined, window, localStorage)
    .call(selectionPanel);
  assert.equal(instance.selectedTemplateId, 41001,
    'upgrade/reorder keeps the selected protection item');
  assert.equal(instance.selectedType, 2,
    'selector follows the selected item to its new list position');
  assert.equal(selectionPanel._currentSelecetItem, 'second');

  // A full client reload creates a new model and view; the browser preference
  // must still restore the same guardian after its position changes.
  const reloadedInstance = {
    battleGuardItemList: [
      { templateId: 41002, level: 6 },
      { templateId: 41001, level: 3 },
    ],
  };
  const reloadedPanel = { item1: 'first-after-reload', item2: 'second-after-reload' };
  run(realmName === 'kZ' ? { instance: reloadedInstance } : undefined,
    realmName === 'j1' ? { instance: reloadedInstance } : undefined,
    {}, localStorage).call(reloadedPanel);
  assert.equal(reloadedInstance.selectedTemplateId, 41001,
    'a new client session restores the saved selected guardian');
  assert.equal(reloadedInstance.selectedType, 2,
    'a new client session resolves the saved guardian at its current position');

  // During an upgrade the server may briefly refresh a partial guardian list.
  // The UI can temporarily show its best available row, but that must not
  // replace the user's saved choice before the refreshed row returns.
  reloadedInstance.battleGuardItemList = [{ templateId: 41002, level: 7 }];
  run(realmName === 'kZ' ? { instance: reloadedInstance } : undefined,
    realmName === 'j1' ? { instance: reloadedInstance } : undefined,
    {}, localStorage).call(reloadedPanel);
  assert.equal(reloadedInstance.selectedTemplateId, 41002,
    'a missing row can use a temporary display fallback');
  assert.equal(localStorage.getItem('wtu.battleProtection.selectedTemplateId'), '41001',
    'a partial upgrade response does not overwrite the saved selection');

  reloadedInstance.battleGuardItemList = [
    { templateId: 41002, level: 7 },
    { templateId: 41001, level: 4 },
  ];
  run(realmName === 'kZ' ? { instance: reloadedInstance } : undefined,
    realmName === 'j1' ? { instance: reloadedInstance } : undefined,
    {}, localStorage).call(reloadedPanel);
  assert.equal(reloadedInstance.selectedTemplateId, 41001,
    "the user's selection is restored when the refreshed guardian list returns");
  assert.equal(reloadedInstance.selectedType, 2);
}

test('every supported client asset version keeps the sale preview and selector patches', () => {
  for (const [assetVersion, entry] of Object.entries(CLIENT_BUNDLE_BY_ASSET_VERSION)) {
    assert.ok(fs.existsSync(entry.source), `${assetVersion} source bundle exists`);
    assert.equal(clientBundlePath(assetVersion), `/js/${entry.filename}`);

    const original = fs.readFileSync(entry.source, 'utf8');
    const patched = applyPersistentClientFixes(original, entry.protocol);

    assert.match(patched, /Math\.max\(1,Math\.floor\(t\.templateInfo\.SellGold\+\.7\*e\)\):1/,
      `${assetVersion} sale preview keeps the 1-Gold floor`);
    assert.match(patched, /_battleProtectionUserSelectedTemplateId/,
      `${assetVersion} selector remembers the selected protection by template ID`);
    assert.match(patched, /Number\(t\[s\]&&t\[s\]\.templateId\)===n/,
      `${assetVersion} selector finds the same protection after an upgrade reorders the list`);
    assert.match(patched, /localStorage\.setItem\("wtu\.battleProtection\.selectedTemplateId"/,
      `${assetVersion} selector preference survives a client refresh`);
    verifyBattleProtectionSelectionSurvivesReorder(patched,
      entry.protocol === '4.2' ? 'j1' : 'kZ');
    const repatched = applyPersistentClientFixes(patched, entry.protocol);
    assert.equal(repatched, patched,
      `${assetVersion} selector patch is repeatable`);
    assert.doesNotThrow(() => new vm.Script(patched), `${assetVersion} patched bundle parses`);
  }
});

test('the mail deletion rule still permits deleting mail with unclaimed attachments', () => {
  const account = {
    gameState: {
      mailbox: [{
        id: 7001,
        mailType: 2,
        readDate: '2026-12-03 12:00:00',
        attachments: [{ templateId: 12345, count: 1, claimed: false }],
      }],
    },
  };
  const result = deleteMailMessages(account, { reqType: 0, delList: [7001] });
  assert.deepEqual(result.deletedIds, [7001]);
  assert.deepEqual(account.gameState.mailbox, []);

  const categoryAccount = {
    gameState: {
      mailbox: [{
        id: 7002,
        mailType: 3,
        readDate: '2026-12-03 12:00:00',
        attachments: [{ templateId: 12346, count: 2, claimed: false }],
      }],
    },
  };
  const categoryResult = deleteMailMessages(categoryAccount, { reqType: 1, delList: [3] });
  assert.deepEqual(categoryResult.deletedIds, [7002],
    'read-by-category deletion also includes mail with unclaimed attachments');
  assert.deepEqual(categoryAccount.gameState.mailbox, []);
});

test('single and batch bag sales retain the 1-Gold minimum when templates have no sale value', () => {
  const { sellPlayerBagItem, sellPlayerBagItems } = require('./inventory');
  const sellGoldForTemplate = () => 0;
  const single = sellPlayerBagItem(
    [{ pos: 0, templateId: 90001, count: 2, bagType: 1 }],
    { beginPos: 0, count: 2 },
    sellGoldForTemplate,
  );
  assert.equal(single.ok, true);
  assert.equal(single.goldAdded, 2);

  const batch = sellPlayerBagItems(
    [{ pos: 0, templateId: 90001, count: 2, bagType: 1 }],
    { selledItemInfos: [{ pos: 0, count: 2 }] },
    sellGoldForTemplate,
  );
  assert.equal(batch.ok, true);
  assert.equal(batch.goldAdded, 2);
});

test('active 4.2 bundle selection and unregistered-bundle fail-closed guard use the version map', () => {
  assert.match(indexSource, /Object\.keys\(CLIENT_BUNDLE_BY_ASSET_VERSION\)/,
    'supported asset versions come from the bundle registry');
  assert.match(indexSource, /Persistent client fixes are not compatible with asset version/,
    'server startup blocks an active bundle that cannot preserve local fixes');
  assert.match(indexSource, /clientBundlePath\(CLIENT_ASSET_VERSION\)/);
  assert.match(indexSource, /Blocked unregistered client bundle/);
  assert.match(indexSource, /applyPersistentClientFixes\([\s\S]{0,100}'4\.2'/);
  assert.match(indexSource, /applyPersistentClientFixes\(bagJobClient, 'legacy'\)/);
});
