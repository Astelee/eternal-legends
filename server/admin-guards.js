'use strict';

// Admin (Guard / Guarda) operations.
//
// Guards live in gameState.guardMasteryGuards — one record per guard
// (TemplateIds 1-7: Sacred Knight, Sanctuary Hunter, Battle Cleric,
// Scourge Mage, Bloody Berserker, Windwhisper Ranger, Ice Dwarf). The
// in-game flows raise one thing at a time: star-up costs soul fragments
// (t_s_guardstar, e.g. 209104 for the Scourge Mage) plus gold, stage-up
// needs the previous stage's conditions (equip average level, star),
// equipment strengthening costs guard materials plus gold one level at
// a time, skill ranks cost Universal Guard Skill Scrolls (2269002) plus
// gold, talents cost Battle Dust (2272011) plus gold and the
// specialization books (2272001/2272002/2272003) on the crux nodes, and
// the handbook (illustration) advances one level at a time behind the
// star/stage/talent progress. Bringing all 7 guards to max that way
// would take thousands of fragments, scrolls, dust and books plus
// billions of gold the player does not have. These helpers are the
// server-side counterpart: they use the guard system's own data and
// write the records directly — exactly like the in-game flows succeeding
// on every attempt. The HTTP route in index.js owns authentication,
// persistence (saveAccount) and pushing the snapshot to a live session
// (sendGuardMasteryInfo, packets 4919/4944/5).
//
// What "max" means, per guard (all read from the bundled tables, never
// hardcoded):
// - Star: the highest StarLevel in t_s_guardstar (5; the star-5 row has
//   an empty Item, i.e. no further star-up).
// - Stage (quality Profile): the highest Profile in t_s_guardquailty
//   (4). Stage-up swaps the equipment set to that profile's
//   InitialEquip, so the equipment is rebuilt from the max profile.
// - Equipment: the 8 pieces of the max profile's InitialEquip, each at
//   its template LimitLv (80 for the profile-6 pieces — the op-4 cap,
//   matching the t_s_guardequipstrengthen rows).
// - Skills: one learned entry per skill family in the template's Skill
//   list (11 families), at the highest rank t_s_guardskill has for the
//   family — rank 10 for families 01-06 (SkillType 1), rank 1 for
//   families 07-11 (SkillType 2, star-gated passives such as Knight
//   Instinct / Delphic Enhancement / Rage Aura / Awakening Mastery).
// - Talent (specialization): the highest TalentLevel in
//   t_s_guardtalent (30, 3 branches x 10 levels).
// - Handbook (illustration): the highest TypeLv per Type in
//   t_s_guardhandbook — Type 1 (star) 6, Type 2 (stage) 4, Type 3
//   (talent) 6. The in-game conditions (star >= 0-5, stage >= 1-4,
//   talent >= 5/10/15/20/25/30) are all met by the maxed star, stage
//   and talent.
// - Second skill slot: opened (isActiveSecond), as the in-game op 6
//   does (secondKey starts as a copy of firstKey).
//
// Deliberately untouched, per guard:
// - guardName (the player may have renamed the guard — e.g. MagaDex),
//   firstKey/secondKey (the hotbar skill keys are a player preference;
//   rank-ups do not change SonTypes, so the existing keys stay valid),
//   skillIndex, isFight (which guard is equipped in battle — only one
//   guard can be in battle) and isFollowing (the Seguir toggle).
// - Gold, materials, fragments, scrolls, dust and books: nothing is
//   consumed. A guard that is not activated yet is activated (the
//   record is created exactly as the in-game op 1 creates it) and then
//   maxed the same way.
//
// The displayed guard power (fighting) is a derived value — it is
// recomputed from the hero's attributes, the star resonance, the
// equipment, the talents and the socketed mighty weapon every time the
// snapshot is built (server/guard-mastery.js). It is reported in the
// summary from the snapshot, never stored.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers
// use (guardMasteryConfig): { templates, qualityRows, equipRows,
// equipStrengthenRows, starRows, talentRows, skillRows, handbookRows,
// skillTemplates, skillBuffRows, playerProperties,
// rareWeaponCapacities, playerOtherAddProperties, secondSkillCost }.

const {
  createActivatedGuardRecord,
  guardMasterySnapshot,
} = require('./guard-mastery');

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function positive(value, fallback = 0) {
  return Math.max(0, integer(value, fallback));
}

function asMap(source) {
  if (source instanceof Map) return source;
  if (!Array.isArray(source)) return new Map();
  return new Map(source.map((row) => [integer(row && row.TemplateId), row])
    .filter(([id]) => id > 0));
}

function rowsOf(value) {
  return Array.isArray(value) ? value : [];
}

function guardTemplates(options = {}) {
  return rowsOf(options.templates)
    .filter((row) => integer(row && row.TemplateId) > 0
      && integer(row && row.IfShow, 0) === 0);
}

function templateById(guardId, options = {}) {
  return guardTemplates(options)
    .find((row) => integer(row.TemplateId) === integer(guardId)) || null;
}

function maxStarLevel(guardId, options = {}) {
  const levels = rowsOf(options.starRows)
    .filter((row) => integer(row && row.GuardId) === integer(guardId))
    .map((row) => integer(row.StarLevel, -1));
  return levels.length ? Math.max(...levels) : 0;
}

function maxStageProfile(guardId, options = {}) {
  const profiles = rowsOf(options.qualityRows)
    .filter((row) => integer(row && row.GuardId) === integer(guardId))
    .map((row) => integer(row.Profile, -1));
  return profiles.length ? Math.max(...profiles) : 0;
}

function maxTalentLevel(guardId, options = {}) {
  const levels = rowsOf(options.talentRows)
    .filter((row) => integer(row && row.GuardId) === integer(guardId))
    .map((row) => integer(row.TalentLevel, -1));
  return levels.length ? Math.max(...levels) : 0;
}

function maxHandbookLevels(guardId, options = {}) {
  const result = {};
  for (const row of rowsOf(options.handbookRows)) {
    if (integer(row && row.GuardId) !== integer(guardId)) continue;
    const type = integer(row.Type, 0);
    if (type < 1) continue;
    result[type] = Math.max(result[type] || 0, integer(row.TypeLv, 0));
  }
  return result;
}

function skillFamilies(guardId, options = {}) {
  const template = templateById(guardId, options);
  if (!template) return [];
  return String(template.Skill || '').split(',')
    .map((value) => integer(value)).filter((value) => value > 0)
    .map((skillId) => Math.floor(skillId / 100))
    .filter((family, index, list) => list.indexOf(family) === index);
}

// The highest-rank skill id per family: SkillId is 100GFFRR (guard,
// family, rank). Families 01-06 reach rank 10, families 07-11 only
// have rank 1 in t_s_guardskill.
function maxSkillIds(guardId, options = {}) {
  const skillRows = rowsOf(options.skillRows);
  return skillFamilies(guardId, options).map((family) => {
    const ranks = skillRows
      .filter((row) => Math.floor(integer(row && row.SkillId) / 100) === family)
      .map((row) => integer(row.SkillId));
    if (!ranks.length) return 0;
    return Math.max(...ranks);
  }).filter((skillId) => skillId > 0);
}

function equipRowsById(options = {}) {
  return asMap(options.equipRows);
}

// The highest level an equipment piece can reach: the template's
// LimitLv (the op-4 cap), bounded by the highest EquipLv the
// strengthen table has for the piece's EquipProfile. The two agree in
// the bundled data (profile 6: LimitLv 80, strengthen rows to 80); the
// min keeps a data mismatch from writing an unreachable level.
function maxEquipLevel(template, options = {}) {
  const limit = Math.max(0, integer(template && template.LimitLv, 0));
  const strengthenRows = rowsOf(options.equipStrengthenRows);
  if (!strengthenRows.length) return limit;
  const profile = integer(template && template.EquipProfile, -1);
  const levels = strengthenRows
    .filter((row) => integer(row && row.EquipProfile) === profile)
    .map((row) => integer(row.EquipLv, -1));
  if (!levels.length) return limit;
  return Math.min(limit, Math.max(...levels));
}

function maxEquipInfos(guardId, options = {}) {
  const stage = maxStageProfile(guardId, options);
  const quality = rowsOf(options.qualityRows)
    .find((row) => integer(row && row.GuardId) === integer(guardId)
      && integer(row.Profile) === stage);
  if (!quality) return null;
  const byId = equipRowsById(options);
  const ids = String(quality.InitialEquip || '').split(',')
    .map((value) => integer(value)).filter((value) => value > 0);
  if (ids.length !== 8) return null;
  const infos = [];
  for (const equipId of ids) {
    const template = byId.get(equipId);
    if (!template) return null;
    infos.push({
      equipId,
      equipLv: maxEquipLevel(template, options),
      equipType: Math.max(0, integer(template.EquipType, 0)),
    });
  }
  return infos;
}

// Everything max-all needs, validated before anything is written, so a
// missing table fails the whole call instead of half-maxing the guards.
function maxGuardData(options = {}) {
  const templates = guardTemplates(options);
  if (!templates.length) return null;
  const data = new Map();
  for (const template of templates) {
    const guardId = integer(template.TemplateId);
    const star = maxStarLevel(guardId, options);
    const stage = maxStageProfile(guardId, options);
    const talent = maxTalentLevel(guardId, options);
    const handbook = maxHandbookLevels(guardId, options);
    const skills = maxSkillIds(guardId, options);
    const equips = maxEquipInfos(guardId, options);
    if (!star || !stage || !talent || !skills.length
      || skills.length !== skillFamilies(guardId, options).length
      || !equips || !handbook[1] || !handbook[2] || !handbook[3]) {
      return null;
    }
    data.set(guardId, { template, star, stage, talent, handbook, skills, equips });
  }
  return data;
}

function storedGuards(account) {
  const state = (account && account.gameState) || {};
  return Array.isArray(state.guardMasteryGuards) ? state.guardMasteryGuards : [];
}

function learnedSkillIds(guard) {
  return String(guard && guard.skills || '').split(',')
    .map((value) => integer(value)).filter((value) => value > 0);
}

function describeGuard(guard, snapshotGuard, options = {}) {
  const guardId = integer(guard && guard.guardId);
  const max = (options.maxData && options.maxData.get(guardId)) || null;
  const template = templateById(guardId, options);
  const equips = Array.isArray(guard && guard.equipInfos) ? guard.equipInfos : [];
  const byId = equipRowsById(options);
  const skills = learnedSkillIds(guard);
  const skillsMax = max ? max.skills : [];
  const handbook = max ? max.handbook : {};
  const isMaxed = Boolean(max
    && integer(guard.guardStar) >= max.star
    && integer(guard.guardStage) >= max.stage
    && integer(guard.talentLv) >= max.talent
    && skills.length === skillsMax.length
    && skillsMax.every((skillId) => skills.includes(skillId))
    && equips.length === 8
    && equips.every((equip) => {
      const row = byId.get(integer(equip.equipId));
      return row && integer(equip.equipLv) >= maxEquipLevel(row, options);
    })
    && integer(guard.illustrationStar) >= (handbook[1] || 0)
    && integer(guard.illustrationStage) >= (handbook[2] || 0)
    && integer(guard.illustrationTalentLv) >= (handbook[3] || 0)
    && Boolean(guard.isActiveSecond));
  return {
    guardId,
    name: template ? String(template.TemplateName_pt || template.TemplateName_en || '') : '',
    guardName: String(guard && guard.guardName || ''),
    guardStar: Math.max(0, integer(guard && guard.guardStar)),
    starMax: max ? max.star : 0,
    guardStage: Math.max(0, integer(guard && guard.guardStage)),
    stageMax: max ? max.stage : 0,
    talentLv: Math.max(0, integer(guard && guard.talentLv)),
    talentMax: max ? max.talent : 0,
    skills,
    skillsMax,
    equipInfos: equips.map((equip) => {
      const row = byId.get(integer(equip.equipId));
      return {
        equipId: integer(equip.equipId),
        equipLv: Math.max(0, integer(equip.equipLv)),
        equipLimit: row ? Math.max(0, integer(row.LimitLv, 0)) : 0,
        equipType: Math.max(0, integer(equip.equipType)),
      };
    }),
    illustrationStar: Math.max(0, integer(guard && guard.illustrationStar)),
    illustrationStarMax: handbook[1] || 0,
    illustrationStage: Math.max(0, integer(guard && guard.illustrationStage)),
    illustrationStageMax: handbook[2] || 0,
    illustrationTalentLv: Math.max(0, integer(guard && guard.illustrationTalentLv)),
    illustrationTalentLvMax: handbook[3] || 0,
    isFight: Boolean(guard && guard.isFight),
    isFollowing: Boolean(guard && guard.isFollowing),
    isActiveSecond: Boolean(guard && guard.isActiveSecond),
    skillIndex: Math.max(0, integer(guard && guard.skillIndex)),
    fighting: snapshotGuard ? Math.max(0, integer(snapshotGuard.fighting)) : 0,
    isMaxed,
  };
}

function adminGuardSummary(account, options = {}) {
  const maxData = maxGuardData(options);
  const snapshot = guardMasterySnapshot(account, options);
  const byId = new Map(snapshot.guards
    .map((entry) => [integer(entry.guardId), entry]));
  const storedById = new Map(storedGuards(account)
    .map((guard) => [integer(guard.guardId), guard]));
  const templates = guardTemplates(options);
  // List every guard template, not just the activated ones: an
  // unactivated guard is shown with its stored record replaced by a
  // stub carrying only its guardId, so the admin panel (and the
  // caller) can see all 7 guards and which are still to activate.
  const guards = templates
    .map((template) => {
      const guardId = integer(template.TemplateId);
      const guard = storedById.get(guardId) || { guardId };
      return describeGuard(guard, byId.get(guardId) || null, { ...options, maxData });
    })
    .sort((left, right) => left.guardId - right.guardId);
  return {
    guards,
    totalGuards: templates.length,
    activatedGuards: storedById.size,
    maxedGuards: guards.filter((guard) => guard.isMaxed).length,
    starMax: maxData ? Math.max(...[...maxData.values()].map((entry) => entry.star)) : 0,
    stageMax: maxData ? Math.max(...[...maxData.values()].map((entry) => entry.stage)) : 0,
    talentMax: maxData ? Math.max(...[...maxData.values()].map((entry) => entry.talent)) : 0,
    handbookMax: maxData ? {
      1: Math.max(...[...maxData.values()].map((entry) => entry.handbook[1] || 0)),
      2: Math.max(...[...maxData.values()].map((entry) => entry.handbook[2] || 0)),
      3: Math.max(...[...maxData.values()].map((entry) => entry.handbook[3] || 0)),
    } : { 1: 0, 2: 0, 3: 0 },
  };
}

// Bring every guard to max: star, stage (with the max profile's
// equipment at LimitLv), skills (one max-rank entry per family),
// talent, handbook (all three types) and the second skill slot. Guards
// that are not activated yet are activated first and maxed the same
// way. Nothing is consumed. A second call changes nothing.
function adminMaxAllGuards(account, options = {}) {
  const maxData = maxGuardData(options);
  if (!maxData) {
    return { ok: false, reason: 'guard-max-config-unavailable' };
  }
  const state = (account && account.gameState) || {};
  const guards = storedGuards(account).map((guard) => ({ ...guard }));
  const byId = new Map(guards.map((guard) => [integer(guard.guardId), guard]));

  const changed = [];
  const alreadyMax = [];
  const activated = [];
  for (const [guardId, max] of [...maxData.entries()].sort((a, b) => a[0] - b[0])) {
    let guard = byId.get(guardId);
    let newlyActivated = false;
    if (!guard) {
      const activation = createActivatedGuardRecord(guardId, options);
      if (!activation.ok) {
        return { ok: false, reason: 'guard-activation-failed', guardId };
      }
      guard = activation.guard;
      guards.push(guard);
      byId.set(guardId, guard);
      newlyActivated = true;
    }
    const before = describeGuard(guard, null, { ...options, maxData });
    let guardChanged = newlyActivated;
    if (integer(guard.guardStar) !== max.star) { guard.guardStar = max.star; guardChanged = true; }
    if (integer(guard.guardStage) !== max.stage) { guard.guardStage = max.stage; guardChanged = true; }
    const nextEquips = max.equips.map((equip) => ({ ...equip }));
    if (JSON.stringify(guard.equipInfos) !== JSON.stringify(nextEquips)) {
      guard.equipInfos = nextEquips;
      guardChanged = true;
    }
    if (integer(guard.talentLv) !== max.talent) { guard.talentLv = max.talent; guardChanged = true; }
    const nextSkills = max.skills.join(',');
    if (String(guard.skills || '') !== nextSkills) { guard.skills = nextSkills; guardChanged = true; }
    if (integer(guard.illustrationStar) !== max.handbook[1]) {
      guard.illustrationStar = max.handbook[1];
      guardChanged = true;
    }
    if (integer(guard.illustrationStage) !== max.handbook[2]) {
      guard.illustrationStage = max.handbook[2];
      guardChanged = true;
    }
    if (integer(guard.illustrationTalentLv) !== max.handbook[3]) {
      guard.illustrationTalentLv = max.handbook[3];
      guardChanged = true;
    }
    if (!guard.isActiveSecond) {
      guard.isActiveSecond = true;
      if (!String(guard.secondKey || '').trim()) {
        guard.secondKey = String(guard.firstKey || max.template.DefaultSkills || '');
      }
      guardChanged = true;
    }
    if (guardChanged) {
      changed.push({ ...describeGuard(guard, null, { ...options, maxData }), guardStarBefore: before.guardStar, guardStageBefore: before.guardStage, talentLvBefore: before.talentLv });
      if (newlyActivated) activated.push(guardId);
    } else {
      alreadyMax.push(describeGuard(guard, null, { ...options, maxData }));
    }
  }

  account.gameState = { ...state, guardMasteryGuards: guards };
  const summary = adminGuardSummary(account, options);
  return {
    ok: true,
    changed,
    alreadyMax,
    activated,
    guards: summary.guards,
    totalGuards: summary.totalGuards,
    maxedGuards: summary.maxedGuards,
  };
}

module.exports = {
  adminGuardSummary,
  adminMaxAllGuards,
  describeGuard,
  maxEquipInfos,
  maxEquipLevel,
  maxGuardData,
  maxHandbookLevels,
  maxSkillIds,
  maxStageProfile,
  maxStarLevel,
  maxTalentLevel,
};
