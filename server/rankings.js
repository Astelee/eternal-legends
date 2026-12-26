'use strict';

const RANK_FILE_METRICS = Object.freeze({
  fight: ['players', 'battlePower'],
  geste: ['players', 'honor'],
  soulscore: ['players', 'mountValue'],
  petfightcapacityrank: ['players', 'sylphPower'],
  guardfightcapacityrank: ['players', 'guardPower'],
  constain: ['guilds', 'level'],
  constainfight: ['guilds', 'battlePower'],
  day: ['players', 'levelDayGain'],
  week: ['players', 'levelWeekGain'],
  total: ['players', 'level'],
  daycharm: ['players', 'charmDayGain'],
  weekcharm: ['players', 'charmWeekGain'],
  totalcharm: ['players', 'charm'],
});

function safeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
}

function sortEntries(entries, metric, limit = 100) {
  return [...entries]
    .filter((entry) => safeNumber(entry && entry[metric]) > 0)
    .sort((left, right) => safeNumber(right[metric]) - safeNumber(left[metric])
      || String(left.nickName || left.name || '').localeCompare(String(right.nickName || right.name || ''))
      || Number(left.userId || left.guildId || 0) - Number(right.userId || right.guildId || 0))
    .slice(0, limit)
    .map((entry, index) => ({ ...entry, orderId: index + 1 }));
}

function playerRow(entry, orderId, scoreMetric) {
  const guildName = String(entry.guildName || '');
  const pet = entry.sylphDetails || {};
  const guard = entry.guardDetails || {};
  return {
    userid: Number(entry.userId) || 0,
    userId: Number(entry.userId) || 0,
    orderId,
    nikcName: String(entry.nickName || ''),
    nickName: String(entry.nickName || ''),
    grades: safeNumber(entry.level),
    gp: safeNumber(entry[scoreMetric] ?? entry.level),
    CurrentGp: safeNumber(entry.level),
    fightCapaity: safeNumber(entry.battlePower),
    CurrentGeste: safeNumber(entry.honor),
    geste: safeNumber(entry.honor),
    CurrentSoulScore: safeNumber(entry.mountValue),
    totalCharm: safeNumber(entry.charm),
    charm: safeNumber(entry.charm),
    CurrentCharm: safeNumber(entry.charm),
    PetFightCapacity: safeNumber(entry.sylphPower),
    FightCapacity: safeNumber(scoreMetric === 'guardPower' ? entry.guardPower : entry.sylphPower),
    PetId: safeNumber(pet.petId),
    TemplateId: safeNumber(pet.templateId),
    PetName: String(pet.name || ''),
    petName: String(pet.name || ''),
    IsBinding: pet.isBind ? 'true' : 'false',
    InitQuality: safeNumber(pet.initQuality || pet.quality),
    Quality: safeNumber(pet.quality),
    CurQualityGp: safeNumber(pet.qualityGp),
    CurGrade: safeNumber(pet.grade),
    CurGp: safeNumber(pet.curExp),
    TotalGp: safeNumber(pet.totalExp),
    PowerApt: safeNumber(pet.powerApt),
    IntelApt: safeNumber(pet.intelApt),
    PhysiApt: safeNumber(pet.physiApt),
    ArmorApt: safeNumber(pet.armorApt),
    Power: safeNumber(pet.power),
    Intel: safeNumber(pet.intellect),
    Physi: safeNumber(pet.stamina),
    Armor: safeNumber(pet.armor),
    FireResi: safeNumber(pet.fireResi),
    WaterResi: safeNumber(pet.waterResi),
    ElectResi: safeNumber(pet.electResi),
    WindResi: safeNumber(pet.windResi),
    DarkResi: safeNumber(pet.darkResi),
    LightResi: safeNumber(pet.lightResi),
    FollowSkills: String(pet.followSkills || ''),
    ChangeSkills: String(pet.changeSkills || ''),
    GuardId: safeNumber(guard.guardId),
    GuardStage: safeNumber(guard.guardStage),
    GuardName: String(guard.guardName || ''),
    Rank: orderId,
    NickName: String(entry.nickName || ''),
    UserId: Number(entry.userId) || 0,
    CurGrade: safeNumber(entry.level),
    GuardFightCapacity: safeNumber(entry.guardPower),
    consortiaName: guildName,
    ConsortiaName: guildName,
    Levels: safeNumber(entry.guildLevel),
    FightPower: safeNumber(entry.guildBattlePower),
    job: safeNumber(entry.job),
    Job: safeNumber(entry.job),
    headId: safeNumber(entry.headId),
    frameId: safeNumber(entry.frameId),
    IsVip: 'false',
    VipType: 0,
    StoreGrade: 0,
    site: String(entry.siteId || ''),
    serverId: safeNumber(entry.siteId),
    mainSite: safeNumber(entry.siteId),
  };
}

function guildRow(entry, orderId) {
  return {
    userid: Number(entry.leaderId) || 0,
    userId: Number(entry.leaderId) || 0,
    orderId,
    nikcName: String(entry.name || ''),
    nickName: String(entry.name || ''),
    grades: safeNumber(entry.level),
    gp: safeNumber(entry.battlePower),
    fightCapaity: safeNumber(entry.battlePower),
    Levels: safeNumber(entry.level),
    FightPower: safeNumber(entry.battlePower),
    consortiaName: String(entry.name || ''),
    ConsortiaName: String(entry.name || ''),
    job: 0,
    Job: 0,
    serverId: safeNumber(entry.siteId),
    mainSite: safeNumber(entry.siteId),
    site: String(entry.siteId || ''),
    memberCount: safeNumber(entry.memberCount),
  };
}

function sortList(rows, metric) {
  return rows.map((row, index) => playerRow(row, index + 1, metric));
}

function meta(now) {
  return { createDate: new Date(now).toISOString().slice(0, 19).replace('T', ' ') };
}

function buildSortData(snapshots, filename, now = Date.now()) {
  const [kind, metric] = RANK_FILE_METRICS[filename] || [];
  if (!kind) {
    return { FinalInfos: { LordsInfo: [] } };
  }
  const entries = snapshots.flatMap((snapshot) => Array.isArray(snapshot && snapshot[kind])
    ? snapshot[kind] : []);
  const top = sortEntries(entries, metric);
  const rows = kind === 'guilds'
    ? top.map((entry, index) => guildRow(entry, index + 1))
    : sortList(top, metric);
  const list = (name) => ({ info: meta(now), [name]: rows });
  switch (filename) {
    case 'fight': return { PlayerFights: list('PlayerFight') };
    case 'geste': return { PlayerGeste: list('PlayerGeste') };
    case 'soulscore': return { SoulScoreTotalAdds: list('SoulScoreTotalAdd') };
    case 'constain': return { ConstainOrder: list('orderItems') };
    case 'constainfight': return { ConstainFight: list('fightItems') };
    case 'day': return { DayAdds: list('DayAdd') };
    case 'week': return { WeekAdds: list('WeekAdd') };
    case 'total': return { TotalAdds: list('TotalAdd') };
    case 'daycharm': return { CharmDayAdds: list('CharmDayAdd') };
    case 'weekcharm': return { CharmWeekAdds: list('CharmWeekAdd') };
    case 'totalcharm': return { CharmTotalAdds: list('CharmTotalAdd') };
    case 'petfightcapacityrank': return { PetCapabilityRankInfos: list('PetCapabilityRankInfo') };
    case 'guardfightcapacityrank': return { GuardOrders: list('GuardCapabilityRankInfo') };
    default: return {};
  }
}

module.exports = {
  RANK_FILE_METRICS,
  buildSortData,
  sortEntries,
};
