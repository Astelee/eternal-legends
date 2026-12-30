'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  KING_TOWER_CAMPAIGN_IDS,
  KING_TOWER_SHADOW_SOUL_TEMPLATE_ID,
  KING_TOWER_ROOM_ENTRY,
  KING_TOWER_FORMATION_POSITIONS,
  KING_TOWER_CONFIRM_TITLE,
  KING_TOWER_CONFIRM_BODY,
  KING_TOWER_CONFIRM_DECLINE_COOLDOWN_MS,
  KING_TOWER_CONFIRM_RESPAWN_QUIET_MS,
  KING_TOWER_CONFIRM_PENDING_TTL_MS,
  isKingTowerCampaign,
  kingTowerDifficulty,
  kingTowerPreviousCampaign,
  kingTowerRewardDropId,
  isKingTowerBossNode,
  kingTowerFloor,
  kingTowerBossNodes,
  kingTowerBotTrioForDifficulty,
  kingTowerTrioFromCandidates,
  kingTowerFormationOrder,
  kingTowerBotDefender,
  kingTowerBotStarDefaultSkills,
  kingTowerBotRageStatuses,
  kingTowerRoomEntryPosition,
  kingTowerState,
  kingTowerRecordEntry,
  kingTowerRemainingRewardAttempts,
  kingTowerIsNoGainsRun,
  kingTowerRecordFloorClear,
  kingTowerIsFloorRewarded,
  kingTowerRecordFloorReward,
  kingTowerInfoForClient,
} = require('./king-tower');

function loadLooseConfig(prefix) {
  const dir = path.join(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(dir).find((entry) => entry.startsWith(prefix));
  assert.ok(file, `loose config ${prefix} exists`);
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}

const bossRows = loadLooseConfig('t_s_kingtowerboss-');
const campaignNodes = loadLooseConfig('t_s_campaigndata-')
  .filter((row) => Number(row.CampaignId) === 8200);
const allCampaignNodes = loadLooseConfig('t_s_campaigndata-');
const mapRows = loadLooseConfig('t_s_map-');

test('King Tower campaigns, difficulties and reward DropIds', () => {
  assert.deepEqual([...KING_TOWER_CAMPAIGN_IDS], [8200, 8202, 8203, 8204]);
  assert.equal(isKingTowerCampaign(8200), true);
  assert.equal(isKingTowerCampaign(8201), false);
  assert.equal(isKingTowerCampaign(8202), true);
  assert.equal(kingTowerDifficulty(8200), 1);
  assert.equal(kingTowerDifficulty(8202), 2);
  assert.equal(kingTowerDifficulty(8203), 3);
  assert.equal(kingTowerDifficulty(8204), 4);
  assert.equal(kingTowerPreviousCampaign(8200), 0);
  assert.equal(kingTowerPreviousCampaign(8202), 8200);
  assert.equal(kingTowerPreviousCampaign(8203), 8202);
  assert.equal(kingTowerPreviousCampaign(8204), 8203);
  assert.equal(kingTowerRewardDropId(1), 2131002);
  assert.equal(kingTowerRewardDropId(2), 2131003);
  assert.equal(kingTowerRewardDropId(3), 2131004);
  assert.equal(kingTowerRewardDropId(4), 2131005);
  assert.equal(KING_TOWER_SHADOW_SOUL_TEMPLATE_ID, 2131001);
});

test('King Tower boss nodes: 6 nodes, 5 floors at one position', () => {
  assert.equal(campaignNodes.length, 6);
  const bosses = kingTowerBossNodes(campaignNodes, 8200);
  assert.equal(bosses.length, 5);
  assert.deepEqual(bosses.map((node) => kingTowerFloor(node)), [1, 2, 3, 4, 5]);
  assert.deepEqual(bosses.map((node) => Number(node.MasterType)), [61, 61, 61, 61, 42]);
  for (const node of bosses) {
    assert.equal(isKingTowerBossNode(node), true);
    assert.equal(Number(node.FixX), 1589);
    assert.equal(Number(node.FixY), 669);
    assert.ok(String(node.AI).endsWith('CNKingTowerBossAi'));
  }
  const entry = campaignNodes.find((node) => Number(node.MasterType) === 40);
  assert.ok(entry);
  assert.equal(isKingTowerBossNode(entry), false);
  assert.equal(kingTowerFloor(entry), 0);
});

test('Defender trios: 4 difficulties x 3 bots, weakest first, one of each class', () => {
  assert.equal(bossRows.length, 12);
  const easy = kingTowerBotTrioForDifficulty(bossRows, 1);
  const normal = kingTowerBotTrioForDifficulty(bossRows, 2);
  const hard = kingTowerBotTrioForDifficulty(bossRows, 3);
  const hero = kingTowerBotTrioForDifficulty(bossRows, 4);
  assert.equal(easy.length, 3);
  assert.equal(normal.length, 3);
  assert.equal(hard.length, 3);
  assert.equal(hero.length, 3);
  // Easy gets the weakest bots (OrderIds 10-12), Hero the strongest (1-3).
  assert.ok(easy[0].strength < normal[0].strength);
  assert.ok(normal[0].strength < hard[0].strength);
  assert.ok(hard[0].strength < hero[0].strength);
  assert.equal(easy[0].strength, 112838);
  assert.equal(hero[2].strength, 145678);
  for (const trio of [easy, normal, hard, hero]) {
    assert.ok(trio[0].strength <= trio[1].strength);
    assert.ok(trio[1].strength <= trio[2].strength);
    for (const defender of trio) {
      assert.equal(defender.kind, 'bot');
      assert.equal(defender.name, "Shadow-King's Soul");
      assert.ok([1, 2, 3].includes(defender.job));
      assert.ok(defender.live > 0);
    }
    // The whole trio fights at once on every floor: one of each class.
    assert.deepEqual(trio.map((defender) => defender.job).sort(), [1, 2, 3]);
  }
  // Easy trio, weakest first: Mage (OrderId 12), Archer (OrderId 11),
  // Warrior (OrderId 10).
  assert.deepEqual(easy.map((defender) => defender.job), [3, 2, 1]);
  assert.equal(easy[0].job, 3);
  assert.equal(easy[0].grade, 72);
  assert.equal(easy[0].live, 117516);
  assert.equal(easy[0].magAttack, 30229);
  assert.equal(easy[1].job, 2);
  assert.equal(easy[1].grade, 72);
  assert.equal(easy[1].live, 95642);
  assert.equal(easy[2].job, 1);
  assert.equal(easy[2].grade, 77);
  assert.equal(easy[2].live, 94730);
});

test('Room entrance is the shared scene entry node, not the NPC position', () => {
  // All four tower maps share MapFileId 8201; the scene's own entry node
  // (campaign 8201, MasterType 40) is at 1169,1051. The tower campaigns'
  // own entry nodes sit on top of the boss NPC at 1589,669 and must not
  // be used as the respawn point.
  for (const campaignId of [8200, 8202, 8203, 8204]) {
    assert.deepEqual(kingTowerRoomEntryPosition(mapRows, allCampaignNodes, campaignId),
      { mapId: campaignId, x: 1169, y: 1051 });
  }
  assert.equal(kingTowerRoomEntryPosition([], [], 8200), null);
  assert.equal(kingTowerRoomEntryPosition(mapRows, [], 8200), null);
  // The room-entrance constant is the same spot the boss NPC is presented at.
  assert.deepEqual({ ...KING_TOWER_ROOM_ENTRY }, { x: 1169, y: 1051 });
});

test('Trio formation: Warrior front-center, Archer and Mage at the back ends', () => {
  // Board positions (enemy side, rolePointByPos): front-center 4,
  // back-top 3, back-bottom 9 — 1 in front in the center, 2 behind, one
  // at each end. The shipped default ([5, 6, 2]) clusters the trio in
  // the middle column instead.
  assert.deepEqual([...KING_TOWER_FORMATION_POSITIONS], [4, 3, 9]);
  for (const difficulty of [1, 2, 3, 4]) {
    const trio = kingTowerBotTrioForDifficulty(bossRows, difficulty);
    // Weakest first in the raw trio: Mage, Archer, Warrior.
    assert.deepEqual(trio.map((defender) => defender.job), [3, 2, 1]);
    const ordered = kingTowerFormationOrder(trio);
    assert.equal(ordered.length, 3);
    // The Warrior (Job 1, the tank — also the strongest bot in every
    // trio) takes the front-center slot; the Archer and the Mage take
    // the back ends, in Job order.
    assert.deepEqual(ordered.map((defender) => defender.job), [1, 2, 3]);
    assert.equal(ordered[0], trio[2]);
    assert.equal(ordered[1], trio[1]);
    assert.equal(ordered[2], trio[0]);
    // All three defenders are kept, and the input is not mutated.
    assert.deepEqual([...ordered].sort((a, b) => a.strength - b.strength), trio);
    assert.deepEqual(trio.map((defender) => defender.job), [3, 2, 1]);
  }
  // Without a Warrior the strongest defender takes the front-center slot;
  // the back ends keep Job order, strongest first on a Job tie.
  const noWarrior = kingTowerFormationOrder([
    { job: 3, strength: 100 },
    { job: 2, strength: 300 },
    { job: 3, strength: 200 },
  ]);
  assert.deepEqual(noWarrior.map((defender) => defender.strength), [300, 200, 100]);
  // Real-player trios order the same way (Warrior front, rest by Job).
  const players = kingTowerFormationOrder([
    { kind: 'player', job: 2, strength: 5000 },
    { kind: 'player', job: 1, strength: 4000 },
    { kind: 'player', job: 3, strength: 6000 },
  ]);
  assert.deepEqual(players.map((defender) => defender.job), [1, 2, 3]);
  assert.deepEqual(kingTowerFormationOrder([]), []);
  assert.deepEqual(kingTowerFormationOrder(null), []);
});

test('Challenge confirmation dialogue matches the original greeting', () => {
  assert.equal(KING_TOWER_CONFIRM_TITLE, 'Torre dos Reis');
  assert.equal(KING_TOWER_CONFIRM_BODY,
    'Aventureiro destemido! Bem-vindo à Torre dos Reis. Já cuidou de todos os preparativos?');
  assert.ok(KING_TOWER_CONFIRM_DECLINE_COOLDOWN_MS > 0);
  assert.ok(KING_TOWER_CONFIRM_RESPAWN_QUIET_MS > 0);
  assert.ok(KING_TOWER_CONFIRM_PENDING_TTL_MS > KING_TOWER_CONFIRM_DECLINE_COOLDOWN_MS);
});

test('Real players take trio slots; bots fill the rest', () => {
  const bots = kingTowerBotTrioForDifficulty(bossRows, 1);
  const botOnly = kingTowerTrioFromCandidates([], bots);
  assert.deepEqual(botOnly, bots);
  const strongPlayer = { kind: 'player', name: 'Dex', strength: 9142630 };
  const trio = kingTowerTrioFromCandidates([strongPlayer], bots);
  assert.equal(trio.length, 3);
  assert.equal(trio[2], strongPlayer);
  assert.equal(trio[0], bots[0]);
  assert.equal(trio[1], bots[1]);
  const threePlayers = [
    { kind: 'player', name: 'A', strength: 1000 },
    { kind: 'player', name: 'B', strength: 2000 },
    { kind: 'player', name: 'C', strength: 3000 },
  ];
  const allPlayers = kingTowerTrioFromCandidates(threePlayers, bots);
  assert.equal(allPlayers.length, 3);
  assert.ok(allPlayers.every((defender) => defender.kind === 'player'));
  assert.deepEqual(allPlayers.map((defender) => defender.name), ['A', 'B', 'C']);
});

test('Bot defender normalizes the Avata appearance string', () => {
  const defender = kingTowerBotDefender(bossRows.find((row) => Number(row.OrderId) === 12));
  assert.equal(defender.avatar.slotAvata, '/wizard_arms015');
  assert.equal(defender.avatar.hairPath, '/wizard_default_hair');
  assert.equal(defender.avatar.clothAvate, '/wizard_body060ex');
  assert.equal(defender.avatar.hatAvata, '/fashion_hat_Saint');
  assert.equal(defender.avatar.fashionArmAvata, '/fashion_weapon_Saint');
  assert.equal(defender.avatar.fashionClothAvata, '/fashion_cloth_Saint');
  assert.equal(defender.avatar.wingAvata, '/wing_20w');
  assert.deepEqual(defender.suiteSkills, [1082, 1084, 1142, 1242, 4010]);
});

test('Daily state: entries, floor clears and one reward per floor per day', () => {
  const empty = {};
  const state = kingTowerState(empty);
  assert.deepEqual(state, { day: state.day, entries: {}, rewarded: {}, maxFloor: {}, noGains: {} });
  // Before any entry the client sees 1 remaining reward attempt.
  assert.equal(kingTowerRemainingRewardAttempts(empty, 8200), 1);
  assert.equal(kingTowerInfoForClient(empty, 8200).enterCount, 1);
  assert.equal(kingTowerIsNoGainsRun(empty, 8200), false);

  const entered = kingTowerRecordEntry(empty, 8200);
  assert.equal(entered.entriesToday, 1);
  assert.equal(entered.noGains, false, 'first entry of the day is rewarded');
  assert.equal(kingTowerRemainingRewardAttempts(entered.gameState, 8200), 0);
  assert.equal(kingTowerInfoForClient(entered.gameState, 8200).enterCount, 0);
  assert.equal(kingTowerIsNoGainsRun(entered.gameState, 8200), false);

  // A second fresh entry the same day is a "sem ganhos" (no-gains) run:
  // the attempt is used up, so no floor reward may roll in it.
  const enteredAgain = kingTowerRecordEntry(entered.gameState, 8200);
  assert.equal(enteredAgain.entriesToday, 2);
  assert.equal(enteredAgain.noGains, true);
  assert.equal(kingTowerIsNoGainsRun(enteredAgain.gameState, 8200), true);
  assert.equal(kingTowerRemainingRewardAttempts(enteredAgain.gameState, 8200), 0);
  // The limit is per difficulty: another difficulty still has its attempt.
  assert.equal(kingTowerRemainingRewardAttempts(enteredAgain.gameState, 8202), 1);
  assert.equal(kingTowerIsNoGainsRun(enteredAgain.gameState, 8202), false);

  let gameState = entered.gameState;
  assert.equal(kingTowerIsFloorRewarded(gameState, 8200, 1), false);
  const cleared = kingTowerRecordFloorClear(gameState, 8200, 1);
  gameState = cleared.gameState;
  assert.equal(cleared.maxFloor, 1);
  assert.equal(kingTowerInfoForClient(gameState, 8200).maxIndex, 1);
  const rewarded = kingTowerRecordFloorReward(gameState, 8200, 1, 3);
  gameState = rewarded.gameState;
  assert.equal(rewarded.alreadyRewarded, false);
  assert.equal(rewarded.souls, 3);
  assert.equal(kingTowerIsFloorRewarded(gameState, 8200, 1), true);
  assert.equal(kingTowerIsFloorRewarded(gameState, 8200, 2), false);
  const again = kingTowerRecordFloorReward(gameState, 8200, 1, 3);
  assert.equal(again.alreadyRewarded, true);
  assert.equal(again.souls, 3);

  // The info message the client reads (packet 4900). enterCount is the
  // REMAINING attempts: 0 here, because the day's rewarded entry was used.
  const info = kingTowerInfoForClient(gameState, 8200, { currentIndex: 1, rewardCount: 3 });
  assert.deepEqual(info, {
    enterCount: 0,
    currentIndex: 1,
    maxIndex: 1,
    campaignId: 8200,
    currentStep: 1,
    rewardCount: 3,
  });

  // A new UTC day rolls everything over.
  const tomorrow = new Date(`${kingTowerState(gameState).day}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const fresh = kingTowerState(gameState, tomorrow);
  assert.deepEqual(fresh.entries, {});
  assert.deepEqual(fresh.rewarded, {});
  assert.deepEqual(fresh.maxFloor, {});
  assert.deepEqual(fresh.noGains, {});
  assert.equal(kingTowerIsFloorRewarded(gameState, 8200, 1, tomorrow), false);
  assert.equal(kingTowerRemainingRewardAttempts(gameState, 8200, tomorrow), 1);
  assert.equal(kingTowerIsNoGainsRun(gameState, 8200, tomorrow), false);
});

test('Bot defender parses the Cosmos (Astral) stars: skill, template and grade', () => {
  // Easy floor, OrderId 12 (mage): stars 80502 (Will Destroyer, template
  // 905, grade 8) and 81102 (Goddess Blessing, template 1305, grade 8).
  // The five 0 slots carry no combat skill and are dropped, but their
  // template/grade slots still occupy a position in the parallel lists.
  const order12 = kingTowerBotDefender(bossRows.find((row) => Number(row.OrderId) === 12));
  assert.deepEqual(order12.starSkills, [
    { skillId: 80502, templateId: 905, grade: 8 },
    { skillId: 81102, templateId: 1305, grade: 8 },
  ]);
  // Heroic floor, OrderId 1 (warrior): 81102 grade 6, 80502 grade 9.
  const order1 = kingTowerBotDefender(bossRows.find((row) => Number(row.OrderId) === 1));
  assert.deepEqual(order1.starSkills, [
    { skillId: 81102, templateId: 1305, grade: 6 },
    { skillId: 80502, templateId: 905, grade: 9 },
  ]);
  // Easy trio, OrderId 10 (warrior): 81102 grade 8 and 81402
  // (Determination, template 1605, grade 9).
  const order10 = kingTowerBotDefender(bossRows.find((row) => Number(row.OrderId) === 10));
  assert.deepEqual(order10.starSkills, [
    { skillId: 81102, templateId: 1305, grade: 8 },
    { skillId: 81402, templateId: 1605, grade: 9 },
  ]);
});

test('Cosmos DefaultSkills of a bot defender scale with the star grade', () => {
  const bufferRows = new Map(loadLooseConfig('t_s_skillbuffertemplate-')
    .map((row) => [Number(row.Id), row]));
  const starRows = new Map(loadLooseConfig('t_s_startemplate-')
    .map((row) => [Number(row.TemplateId), row]));
  const order12 = kingTowerBotDefender(bossRows.find((row) => Number(row.OrderId) === 12));
  const skills = kingTowerBotStarDefaultSkills(order12, {
    templateFor: (templateId) => starRows.get(templateId),
    bufferFor: (bufferId) => bufferRows.get(bufferId),
  });
  // 80502 (DMG +5% per grade, crit disabled) and 81102 (DMG Taken -3%
  // per grade), both at grade 8 with DefaultSkillLimit 10.
  assert.deepEqual(skills, [
    { skillId: 80502, level: 8, trigger: null },
    { skillId: 81102, level: 8, trigger: null },
  ]);
  // A star whose template cannot be found still counts at the default
  // limit of 10, like the player-side helper.
  const unknown = kingTowerBotStarDefaultSkills(
    { starSkills: [{ skillId: 81102, templateId: 999999, grade: 12 }] },
    {
      templateFor: () => undefined,
      bufferFor: (bufferId) => bufferRows.get(bufferId),
    });
  assert.deepEqual(unknown, [{ skillId: 81102, level: 10, trigger: null }]);
  // A skill whose buffer is not a combat effect is dropped.
  const dropped = kingTowerBotStarDefaultSkills(
    { starSkills: [{ skillId: 999999, templateId: 1305, grade: 8 }] },
    {
      templateFor: (templateId) => starRows.get(templateId),
      bufferFor: () => undefined,
    });
  assert.deepEqual(dropped, []);
});

test('Suite rage statuses: initial rage, per-action rage and the -50% discount', () => {
  const skillRows = new Map(loadLooseConfig('t_s_skilltemplate-')
    .map((row) => [Number(row.TemplateId), row]));
  const bufferRows = new Map(loadLooseConfig('t_s_skillbuffertemplate-')
    .map((row) => [Number(row.Id), row]));
  // Easy trio, OrderId 10: suite 1082|1084|1142|1242|4010.
  const order10 = kingTowerBotDefender(bossRows.find((row) => Number(row.OrderId) === 10));
  assert.deepEqual(order10.suiteSkills, [1082, 1084, 1142, 1242, 4010]);
  const statuses = kingTowerBotRageStatuses(order10, {
    skillFor: (skillId) => skillRows.get(skillId),
    bufferFor: (bufferId) => bufferRows.get(bufferId),
    sourceId: 7,
  });
  // Only the rage trio is covered here: 1084 -> AT6 +10 per action,
  // 1142 -> AT11 -50% next skill, 4010 -> AT23 +10 initial rage.
  // 1082 (flat +500 damage, AttackType 20 with ValuePercent 0) and 1242
  // (receive-crit -10%, AttackType 31) seed through
  // battlePassiveSkillEffects instead — 1242 is a supported type there,
  // and the flat +500 is unmodelled engine-wide (see king-tower.js).
  assert.deepEqual(statuses.map((entry) => entry.attackType).sort((a, b) => a - b), [6, 11, 23]);
  const byType = new Map(statuses.map((entry) => [entry.attackType, entry]));
  assert.equal(byType.get(6).valueAdd, 10);
  assert.equal(byType.get(23).valueAdd, 10);
  assert.equal(byType.get(11).valuePercent, -50);
  assert.equal(byType.get(11).remainingTriggers, 1);
  for (const entry of statuses) {
    assert.equal(entry.targetId, 7);
    assert.equal(entry.sourceId, 7);
    assert.equal(entry.expiresRound, Number.MAX_SAFE_INTEGER);
    assert.equal(entry.permanent, true);
  }
});
