'use strict';

const TALENT_SKILL_MASTER_TYPE_FACTOR = 10;
const TALENT_GRADE_MIN_PLAYER_LEVEL = 50;
const TALENT_MAX_RELEASE_GRADE = 800;
const TALENT_GRADE_UPGRADE_REQUEST_CODE = 5187;
const TALENT_SORT_REQUEST_CODE = 5188;
const TALENT_TREE_REQUEST_CODE = 5189;
const TALENT_SECOND_UNLOCK_REQUEST_CODE = 5190;
const TALENT_SWITCH_REQUEST_CODE = 5191;
const TALENT_GRADE_UPGRADE_RESPONSE_CODE = 4430;
const TALENT_INFO_RESPONSE_CODE = 4431;
const DEFAULT_SECOND_TALENT_COST = 600;
const DEFAULT_TALENT_BRANCH_ORDER = Object.freeze([1001, 1002, 1003]);

function talentMasterTypesForJob(job) {
  return new Set([TALENT_SKILL_MASTER_TYPE_FACTOR * (Number(job) || 0), 9, 100]);
}

function safeIndex(value) {
  const index = Number(value);
  return Number.isInteger(index) && (index === 0 || index === 1) ? index : 0;
}

function talentState(account) {
  const state = account && account.gameState || {};
  const rawTrees = state.talentTrees;
  const trees = rawTrees && typeof rawTrees === 'object' && !Array.isArray(rawTrees)
    ? { ...rawTrees }
    : {};
  const currentIndex = safeIndex(state.talentIndex);
  if (!trees['0']) {
    trees['0'] = {
      talentSkill: currentIndex === 0 ? String(state.talentSkill || '') : '',
      sealOrder: currentIndex === 0 && Array.isArray(state.sealOrder) ? state.sealOrder : [],
      currentBranch: currentIndex === 0 ? Number(state.currentBranch) || 0 : 0,
    };
  }
  if (!trees['1']) {
    trees['1'] = {
      talentSkill: currentIndex === 1 ? String(state.talentSkill || '') : '',
      sealOrder: currentIndex === 1 && Array.isArray(state.sealOrder) ? state.sealOrder : [],
      currentBranch: currentIndex === 1 ? Number(state.currentBranch) || 0 : 0,
    };
  }
  for (const index of [0, 1]) {
    const tree = trees[String(index)];
    trees[String(index)] = {
      talentSkill: String(tree && tree.talentSkill || ''),
      sealOrder: Array.isArray(tree && tree.sealOrder)
        ? tree.sealOrder.map((value) => Math.max(0, Math.floor(Number(value) || 0))).slice(0, 3)
        : [],
      currentBranch: Math.max(0, Math.floor(Number(tree && tree.currentBranch) || 0)),
    };
  }
  return {
    index: currentIndex,
    secondUnlocked: state.isActiveSecond === true || Number(state.isActiveSecond) === 1,
    talentGrade: Math.max(0, Math.floor(Number(state.talentGrade) || 0)),
    talentPoint: Math.max(0, Math.floor(Number(state.talentPoint) || 0)),
    trees,
  };
}

function storedTalentSkillIds(account, index = talentState(account).index) {
  return String(talentState(account).trees[String(safeIndex(index))].talentSkill || '')
    .split(',')
    .map((value) => Number(value))
    .filter((value, offset, values) => Number.isInteger(value) && value > 0
      && values.indexOf(value) === offset);
}

function saveTalentState(account, nextState) {
  if (!account) return false;
  const existing = account.gameState || {};
  const index = safeIndex(nextState.index);
  const trees = { ...nextState.trees };
  const selected = trees[String(index)] || { talentSkill: '', sealOrder: [], currentBranch: 0 };
  account.gameState = {
    ...existing,
    talentIndex: index,
    isActiveSecond: Boolean(nextState.secondUnlocked),
    talentGrade: Math.max(0, Math.floor(Number(nextState.talentGrade) || 0)),
    talentPoint: Math.max(0, Math.floor(Number(nextState.talentPoint) || 0)),
    talentTrees: trees,
    // Keep the active-tree aliases for the shipped SimpleHeroInfoMsg and for
    // saves made before talentTrees was introduced.
    talentSkill: String(selected.talentSkill || ''),
    sealOrder: selected.sealOrder || [],
    currentBranch: Math.max(0, Math.floor(Number(selected.currentBranch) || 0)),
  };
  return true;
}

function defaultTalentSealOrder(tree, skillTemplates) {
  if (!tree || !skillTemplates || typeof skillTemplates.get !== 'function') return [];
  const learnedSkillIds = String(tree.talentSkill || '').split(',')
    .map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0);
  const learnedBranches = new Set(learnedSkillIds
    .map((skillId) => skillTemplates.get(skillId))
    .filter((row) => row && Number(row.MasterType) === 100
      && Number(row.Index) > 9 && Number(row.Index) < 100)
    .map((row) => Number(row.SonType))
    .filter((sonType) => DEFAULT_TALENT_BRANCH_ORDER.includes(sonType)));
  const order = DEFAULT_TALENT_BRANCH_ORDER.filter((sonType) => learnedBranches.has(sonType));
  if (!order.length) return [];
  const currentBranch = Number(tree.currentBranch) || 0;
  const currentIndex = order.indexOf(currentBranch);
  return currentIndex > 0
    ? [...order.slice(currentIndex), ...order.slice(0, currentIndex)]
    : order;
}

function talentInfoPayload(account, skillTemplates = null) {
  const state = talentState(account);
  const selected = state.trees[String(state.index)];
  const configuredSealOrder = Array.isArray(selected.sealOrder) ? selected.sealOrder : [];
  const sealOrder = configuredSealOrder.some((value) => Number(value) > 0)
    ? configuredSealOrder : defaultTalentSealOrder(selected, skillTemplates);
  return {
    userId: Number(account && account.userId) || 0,
    talentPoint: state.talentPoint,
    talentGrade: state.talentGrade,
    talentSkill: selected.talentSkill,
    sealOrder,
    currentBranch: selected.currentBranch,
    isActiveSecond: state.secondUnlocked,
    talentIndex: state.index,
  };
}

function talentSkillUpgradeResult(account, request, skillTemplates) {
  const state = talentState(account);
  const job = Number(account && account.job) || 0;
  const masterTypes = talentMasterTypesForJob(job);
  const requestedTemplateId = Math.floor(Number(request && request.skillTempId) || 0);
  const target = skillTemplates && skillTemplates.get(requestedTemplateId);
  if (!target || !masterTypes.has(Number(target.MasterType))
    || Number(target.Index) <= 9 || Number(target.Index) >= 100) {
    return { ok: false, reason: 'talent-skill-not-in-character-class' };
  }
  const index = Number(target.Index);
  if (!Number.isInteger(index) || index < 0) return { ok: false, reason: 'invalid-talent-skill-index' };

  const tree = state.trees[String(state.index)];
  // A branch root (MasterType 100) can only be upgraded while its branch is
  // selected. But when no branch was ever selected (currentBranch 0), the
  // player is stuck: every branch root is rejected, and since every base
  // node requires its branch root, nothing in the whole talent tree can be
  // leveled at all. The client defaults to branch 1002 when the panel
  // opens, so auto-select the skill's branch on the first upgrade instead
  // of rejecting — the player is clearly choosing that branch by tapping it.
  if (Number(target.MasterType) === 100
    && Number(target.SonType) !== Number(tree.currentBranch)) {
    if (Number(tree.currentBranch) === 0) {
      tree.currentBranch = Number(target.SonType);
    } else {
      return { ok: false, reason: 'talent-branch-not-selected' };
    }
  }
  const sameTalentFamily = (row) => row
    && Number(row.MasterType) === Number(target.MasterType)
    && Number(row.Index) === index
    && (Number(target.MasterType) !== 100 || Number(row.SonType) === Number(target.SonType));
  const skillIds = tree.talentSkill.split(',').map(Number).filter((id) => id > 0);
  const sameSkill = skillIds.map((id) => skillTemplates.get(id)).filter(sameTalentFamily)
    .sort((a, b) => Number(b.Grades) - Number(a.Grades))[0];
  const current = sameSkill || [...skillTemplates.values()]
    .filter(sameTalentFamily)
    .sort((a, b) => Number(a.Grades) - Number(b.Grades))[0];
  if (!current) return { ok: false, reason: 'talent-skill-chain-not-found' };
  const expectedId = sameSkill
    ? Number(current.NextTemplateId) || 0
    : Number([...skillTemplates.values()]
      .filter(sameTalentFamily)
      .sort((a, b) => Number(a.Grades) - Number(b.Grades))[0]?.TemplateId) || 0;
  if (!expectedId || requestedTemplateId !== expectedId) {
    return { ok: false, reason: 'talent-skill-rank-not-next' };
  }
  if (Number(target.NeedPlayerGrade) > state.talentGrade) {
    return { ok: false, reason: 'talent-grade-too-low' };
  }
  if (state.talentPoint < 1) return { ok: false, reason: 'no-talent-points' };

  const knownRows = skillIds.map((id) => skillTemplates.get(id)).filter(Boolean);
  const prerequisites = String(target.PreTemplateId || '').split(',')
    .map(Number).filter((id) => Number.isInteger(id) && id > 0);
  for (const prerequisiteId of prerequisites) {
    const prerequisite = skillTemplates.get(prerequisiteId);
    const satisfied = prerequisite && knownRows.some((learned) => (
      Number(learned.MasterType) === Number(prerequisite.MasterType)
      && Number(learned.Index) === Number(prerequisite.Index)
      && (Number(prerequisite.MasterType) !== 100
        || Number(learned.SonType) === Number(prerequisite.SonType))
      && Number(learned.Grades) >= Number(prerequisite.Grades)
    ));
    if (!satisfied) return { ok: false, reason: 'talent-prerequisite-not-learned' };
  }

  const updatedIds = skillIds.filter((id) => {
    const row = skillTemplates.get(id);
    return !sameTalentFamily(row);
  });
  updatedIds.push(requestedTemplateId);
  tree.talentSkill = updatedIds.join(',');
  state.talentPoint -= 1;
  saveTalentState(account, state);
  return {
    ok: true,
    response: { templateId: requestedTemplateId, index, resetResult: false, type: 1 },
    talentPoint: state.talentPoint,
    talentGrade: state.talentGrade,
  };
}

function talentGradeUpgradeResult(account, request, gradeRows) {
  const state = talentState(account);
  const count = Math.floor(Number(request && request.upGrade) || 0);
  if (Number(account && account.grade) < TALENT_GRADE_MIN_PLAYER_LEVEL) {
    return { ok: false, reason: 'character-level-too-low' };
  }
  if (!Number.isInteger(count) || count < 1) return { ok: false, reason: 'invalid-upgrade-count' };
  let goldCost = 0;
  let gpCost = 0;
  for (let offset = 1; offset <= count; offset += 1) {
    const row = gradeRows && gradeRows.get(state.talentGrade + offset);
    if (!row || state.talentGrade + offset > TALENT_MAX_RELEASE_GRADE) {
      return { ok: false, reason: 'talent-grade-cap-reached' };
    }
    if (Number(row.ActiveObject) > Number(account.grade)) {
      return { ok: false, reason: 'character-level-too-low-for-next-grade', requiredLevel: Number(row.ActiveObject) };
    }
    goldCost += Math.max(0, Math.floor(Number(row.TemplateId) || 0));
    gpCost += Math.max(0, Math.floor(Number(row.Data) || 0));
  }
  const gameState = account.gameState || {};
  const currentGold = Math.max(0, Math.floor(Number(gameState.gold) || 0));
  const currentGp = Math.max(0, Math.floor(Number(gameState.gp) || 0));
  if (currentGold < goldCost) return { ok: false, reason: 'not-enough-gold', goldCost, gpCost };
  if (currentGp < gpCost) return { ok: false, reason: 'not-enough-gp', goldCost, gpCost };

  state.talentGrade += count;
  state.talentPoint += count;
  saveTalentState(account, state);
  account.gameState.gold = currentGold - goldCost;
  account.gameState.gp = currentGp - gpCost;
  return {
    ok: true,
    response: { upresult: true },
    count,
    talentGrade: state.talentGrade,
    talentPoint: state.talentPoint,
    goldCost,
    gpCost,
  };
}

function unlockSecondTalent(account, request, cost = DEFAULT_SECOND_TALENT_COST) {
  const state = talentState(account);
  if (state.secondUnlocked) return { ok: true, alreadyUnlocked: true, cost: 0 };
  if (Number(account && account.grade) < TALENT_GRADE_MIN_PLAYER_LEVEL) {
    return { ok: false, reason: 'character-level-too-low' };
  }
  const payType = Number(request && request.payType);
  if (payType !== 0 && payType !== 1) return { ok: false, reason: 'invalid-payment-type' };
  const price = Math.max(0, Math.floor(Number(cost) || 0));
  const gameState = account.gameState || {};
  let balens = Math.max(0, Math.floor(Number(gameState.balens) || 0));
  let boundBalens = Math.max(0, Math.floor(Number(gameState.boundBalens) || 0));
  let boundSpent = 0;
  if (payType === 0) {
    boundSpent = Math.min(boundBalens, price);
    boundBalens -= boundSpent;
    balens -= price - boundSpent;
  } else {
    balens -= price;
  }
  if (balens < 0) return { ok: false, reason: 'not-enough-balens', cost: price };
  state.secondUnlocked = true;
  saveTalentState(account, state);
  account.gameState.balens = balens;
  account.gameState.boundBalens = boundBalens;
  return { ok: true, cost: price, boundSpent, balensSpent: price - boundSpent };
}

function switchTalent(account, requestedIndex) {
  const index = Number(requestedIndex);
  const state = talentState(account);
  if (!Number.isInteger(index) || (index !== 0 && index !== 1)) {
    return { ok: false, reason: 'invalid-talent-index' };
  }
  if (index === 1 && !state.secondUnlocked) {
    return { ok: false, reason: 'second-talent-locked' };
  }
  state.index = index;
  saveTalentState(account, state);
  return { ok: true, index };
}

function sortTalentSkills(account, request, skillTemplates) {
  const state = talentState(account);
  const tree = state.trees[String(state.index)];
  const knownSonTypes = new Set(tree.talentSkill.split(',').map(Number)
    .map((id) => skillTemplates && skillTemplates.get(id))
    .filter(Boolean).map((row) => Number(row.SonType)).filter((id) => id > 0));
  const slots = [request && request.seal1, request && request.seal2, request && request.seal3]
    .map((value) => Math.max(0, Math.floor(Number(value) || 0)));
  const used = new Set();
  tree.sealOrder = slots.map((value) => {
    if (!value || !knownSonTypes.has(value) || used.has(value)) return 0;
    used.add(value);
    return value;
  });
  saveTalentState(account, state);
  return { ok: true, sealOrder: tree.sealOrder };
}

function selectTalentBranch(account, requestedBranch, skillTemplates) {
  const branch = Math.floor(Number(requestedBranch) || 0);
  const validBranches = new Set([...skillTemplates.values()]
    .filter((row) => Number(row.MasterType) === 100
      && Number(row.Index) > 9 && Number(row.Index) < 100)
    .map((row) => Number(row.SonType))
    .filter((value) => value > 0));
  if (!validBranches.has(branch)) return { ok: false, reason: 'invalid-talent-branch' };
  const state = talentState(account);
  state.trees[String(state.index)].currentBranch = branch;
  saveTalentState(account, state);
  return { ok: true, currentBranch: branch };
}

// Admin-panel view of the regular Talent tree.
//
// The in-game Talent nodes do not respond to taps on some clients, so the
// admin panel offers the same upgrades through this endpoint. It lists
// every talent node for the character's job with its current grade, max
// grade and the template id of the next rank, so the panel can upgrade a
// node by calling talentSkillUpgradeResult with that id. Template names
// are empty in the data (they come from the client language file), so the
// panel labels use the known Portuguese names for the classic nodes.
const TALENT_NODE_LABELS = Object.freeze({
  '100:10': 'Vigor',
  '100:20': 'Perseverança',
  '100:30': 'Foco',
  '9:11': 'ATQ',
  '9:12': 'PV',
  '9:13': 'ATQ %',
  '9:14': 'PV %',
  '9:21': 'DEF',
  '9:22': 'DEFM',
  '9:23': 'DEF %',
  '9:24': 'DEFM %',
  '9:31': 'Crít.',
  '9:32': 'Bloqueio',
  '9:33': 'Crít. %',
  '9:34': 'Bloqueio %',
});

function talentBranchForIndex(index) {
  if (index >= 10 && index < 20) return 1001;
  if (index >= 20 && index < 30) return 1002;
  if (index >= 30 && index < 40) return 1003;
  return 0;
}

function talentNodesForAdmin(account, skillTemplates) {
  const state = talentState(account);
  const job = Number(account && account.job) || 0;
  const masterTypes = talentMasterTypesForJob(job);
  const tree = state.trees[String(state.index)];
  const learnedIds = String(tree.talentSkill || '').split(',')
    .map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0);
  const learnedByKey = new Map();
  for (const id of learnedIds) {
    const row = skillTemplates && skillTemplates.get(id);
    if (!row) continue;
    const key = `${Number(row.MasterType)}:${Number(row.Index)}`;
    const grade = Number(row.Grades) || 0;
    if (!learnedByKey.has(key) || grade > learnedByKey.get(key).grade) {
      learnedByKey.set(key, { templateId: id, grade });
    }
  }
  const byKey = new Map();
  if (skillTemplates) {
    for (const row of skillTemplates.values()) {
      if (!masterTypes.has(Number(row.MasterType))) continue;
      const index = Number(row.Index);
      if (!Number.isInteger(index) || index <= 9 || index >= 100) continue;
      const key = `${Number(row.MasterType)}:${index}`;
      const grade = Number(row.Grades) || 0;
      const entry = byKey.get(key) || { masterType: Number(row.MasterType), index, maxGrade: 0, rows: [] };
      entry.maxGrade = Math.max(entry.maxGrade, grade);
      entry.rows.push(row);
      byKey.set(key, entry);
    }
  }
  const nodes = [...byKey.values()].map((entry) => {
    const key = `${entry.masterType}:${entry.index}`;
    const learned = learnedByKey.get(key);
    const currentGrade = learned ? learned.grade : 0;
    const sorted = [...entry.rows].sort((a, b) => Number(a.Grades) - Number(b.Grades));
    const nextRow = sorted.find((row) => Number(row.Grades) === currentGrade + 1) || null;
    return {
      key,
      masterType: entry.masterType,
      index: entry.index,
      branch: talentBranchForIndex(entry.index),
      label: TALENT_NODE_LABELS[key] || `Nó ${entry.index}`,
      currentGrade,
      maxGrade: entry.maxGrade,
      nextTemplateId: nextRow ? Number(nextRow.TemplateId) : 0,
    };
  }).sort((a, b) => a.branch - b.branch || a.index - b.index);
  return {
    talentPoint: state.talentPoint,
    talentGrade: state.talentGrade,
    currentBranch: Number(tree.currentBranch) || 0,
    talentIndex: state.index,
    isActiveSecond: state.secondUnlocked,
    nodes,
  };
}

module.exports = {
  TALENT_SKILL_MASTER_TYPE_FACTOR,
  TALENT_GRADE_MIN_PLAYER_LEVEL,
  TALENT_MAX_RELEASE_GRADE,
  TALENT_GRADE_UPGRADE_REQUEST_CODE,
  TALENT_SORT_REQUEST_CODE,
  TALENT_TREE_REQUEST_CODE,
  TALENT_SECOND_UNLOCK_REQUEST_CODE,
  TALENT_SWITCH_REQUEST_CODE,
  TALENT_GRADE_UPGRADE_RESPONSE_CODE,
  TALENT_INFO_RESPONSE_CODE,
  DEFAULT_SECOND_TALENT_COST,
  talentState,
  storedTalentSkillIds,
  saveTalentState,
  talentInfoPayload,
  talentSkillUpgradeResult,
  talentGradeUpgradeResult,
  unlockSecondTalent,
  switchTalent,
  sortTalentSkills,
  selectTalentBranch,
  talentNodesForAdmin,
};
