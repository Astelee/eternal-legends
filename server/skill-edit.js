'use strict';

const SKILL_EDIT_PROFILE_JOBS = Object.freeze([1, 2, 3]);
const SKILL_EDIT_DEFAULT_SKILLS = Object.freeze({ 1: 107, 2: 207, 3: 307 });
const SKILL_EDIT_MIN_PERCENT = 30;
const SKILL_EDIT_MAX_PERCENT = 95;
const SKILL_EDIT_SLOT_COUNT = 4;
const SKILL_EDIT_MAX_RUNES = 2;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function emptyProfile(job) {
  return {
    job,
    percent: 50,
    defaultSkill: SKILL_EDIT_DEFAULT_SKILLS[job],
    petId: 0,
    normalSkill: '',
    specialSkill: '',
  };
}

function normalizeProfile(value, job) {
  const profile = value && typeof value === 'object' ? value : {};
  const percent = integer(profile.percent, 50);
  return {
    ...emptyProfile(job),
    percent: Math.max(SKILL_EDIT_MIN_PERCENT, Math.min(SKILL_EDIT_MAX_PERCENT, percent)),
    petId: Math.max(0, integer(profile.petId, 0)),
    normalSkill: typeof profile.normalSkill === 'string' ? profile.normalSkill.slice(0, 512) : '',
    specialSkill: typeof profile.specialSkill === 'string' ? profile.specialSkill.slice(0, 512) : '',
  };
}

function skillEditSnapshot(gameState = {}) {
  const state = gameState.skillEdit && typeof gameState.skillEdit === 'object'
    ? gameState.skillEdit : {};
  const stored = Array.isArray(state.skillInfo) ? state.skillInfo : [];
  const skillInfo = SKILL_EDIT_PROFILE_JOBS.map((job) => normalizeProfile(
    stored.find((entry) => Number(entry && entry.job) === job), job,
  ));
  return { skillInfo, isOpen: Boolean(state.isOpen) };
}

function parseSkillSlots(value, options = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return { ok: true, value: '' };
  const tokens = raw.split(',');
  if (tokens.length > SKILL_EDIT_SLOT_COUNT) return { ok: false, reason: 'too-many-skill-slots' };
  const seen = new Set();
  for (const token of tokens) {
    const match = /^(1|2|3):(\d+)$/.exec(token);
    if (!match) return { ok: false, reason: 'invalid-skill-slot' };
    const kind = Number(match[1]);
    const templateId = Number(match[2]);
    if (!Number.isSafeInteger(templateId) || templateId <= 0 || seen.has(`${kind}:${templateId}`)) {
      return { ok: false, reason: 'invalid-skill-slot' };
    }
    seen.add(`${kind}:${templateId}`);
    if (typeof options.validateSkill === 'function') {
      const validation = options.validateSkill(kind, templateId);
      if (!validation || validation.ok === false) {
        return { ok: false, reason: validation && validation.reason || 'skill-not-available' };
      }
    }
  }
  return { ok: true, value: tokens.join(',') };
}

function allProfilesReady(snapshot) {
  return SKILL_EDIT_PROFILE_JOBS.every((job) => {
    const profile = snapshot.skillInfo.find((entry) => Number(entry.job) === job);
    return Boolean(profile && profile.normalSkill && profile.specialSkill);
  });
}

function updateSkillEdit(account, request, options = {}) {
  if (!account || !account.gameState || typeof account.gameState !== 'object') {
    return { ok: false, changed: false, reason: 'account-unavailable', snapshot: skillEditSnapshot() };
  }
  const current = skillEditSnapshot(account.gameState);
  const op = integer(request && request.op, -1);
  const job = integer(request && request.job, 0);
  if (![1, 2, 3, 4].includes(op)) {
    return { ok: false, changed: false, reason: 'unsupported-operation', snapshot: current };
  }

  if (op === 3) return { ok: true, changed: false, reason: 'read', snapshot: current };

  if (op === 4) {
    const requestedOpen = Boolean(request && request.isOpen);
    if (requestedOpen && !allProfilesReady(current)) {
      return { ok: false, changed: false, reason: 'profiles-incomplete', snapshot: current };
    }
    if (requestedOpen !== current.isOpen) {
      persist(account, { ...current, isOpen: requestedOpen });
      return { ok: true, changed: true, reason: 'open-state-updated', snapshot: skillEditSnapshot(account.gameState) };
    }
    return { ok: true, changed: false, reason: 'open-state-unchanged', snapshot: current };
  }

  if (!SKILL_EDIT_PROFILE_JOBS.includes(job)) {
    return { ok: false, changed: false, reason: 'invalid-job', snapshot: current };
  }

  const profileIndex = current.skillInfo.findIndex((entry) => Number(entry.job) === job);
  if (profileIndex < 0) return { ok: false, changed: false, reason: 'invalid-job', snapshot: current };

  if (op === 2) {
    const skillInfo = [...current.skillInfo];
    skillInfo[profileIndex] = emptyProfile(job);
    const isOpen = current.isOpen && allProfilesReady({ skillInfo, isOpen: current.isOpen });
    persist(account, { skillInfo, isOpen });
    return { ok: true, changed: true, reason: 'profile-reset', snapshot: skillEditSnapshot(account.gameState) };
  }

  const percent = integer(request && request.percent, 0);
  if (percent < SKILL_EDIT_MIN_PERCENT || percent > SKILL_EDIT_MAX_PERCENT) {
    return { ok: false, changed: false, reason: 'invalid-percent', snapshot: current };
  }
  const validateSkill = (kind, templateId) => {
    if (kind === 2) {
      const ownedRunes = new Set((Array.isArray(account.gameState.studiedRuneIds)
        ? account.gameState.studiedRuneIds : []).map(Number));
      return ownedRunes.has(templateId)
        ? { ok: true }
        : { ok: false, reason: 'rune-ownership-unavailable' };
    }
    const template = options.skillTemplates && options.skillTemplates.get(templateId);
    if (!template || Number(template.UseWay) !== 1) {
      return { ok: false, reason: 'skill-not-active' };
    }
    if (Number(template.NeedPlayerGrade) > Number(account.grade)) {
      return { ok: false, reason: 'skill-level-locked' };
    }
    if (kind === 3) {
      if (![10, 20, 30].includes(Number(template.Index))
        || ![100, 10 * Number(account.job)].includes(Number(template.MasterType))) {
        return { ok: false, reason: 'talent-skill-not-available' };
      }
      return { ok: true };
    }
    const learnedIds = new Set((options.learnedSkillIds || []).map(Number));
    if (!learnedIds.has(templateId)) return { ok: false, reason: 'skill-not-learned' };
    return { ok: true };
  };
  const normal = parseSkillSlots(request && request.normalSkill, { validateSkill });
  const special = parseSkillSlots(request && request.specialSkill, { validateSkill });
  if (!normal.ok || !special.ok) {
    return {
      ok: false,
      changed: false,
      reason: !normal.ok ? normal.reason : special.reason,
      snapshot: current,
    };
  }
  const runeCount = [...normal.value.split(','), ...special.value.split(',')]
    .filter((slot) => slot.startsWith('2:')).length;
  if (runeCount > SKILL_EDIT_MAX_RUNES) {
    return { ok: false, changed: false, reason: 'too-many-rune-skills', snapshot: current };
  }
  const petId = Math.max(0, integer(request && request.petId, 0));
  if (petId > 0) {
    return { ok: false, changed: false, reason: 'pet-ownership-unavailable', snapshot: current };
  }

  const skillInfo = [...current.skillInfo];
  skillInfo[profileIndex] = {
    ...emptyProfile(job),
    percent,
    petId,
    normalSkill: normal.value,
    specialSkill: special.value,
  };
  const isOpen = current.isOpen && allProfilesReady({ skillInfo, isOpen: current.isOpen });
  persist(account, { skillInfo, isOpen });
  return { ok: true, changed: true, reason: 'profile-saved', snapshot: skillEditSnapshot(account.gameState) };
}

function persist(account, snapshot) {
  account.gameState = {
    ...(account.gameState || {}),
    skillEdit: {
      skillInfo: snapshot.skillInfo.map((profile) => ({ ...profile })),
      isOpen: Boolean(snapshot.isOpen),
    },
  };
}

module.exports = {
  SKILL_EDIT_PROFILE_JOBS,
  SKILL_EDIT_DEFAULT_SKILLS,
  SKILL_EDIT_MIN_PERCENT,
  SKILL_EDIT_MAX_PERCENT,
  SKILL_EDIT_SLOT_COUNT,
  SKILL_EDIT_MAX_RUNES,
  skillEditSnapshot,
  parseSkillSlots,
  allProfilesReady,
  updateSkillEdit,
};
