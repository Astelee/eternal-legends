'use strict';

const ORIGINAL_UPDATE_VIEW = 'updateView(t){this.costTxt.text=bz.EffectEngravingCost,this.effectItem.info=t;let e=t.checkOpenAllRune();return this.saveBtn.visible=!1,this.costPos.selectedIndex=0,e?(this.valueBtn.enabled=!0,0==t.skill?(this.levelupDetail.visible=!1,this.lockedGroup.visible=!0,this.optionBtns.visible=!0,this.noEffectTips.visible=!0,this.openTips.visible=!1,void(this.costGroup.visible=this.optionBtns.visible)):(this.saveSkill.visible=!!t.tempSkillId,this.saveBtn.visible=this.saveSkill.visible,this.costPos.selectedIndex=this.saveBtn.visible?1:0,this.levelupDetail.visible=!0,this.lockedGroup.visible=!1,this.optionBtns.visible=!0,this.costGroup.visible=this.optionBtns.visible,this.curSkill.setInfo(t,!1),this.nextFlag.visible=!!t.tempSkillId,void(t.tempSkillId&&this.saveSkill.setInfo(t,!0)))):(this.levelupDetail.visible=!1,this.lockedGroup.visible=!0,this.optionBtns.visible=!0,this.noEffectTips.visible=!1,this.openTips.visible=!0,this.costGroup.visible=this.optionBtns.visible,void(this.valueBtn.enabled=!1))}onEffectClick()';

const PATCHED_UPDATE_VIEW = 'updateView(t){this.costTxt.text=bz.EffectEngravingCost,this.effectItem.info=t;let e=t.checkOpenAllRune();this.saveBtn.visible=!1,this.saveBtn.enabled=!1,this.saveSkill.visible=!1,this.curSkill.visible=!1,this.nextFlag.visible=!1,this.costPos.selectedIndex=0;if(!e)return this.levelupDetail.visible=!1,this.lockedGroup.visible=!0,this.optionBtns.visible=!0,this.noEffectTips.visible=!1,this.openTips.visible=!0,this.costGroup.visible=this.optionBtns.visible,void(this.valueBtn.enabled=!1);this.valueBtn.enabled=!0,this.openTips.visible=!1,this.optionBtns.visible=!0,this.costGroup.visible=this.optionBtns.visible;let i=!!t.tempSkillId;return this.saveSkill.visible=i,this.saveBtn.visible=i,this.saveBtn.enabled=i,this.costPos.selectedIndex=i?1:0,this.levelupDetail.visible=!!(t.skill||i),this.lockedGroup.visible=!(t.skill||i),this.noEffectTips.visible=!t.skill&&!i,this.curSkill.visible=!!t.skill,this.curSkill.visible&&this.curSkill.setInfo(t,!1),this.nextFlag.visible=!!(t.skill&&i),void(i&&this.saveSkill.setInfo(t,!0))}onEffectClick()';

function patchRealmEffectClientBundle(source) {
  const content = String(source || '');
  if (content.includes(PATCHED_UPDATE_VIEW)) return content;
  const matches = content.split(ORIGINAL_UPDATE_VIEW).length - 1;
  if (matches !== 1) {
    throw new Error(`Expected one Realm effect panel renderer, found ${matches}`);
  }
  return content.replace(ORIGINAL_UPDATE_VIEW, PATCHED_UPDATE_VIEW);
}

module.exports = { patchRealmEffectClientBundle };
