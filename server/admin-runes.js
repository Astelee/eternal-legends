'use strict';

// Admin (hero rune) operations.
//
// Hero runes live in gameState.heroRunes — one learned rune per RuneType
// (1-10), each with a grade 1-10 chain (t_s_runetemplate) and an
// accumulated runeGp. The grants API cannot touch them (they are not bag
// items), so these helpers are the server-side counterpart: they use the
// rune system's own rules (server/hero-runes.js) and the HTTP route in
// index.js owns authentication, persistence (saveAccount) and pushing the
// snapshot to a live session.
//
// Why reset a rune: the level-35 cycle quests need a rune the player can
// train again — quest 186 "Consumir 5 Pedras Rúnicas" (condition type 77)
// counts Runestones (3020010) consumed while training, and quest 911
// "Purificar Runa Nv. 3" (condition type 78, Para1 5, Para2 150) completes
// when a RuneType 5 (Cleanse) rune reaches 150 runeGp. A maxed account
// has every rune trained, so there is nothing left to train. Resetting
// ONE rune back to grade 1 with 0 GP gives the player a rune to train
// again — without touching any other rune, the loadout, or the quests.
//
// The reset keeps the rune LEARNED (grade 1, 0 GP, 0 swallowCount): the
// player trains it straight away with training Runestones (3020010, +50 GP
// each; grade 3 needs 2000 GP = 40 stones). Unlearning it instead would
// force the player to spend a matching learn-runestone first (SonType 302,
// Property1 = rune type — e.g. 3020005 Cleanse Runestone for type 5), an
// extra step the mission does not need.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { templates, templatesById, itemTemplates, runestoneId }

const { heroRuneSnapshot } = require('./hero-runes');

const RUNESTONE_TEMPLATE_ID = 3020010;
const RUNESTONE_EXP = 50;
const RUNE_MAX_GRADE = 10;
const RUNE_GRADE_3_GP = 2000;
// Quest 911 "Purificar Runa Nv. 3": type 78, Para1 5 (RuneType 5, Cleanse),
// Para2 150 (runeGp threshold) — see server/quest-system.js
// runeRankForCondition.
const QUEST_911_RUNE_TYPE = 5;
const QUEST_911_GP_TARGET = 150;
const QUEST_186_COUNTER_KEY = '186:1';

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

function runeTemplatesById(options = {}) {
  if (options.templatesById instanceof Map) return options.templatesById;
  return asMap(options.templates);
}

function itemTemplates(options = {}) {
  return asMap(options.itemTemplates || options.itemTemplateRows);
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_pt || template.TemplateName_en
    || template.TemplateName || '');
}

// Rune display names come from the learn-runestones (SonType 302,
// Property1 = rune type): Rage, Brutality, Guardian, Purge, Cleanse,
// Chaos, Amnesia, Blood, Healing, Mire. The rune templates themselves
// carry no name.
function runeNameByType(options = {}) {
  const templates = itemTemplates(options);
  const names = new Map();
  for (const template of templates.values()) {
    if (integer(template && template.SonType) !== 302) continue;
    const runeType = integer(template && template.Property1);
    if (runeType <= 0 || names.has(runeType)) continue;
    const name = templateName(template);
    if (name) names.set(runeType, name);
  }
  return names;
}

function gradeOneTemplateId(runeType, byId) {
  for (const template of byId.values()) {
    if (integer(template && template.RuneType) === runeType
      && integer(template && template.RuneGrade) === 1) {
      return integer(template.TemplateId);
    }
  }
  return 0;
}

function nextGradeTemplate(rune, byId) {
  const current = byId.get(rune.runeId);
  if (!current) return null;
  return byId.get(integer(current.NextRuneId)) || null;
}

function runestonesToGrade3(runeGp) {
  if (runeGp >= RUNE_GRADE_3_GP) return 0;
  return Math.ceil((RUNE_GRADE_3_GP - Math.max(0, runeGp)) / RUNESTONE_EXP);
}

function describeRune(entry, options, names, byId, equippedIds) {
  const template = byId.get(entry.runeId) || {};
  const runeType = integer(template.RuneType);
  const runeGrade = integer(template.RuneGrade);
  const next = nextGradeTemplate(entry, byId);
  const runeGp = positive(entry.runeGp);
  return {
    runeType,
    runeId: entry.runeId,
    name: names.get(runeType) || `Rune ${runeType}`,
    runeGrade,
    runeGp,
    swallowCount: positive(entry.swallowCount),
    skillTemplateId: integer(template.SkillTemplateId),
    equipped: equippedIds.has(entry.runeId),
    nextGrade: next ? integer(next.RuneGrade) : null,
    gpToNextGrade: next ? Math.max(0, integer(next.NeedGp) - runeGp) : null,
    runestonesToGrade3: runestonesToGrade3(runeGp),
  };
}

function adminRunesSummary(account, options = {}) {
  const state = (account && account.gameState) || {};
  const byId = runeTemplatesById(options);
  const names = runeNameByType(options);
  const snapshot = heroRuneSnapshot(account, options);
  const equippedIds = new Set((snapshot.runeKey || '').split(',')
    .map((part) => integer(part, -1)).filter((id) => id > 0));
  const runes = snapshot.runeinfo.map((entry) => describeRune(
    entry, options, names, byId, equippedIds,
  ));
  const runestoneCount = (Array.isArray(state.inventory) ? state.inventory : [])
    .filter((entry) => integer(entry && entry.templateId) === RUNESTONE_TEMPLATE_ID
      && integer(entry && entry.bagType, 1) === 1
      && integer(entry && entry.objectId) === 0)
    .reduce((sum, entry) => sum + positive(entry.count), 0);
  const cleanse = runes.find((rune) => rune.runeType === QUEST_911_RUNE_TYPE) || null;
  return {
    runes,
    runestoneTemplateId: RUNESTONE_TEMPLATE_ID,
    runestoneExp: RUNESTONE_EXP,
    runestoneCount,
    runestoneDailyLimit: 1000,
    quest186Consumed: positive(state.questCounters
      && state.questCounters[QUEST_186_COUNTER_KEY]),
    quest911: {
      runeType: QUEST_911_RUNE_TYPE,
      name: names.get(QUEST_911_RUNE_TYPE) || 'Cleanse',
      gpTarget: QUEST_911_GP_TARGET,
      hasRune: Boolean(cleanse),
      runeGp: cleanse ? cleanse.runeGp : 0,
      runeGrade: cleanse ? cleanse.runeGrade : 0,
      runestonesToTarget: cleanse
        ? Math.max(0, Math.ceil((QUEST_911_GP_TARGET - cleanse.runeGp) / RUNESTONE_EXP)) : null,
    },
  };
}

// Reset ONE learned rune to grade 1 with 0 GP and 0 swallowCount, keeping
// it learned so the player can train it again immediately. The loadout
// slot (heroRuneKey) is re-pointed at the grade-1 rune when it referenced
// the old rank. Idempotent: a rune already at grade 1 / 0 GP reports
// alreadyReset and changes nothing. Nothing else is touched — no other
// rune, no inventory, no quest counter, no daily consumption.
function adminResetRune(account, { runeType } = {}, options = {}) {
  const wantedType = integer(runeType);
  const byId = runeTemplatesById(options);
  const state = (account && account.gameState) || {};
  const learned = Array.isArray(state.heroRunes) ? state.heroRunes : [];
  const index = learned.findIndex((entry) => {
    const template = byId.get(integer(entry && entry.runeId));
    return integer(template && template.RuneType) === wantedType
      || integer(entry && entry.runeType) === wantedType;
  });
  if (wantedType <= 0 || index < 0) {
    return { ok: false, reason: 'rune-not-learned', runeType: wantedType };
  }
  const gradeOneId = gradeOneTemplateId(wantedType, byId);
  if (gradeOneId <= 0) {
    return { ok: false, reason: 'rune-grade-one-template-missing', runeType: wantedType };
  }
  const entry = learned[index];
  const before = {
    runeType: wantedType,
    runeId: integer(entry.runeId),
    runeGrade: integer((byId.get(integer(entry.runeId)) || {}).RuneGrade),
    runeGp: positive(entry.runeGp),
    swallowCount: positive(entry.swallowCount),
  };
  if (before.runeId === gradeOneId && before.runeGp === 0) {
    return {
      ok: true,
      alreadyReset: true,
      before,
      after: { ...before },
      runes: adminRunesSummary(account, options).runes,
    };
  }
  const next = learned.map((item, position) => (position === index
    ? { ...item, runeId: gradeOneId, runeGp: 0, swallowCount: 0 }
    : { ...item }));
  let runeKey = String(state.heroRuneKey || '');
  if (runeKey) {
    runeKey = runeKey.split(',').map((part) => (integer(part, -1) === before.runeId
      ? String(gradeOneId) : part)).join(',');
  }
  account.gameState = { ...state, heroRunes: next, heroRuneKey: runeKey };
  const after = {
    runeType: wantedType,
    runeId: gradeOneId,
    runeGrade: 1,
    runeGp: 0,
    swallowCount: 0,
  };
  return {
    ok: true,
    alreadyReset: false,
    before,
    after,
    runes: adminRunesSummary(account, options).runes,
  };
}

module.exports = {
  RUNESTONE_TEMPLATE_ID,
  RUNESTONE_EXP,
  RUNE_MAX_GRADE,
  RUNE_GRADE_3_GP,
  QUEST_911_RUNE_TYPE,
  QUEST_911_GP_TARGET,
  adminRunesSummary,
  adminResetRune,
  runestonesToGrade3,
};
