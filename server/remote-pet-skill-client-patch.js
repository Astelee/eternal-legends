'use strict';

const DEFAULT_REMOTE_PET_TALENT_LOOKUP = String.raw`getSkillIdByJob(){let t=C6.Instance.battleModel.selfHero,e=t.talentData.sealOrder[0],i=t.talentData.lookTalentSkill;for(let t=0;t<i.length;t++){const s=i[t];if(s){let t=I_t.Instance.getTemplateByID(u_t.t_s_skilltemplate,s);if(t&&t.SonType==e)return t}}return null}`;

const SAFE_REMOTE_PET_TALENT_LOOKUP = String.raw`getSkillIdByJob(){let t=C6.Instance.battleModel.selfHero,e=n0.Instance.thane&&n0.Instance.thane.talentData,i=t&&t.talentData,s=i&&Array.isArray(i.sealOrder)&&i.sealOrder.length?i.sealOrder:e&&Array.isArray(e.sealOrder)&&e.sealOrder.length?e.sealOrder:[0],n=i&&Array.isArray(i.lookTalentSkill)?i.lookTalentSkill:e&&e.talentSkill?String(e.talentSkill).split(","):[];if(t){if(!i)i=t.talentData={};i.sealOrder=s,i.lookTalentSkill=n}let a=s[0];for(let t=0;t<n.length;t++){const e=n[t];if(e){let t=I_t.Instance.getTemplateByID(u_t.t_s_skilltemplate,e);if(t&&t.SonType==a)return t}}return null}`;

function patchRemotePetSkillClientBundle(source) {
  const contents = String(source);
  if (contents.includes(SAFE_REMOTE_PET_TALENT_LOOKUP)) return contents;
  const occurrences = contents.split(DEFAULT_REMOTE_PET_TALENT_LOOKUP).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one Remote Pet talent lookup, found ${occurrences}`);
  }
  return contents.replace(DEFAULT_REMOTE_PET_TALENT_LOOKUP, SAFE_REMOTE_PET_TALENT_LOOKUP);
}

module.exports = { patchRemotePetSkillClientBundle };
