'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSortData } = require('./rankings');

const ragezone = {
  realmId: 'ragezone', realmName: 'RageZone', siteId: 1,
  players: [
    { userId: 1, nickName: 'Ruby', level: 80, job: 3, battlePower: 1200, honor: 500,
      charm: 10, mountValue: 80, sylphPower: 900, guardPower: 300,
      levelDayGain: 2, levelWeekGain: 4, charmDayGain: 3, charmWeekGain: 5,
      guildName: 'Knights', guildLevel: 8, guildBattlePower: 2200, siteId: 1,
      sylphDetails: { petId: 91, templateId: 301, name: 'Fire Sylph' },
      guardDetails: { guardId: 401, guardStage: 2, guardName: 'Knight' } },
  ],
  guilds: [{ guildId: 4, name: 'Knights', level: 8, battlePower: 2200, leaderId: 1, memberCount: 2 }],
};
const ragezone1 = {
  realmId: 'ragezone1', realmName: 'RageZone1', siteId: 2,
  players: [
    { userId: 2, nickName: 'Astra', level: 81, job: 2, battlePower: 1500, honor: 700,
      charm: 20, mountValue: 100, sylphPower: 1100, guardPower: 200,
      levelDayGain: 1, levelWeekGain: 3, charmDayGain: 2, charmWeekGain: 4,
      guildName: 'Knights', guildLevel: 9, guildBattlePower: 1500, siteId: 2 },
  ],
  guilds: [{ guildId: 9, name: 'Knights', level: 9, battlePower: 1500, leaderId: 2, memberCount: 1 }],
};

test('native player ranking JSON is sorted and retains client identity fields', () => {
  const data = buildSortData([ragezone, ragezone1], 'fight', 1_800_000_000_000);
  const rows = data.PlayerFights.PlayerFight;
  assert.equal(rows[0].nikcName, 'Astra');
  assert.equal(rows[0].fightCapaity, 1500);
  assert.equal(rows[0].serverId, 2);
  assert.equal(rows[0].site, '2');
  assert.equal(rows[1].orderId, 2);
});

test('native level, honor, charm, mount, Sylph, and Guard files expose their rank values', () => {
  assert.equal(buildSortData([ragezone, ragezone1], 'day').DayAdds.DayAdd[0].gp, 2);
  assert.equal(buildSortData([ragezone, ragezone1], 'week').WeekAdds.WeekAdd[0].gp, 4);
  assert.equal(buildSortData([ragezone, ragezone1], 'total').TotalAdds.TotalAdd[0].gp, 81);
  assert.equal(buildSortData([ragezone, ragezone1], 'geste').PlayerGeste.PlayerGeste[0].CurrentGeste, 700);
  assert.equal(buildSortData([ragezone, ragezone1], 'daycharm').CharmDayAdds.CharmDayAdd[0].gp, 3);
  assert.equal(buildSortData([ragezone, ragezone1], 'weekcharm').CharmWeekAdds.CharmWeekAdd[0].gp, 5);
  assert.equal(buildSortData([ragezone, ragezone1], 'totalcharm').CharmTotalAdds.CharmTotalAdd[0].totalCharm, 20);
  assert.equal(buildSortData([ragezone, ragezone1], 'soulscore').SoulScoreTotalAdds.SoulScoreTotalAdd[0].CurrentSoulScore, 100);
  assert.equal(buildSortData([ragezone, ragezone1], 'petfightcapacityrank')
    .PetCapabilityRankInfos.PetCapabilityRankInfo[0].FightCapacity, 1100);
  assert.equal(buildSortData([ragezone, ragezone1], 'petfightcapacityrank')
    .PetCapabilityRankInfos.PetCapabilityRankInfo[1].TemplateId, 301);
  assert.equal(buildSortData([ragezone, ragezone1], 'guardfightcapacityrank')
    .GuardOrders.GuardCapabilityRankInfo[0].FightCapacity, 300);
  assert.equal(buildSortData([ragezone, ragezone1], 'guardfightcapacityrank')
    .GuardOrders.GuardCapabilityRankInfo[0].GuardId, 401);
});

test('native Guild Level and Guild BR files are ranked independently', () => {
  const level = buildSortData([ragezone, ragezone1], 'constain').ConstainOrder.orderItems;
  const battle = buildSortData([ragezone, ragezone1], 'constainfight').ConstainFight.fightItems;
  assert.equal(level[0].Levels, 9);
  assert.equal(battle[0].FightPower, 2200);
});

test('unsupported historical Class Wars JSON remains a valid empty native response', () => {
  assert.deepEqual(buildSortData([], 'final'), { FinalInfos: { LordsInfo: [] } });
});
