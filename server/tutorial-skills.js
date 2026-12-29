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

// The second tutorial skill (Chuva de Fogo for the Mage, Tiro Múltiplo
// for the Archer, Sopapo Supremo for the Knight) and the Index the
// bundled client files it under in its skill panel. The client's panel
// builds its list exactly once per session, at the first hero info
// (initAllSkill, guarded by checkFirst), so a skill granted mid-session
// by Dinah's blessing never appears there as learned: the panel keeps
// showing "Aprender" and the click sends the rank-1 template itself,
// which the server rejects as `skill-rank-not-next`. The server must
// therefore push the grant to the client as a skill-upgrade ack
// (code 60, U_C_HERO_SKILL_UPGRADE, type 0) so the panel's ack handler
// marks the rank learned. Returns null when there is no second tutorial
// skill (no blessing, or a full reset removed it).
function tutorialSecondSkill(hero, skillTemplates, blessingGranted = false, skillResetApplied = false) {
  const skills = tutorialHeroSkillIds(hero, new Set(), skillTemplates, blessingGranted, skillResetApplied);
  if (skills.length < 2) return null;
  const templateId = Number(skills[1]);
  const template = skillTemplates.get(templateId);
  if (!template) return null;
  const index = Number(template.Index);
  if (!Number.isInteger(index) || index < 0) return null;
  return { templateId, index };
}

module.exports = { hasPersistedTutorialSkillUnlock, tutorialHeroSkillIds, tutorialSecondSkill };
