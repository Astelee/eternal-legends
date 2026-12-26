'use strict';

const GUARD_ROSTER_CREATE = String.raw`let i=e.guard[t],s=this.model.allGuardInfoDic.get(i.guardId);if(s||(s=new Mh),`;
const GUARD_ROSTER_CREATE_WITH_METADATA = String.raw`let i=e.guard[t],s=this.model.allGuardInfoDic.get(i.guardId);if(s||(s=new Mh),s.templateId=i.guardId,(()=>{let t=mJ.Instance.getGuardtemplateByTemplateId(i.guardId);t&&(s.guardOldName=t.TemplateNameLang,ga.isNullOrEmpty(i.guardName)&&(s.guardName=t.TemplateNameLang),s.skill=t.Skill,s.allSkillSonTypeArr=this.model.getSkillSonTypeArr(s.skill),ga.isNullOrEmpty(s.skill)||(s.skillIdArr=s.skill.split(",")),s.initialSkill=t.InitialSkill,s.resiAttackProperty=t.ResiAttackProperty,s.activateItem=t.ActivateItem,s.BasicItem=t.BasicItem,s.ChangeItem=t.ChangeItem)})(),`;
const GUARD_ROSTER_SAVE = String.raw`this.model.allActiveGuardInfoDic.set(s.templateId,s)}this.updateEnterBattleGuard()`;
const GUARD_ROSTER_SAVE_TO_BOTH = String.raw`this.model.allGuardInfoDic.set(i.guardId,s),this.model.allActiveGuardInfoDic.set(s.templateId,s)}this.updateEnterBattleGuard()`;
const GUARD_ROSTER_SKILLS = String.raw`s.guardTemplate=mJ.Instance.getGuardQuailtyByGuardIdAndProfile(s.templateId,s.guardStage),!ga.isNullOrEmpty(i.skills)){let t=this.readSkillsData(i.skills);s.hasLearnSkillSonTypeArr=t[0],s.hasLearnSkillsMap=t[1],s.hasLearnSkillIdArr=i.skills.split(",")}`;
const GUARD_ROSTER_SKILLS_INITIALIZED = String.raw`s.guardTemplate=mJ.Instance.getGuardQuailtyByGuardIdAndProfile(s.templateId,s.guardStage),1){let t=this.readSkillsData(i.skills||"");s.hasLearnSkillSonTypeArr=t[0],s.hasLearnSkillsMap=t[1],s.hasLearnSkillIdArr=ga.isNullOrEmpty(i.skills)?[]:i.skills.split(",")}`;
const GUARD_SKILL_LIST = String.raw`getGuardSkillByType(t,e){let i=[];if(1==e){`;
const GUARD_SKILL_LIST_WITH_TEMPLATE_FALLBACK = String.raw`getGuardSkillByType(t,e){let i=[];if(t){if(ga.isNullOrEmpty(t.skill)){let g=mJ.Instance.getGuardtemplateByTemplateId(t.templateId);g&&(t.skill=g.Skill,t.guardOldName=t.guardOldName||g.TemplateNameLang)}if(t.skill){t.allSkillSonTypeArr=this.getSkillSonTypeArr(t.skill),t.skillIdArr=t.skill.split(",")}if(!Array.isArray(t.hasLearnSkillSonTypeArr)||!Array.isArray(t.hasLearnSkillIdArr)){let g=this.readSkillsData(t.skills||"");t.hasLearnSkillSonTypeArr=g[0],t.hasLearnSkillsMap=g[1],t.hasLearnSkillIdArr=ga.isNullOrEmpty(t.skills)?[]:t.skills.split(",")}}if(1==e){`;

function replaceExactlyOnce(source, before, after, label) {
  if (source.includes(after)) return source;
  const occurrences = source.split(before).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label}, found ${occurrences}`);
  }
  return source.replace(before, after);
}

function patchGuardRosterClientBundle(source) {
  let contents = String(source);
  contents = replaceExactlyOnce(contents, GUARD_ROSTER_CREATE, GUARD_ROSTER_CREATE_WITH_METADATA,
    'Guard roster record initializer');
  contents = replaceExactlyOnce(contents, GUARD_ROSTER_SAVE, GUARD_ROSTER_SAVE_TO_BOTH,
    'Guard roster save handler');
  contents = replaceExactlyOnce(contents, GUARD_ROSTER_SKILLS, GUARD_ROSTER_SKILLS_INITIALIZED,
    'Guard learned-skill map initializer');
  contents = replaceExactlyOnce(contents, GUARD_SKILL_LIST, GUARD_SKILL_LIST_WITH_TEMPLATE_FALLBACK,
    'Guard skill catalog fallback');
  return contents;
}

module.exports = { patchGuardRosterClientBundle };
