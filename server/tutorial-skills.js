'use strict';

function hasPersistedTutorialSkillUnlock(account) {
  const gameState = account && account.gameState || {};
  if (gameState.skillResetApplied) return false;
  if (gameState.tutorialBlessingGranted) return true;
  const completedAt = Number(gameState.tutorialCompletedAt);
  return Number.isFinite(completedAt) && completedAt > 0;
}

function tutorialHeroSkillIds(
  hero,
  _completedNodeIds,
  skillTemplates,
  blessingGranted = false,
  skillResetApplied = false,
) {
  // A successful full skill reset is authoritative. Do not silently restore
  // the two tutorial-granted ranks on login or during a later hero refresh.
  if (skillResetApplied) return [];

  const configured = Array.isArray(hero && hero.SkillScript)
    ? hero.SkillScript.map(Number).filter((value) => Number.isInteger(value) && value > 0)
    : [];
  const available = configured.filter((skillId) => {
    const skill = skillTemplates.get(skillId);
    return skill && !String(skill.PreTemplateId || '').trim();
  });
  // The persisted blessing flag is the unlock. Do not re-check the opening
  // Bear's completion here: scene changes can rebuild the visible completion
  // list, but must not revoke a skill already learned from Dinah.
  if (available.length && blessingGranted) {
    const nextSkill = configured.find((skillId) => {
      const skill = skillTemplates.get(skillId);
      return skill && available.includes(Number(skill.PreTemplateId));
    });
    if (nextSkill && !available.includes(nextSkill)) available.push(nextSkill);
  }
  // Later skills stay locked until their own bundled prerequisite is learned.
  return available.length ? available : configured.slice(0, 1);
}

module.exports = { hasPersistedTutorialSkillUnlock, tutorialHeroSkillIds };
