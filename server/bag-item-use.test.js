'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useBagItemForAccount } = require('./bag-item-use');
const { activeItemBuffsFor, itemBuffHonorBonusPercent } = require('./item-buffs');
const {
  GUARD_WAR_CAMPAIGN_ID,
  TARA_TEMPLE_CAMPAIGN_ID,
  campaignRewardAttemptDayKey,
  campaignRewardAttemptWeekKey,
  campaignRewardAttemptState,
  consumeCampaignRewardAttempt,
} = require('./campaign-reward-attempts');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const repoRoot = path.resolve(__dirname, '..');
const releaseConfigMap = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'data', 'release-config-map-4.1.12.json'), 'utf8',
));

function loadTable(name) {
  const mappedFile = releaseConfigMap[`res/release/config/${name}.json`];
  if (mappedFile) {
    const mappedPath = path.resolve(repoRoot, mappedFile);
    if (fs.existsSync(mappedPath)) {
      return JSON.parse(fs.readFileSync(mappedPath, 'utf8'))[name];
    }
  }
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const itemRows = loadTable('t_s_itemtemplate');
const itemTemplates = new Map(itemRows.map((row) => [Number(row.TemplateId), row]));
const guardTemplates = loadTable('t_s_guardtemplate');
const guardQualityRows = loadTable('t_s_guardquailty');
const guardEquipRows = loadTable('t_s_guardequiptemplate');
const mountTemplates = loadTable('t_s_mounttemplate');
const playerGradeExp = new Map(loadTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 3)
  .map((row) => [Number(row.Grades), Number(row.Data)]));

function accountHolding(templateId, count = 1, gameState = {}) {
  return {
    userId: 1,
    grade: 1,
    job: 1,
    sex: 1,
    gameState: {
      inventory: [{ id: 1, templateId, count, bagType: 1, objectId: 0, pos: 0 }],
      ...gameState,
    },
  };
}

function guardMasteryOptions(addItems = null) {
  return {
    guardMasteryConfig: {
      templates: guardTemplates,
      qualityRows: guardQualityRows,
      equipRows: guardEquipRows,
      addItems: addItems || ((inventory, templateId, count) => {
        const next = inventory.map((item) => ({ ...item }));
        const item = next.find((entry) => Number(entry.templateId) === Number(templateId)
          && Number(entry.bagType ?? 1) === 1 && Number(entry.objectId || 0) === 0);
        if (item) item.count = Number(item.count) + count;
        else next.push({
          id: Math.max(0, ...next.map((entry) => Number(entry.id) || 0)) + 1,
          templateId: Number(templateId), count, bagType: 1, objectId: 0,
          pos: Math.max(-1, ...next.map((entry) => Number(entry.pos) || 0)) + 1,
        });
        return next;
      }),
    },
  };
}

test('using a shipped Guard activation card unlocks its Guard without consuming soul shards', () => {
  const account = accountHolding(209508, 1, {
    inventory: [
      { id: 1, templateId: 209508, count: 1, bagType: 1, objectId: 0, pos: 0 },
      { id: 2, templateId: 209108, count: 999, bagType: 1, objectId: 0, pos: 1 },
    ],
    guardMasteryGuards: [],
  });
  account.grade = 80;
  const result = useBagItemForAccount(account, { bagType: 1, pos: 0, count: 1 },
    itemTemplates, playerGradeExp, undefined, guardMasteryOptions());

  assert.equal(result.ok, true);
  assert.equal(result.resource, 'guard-card');
  assert.equal(result.activatedGuardId, 8);
  assert.equal(result.shardsGranted, 0);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 209508), undefined);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 209108).count, 999);
  assert.equal(account.gameState.guardMasteryGuards.length, 1);
  assert.equal(account.gameState.guardMasteryGuards[0].guardId, 8);
  assert.equal(account.gameState.guardMasteryGuards[0].equipInfos.length, 8);
});

test('duplicate Guard cards convert to release-configured soul shards and preserve the card on bag failure', () => {
  const duplicate = accountHolding(209508, 2, {
    inventory: [
      { id: 1, templateId: 209508, count: 2, bagType: 1, objectId: 0, pos: 0 },
      { id: 2, templateId: 209108, count: 12, bagType: 1, objectId: 0, pos: 1 },
    ],
    guardMasteryGuards: [{ guardId: 8, guardName: 'Frost Leopardman', equipInfos: [] }],
  });
  duplicate.grade = 80;
  const converted = useBagItemForAccount(duplicate, { bagType: 1, pos: 0, count: 2 },
    itemTemplates, playerGradeExp, undefined, guardMasteryOptions());
  assert.equal(converted.ok, true);
  assert.equal(converted.convertedCards, 2);
  assert.equal(converted.shardsGranted, 60);
  assert.equal(duplicate.gameState.inventory.find((item) => item.templateId === 209108).count, 72);
  assert.equal(duplicate.gameState.inventory.find((item) => item.templateId === 209508), undefined);

  const blocked = accountHolding(209508, 1, {
    inventory: [{ id: 1, templateId: 209508, count: 1, bagType: 1, objectId: 0, pos: 0 }],
    guardMasteryGuards: [{ guardId: 8, guardName: 'Frost Leopardman', equipInfos: [] }],
  });
  blocked.grade = 80;
  const before = structuredClone(blocked.gameState);
  const rejected = useBagItemForAccount(blocked, { bagType: 1, pos: 0, count: 1 },
    itemTemplates, playerGradeExp, undefined, guardMasteryOptions(() => null));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'bag-full');
  assert.deepEqual(blocked.gameState, before);
});

test('the shipped basic type-203 consumables use Property1 resource codes and Property2 amounts', () => {
  const expected = [
    [2030101, 1, 1000],
    [2030301, 3, 1000],
    [2030401, 4, 10],
    [2030500, 5, 5],
    [2030701, 7, 500],
    [2030601, 6, 500],
    [2030602, 6, 1000],
    [2030603, 6, 2000],
    [2032201, 16, 500],
    [2032202, 16, 10],
  ];
  for (const [templateId, propertyType, amount] of expected) {
    const template = itemTemplates.get(templateId);
    assert.ok(template, `item ${templateId} exists in the shipped table`);
    assert.equal(Number(template.MasterType), 2);
    assert.equal(Number(template.SonType), 203);
    assert.equal(Number(template.Property1), propertyType);
    assert.equal(Number(template.Property2), amount);
  }
});

test('all shipped Honor certificates and medallions grant their configured Honor and render with a bundled icon', () => {
  const expected = [
    [2030601, 500, 1],
    [2030602, 1000, 1],
    [2030603, 2000, 1],
    [2032201, 500, 30],
    [2032202, 10, 30],
  ];
  const repoRoot = path.resolve(__dirname, '..');
  const iconDirectory = path.resolve(repoRoot, 'res', 'animation', 'icon');
  const iconFiles = new Set(fs.readdirSync(iconDirectory));
  const configMaps = [
    JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'release-config-map-4.1.12.json'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'release-config-map-4.2.0.0.json'), 'utf8')),
  ];

  for (const configMap of configMaps) {
    const itemTemplatePath = path.resolve(repoRoot,
      configMap['res/release/config/t_s_itemtemplate.json']);
    const rows = JSON.parse(fs.readFileSync(itemTemplatePath, 'utf8')).t_s_itemtemplate;
    for (const [templateId] of expected) {
      const variantTemplate = rows.find((row) => Number(row.TemplateId) === templateId);
      assert.ok(variantTemplate, `Honor item ${templateId} exists in ${itemTemplatePath}`);
      const expectedIcon = templateId < 2032200 ? '/unknown.jpg' : '/honor.png';
      assert.equal(variantTemplate.Icon, expectedIcon,
        `${itemTemplatePath} uses its mapped vanilla icon for item ${templateId}`);
      const iconStem = path.basename(variantTemplate.Icon, path.extname(variantTemplate.Icon));
      const extension = path.extname(variantTemplate.Icon).toLowerCase();
      assert.ok([...iconFiles].some((file) => file.startsWith(`${iconStem}-`)
        && path.extname(file).toLowerCase() === extension),
      `${itemTemplatePath} Honor item ${templateId} resolves to a bundled icon asset`);
    }
  }

  for (const [templateId, honorPerItem, requiredGrade] of expected) {
    const template = itemTemplates.get(templateId);
    assert.ok(template, `Honor item ${templateId} exists in the shipped table`);
    assert.equal(Number(template.MasterType), 2);
    assert.equal(Number(template.SonType), 203);
    assert.ok([6, 16].includes(Number(template.Property1)));
    assert.equal(Number(template.Property2), honorPerItem);
    assert.equal(Number(template.NeedGrades), requiredGrade);
    assert.equal(template.Icon, templateId < 2032200 ? '/unknown.jpg' : '/honor.png',
      `Honor item ${templateId} uses the icon from the selected 4.1.12 config map`);

    const iconStem = path.basename(template.Icon, path.extname(template.Icon));
    const extension = path.extname(template.Icon).toLowerCase();
    assert.ok([...iconFiles].some((file) => file.startsWith(`${iconStem}-`)
      && path.extname(file).toLowerCase() === extension),
      `Honor item ${templateId} resolves to a bundled icon asset`);

    const account = accountHolding(templateId, 1, {
      geste: 0,
      gesteDay: 6000,
      gesteDayKey: '2026-10-26',
    });
    account.grade = requiredGrade;
    const result = useBagItemForAccount(account, {
      bagType: 1, pos: 0, count: 1,
    }, itemTemplates, playerGradeExp, 200, {
      nowMs: Date.parse('2026-10-26T12:00:00.000Z'),
      honorUpperLimit: 100000,
    });

    assert.equal(result.ok, true, `Honor item ${templateId} can be used at its level gate`);
    assert.equal(result.honorAdded, honorPerItem);
    assert.equal(result.consumed, 1);
    assert.equal(account.gameState.geste, honorPerItem);
    assert.equal(account.gameState.inventory.length, 0);
  }
});

test('using shipped Gold, Balens, and Bound Balens items updates the account resource', () => {
  const goldAccount = accountHolding(2030101, 2, { gold: 25 });
  const gold = useBagItemForAccount(goldAccount, { bagType: 1, pos: 0, count: 1 }, itemTemplates, playerGradeExp);
  assert.equal(gold.ok, true);
  assert.equal(gold.goldAdded, 1000);
  assert.equal(goldAccount.gameState.gold, 1025);
  assert.equal(goldAccount.gameState.inventory[0].count, 1);

  const balensAccount = accountHolding(2030301, 1, { point: 4 });
  const balens = useBagItemForAccount(balensAccount, { bagType: 1, pos: 0, count: 1 }, itemTemplates, playerGradeExp);
  assert.equal(balens.ok, true);
  assert.equal(balens.balensAdded, 1000);
  assert.equal(balensAccount.gameState.balens, 1004);

  const boundAccount = accountHolding(2030401, 1, { giftToken: 6 });
  const bound = useBagItemForAccount(boundAccount, { bagType: 1, pos: 0, count: 1 }, itemTemplates, playerGradeExp);
  assert.equal(bound.ok, true);
  assert.equal(bound.boundBalensAdded, 10);
  assert.equal(boundAccount.gameState.boundBalens, 16);

  const sackAccount = accountHolding(2030102, 2, { gold: 25 });
  const sack = useBagItemForAccount(sackAccount, { bagType: 1, pos: 0, count: 1 },
    itemTemplates, playerGradeExp);
  assert.equal(sack.ok, true);
  assert.equal(sack.goldAdded, 500000, 'the larger Sack of Gold in the live bag uses its own release amount');
  assert.equal(sackAccount.gameState.inventory[0].count, 1);
});

test('opening the shipped Jewel Shard Lucky Bag credits Realm shards from its weighted table', () => {
  const account = accountHolding(2126219, 1, { runeNum: 490 });
  const result = useBagItemForAccount(account, { bagType: 1, pos: 0, count: 1 },
    itemTemplates, playerGradeExp, undefined, {
      dropItemRows: loadTable('t_s_dropitem'),
      bagCapacity: 100,
      random: () => 0.999,
    });

  assert.equal(result.ok, true);
  assert.equal(result.consumed, 1);
  assert.equal(result.runeShardsAdded, 500);
  assert.deepEqual(result.rewardItems, [{ itemId: -1000, count: 500 }]);
  assert.equal(account.gameState.runeNum, 990);
  assert.equal(account.gameState.inventory.some((item) => Number(item.templateId) === 2126219), false);
  assert.equal(account.gameState.inventory.some((item) => Number(item.templateId) === -1000), false,
    'the shard reward is stored as Realm currency, not as a hidden bag item');

  const capped = accountHolding(2126219, 1, { runeNum: 0x7fffffff - 50 });
  const before = structuredClone(capped.gameState);
  const rejected = useBagItemForAccount(capped, { bagType: 1, pos: 0, count: 1 },
    itemTemplates, playerGradeExp, undefined, {
      dropItemRows: loadTable('t_s_dropitem'),
      bagCapacity: 100,
      random: () => 0.999,
    });
  assert.equal(rejected.reason, 'rune-shard-limit');
  assert.deepEqual(capped.gameState, before, 'a capped balance leaves the pouch untouched');
});

test('the bag mount-card path uses release validity and preserves an expired mount refinement', () => {
  const nowMs = Date.parse('2026-10-29T12:00:00.000Z');
  const account = accountHolding(2183430, 1, {
    mountAvatars: [{
      mountTempId: 8651,
      isExist: true,
      activeDate: '2026-09-01 00:00:00',
      expairDate: '2026-10-01 00:00:00',
      starLevel: 2,
      blessing: 3,
    }],
  });
  account.grade = 30;
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, undefined, {
    mountTemplates,
    nowMs,
  });

  assert.equal(result.ok, true);
  assert.equal(result.mountTemplateId, 8651);
  assert.equal(result.validityDays, 30);
  assert.equal(account.gameState.inventory.length, 0);
  assert.equal(account.gameState.mountAvatars[0].expairDate, '2026-11-28 12:00:00');
  assert.equal(account.gameState.mountAvatars[0].starLevel, 2);
  assert.equal(account.gameState.mountAvatars[0].blessing, 3);
});

test('currency items normalize legacy balances before persisting the added amount', () => {
  const account = accountHolding(2030101, 1, { gold: -25 });
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp);

  assert.equal(result.ok, true);
  assert.equal(account.gameState.gold, 1000);
});

test('using an item in Blacksmith staging cannot alias a main-bag slot with the same position', () => {
  const account = accountHolding(2030102, 1, { gold: 25 });
  account.gameState.inventory.push({
    id: 2,
    templateId: 2013002,
    count: 1,
    bagType: 0,
    objectId: 0,
    pos: 0,
  });
  const before = structuredClone(account.gameState);

  const stagedUse = useBagItemForAccount(account, {
    bagType: 0,
    pos: 0,
    count: 1,
  }, itemTemplates, playerGradeExp);

  assert.equal(stagedUse.ok, false);
  assert.equal(stagedUse.reason, 'unsupported-bag-type');
  assert.deepEqual(account.gameState, before, 'neither colliding stack is changed or consumed');
});

test('bag item use defaults an omitted protobuf bagType to the player bag', () => {
  const account = accountHolding(2030102, 1, { gold: 25 });
  const result = useBagItemForAccount(account, { pos: 0, count: 1 }, itemTemplates, playerGradeExp);

  assert.equal(result.ok, true);
  assert.equal(result.goldAdded, 500000);
  assert.equal(account.gameState.inventory.length, 0);
});

test('stamina items can fill the stored pool above the natural recovery cap up to 5,000', () => {
  const overNaturalCap = accountHolding(2030503, 1, { weary: 100 });
  const firstRefill = useBagItemForAccount(overNaturalCap, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp);
  assert.equal(firstRefill.ok, true);
  assert.equal(firstRefill.staminaAdded, 50);
  assert.equal(overNaturalCap.gameState.weary, 150);

  const staminaAccount = accountHolding(2030500, 2, { weary: 4990 });
  const stamina = useBagItemForAccount(staminaAccount, {
    bagType: 1, pos: 0, count: 2,
  }, itemTemplates, playerGradeExp);
  assert.equal(stamina.ok, true);
  assert.equal(stamina.staminaAdded, 10);
  assert.equal(staminaAccount.gameState.weary, 5000);
  assert.equal(staminaAccount.gameState.inventory.length, 0);

  const expAccount = accountHolding(2030701, 6, { gp: 0 });
  const exp = useBagItemForAccount(expAccount, {
    bagType: 1, pos: 0, count: 6,
  }, itemTemplates, playerGradeExp);
  assert.equal(exp.ok, true);
  assert.equal(exp.experienceAdded, 3000);
  assert.equal(exp.gradeBefore, 1);
  assert.equal(exp.gradeAfter, 2);
  assert.equal(expAccount.grade, 2);
  assert.equal(expAccount.gameState.gp, 0);
  assert.equal(expAccount.gameState.inventory.length, 0);
});

test('4.1.12 Honor certificates use the mapped no-daily-cap and total Honor rules', () => {
  const nowMs = Date.parse('2026-10-26T12:00:00.000Z');
  const account = accountHolding(2030601, 5, {
    geste: 7000,
    gesteDay: 5900,
    gesteDayKey: '2026-10-26',
  });
  account.grade = 39;
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 5,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs,
    honorUpperLimitConfig: '34,10000|39,32000',
  });

  assert.equal(result.ok, true);
  assert.equal(result.honorAdded, 2500);
  assert.equal(result.consumed, 5);
  assert.equal(result.honorDay, 8400);
  assert.equal(account.gameState.geste, 9500);
  assert.equal(account.gameState.gesteDay, 8400);
  assert.equal(account.gameState.gesteDayKey, '2026-10-26');
  assert.equal(account.gameState.inventory.length, 0);
});

test('Honor item use obeys the 4.1.12 one-billion grade-based total cap', () => {
  const totalHonorRow = loadTable('t_s_config').find((row) => row.ConfigName === 'Geste_UpperLimit');
  assert.ok(totalHonorRow, 'the release config defines the total Honor cap');

  const ascentAccount = accountHolding(2030603, 10, {
    geste: 320000,
    gesteDay: 6000,
    gesteDayKey: '2026-10-26',
  });
  ascentAccount.grade = 80;
  const ascentHonor = useBagItemForAccount(ascentAccount, {
    bagType: 1, pos: 0, count: 10,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs: Date.parse('2026-10-26T12:00:00.000Z'),
    honorUpperLimitConfig: totalHonorRow.ConfigValue,
  });
  assert.equal(ascentHonor.ok, true);
  assert.equal(ascentHonor.honorAdded, 20000);
  assert.equal(ascentAccount.gameState.geste, 340000);
  assert.equal(ascentAccount.gameState.gesteDay, 26000);

  const capAccount = accountHolding(2030601, 3, { geste: 999999000 });
  capAccount.grade = 80;
  const atCap = useBagItemForAccount(capAccount, {
    bagType: 1, pos: 0, count: 3,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs: Date.parse('2026-10-26T12:00:00.000Z'),
    honorUpperLimitConfig: totalHonorRow.ConfigValue,
  });
  assert.equal(atCap.ok, true);
  assert.equal(atCap.honorAdded, 1000);
  assert.equal(atCap.consumed, 2);
  assert.equal(capAccount.gameState.geste, 1000000000);
  assert.equal(capAccount.gameState.inventory[0].count, 1);
});

test('4.2 Honor item stacks stop at the daily cap and leave the remaining stack intact', () => {
  const nowMs = Date.parse('2026-10-26T12:00:00.000Z');
  const account = accountHolding(2030601, 5, {
    geste: 7000,
    gesteDay: 5000,
    gesteDayKey: '2026-10-26',
  });
  account.grade = 39;
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 5,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs,
    honorUpperLimitConfig: '34,10000|39,32000',
    honorDailyLimit: 6000,
  });

  assert.equal(result.ok, true);
  assert.equal(result.honorAdded, 1000);
  assert.equal(result.consumed, 2);
  assert.equal(result.honorDay, 6000);
  assert.equal(account.gameState.geste, 8000);
  assert.equal(account.gameState.inventory[0].count, 3);

  const before = structuredClone(account.gameState);
  const capped = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs,
    honorUpperLimitConfig: '34,10000|39,32000',
    honorDailyLimit: 6000,
  });
  assert.equal(capped.ok, false);
  assert.equal(capped.reason, 'daily-honor-limit');
  assert.deepEqual(account.gameState, before);
});

test('level-30 Honor Medallions can exceed the former daily cap but stop at the total Honor cap', () => {
  const nowMs = Date.parse('2026-10-26T12:00:00.000Z');
  const account = accountHolding(2032202, 3, {
    geste: 9990,
    gesteDay: 0,
    gesteDayKey: '2026-10-26',
  });
  account.grade = 30;
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 3,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs,
    honorUpperLimitConfig: '34,10000|39,32000',
  });

  assert.equal(result.ok, true);
  assert.equal(result.honorAdded, 10);
  assert.equal(result.consumed, 1);
  assert.equal(account.gameState.geste, 10000);
  assert.equal(account.gameState.gesteDay, 10);
  assert.equal(account.gameState.inventory[0].count, 2);

  const before = structuredClone(account.gameState);
  const capped = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs,
    honorUpperLimitConfig: '34,10000|39,32000',
  });
  assert.equal(capped.ok, false);
  assert.equal(capped.reason, 'honor-limit');
  assert.deepEqual(account.gameState, before);
});

test('Honor Medallions enforce their shipped level-30 use requirement without consuming the stack', () => {
  const account = accountHolding(2032201, 2, {
    geste: 0,
    gesteDay: 0,
    gesteDayKey: '2026-10-26',
  });
  account.grade = 29;
  const originalState = structuredClone(account.gameState);
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs: Date.parse('2026-10-26T12:00:00.000Z'),
    honorUpperLimitConfig: '34,10000|39,32000',
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'character-level-too-low');
  assert.deepEqual(account.gameState, originalState);
});

test('honor daily counters roll over and stale counters do not block a new day', () => {
  const account = accountHolding(2030601, 1, {
    geste: 500,
    gesteDay: 6000,
    gesteDayKey: '2026-10-25',
  });
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 200, {
    nowMs: Date.parse('2026-10-26T00:01:00.000Z'),
    honorUpperLimitConfig: '34,10000|39,32000',
  });

  assert.equal(result.ok, true);
  assert.equal(result.honorDay, 500);
  assert.equal(account.gameState.gesteDayKey, '2026-10-26');
  assert.equal(account.gameState.geste, 1000);
});

test('unsupported remote item functions and overflowing rewards leave the save untouched', () => {
  const unsupportedAccount = accountHolding(2030801, 2, { gold: 25 });
  const before = structuredClone(unsupportedAccount.gameState);
  const unsupported = useBagItemForAccount(unsupportedAccount, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp);
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.reason, 'unsupported-item-effect');
  assert.deepEqual(unsupportedAccount.gameState, before);

  const cappedAccount = accountHolding(2030101, 1, { gold: 0x7fffffff });
  const cappedBefore = structuredClone(cappedAccount.gameState);
  const capped = useBagItemForAccount(cappedAccount, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp);
  assert.equal(capped.ok, false);
  assert.equal(capped.reason, 'resource-limit');
  assert.deepEqual(cappedAccount.gameState, cappedBefore);
});

test('Double Honor Scroll activates its 2048 buff and doubles Warfield honor', () => {
  const account = accountHolding(2014801, 2, { geste: 0 });
  account.grade = 30;
  const nowMs = Date.parse('2026-10-28T12:00:00.000Z');
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 5000, { nowMs });
  assert.equal(result.ok, true, result.reason);
  assert.equal(account.gameState.inventory[0].count, 1, 'one scroll is consumed');
  const active = activeItemBuffsFor(account.gameState, nowMs);
  assert.equal(active.length, 1);
  assert.equal(active[0].propertyType, 2048);
  assert.equal(active[0].grade, 100);
  assert.equal(active[0].expiresAt - active[0].startedAt, 30 * 60_000,
    'the scroll lasts 30 minutes, per its template');
  assert.equal(itemBuffHonorBonusPercent(account.gameState, nowMs), 100,
    'the active buff doubles the Warfield Insignia settlement');
});

test('The Empire Crusade adds Hall reward attempts and is consumed only when the grant succeeds', () => {
  const account = accountHolding(2032101, 2);
  account.grade = 30;
  const nowMs = Date.parse('2026-10-30T09:00:00.000Z');
  const first = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 5000, { nowMs });
  assert.equal(first.ok, true);
  assert.equal(first.resource, 'dungeon-reward-attempt');
  assert.equal(first.consumed, 1);
  assert.deepEqual([first.campaignCount, first.campaignMaxcount], [2, 2]);
  assert.equal(account.gameState.inventory[0].count, 1);

  const capped = accountHolding(2032101, 1, {
    multiplayerCampaignAttempts: {
      dayKey: '2026-10-30', campaignCount: 999, campaignMaxcount: 999,
      counterVersion: 2,
    },
  });
  const before = structuredClone(capped.gameState);
  const rejected = useBagItemForAccount(capped, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, 5000, { nowMs });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'attempt-limit');
  assert.deepEqual(capped.gameState, before);
});

test('Guard War Crusade grants an extra daily reward attempt and preserves the item on failure', () => {
  const nowMs = Date.parse('2026-12-04T12:00:00.000Z');
  const dayKey = campaignRewardAttemptDayKey(nowMs);
  const initial = campaignRewardAttemptState({}, GUARD_WAR_CAMPAIGN_ID, nowMs);
  assert.deepEqual([initial.campaignCount, initial.campaignMaxcount], [1, 1]);

  const consumedDaily = consumeCampaignRewardAttempt({}, GUARD_WAR_CAMPAIGN_ID, nowMs);
  assert.equal(consumedDaily.ok, true);
  assert.deepEqual([consumedDaily.attempts.campaignCount, consumedDaily.attempts.campaignMaxcount], [0, 1]);

  const account = accountHolding(208085, 2, consumedDaily.gameState);
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, undefined, { nowMs });
  assert.equal(result.ok, true);
  assert.equal(result.resource, 'campaign-reward-attempt');
  assert.equal(result.campaignId, GUARD_WAR_CAMPAIGN_ID);
  assert.deepEqual([result.campaignCount, result.campaignMaxcount], [1, 2]);
  assert.equal(account.gameState.inventory[0].count, 1);
  assert.deepEqual([
    campaignRewardAttemptState(account.gameState, GUARD_WAR_CAMPAIGN_ID, nowMs).campaignCount,
    campaignRewardAttemptState(account.gameState, GUARD_WAR_CAMPAIGN_ID, nowMs).campaignMaxcount,
  ], [1, 2]);

  const capped = accountHolding(208085, 1, {
    campaignRewardAttempts: {
      [GUARD_WAR_CAMPAIGN_ID]: { dayKey, campaignCount: 999, campaignMaxcount: 999 },
    },
  });
  const before = structuredClone(capped.gameState);
  const rejected = useBagItemForAccount(capped, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, undefined, { nowMs });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'attempt-limit');
  assert.deepEqual(capped.gameState, before);
});

test('Tara Temple Crusade grants an extra weekly reward attempt and preserves the item on failure', () => {
  // Diego, 2026-12-30: the scroll (208062) failed with
  // "unsupported-item-effect" because Tara Temple (5902) was not wired
  // into the campaign-reward-attempts system at all. It mirrors the Guard
  // War Crusade (208085 -> 5911): weekly 1 attempt, +1 per scroll.
  // (Weekly, not daily — Diego, 2026-12-31: Tara is a Weekly Dungeon,
  // 1 gain per week, reset Monday 00:00 Brasília.)
  const nowMs = Date.parse('2026-12-30T12:00:00.000Z');
  const weekKey = campaignRewardAttemptWeekKey(nowMs);
  const initial = campaignRewardAttemptState({}, TARA_TEMPLE_CAMPAIGN_ID, nowMs);
  assert.deepEqual([initial.campaignCount, initial.campaignMaxcount], [1, 1]);

  const consumedWeekly = consumeCampaignRewardAttempt({}, TARA_TEMPLE_CAMPAIGN_ID, nowMs);
  assert.equal(consumedWeekly.ok, true);
  assert.deepEqual([consumedWeekly.attempts.campaignCount, consumedWeekly.attempts.campaignMaxcount], [0, 1]);

  const account = accountHolding(208062, 2, consumedWeekly.gameState);
  const result = useBagItemForAccount(account, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, undefined, { nowMs });
  assert.equal(result.ok, true);
  assert.equal(result.resource, 'campaign-reward-attempt');
  assert.equal(result.campaignId, TARA_TEMPLE_CAMPAIGN_ID);
  assert.deepEqual([result.campaignCount, result.campaignMaxcount], [1, 2]);
  assert.equal(account.gameState.inventory[0].count, 1);
  assert.deepEqual([
    campaignRewardAttemptState(account.gameState, TARA_TEMPLE_CAMPAIGN_ID, nowMs).campaignCount,
    campaignRewardAttemptState(account.gameState, TARA_TEMPLE_CAMPAIGN_ID, nowMs).campaignMaxcount,
  ], [1, 2]);

  // The scroll was renamed "Cruzada do Templo de Marte" (Diego, 2026-12-30).
  assert.equal(itemTemplates.get(208062).TemplateName_pt, 'Cruzada do Templo de Marte');
  assert.equal(itemTemplates.get(208062).TemplateName_en, 'Mars Temple Crusade');

  const capped = accountHolding(208062, 1, {
    campaignRewardAttempts: {
      [TARA_TEMPLE_CAMPAIGN_ID]: {
        dayKey: campaignRewardAttemptDayKey(nowMs), weekKey,
        campaignCount: 999, campaignMaxcount: 999,
      },
    },
  });
  const before = structuredClone(capped.gameState);
  const rejected = useBagItemForAccount(capped, {
    bagType: 1, pos: 0, count: 1,
  }, itemTemplates, playerGradeExp, undefined, { nowMs });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'attempt-limit');
  assert.deepEqual(capped.gameState, before);
});

test('panel-only items and items for unavailable modes cannot be consumed by generic bag use', () => {
  const templateIds = [
    208201, // Mithril Mine protection
    208012, // Shadow Crystal
    208076, // Rare Soulstone / amulet ascent
    208052, // Dragonglass / Dragon Tattoo
    208017, // Mount EXP; use this through Mount training (8529)
    208051, // Mount refinement; use this through Mount refine (8802)
    208056, // Wishing Fountain ticket; use this through Wish Pool (9020)
    208009, // Crypt Shop
    208033, // Engagement proposal
    2300001, // Combat Guardian upgrade
    2272011, // Guard Mastery
    4010001, // Realm sockets and engraving
    2131057, // Mystery Shop
    2120501, // Magic Workshop ingredient
    2120502, // Magic Workshop ingredient
  ];
  for (const templateId of templateIds) {
    const template = itemTemplates.get(templateId);
    assert.ok(template, `item ${templateId} exists in release data`);
    const account = accountHolding(templateId, 2);
    account.grade = Math.max(1, Number(template.NeedGrades) || 1, 90);
    const before = structuredClone(account.gameState);
    const result = useBagItemForAccount(account, {
      bagType: 1, pos: 0, count: 1,
    }, itemTemplates, playerGradeExp);
    assert.equal(result.ok, false, `${template.TemplateName_en} is not a direct-use item in this server`);
    assert.equal(result.reason, 'unsupported-item-effect', `${template.TemplateName_en} gives a clear unsupported result`);
    assert.deepEqual(account.gameState, before, `${template.TemplateName_en} remains available for its correct panel/mode`);
  }
});

