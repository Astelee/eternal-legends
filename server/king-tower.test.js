'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  KING_TOWER_CAMPAIGN_IDS,
  KING_TOWER_SHADOW_SOUL_TEMPLATE_ID,
  isKingTowerCampaign,
  kingTowerDifficulty,
  kingTowerPreviousCampaign,
  kingTowerRewardDropId,
  isKingTowerBossNode,
  kingTowerFloor,
  kingTowerBossNodes,
  kingTowerBotTrioForDifficulty,
  kingTowerDefenderForFloor,
  kingTowerTrioFromCandidates,
  kingTowerBotDefender,
  kingTowerState,
  kingTowerRecordEntry,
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

test('Defender trios: 4 difficulties x 3 bots, weakest first', () => {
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
  }
  // Easy floor 1 is the weakest bot: a grade-72 Mage with 117,516 HP.
  assert.equal(easy[0].job, 3);
  assert.equal(easy[0].grade, 72);
  assert.equal(easy[0].live, 117516);
  assert.equal(easy[0].magAttack, 30229);
});

test('Floors map to defenders: 1-2 weakest, 3-4 middle, 5 strongest', () => {
  const trio = kingTowerBotTrioForDifficulty(bossRows, 1);
  assert.equal(kingTowerDefenderForFloor(trio, 1), trio[0]);
  assert.equal(kingTowerDefenderForFloor(trio, 2), trio[0]);
  assert.equal(kingTowerDefenderForFloor(trio, 3), trio[1]);
  assert.equal(kingTowerDefenderForFloor(trio, 4), trio[1]);
  assert.equal(kingTowerDefenderForFloor(trio, 5), trio[2]);
  assert.equal(kingTowerDefenderForFloor([], 1), null);
});

test('Real players take trio slots; bots fill the rest', () => {
  const bots = kingTowerBotTrioForDifficulty(bossRows, 1);
  const botOnly = kingTowerTrioFromCandidates([], bots);
  assert.deepEqual(botOnly, bots);
  const strongPlayer = { kind: 'player', name: 'Dex', strength: 9142630 };
  const trio = kingTowerTrioFromCandidates([strongPlayer], bots);
  assert.equal(trio.length, 3);
  assert.equal(trio[2], strongPlayer);
  assert.equal(kingTowerDefenderForFloor(trio, 5), strongPlayer);
  assert.equal(kingTowerDefenderForFloor(trio, 1), bots[0]);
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
  assert.deepEqual(state, { day: state.day, entries: {}, rewarded: {}, maxFloor: {} });
  const entered = kingTowerRecordEntry(empty, 8200);
  assert.equal(entered.entriesToday, 1);
  assert.equal(kingTowerRecordEntry(entered.gameState, 8200).entriesToday, 2);
  assert.equal(kingTowerInfoForClient(entered.gameState, 8200).enterCount, 1);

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

  // The info message the client reads (packet 4900).
  const info = kingTowerInfoForClient(gameState, 8200, { currentIndex: 1, rewardCount: 3 });
  assert.deepEqual(info, {
    enterCount: 1,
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
  assert.equal(kingTowerIsFloorRewarded(gameState, 8200, 1, tomorrow), false);
});
