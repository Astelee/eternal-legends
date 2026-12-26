'use strict';

const AUTO_FIGHT = 1;
const AUTO_RUNES = 2;
const AUTO_PETS = 4;
const AUTO_TALENTS = 8;
const AUTO_FIGHT_MASK = AUTO_FIGHT | AUTO_RUNES | AUTO_PETS | AUTO_TALENTS;

const BATTLE_SUPPORT_COOLDOWN_SKILLS = [101, 102, 103, 104];

function normalizeAutoFightMode(value) {
  const mode = Number(value);
  return Number.isFinite(mode) ? (Math.floor(mode) & AUTO_FIGHT_MASK) : 0;
}

function shouldAutoMorphSylph({
  mode = 0,
  hasBattleSylph = false,
  isSylphAwakened = false,
  awaken = 0,
  maxAwaken = 0,
} = {}) {
  const flags = normalizeAutoFightMode(mode);
  return Boolean(flags & AUTO_FIGHT)
    && Boolean(flags & AUTO_PETS)
    && Boolean(hasBattleSylph)
    && !Boolean(isSylphAwakened)
    && Number(awaken) >= Number(maxAwaken);
}

function sylphTransformationSkillId({
  requestedSkillId = 0,
  morphRequested = false,
  unMorphRequested = false,
  morphSkillId = 700001,
  unMorphSkillId = 700002,
} = {}) {
  if (morphRequested) return Number(morphSkillId) || Number(requestedSkillId) || 0;
  if (unMorphRequested) return Number(unMorphSkillId) || Number(requestedSkillId) || 0;
  return Math.max(0, Number(requestedSkillId) || 0);
}

function applyAutoFightMode(battle, request, userId) {
  if (!battle || !['loading', 'active'].includes(battle.state)) {
    return { ok: false, reason: 'battle-not-active' };
  }
  if (String(request && request.battleId || '') !== String(battle.battleId || '')) {
    return { ok: false, reason: 'battle-id-mismatch' };
  }
  const requestedArmyId = Number(request && request.armyId) || 0;
  if (requestedArmyId > 0 && requestedArmyId !== Number(userId)) {
    return { ok: false, reason: 'army-id-mismatch' };
  }

  const mode = normalizeAutoFightMode(request && request.mode);
  battle.autoFightMode = mode;
  return {
    ok: true,
    mode,
    enabled: (mode & AUTO_FIGHT) !== 0,
    autoRunes: (mode & AUTO_RUNES) !== 0,
    autoPets: (mode & AUTO_PETS) !== 0,
    autoTalents: (mode & AUTO_TALENTS) !== 0,
  };
}

function activeBattleCooldownSlots(payload, skillTemplates) {
  const slots = new Map();
  const add = (skillIds, coolType = 1, { requireSonType = true } = {}) => {
    for (const rawId of Array.isArray(skillIds) ? skillIds : []) {
      const templateId = Number(rawId);
      const template = skillTemplates && skillTemplates.get(templateId);
      if (!Number.isInteger(templateId) || templateId <= 0 || !template
        || Number(template.UseWay) !== 1
        || (requireSonType && !(Number(template.SonType) > 0))) continue;
      if (!slots.has(templateId)) slots.set(templateId, { templatedId: templateId, coolType });
    }
  };
  const sideOne = (entries) => (Array.isArray(entries) ? entries : [])
    .filter((entry) => Number(entry && entry.side) === 1);

  for (const skillId of BATTLE_SUPPORT_COOLDOWN_SKILLS) add([skillId]);

  const heroes = sideOne(payload && payload.heros);
  const runes = new Set(heroes.flatMap((hero) => (Array.isArray(hero.item) ? hero.item : [])
    .map((item) => Number(item && (item.skillTempId || item.tempId)))
    .filter((id) => Number.isInteger(id) && id > 0)));
  for (const hero of heroes) {
    add((Array.isArray(hero.skillId) ? hero.skillId : []).filter((id) => !runes.has(Number(id))));
    add((Array.isArray(hero.marSkills) ? hero.marSkills : []).map((entry) => entry && entry.skillId));
  }
  add([...runes], 2);
  for (const pet of sideOne(payload && payload.pets)) add(pet.skillId);
  for (const guard of sideOne(payload && payload.guards)) add(guard.skillId);

  return [...slots.values()];
}

function selectAutoFightSkill(skillIds, currentRage, skillTemplates, defaultSkillId = 0, options = {}) {
  const rage = Math.max(0, Number(currentRage) || 0);
  const now = Math.max(0, Number(options.now) || Date.now());
  const actorId = Math.max(0, Number(options.actorId) || 0);
  const cooldowns = options.cooldownUntilByActor || {};
  const onCooldown = (skillId) => Number(cooldowns[`${actorId}:${skillId}`]) > now;
  const orderedSkillIds = Array.isArray(skillIds) ? skillIds : [];
  const candidates = [...new Set(orderedSkillIds
    .map(Number).filter((skillId) => Number.isInteger(skillId) && skillId > 0))]
    .map((skillId, index) => ({
      skillId,
      index,
      skill: skillTemplates && skillTemplates.get(skillId),
    }))
    .filter((entry) => entry.skill)
    .filter(({ skill }) => {
      const cost = Number(skill.Cost) || 0;
      return cost >= 0 || rage >= Math.abs(cost);
    })
    .filter(({ skillId }) => !onCooldown(skillId));

  if (!candidates.length) {
    const fallback = Number(defaultSkillId) || Number(skillIds && skillIds[0]) || 0;
    return fallback && !onCooldown(fallback) ? fallback : 0;
  }

  if (Number.isInteger(Number(options.rotationCursor)) && candidates.length > 1) {
    const cursor = Math.max(0, Number(options.rotationCursor) || 0);
    candidates.sort((left, right) => {
      const leftDistance = (left.index - cursor + orderedSkillIds.length) % orderedSkillIds.length;
      const rightDistance = (right.index - cursor + orderedSkillIds.length) % orderedSkillIds.length;
      return leftDistance - rightDistance;
    });
    return candidates[0].skillId;
  }

  // Prefer a rage-consuming combat skill when the character can afford it;
  // otherwise use the strongest free/rage-building skill to keep charging.
  const affordableRageSkills = candidates.filter(({ skill }) => (Number(skill.Cost) || 0) < 0);
  const pool = affordableRageSkills.length ? affordableRageSkills : candidates;
  pool.sort((left, right) => {
    const leftPower = (Number(left.skill.Parameter1) || 100) * 100
      + (Number(left.skill.Parameter2) || 0);
    const rightPower = (Number(right.skill.Parameter1) || 100) * 100
      + (Number(right.skill.Parameter2) || 0);
    return rightPower - leftPower || left.index - right.index;
  });
  return pool[0].skillId;
}

function selectAutoFightAction({
  mode = 0,
  skillIds = [],
  runeSkillIds = [],
  currentRage = 0,
  skillTemplates,
  defaultSkillId = 0,
  options = {},
} = {}) {
  const flags = normalizeAutoFightMode(mode);
  if (flags & AUTO_RUNES) {
    const runeSkillId = selectAutoFightSkill(
      runeSkillIds, currentRage, skillTemplates, 0, options,
    );
    if (runeSkillId) return runeSkillId;
  }
  return selectAutoFightSkill(skillIds, currentRage, skillTemplates, defaultSkillId, options);
}

module.exports = {
  AUTO_FIGHT,
  AUTO_RUNES,
  AUTO_PETS,
  AUTO_TALENTS,
  normalizeAutoFightMode,
  shouldAutoMorphSylph,
  sylphTransformationSkillId,
  applyAutoFightMode,
  activeBattleCooldownSlots,
  selectAutoFightSkill,
  selectAutoFightAction,
};
