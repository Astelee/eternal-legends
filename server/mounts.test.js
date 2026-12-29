'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_MOUNT_TEMPLATE_ID,
  activateMount,
  activateMountCard,
  changeActiveMount,
  ensureStarterMount,
  effectivePropertyGradeLimit,
  grantNormalMountsForGrade,
  mountAvatarListPayload,
  mountGrade,
  mountInfoPayload,
  mountKingListPayload,
  mountStatBonuses,
  refineMount,
  setMountRiding,
  trainMountKing,
  trainMount,
} = require('./mounts');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');

function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const mountTemplates = loadTable('t_s_mounttemplate');
const mountKingUpgradeRows = loadTable('t_s_mountkingupgrade');
const itemTemplateRows = loadTable('t_s_itemtemplate');
const itemTemplates = new Map(itemTemplateRows.map((row) => [Number(row.TemplateId), row]));
const upgradeRows = loadTable('t_s_upgradetemplate');
const mountExpRows = upgradeRows.filter((row) => Number(row.Types) === 18);
const mountGradeRows = upgradeRows.filter((row) => Number(row.Types) === 19);
const playerGradeRows = new Map(upgradeRows.filter((row) => Number(row.Types) === 17)
  .map((row) => [Number(row.Grades), row]));
const refineRows = upgradeRows.filter((row) => Number(row.Types) === 37);
const refinableMount = mountTemplates.find((row) => Number(row.StarItem) > 0 && Number(row.Power) > 0);

function accountFor({ grade = 30, templateId = DEFAULT_MOUNT_TEMPLATE_ID, inventory = [], training = {}, starLevel = 0, blessing = 0 } = {}) {
  return {
    userId: 12,
    grade,
    gameState: {
      inventory: inventory.map((item, index) => ({
        id: index + 1,
        templateId: item.templateId,
        count: item.count,
        bagType: item.bagType ?? 1,
        objectId: 0,
        pos: item.pos ?? index,
      })),
      mountAvatars: templateId ? [{
        mountTempId: templateId,
        isExist: true,
        activeDate: '2026-10-29 00:00:00',
        expairDate: '2000-01-01 00:00:00',
        starLevel,
        blessing,
      }] : [],
      mountTraining: training,
    },
  };
}

const trainingOptions = { mountTemplates, mountExpRows, playerGradeRows };
const gradeGrantOptions = { mountTemplates, mountExpRows, playerGradeRows, mountGradeRows };

function ownedMountIds(account) {
  return (account.gameState.mountAvatars || []).map((entry) => Number(entry.mountTempId)).sort((a, b) => a - b);
}
const mountKingOptions = { mountTemplates, mountKingUpgradeRows };

test('King mount list initializes all release-defined progress records and derives attributes from level data', () => {
  const account = accountFor({ templateId: 9001 });
  const payload = mountKingListPayload(account, mountTemplates, mountKingUpgradeRows);
  assert.deepEqual(payload.kingList.map((entry) => entry.templateId), [9001, 9002, 9003, 9004]);
  assert.deepEqual(payload.kingList[0], {
    templateId: 9001,
    level: 0,
    gp: 0,
    bonus: 0,
    propertyList: [
      { propertyType: 1, value: 0 },
      { propertyType: 3, value: 0 },
      { propertyType: 4, value: 0 },
      { propertyType: 2, value: 0 },
    ],
    oriBonus: 0,
  });
  assert.equal(account.gameState.mountKingProgress.length, 4);
});

test('King mount training spends whips, crosses configured XP thresholds, and returns attribute progress', () => {
  const account = accountFor({
    templateId: 9001,
    inventory: [{ templateId: 208017, count: 55 }],
  });
  mountKingListPayload(account, mountTemplates, mountKingUpgradeRows);
  const result = trainMountKing(account, { param1: 9001, param2: 50 }, mountKingOptions);
  assert.equal(result.ok, true);
  assert.equal(result.consumed, 50);
  assert.equal(result.experienceAdded, 500);
  assert.equal(result.level, 1);
  assert.equal(result.gp, 500);
  assert.deepEqual(result.propertyList.map((property) => property.value), [5, 5, 5, 5]);
  assert.equal(account.gameState.inventory[0].count, 5);
  assert.equal(account.gameState.mountKingProgress.find((entry) => entry.templateId === 9001).gp, 500);
  const bonuses = mountStatBonuses(account.gameState, mountTemplates, mountExpRows,
    effectivePropertyGradeLimit(account, playerGradeRows, mountExpRows));
  assert.equal(bonuses.Power, 105);
  assert.equal(bonuses.Intellect, 105);
  assert.equal(bonuses.Physique, 105);
  assert.equal(bonuses.Agility, 105);
});

test('King mount training rejects unowned, invalid, and capped requests without spending whips', () => {
  const account = accountFor({
    templateId: DEFAULT_MOUNT_TEMPLATE_ID,
    inventory: [{ templateId: 208017, count: 2 }],
  });
  const before = structuredClone(account.gameState);
  assert.equal(trainMountKing(account, { param1: 9001, param2: 1 }, mountKingOptions).reason,
    'mount-king-not-owned');
  assert.deepEqual(account.gameState, before);
  assert.equal(trainMountKing(account, { param1: 9001, param2: 10000 }, mountKingOptions).reason,
    'invalid-mount-king-training-count');
  const owned = accountFor({ templateId: 9001, inventory: [{ templateId: 208017, count: 1 }] });
  const capGp = Math.max(...mountKingUpgradeRows
    .filter((row) => Number(row.TemplateId) === 9001).map((row) => Number(row.Data)));
  owned.gameState.mountKingProgress = [{ templateId: 9001, gp: capGp }];
  assert.equal(trainMountKing(owned, { param1: 9001, param2: 1 }, mountKingOptions).reason,
    'mount-king-at-cap');
  assert.equal(owned.gameState.inventory[0].count, 1);
});

test('release data caps each mount attribute by player grade and clamps to supported grades', () => {
  assert.equal(effectivePropertyGradeLimit({ grade: 30 }, playerGradeRows, mountExpRows), 190);
  assert.equal(effectivePropertyGradeLimit({ grade: 80 }, playerGradeRows, mountExpRows), 600);
  assert.equal(effectivePropertyGradeLimit({ grade: 160 }, playerGradeRows, mountExpRows), 600);
  assert.equal(mountInfoPayload(accountFor({ grade: 160 }), mountTemplates, mountExpRows,
    playerGradeRows).levelMax, 600);
  assert.equal(mountStatBonuses({ mountTraining: { powerGp: 25 } }, [], mountExpRows,
    effectivePropertyGradeLimit({ grade: 160 }, playerGradeRows, mountExpRows)).Power, 5);
});

test('the level-16 mount is granted once when the client requests its avatar list', () => {
  const locked = accountFor({ grade: 15, templateId: 0 });
  assert.equal(ensureStarterMount(locked, mountTemplates), false);
  assert.deepEqual(locked.gameState.mountAvatars, []);

  const unlocked = accountFor({ grade: 16, templateId: 0 });
  assert.equal(ensureStarterMount(unlocked, mountTemplates, Date.parse('2026-10-29T12:00:00Z')), true);
  assert.equal(unlocked.gameState.mountAvatars[0].mountTempId, DEFAULT_MOUNT_TEMPLATE_ID);
  assert.equal(ensureStarterMount(unlocked, mountTemplates), false);
  const payload = mountAvatarListPayload(unlocked.gameState, mountTemplates);
  assert.equal(payload.avatarInfo.length, 1);
  assert.equal(payload.soulScore, Number(mountTemplates.find((row) => Number(row.TemplateId) === 1000).SoulScore));
});

test('training consumes exactly the requested number of whips and applies the selected attribute', () => {
  const account = accountFor({ inventory: [{ templateId: 208017, count: 40 }] });
  const result = trainMount(account, { propertyType: 0, payType: 1, param1: 20 }, trainingOptions);
  assert.equal(result.ok, true);
  assert.equal(result.consumed, 20);
  assert.equal(result.experienceAdded, 200);
  assert.equal(account.gameState.mountTraining.powerGp, 200);
  assert.equal(account.gameState.mountTraining.totalGp, 200);
  assert.equal(account.gameState.inventory[0].count, 20);
  const bonuses = mountStatBonuses(account.gameState, mountTemplates, mountExpRows,
    effectivePropertyGradeLimit(account, playerGradeRows, mountExpRows));
  assert.ok(bonuses.Power > 0);
  assert.equal(bonuses.Agility, 0);
});

test('training respects per-attribute level caps without consuming excess whips', () => {
  const maxGrade = effectivePropertyGradeLimit({ grade: 30 }, playerGradeRows, mountExpRows);
  const capExp = Number(mountExpRows.find((row) => Number(row.Grades) === maxGrade).Data);
  const account = accountFor({
    inventory: [{ templateId: 208017, count: 3 }],
    training: { powerGp: capExp - 5, totalGp: capExp - 5 },
  });
  const result = trainMount(account, { propertyType: 0, payType: 1, param1: 3 }, trainingOptions);
  assert.equal(result.ok, true);
  assert.equal(result.consumed, 1);
  assert.equal(result.experienceAdded, 5);
  assert.equal(result.propertyAtCap, true);
  assert.equal(account.gameState.mountTraining.powerGp, capExp);
  assert.equal(account.gameState.inventory[0].count, 2);
});

test('invalid, locked, and underfunded training requests leave inventory and state unchanged', () => {
  const locked = accountFor({ grade: 15, inventory: [{ templateId: 208017, count: 1 }] });
  const lockedBefore = JSON.stringify(locked.gameState);
  assert.equal(trainMount(locked, { propertyType: 0, payType: 1, param1: 1 }, trainingOptions).reason,
    'mount-level-locked');
  assert.equal(JSON.stringify(locked.gameState), lockedBefore);

  const underfunded = accountFor({ inventory: [{ templateId: 208017, count: 1 }] });
  const before = JSON.stringify(underfunded.gameState);
  assert.equal(trainMount(underfunded, { propertyType: 0, payType: 1, param1: 2 }, trainingOptions).reason,
    'insufficient-mount-whips');
  assert.equal(trainMount(underfunded, { propertyType: 9, payType: 1, param1: 1 }, trainingOptions).reason,
    'invalid-mount-property');
  assert.equal(JSON.stringify(underfunded.gameState), before);
});

test('mount grade follows the Types=19 total-GP thresholds', () => {
  assert.equal(mountGrade(0, mountGradeRows), 1);
  assert.equal(mountGrade(12999, mountGradeRows), 1);
  assert.equal(mountGrade(13000, mountGradeRows), 2);
  assert.equal(mountGrade(63999, mountGradeRows), 2);
  assert.equal(mountGrade(64000, mountGradeRows), 3);
  assert.equal(mountGrade(564999, mountGradeRows), 6);
  assert.equal(mountGrade(565000, mountGradeRows), 7);
  assert.equal(mountGrade(583260, mountGradeRows), 7);
  assert.equal(mountGrade(739999, mountGradeRows), 7);
  assert.equal(mountGrade(740000, mountGradeRows), 8);
  assert.equal(mountGrade(0, []), 1);
});

test('training across a mount-grade boundary grants that grade\'s Normal mount', () => {
  const account = accountFor({
    inventory: [{ templateId: 208017, count: 40 }],
    training: { powerGp: 12990, totalGp: 12990 },
  });
  const result = trainMount(account, { propertyType: 0, payType: 1, param1: 1 }, gradeGrantOptions);
  assert.equal(result.ok, true);
  assert.deepEqual(result.grantedMounts, [1006]);
  assert.equal(account.gameState.mountTraining.totalGp, 13000);
  assert.ok(ownedMountIds(account).includes(1006), 'Corcel Imperial is owned after crossing grade 2');
  const granted = account.gameState.mountAvatars.find((entry) => Number(entry.mountTempId) === 1006);
  assert.equal(granted.isExist, true);
  assert.equal(granted.expairDate, '2000-01-01 00:00:00');
});

test('training without crossing a mount grade grants nothing', () => {
  const account = accountFor({
    inventory: [{ templateId: 208017, count: 40 }],
    training: { powerGp: 100, totalGp: 100 },
  });
  const result = trainMount(account, { propertyType: 0, payType: 1, param1: 1 }, gradeGrantOptions);
  assert.equal(result.ok, true);
  assert.deepEqual(result.grantedMounts, []);
  assert.deepEqual(ownedMountIds(account), [1000]);
});

test('a player already at mount grade 7 retroactively receives Normal mounts 2-7', () => {
  // Dex's shape: grade 7 at 583260 total GP, starter mount only.
  const account = accountFor({ training: { powerGp: 583260, totalGp: 583260 } });
  const granted = grantNormalMountsForGrade(account, mountTemplates, mountGradeRows);
  assert.deepEqual(granted, [1006, 2001, 3001, 4001, 5001, 6001]);
  assert.deepEqual(ownedMountIds(account), [1000, 1006, 2001, 3001, 4001, 5001, 6001]);
  const payload = mountAvatarListPayload(account.gameState, mountTemplates);
  assert.ok(payload.avatarInfo.some((entry) => Number(entry.mountTempId) === 6001),
    'Leão de Hades shows up in the Stables list');
  assert.ok(payload.soulScore > 0, 'newly granted mounts count toward the mount value');
  assert.deepEqual(grantNormalMountsForGrade(account, mountTemplates, mountGradeRows), [],
    'a second grant is a no-op and never duplicates');
  assert.deepEqual(ownedMountIds(account), [1000, 1006, 2001, 3001, 4001, 5001, 6001]);
});

test('mount grade 8 grants Dragão Azul-celeste and leaves card mounts untouched', () => {
  const cardMount = mountTemplates.find((row) => Number(row.MountType) === 1 && Number(row.NeedItemId) > 0);
  assert.ok(cardMount, 'a card mount template exists in the release data');
  const account = accountFor({ training: { powerGp: 740000, totalGp: 740000 } });
  account.gameState.mountAvatars.push({
    mountTempId: Number(cardMount.TemplateId),
    isExist: true,
    activeDate: '2026-10-29 00:00:00',
    expairDate: '2000-01-01 00:00:00',
    starLevel: 0,
    blessing: 0,
  });
  const before = ownedMountIds(account);
  const granted = grantNormalMountsForGrade(account, mountTemplates, mountGradeRows);
  assert.deepEqual(granted, [1006, 2001, 3001, 4001, 5001, 6001, 7001]);
  assert.ok(ownedMountIds(account).includes(Number(cardMount.TemplateId)),
    'the card mount is still owned after the grade grant');
  assert.equal(ownedMountIds(account).filter((id) => id === Number(cardMount.TemplateId)).length, 1,
    'the card mount is not duplicated');
  assert.equal(ownedMountIds(account).length, before.length + 7);
});

test('training that crosses grade 8 grants the grade-8 mount only once', () => {
  const account = accountFor({
    inventory: [{ templateId: 208017, count: 40 }],
    training: { powerGp: 369995, agilityGp: 370000, totalGp: 739995 },
  });
  const first = trainMount(account, { propertyType: 0, payType: 1, param1: 1 }, gradeGrantOptions);
  assert.equal(first.ok, true);
  assert.equal(account.gameState.mountTraining.totalGp, 740005);
  assert.deepEqual(first.grantedMounts, [1006, 2001, 3001, 4001, 5001, 6001, 7001]);
  const second = trainMount(account, { propertyType: 0, payType: 1, param1: 1 }, gradeGrantOptions);
  assert.equal(second.ok, true);
  assert.deepEqual(second.grantedMounts, [], 'the next training does not re-grant');
  assert.equal(ownedMountIds(account).filter((id) => id === 7001).length, 1);
});

test('refining uses one duplicate mount card per click and follows the shipped star thresholds', () => {
  const account = accountFor({
    templateId: refinableMount.TemplateId,
    inventory: [{ templateId: refinableMount.StarItem, count: 2 }],
  });
  // random () => 0.99 never rolls the bonus blessing, so the base +1 path is exact.
  const first = refineMount(account, { param1: refinableMount.TemplateId, param2: 0 }, {
    mountTemplates,
    refineRows,
    random: () => 0.99,
  });
  assert.equal(first.ok, true);
  assert.equal(first.cost, 1);
  assert.equal(first.itemId, Number(refinableMount.StarItem));
  assert.equal(first.starUp, false);
  assert.equal(first.blessing, 1);
  assert.equal(first.blessingGained, 1);
  assert.equal(first.bonusBlessing, false);
  assert.equal(account.gameState.inventory[0].count, 1);

  const second = refineMount(account, { param1: refinableMount.TemplateId, param2: 0 }, {
    mountTemplates,
    refineRows,
    random: () => 0.99,
  });
  assert.equal(second.ok, true);
  assert.equal(second.starUp, true);
  assert.equal(second.starLevel, 1);
  assert.equal(second.blessing, 0);
  assert.equal(second.mountSoulScore, Number(refinableMount.SoulScore) + Number(refinableMount.StarSoulScore));
  assert.equal(account.gameState.inventory.length, 0);
});

test('refining can grant bonus blessing: a lucky attempt adds +3 and can star up early', () => {
  const account = accountFor({
    templateId: refinableMount.TemplateId,
    inventory: [{ templateId: refinableMount.StarItem, count: 2 }],
  });
  // random () => 0.0 always rolls the bonus (chance 0.25): +1 base + 2 bonus.
  const lucky = refineMount(account, { param1: refinableMount.TemplateId, param2: 0 }, {
    mountTemplates,
    refineRows,
    random: () => 0.0,
  });
  assert.equal(lucky.ok, true);
  assert.equal(lucky.bonusBlessing, true);
  assert.equal(lucky.blessingGained, 3);
  // 3 blessing already clears the grade 0->1 threshold (2), so the star goes up at once
  // and the blessing point resets to 0 for the next grade.
  assert.equal(lucky.starUp, true);
  assert.equal(lucky.starLevel, 1);
  assert.equal(lucky.blessing, 0);
  assert.equal(account.gameState.inventory[0].count, 1);
});

test('bonus blessing at the threshold edge stars the mount up from blessing 7/8', () => {
  const account = accountFor({
    templateId: refinableMount.TemplateId,
    inventory: [{ templateId: 208051, count: 100 }],
    starLevel: 2,
    blessing: 7,
  });
  const lucky = refineMount(account, { param1: refinableMount.TemplateId, param2: 1 }, {
    mountTemplates,
    refineRows,
    random: () => 0.0,
  });
  assert.equal(lucky.ok, true);
  assert.equal(lucky.bonusBlessing, true);
  assert.equal(lucky.blessingGained, 3);
  assert.equal(lucky.starUp, true);
  assert.equal(lucky.starLevel, 3);
  assert.equal(lucky.blessing, 0);
});

test('bonus blessing honours the env overrides: chance 0 never grants a bonus', () => {
  const account = accountFor({
    templateId: refinableMount.TemplateId,
    inventory: [{ templateId: refinableMount.StarItem, count: 1 }],
  });
  const previous = process.env.WARTUNE_MOUNT_REFINE_BONUS_CHANCE;
  process.env.WARTUNE_MOUNT_REFINE_BONUS_CHANCE = '0';
  try {
    const result = refineMount(account, { param1: refinableMount.TemplateId, param2: 0 }, {
      mountTemplates,
      refineRows,
      random: () => 0.0,
    });
    assert.equal(result.ok, true);
    assert.equal(result.bonusBlessing, false);
    assert.equal(result.blessingGained, 1);
    assert.equal(result.blessing, 1);
  } finally {
    if (previous === undefined) delete process.env.WARTUNE_MOUNT_REFINE_BONUS_CHANCE;
    else process.env.WARTUNE_MOUNT_REFINE_BONUS_CHANCE = previous;
  }
});

test('Mount Essence mode costs ceil(mount Power / 5) and does not consume on failure', () => {
  const cost = Math.ceil(Number(refinableMount.Power) / 5);
  const account = accountFor({
    templateId: refinableMount.TemplateId,
    inventory: [{ templateId: 208051, count: cost - 1 }],
  });
  const before = JSON.stringify(account.gameState);
  const rejected = refineMount(account, { param1: refinableMount.TemplateId, param2: 1 }, {
    mountTemplates,
    refineRows,
  });
  assert.equal(rejected.reason, 'insufficient-mount-essence');
  assert.equal(JSON.stringify(account.gameState), before);

  account.gameState.inventory[0].count = cost;
  const accepted = refineMount(account, { param1: refinableMount.TemplateId, param2: 1 }, {
    mountTemplates,
    refineRows,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.itemId, 208051);
  assert.equal(accepted.cost, cost);
  assert.equal(account.gameState.inventory.length, 0);
});

test('mount refinement rejects unowned mounts and unsupported payment modes without mutation', () => {
  const account = accountFor({ templateId: 0, inventory: [{ templateId: 208051, count: 100 }] });
  const before = JSON.stringify(account.gameState);
  assert.equal(refineMount(account, { param1: refinableMount.TemplateId, param2: 0 }, {
    mountTemplates,
    refineRows,
  }).reason, 'mount-not-owned');
  assert.equal(refineMount(account, { param1: refinableMount.TemplateId, param2: 7 }, {
    mountTemplates,
    refineRows,
  }).reason, 'mount-not-owned');
  assert.equal(JSON.stringify(account.gameState), before);
});

test('mount info payload only contains fields defined by the client protobuf', () => {
  const account = accountFor({ inventory: [{ templateId: 208017, count: 1 }] });
  const payload = mountInfoPayload(account, mountTemplates, mountExpRows, playerGradeRows);
  assert.deepEqual(Object.keys(payload).sort(), [
    'agility', 'agilityGp', 'discount', 'intellect', 'intellectGp', 'levelMax',
    'mountTempId', 'mountTotalGp', 'physique', 'physiqueGp', 'power', 'powerGp', 'speed',
  ].sort());
  assert.equal(payload.levelMax, 190);
  assert.equal(payload.mountTempId, DEFAULT_MOUNT_TEMPLATE_ID);
});

test('changing the active mount only selects a release-defined, character-owned mount', () => {
  const mountId = Number(refinableMount.TemplateId);
  const account = accountFor({ templateId: DEFAULT_MOUNT_TEMPLATE_ID });
  account.gameState.mountAvatars.push({
    mountTempId: mountId,
    isExist: true,
    expairDate: '2000-01-01 00:00:00',
    activeDate: '2026-10-29 00:00:00',
  });
  const selected = changeActiveMount(account, { param1: mountId }, mountTemplates);
  assert.deepEqual(selected, { ok: true, mountTemplateId: mountId });
  assert.equal(account.gameState.mountActiveId, mountId);
  assert.equal(mountInfoPayload(account, mountTemplates, mountExpRows, playerGradeRows).mountTempId,
    mountId, 'the native mount-info packet reflects the selected mount');

  const before = structuredClone(account.gameState);
  assert.equal(changeActiveMount(account, { param1: 999999 }, mountTemplates).reason, 'invalid-mount');
  assert.equal(changeActiveMount(account, { param1: 1003 }, mountTemplates).reason,
    'mount-not-owned');
  assert.deepEqual(account.gameState, before, 'invalid and unowned mounts cannot replace the selection');
});

test('mount and dismount toggles preserve the selected owned mount', () => {
  const mountId = Number(refinableMount.TemplateId);
  const account = accountFor({ templateId: mountId });
  account.gameState.mountActiveId = mountId;
  account.gameState.mountRiding = true;

  assert.deepEqual(setMountRiding(account, { param1: 0 }, mountTemplates), {
    ok: true, riding: false, mountTemplateId: 0,
  });
  assert.equal(account.gameState.mountActiveId, mountId, 'dismount keeps the selected appearance saved');
  assert.equal(mountInfoPayload(account, mountTemplates, mountExpRows, playerGradeRows).mountTempId, 0,
    'the live update tells the client the character is dismounted');

  assert.deepEqual(setMountRiding(account, { param1: 1 }, mountTemplates), {
    ok: true, riding: true, mountTemplateId: mountId,
  });
  assert.equal(mountInfoPayload(account, mountTemplates, mountExpRows, playerGradeRows).mountTempId, mountId,
    'mounting restores the previously selected owned appearance');

  const beforeInvalidRequest = structuredClone(account.gameState);
  assert.equal(setMountRiding(account, { param1: 2 }, mountTemplates).reason, 'invalid-mount-state');
  assert.deepEqual(account.gameState, beforeInvalidRequest, 'invalid mount actions do not mutate state');

  const unmountedAccount = accountFor({ templateId: 0 });
  assert.equal(setMountRiding(unmountedAccount, { param1: 1 }, mountTemplates).reason, 'mount-not-owned');
  assert.equal(unmountedAccount.gameState.mountRiding, undefined,
    'a character cannot begin riding a mount it does not own');
});

test('mount activation consumes the matching card and grants its configured validity', () => {
  const nowMs = Date.parse('2026-10-29T12:00:00.000Z');
  const temporaryCard = itemTemplates.get(2183430);
  assert.ok(temporaryCard, 'release has the 30-day mount card');
  assert.equal(Number(temporaryCard.Property1), 8651);
  assert.equal(Number(temporaryCard.Property2), 30);
  const account = accountFor({ templateId: DEFAULT_MOUNT_TEMPLATE_ID,
    inventory: [{ templateId: 2183430, count: 1 }] });
  account.gameState.inventory[0].pos = 4;

  const result = activateMount(account, { param1: 8651, payType: 0 }, {
    mountTemplates, itemTemplates, mountExpRows, nowMs,
  });
  assert.equal(result.ok, true);
  assert.equal(result.activationMethod, 'item');
  assert.equal(result.consumed, 1);
  assert.equal(result.validityDays, 30);
  assert.equal(account.gameState.inventory.some((entry) => Number(entry.templateId) === 2183430), false);
  const activated = account.gameState.mountAvatars.find((entry) => Number(entry.mountTempId) === 8651);
  assert.equal(activated.activeDate, '2026-10-29 12:00:00');
  assert.equal(activated.expairDate, '2026-11-28 12:00:00');

  const beforeDuplicate = structuredClone(account.gameState);
  const duplicate = activateMount(account, { param1: 8651, payType: 0 }, {
    mountTemplates, itemTemplates, mountExpRows, nowMs,
  });
  assert.equal(duplicate.reason, 'mount-card-required');
  assert.deepEqual(account.gameState, beforeDuplicate, 'repeated activation without another card is rejected');
});

test('mount card activation enforces the card level requirement without consuming it', () => {
  const card = itemTemplates.get(2183430);
  const account = accountFor({ templateId: DEFAULT_MOUNT_TEMPLATE_ID,
    inventory: [{ templateId: 2183430, count: 1 }] });
  account.grade = Math.max(1, Number(card.NeedGrades) - 1);
  const before = structuredClone(account.gameState);
  const result = activateMountCard(account, { bagType: 1, pos: 0, count: 1 }, card,
    mountTemplates, Date.parse('2026-10-29T12:00:00.000Z'), mountExpRows);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'character-level-too-low');
  assert.equal(result.requiredGrade, Number(card.NeedGrades));
  assert.deepEqual(account.gameState, before, 'a level-gated mount card is not consumed');
});

test('an expired temporary mount can be renewed without losing its refinement', () => {
  const nowMs = Date.parse('2026-10-29T12:00:00.000Z');
  const card = itemTemplates.get(2183430);
  const account = accountFor({ templateId: DEFAULT_MOUNT_TEMPLATE_ID,
    inventory: [{ templateId: 2183430, count: 1 }] });
  account.gameState.mountAvatars.push({
    mountTempId: 8651,
    isExist: true,
    activeDate: '2026-09-01 00:00:00',
    expairDate: '2026-10-01 00:00:00',
    starLevel: 2,
    blessing: 3,
  });
  const result = activateMountCard(account, { bagType: 1, pos: 0, count: 1 }, card,
    mountTemplates, nowMs, mountExpRows);
  assert.equal(result.ok, true);
  const renewed = account.gameState.mountAvatars.find((entry) => Number(entry.mountTempId) === 8651);
  assert.equal(renewed.expairDate, '2026-11-28 12:00:00');
  assert.equal(renewed.starLevel, 2);
  assert.equal(renewed.blessing, 3);
  assert.equal(account.gameState.mountAvatars.filter((entry) => Number(entry.mountTempId) === 8651).length, 1);
});

test('a release-priced mount spends bound Balens first only when the client selects it', () => {
  const paidMount = { TemplateId: 990001, NeedItemId: 0, NeedMountGrade: 0, Property1: 80 };
  const account = accountFor({ templateId: DEFAULT_MOUNT_TEMPLATE_ID });
  account.gameState.boundBalens = 30;
  account.gameState.balens = 100;
  const result = activateMount(account, { param1: paidMount.TemplateId, payType: 0 }, {
    mountTemplates: [...mountTemplates, paidMount], itemTemplates, mountExpRows,
  });
  assert.equal(result.ok, true);
  assert.equal(result.boundBalensSpent, 30);
  assert.equal(result.balensSpent, 50);
  assert.equal(account.gameState.boundBalens, 0);
  assert.equal(account.gameState.balens, 50);

  const paidOnlyAccount = accountFor({ templateId: DEFAULT_MOUNT_TEMPLATE_ID });
  paidOnlyAccount.gameState.boundBalens = 80;
  paidOnlyAccount.gameState.balens = 79;
  const rejected = activateMount(paidOnlyAccount, { param1: paidMount.TemplateId, payType: 1 }, {
    mountTemplates: [...mountTemplates, paidMount], itemTemplates, mountExpRows,
  });
  assert.equal(rejected.reason, 'insufficient-balens');
  assert.equal(paidOnlyAccount.gameState.boundBalens, 80);
  assert.equal(paidOnlyAccount.gameState.balens, 79);
});
