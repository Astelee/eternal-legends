'use strict';

// Admin (regular Talent + Advanced Talent) max-out operations.
//
// The in-game flows only upgrade one node one rank at a time from an
// authenticated game session and charge one talent point per rank
// (talentSkillUpgradeResult / upgradeAdvancedTalentSkill, one point per
// rank; a talent grade costs gold + GP and grants one point). Bringing
// Dex's tree to the top would take 336 regular ranks and 15 advanced
// ranks one tap at a time — and the regular tree cannot even be finished
// inside its own point economy. These helpers are the server-side
// counterpart: they use the talent systems' own data (t_s_skilltemplate
// node chains, t_s_upgradetemplate grade rows) and write the learned
// skill lists directly — every node at its max rank — exactly like an
// upgrade that succeeded on every rank. The HTTP route in index.js owns
// authentication, persistence (saveAccount) and pushing the snapshot to
// a live session. Nothing is consumed (no gold, no GP, no points).
//
// Regular talents — the point economy, stated honestly:
//   The active tree has 24 nodes and 840 ranks in total, but the talent
//   grade caps at 800 (TALENT_MAX_RELEASE_GRADE) and one grade grants
//   one point, so the game itself can only ever buy 800 of the 840
//   ranks — 40 ranks short by design. This endpoint sets all 840 ranks
//   anyway (admin concession, the same way the equipment and fashion
//   endpoints set the absolute max without charging the in-game cost):
//   talentGrade 800, talentPoint 0, every node at its max rank. The
//   stored state stays consistent for the client (0 points left, every
//   node maxed); the 40 ranks beyond the 800-point economy are reported
//   in the result so nobody mistakes them for a normal purchase.
//   Every rank's NeedPlayerGrade (talent grade) tops out at 380, so
//   grade 800 satisfies every rank; every prerequisite is satisfied by
//   the full-max set itself, and both facts are validated before
//   anything is written.
//
// Advanced talents — no shortfall:
//   8 nodes, 100 ranks in total (4 skill nodes at 5 ranks, 4 stat nodes
//   at 20 ranks); the advanced grade caps at 100
//   (ADVANCED_TALENT_MAX_GRADE) and grants one point per grade, so 100
//   points cover exactly the 100 ranks. This endpoint sets grade 100,
//   point 0, every node at its max rank.
//
// Out of scope, deliberately untouched:
// - The second talent tree (talentIndex 1): points are shared, but the
//   trees are separate builds. Only the ACTIVE tree is maxed; the second
//   tree is reported (learned ranks) and left exactly as it is.
// - The seal order and the selected branch: all three branch skills are
//   already at 10/10, so the stored seal order stays valid untouched.
// - Mount training, runes, skills and anything else on the account.
//
// This module only uses the committed, stable talent helpers
// (talentState / saveTalentState / talentNodesForAdmin and
// advancedTalentState / persistAdvancedTalent). It does NOT call
// talentSkillUpgradeResult, so it does not depend on the uncommitted
// bulk-upgrade fix in server/talents.js — and that fix stays uncommitted.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { skillTemplates }

const {
  TALENT_MAX_RELEASE_GRADE,
  talentState,
  saveTalentState,
  talentNodesForAdmin,
} = require('./talents');
const {
  ADVANCED_TALENT_MAX_GRADE,
  advancedTalentState,
  persistAdvancedTalent,
} = require('./advanced-talents');

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function asMap(source) {
  if (source instanceof Map) return source;
  if (!Array.isArray(source)) return new Map();
  return new Map(source.map((row) => [integer(row && row.TemplateId), row])
    .filter(([id]) => id > 0));
}

function skillTemplates(options = {}) {
  return asMap(options.skillTemplates || options.skillTemplateRows);
}

function talentMasterTypesForJob(job) {
  return new Set([10 * (Number(job) || 0), 9, 100]);
}

function advancedMasterTypesForJob(job) {
  const normalized = integer(job);
  if (normalized < 1 || normalized > 3) return new Set();
  return new Set([300 + normalized, 300 + normalized * 10]);
}

function talentBranchForIndex(index) {
  if (index >= 10 && index < 20) return 1001;
  if (index >= 20 && index < 30) return 1002;
  if (index >= 30 && index < 40) return 1003;
  return 0;
}

// All regular-talent nodes for the job: one entry per (MasterType, Index)
// family, with the max-rank template id. Sorted the same way
// talentNodesForAdmin sorts them (branch, then index).
function talentNodeTargets(templates, job) {
  const masterTypes = talentMasterTypesForJob(job);
  const byKey = new Map();
  for (const row of templates.values()) {
    if (!masterTypes.has(integer(row.MasterType))) continue;
    const index = integer(row.Index, -1);
    if (!Number.isInteger(index) || index <= 9 || index >= 100) continue;
    const key = `${integer(row.MasterType)}:${index}`;
    const entry = byKey.get(key) || {
      key,
      masterType: integer(row.MasterType),
      index,
      branch: talentBranchForIndex(index),
      maxGrade: 0,
      rows: [],
    };
    entry.maxGrade = Math.max(entry.maxGrade, integer(row.Grades));
    entry.rows.push(row);
    byKey.set(key, entry);
  }
  return [...byKey.values()].map((entry) => {
    const sorted = [...entry.rows].sort((a, b) => integer(a.Grades) - integer(b.Grades));
    const maxRow = sorted.find((row) => integer(row.Grades) === entry.maxGrade) || null;
    return {
      ...entry,
      rows: sorted,
      maxTemplateId: maxRow ? integer(maxRow.TemplateId) : 0,
    };
  }).sort((a, b) => a.branch - b.branch || a.index - b.index);
}

function advancedNodeTargets(templates, job) {
  const masterTypes = advancedMasterTypesForJob(job);
  const byKey = new Map();
  for (const row of templates.values()) {
    if (!masterTypes.has(integer(row.MasterType))) continue;
    if (integer(row.UseWay) !== 2) continue;
    const index = integer(row.Index, -1);
    if (index < 0) continue;
    const key = `${integer(row.MasterType)}:${index}`;
    const entry = byKey.get(key) || {
      key,
      masterType: integer(row.MasterType),
      index,
      maxGrade: 0,
      rows: [],
    };
    entry.maxGrade = Math.max(entry.maxGrade, integer(row.Grades));
    entry.rows.push(row);
    byKey.set(key, entry);
  }
  return [...byKey.values()].map((entry) => {
    const sorted = [...entry.rows].sort((a, b) => integer(a.Grades) - integer(b.Grades));
    const maxRow = sorted.find((row) => integer(row.Grades) === entry.maxGrade) || null;
    const firstRow = sorted[0] || null;
    return {
      ...entry,
      rows: sorted,
      maxTemplateId: maxRow ? integer(maxRow.TemplateId) : 0,
      name: firstRow ? String(firstRow.TemplateName_en || firstRow.TemplateName || '') : '',
    };
  }).sort((a, b) => a.masterType - b.masterType || a.index - b.index);
}

// The prerequisite rule from talentSkillUpgradeResult, applied to the
// full-max set: a prerequisite template id is satisfied when the set
// holds a row with the same MasterType and Index (and the same SonType
// for branch skills, MasterType 100) at a grade >= the prerequisite's.
function prerequisitesSatisfied(targets, templates) {
  const bestByKey = new Map();
  for (const target of targets) {
    for (const row of target.rows) {
      const key = `${integer(row.MasterType)}:${integer(row.Index)}:${integer(row.MasterType) === 100 ? integer(row.SonType) : 0}`;
      bestByKey.set(key, Math.max(bestByKey.get(key) || 0, integer(row.Grades)));
    }
  }
  for (const target of targets) {
    for (const row of target.rows) {
      const prerequisites = String(row.PreTemplateId || '').split(',')
        .map((value) => integer(value)).filter((id) => id > 0);
      for (const prerequisiteId of prerequisites) {
        const prerequisite = templates.get(prerequisiteId);
        if (!prerequisite) {
          return { ok: false, reason: 'talent-prerequisite-missing', templateId: integer(row.TemplateId), prerequisiteId };
        }
        const key = `${integer(prerequisite.MasterType)}:${integer(prerequisite.Index)}:${integer(prerequisite.MasterType) === 100 ? integer(prerequisite.SonType) : 0}`;
        if ((bestByKey.get(key) || 0) < integer(prerequisite.Grades)) {
          return { ok: false, reason: 'talent-prerequisite-not-satisfied', templateId: integer(row.TemplateId), prerequisiteId };
        }
      }
    }
  }
  return { ok: true };
}

function validateRegularTargets(targets, templates) {
  if (!targets.length) return { ok: false, reason: 'talent-nodes-missing' };
  for (const target of targets) {
    if (!target.maxTemplateId) return { ok: false, reason: 'talent-max-rank-missing', key: target.key };
    for (const row of target.rows) {
      if (integer(row.NeedPlayerGrade) > TALENT_MAX_RELEASE_GRADE) {
        return { ok: false, reason: 'talent-rank-grade-too-high', templateId: integer(row.TemplateId) };
      }
    }
  }
  return prerequisitesSatisfied(targets, templates);
}

function validateAdvancedTargets(targets) {
  if (!targets.length) return { ok: false, reason: 'advanced-talent-nodes-missing' };
  for (const target of targets) {
    if (!target.maxTemplateId) return { ok: false, reason: 'advanced-talent-max-rank-missing', key: target.key };
    for (let grade = 1; grade <= target.maxGrade; grade += 1) {
      if (!target.rows.some((row) => integer(row.Grades) === grade)) {
        return { ok: false, reason: 'advanced-talent-chain-gap', key: target.key, grade };
      }
    }
    for (const row of target.rows) {
      if (integer(row.NeedPlayerGrade) > ADVANCED_TALENT_MAX_GRADE) {
        return { ok: false, reason: 'advanced-talent-rank-grade-too-high', templateId: integer(row.TemplateId) };
      }
    }
  }
  return { ok: true };
}

function learnedRanksOfSkillList(skillList, templates) {
  return String(skillList || '').split(',')
    .map((value) => integer(value)).filter((id) => id > 0)
    .reduce((total, id) => total + integer(templates.get(id) && templates.get(id).Grades), 0);
}

function advancedNodesForAdmin(account, options = {}) {
  const templates = skillTemplates(options);
  const state = advancedTalentState(account);
  const targets = advancedNodeTargets(templates, account && account.job);
  const learned = new Map();
  for (const id of String(state.talentSkill || '').split(',').map((value) => integer(value)).filter((id) => id > 0)) {
    const row = templates.get(id);
    if (!row) continue;
    const key = `${integer(row.MasterType)}:${integer(row.Index)}`;
    const grade = integer(row.Grades);
    if (!learned.has(key) || grade > learned.get(key).grade) {
      learned.set(key, { templateId: id, grade });
    }
  }
  const nodes = targets.map((target) => {
    const current = learned.get(target.key) || { templateId: 0, grade: 0 };
    const nextRow = target.rows.find((row) => integer(row.Grades) === current.grade + 1) || null;
    return {
      key: target.key,
      masterType: target.masterType,
      index: target.index,
      label: target.name || `Nó ${target.index}`,
      currentGrade: current.grade,
      maxGrade: target.maxGrade,
      nextTemplateId: nextRow ? integer(nextRow.TemplateId) : 0,
      currentTemplateId: current.templateId,
      maxTemplateId: target.maxTemplateId,
    };
  });
  return {
    talentGrade: state.talentGrade,
    talentPoint: state.talentPoint,
    nodes,
    totalRanks: nodes.reduce((total, node) => total + node.maxGrade, 0),
    learnedRanks: nodes.reduce((total, node) => total + node.currentGrade, 0),
  };
}

function adminTalentSummary(account, options = {}) {
  const templates = skillTemplates(options);
  const state = talentState(account);
  const admin = talentNodesForAdmin(account, templates);
  const regularNodes = admin.nodes;
  const secondSkill = state.trees['1'] ? String(state.trees['1'].talentSkill || '') : '';
  const advanced = advancedNodesForAdmin(account, options);
  return {
    regular: {
      talentGrade: admin.talentGrade,
      talentPoint: admin.talentPoint,
      talentGradeMax: TALENT_MAX_RELEASE_GRADE,
      talentIndex: admin.talentIndex,
      currentBranch: admin.currentBranch,
      isActiveSecond: admin.isActiveSecond,
      nodes: regularNodes,
      totalRanks: regularNodes.reduce((total, node) => total + node.maxGrade, 0),
      learnedRanks: regularNodes.reduce((total, node) => total + node.currentGrade, 0),
    },
    advanced: {
      ...advanced,
      talentGradeMax: ADVANCED_TALENT_MAX_GRADE,
    },
    secondTree: {
      index: 1,
      learnedRanks: learnedRanksOfSkillList(secondSkill, templates),
      learnedSkillIds: String(secondSkill || '').split(',')
        .map((value) => integer(value)).filter((id) => id > 0),
    },
  };
}

function fail(reason, summary) {
  return { ok: false, reason, ...summary };
}

// Max the ACTIVE regular tree (all 24 nodes at max rank, grade 800,
// point 0) and all 8 advanced nodes (grade 100, point 0). Nodes already
// there are reported separately; a second call changes nothing. Nothing
// is consumed. The second tree is left exactly as it is.
function adminMaxAllTalents(account, options = {}) {
  const templates = skillTemplates(options);
  const job = integer(account && account.job);
  const regularTargets = talentNodeTargets(templates, job);
  const advancedTargets = advancedNodeTargets(templates, job);
  const regularValidation = validateRegularTargets(regularTargets, templates);
  if (!regularValidation.ok) return fail(regularValidation.reason, regularValidation);
  const advancedValidation = validateAdvancedTargets(advancedTargets);
  if (!advancedValidation.ok) return fail(advancedValidation.reason, advancedValidation);

  const before = adminTalentSummary(account, options);
  const adminNodes = before.regular.nodes;
  const nodeByKey = new Map(adminNodes.map((node) => [node.key, node]));
  const advancedBefore = before.advanced.nodes;
  const advancedByKey = new Map(advancedBefore.map((node) => [node.key, node]));

  const state = talentState(account);
  const activeTree = state.trees[String(state.index)];
  const regularMaxed = [];
  const regularAlreadyMax = [];
  for (const target of regularTargets) {
    const current = nodeByKey.get(target.key);
    const currentGrade = current ? current.currentGrade : 0;
    if (currentGrade >= target.maxGrade) {
      regularAlreadyMax.push({
        key: target.key,
        label: current ? current.label : `Nó ${target.index}`,
        grade: currentGrade,
        maxGrade: target.maxGrade,
        templateId: target.maxTemplateId,
      });
      continue;
    }
    regularMaxed.push({
      key: target.key,
      label: current ? current.label : `Nó ${target.index}`,
      gradeBefore: currentGrade,
      gradeAfter: target.maxGrade,
      maxGrade: target.maxGrade,
      templateIdBefore: current && current.currentGrade > 0
        ? (target.rows.find((row) => integer(row.Grades) === currentGrade) || {}).TemplateId || 0
        : 0,
      templateIdAfter: target.maxTemplateId,
    });
  }
  activeTree.talentSkill = regularTargets.map((target) => target.maxTemplateId).join(',');
  state.talentGrade = TALENT_MAX_RELEASE_GRADE;
  state.talentPoint = 0;
  saveTalentState(account, state);

  const advancedState = advancedTalentState(account);
  const advancedMaxed = [];
  const advancedAlreadyMax = [];
  for (const target of advancedTargets) {
    const current = advancedByKey.get(target.key);
    const currentGrade = current ? current.currentGrade : 0;
    if (currentGrade >= target.maxGrade) {
      advancedAlreadyMax.push({
        key: target.key,
        label: target.name || `Nó ${target.index}`,
        grade: currentGrade,
        maxGrade: target.maxGrade,
        templateId: target.maxTemplateId,
      });
      continue;
    }
    advancedMaxed.push({
      key: target.key,
      label: target.name || `Nó ${target.index}`,
      gradeBefore: currentGrade,
      gradeAfter: target.maxGrade,
      maxGrade: target.maxGrade,
      templateIdBefore: current ? current.currentTemplateId : 0,
      templateIdAfter: target.maxTemplateId,
    });
  }
  persistAdvancedTalent(account, {
    talentGrade: ADVANCED_TALENT_MAX_GRADE,
    talentPoint: 0,
    talentSkill: advancedTargets.map((target) => target.maxTemplateId).join(','),
  });

  const after = adminTalentSummary(account, options);
  return {
    ok: true,
    regular: {
      talentGradeBefore: before.regular.talentGrade,
      talentGradeAfter: after.regular.talentGrade,
      talentPointBefore: before.regular.talentPoint,
      talentPointAfter: after.regular.talentPoint,
      learnedBefore: before.regular.learnedRanks,
      learnedAfter: after.regular.learnedRanks,
      totalRanks: after.regular.totalRanks,
      // Ranks beyond the 800-point economy, granted by admin concession.
      ranksBeyondPointEconomy: Math.max(0,
        after.regular.totalRanks - TALENT_MAX_RELEASE_GRADE),
      maxed: regularMaxed,
      alreadyMax: regularAlreadyMax,
    },
    advanced: {
      talentGradeBefore: before.advanced.talentGrade,
      talentGradeAfter: after.advanced.talentGrade,
      talentPointBefore: before.advanced.talentPoint,
      talentPointAfter: after.advanced.talentPoint,
      learnedBefore: before.advanced.learnedRanks,
      learnedAfter: after.advanced.learnedRanks,
      totalRanks: after.advanced.totalRanks,
      maxed: advancedMaxed,
      alreadyMax: advancedAlreadyMax,
    },
    secondTree: after.secondTree,
    talents: after,
  };
}

module.exports = {
  TALENT_MAX_RELEASE_GRADE,
  ADVANCED_TALENT_MAX_GRADE,
  adminTalentSummary,
  adminMaxAllTalents,
  talentNodeTargets,
  advancedNodeTargets,
};
