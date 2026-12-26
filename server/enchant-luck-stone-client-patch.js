'use strict';

const NATIVE_STANDARD_SUCCESS_RATE = 'static getSuccessRate(t,e){let i;return t&&(i=cJ.SUCCESS_RATE-t.strengthenGrade*cJ.RATE_STEP,i=i>100?100:i<10?10:i),e&&(i+=e.templateInfo.Property1),i=i>100?100:i,i}';
const MATCHED_STANDARD_SUCCESS_RATE = 'static getSuccessRate(t,e){let i;return t&&(i=cJ.SUCCESS_RATE-t.strengthenGrade*cJ.RATE_STEP,i=i>100?100:i<10?10:i),e&&t&&(((t.isJobChange&&t.strengthenGrade>=Uc.JOB_CHANGE_GRADES)?Number(e.templateInfo.NeedGrades)>=81:Number(e.templateInfo.NeedGrades)<81)&&(i+=e.templateInfo.Property1)),i=i>100?100:i,i}';

const NATIVE_ADVANCED_SUCCESS_RATE = 'this.equip2&&this.equip2.info&&(i+=this.equip2.info.templateInfo.Property1)';
const MATCHED_ADVANCED_SUCCESS_RATE = 'this.equip2&&this.equip2.info&&(((t.isJobChange&&t.strengthenGrade>=Uc.JOB_CHANGE_GRADES)?Number(this.equip2.info.templateInfo.NeedGrades)>=81:Number(this.equip2.info.templateInfo.NeedGrades)<81)&&(i+=this.equip2.info.templateInfo.Property1))';

const NATIVE_LUCK_STONE_PICKER_FILTER = 'if(t.templateInfo.SonType==nn.SONTYPE_INTENSIFY)return t.templateInfo.Property6==e';
const MATCHED_LUCK_STONE_PICKER_FILTER = 'if(t.templateInfo.SonType==nn.SONTYPE_INTENSIFY){const i=QQ.Instance.getCtrl(Ent.Forge),s=i&&i.view&&i.view._uiQiangHua&&i.view._uiQiangHua.curEquipGoodsInfo,n=!!(s&&s.isJobChange&&s.strengthenGrade>=Uc.JOB_CHANGE_GRADES);return(Number(t.templateInfo.NeedGrades)>=81)===n}';

function replaceOnce(contents, nativeText, patchedText, label) {
  const occurrences = contents.split(nativeText).length - 1;
  if (occurrences === 0 && contents.includes(patchedText)) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label} client hook, found ${occurrences}`);
  }
  return contents.replace(nativeText, patchedText);
}

function patchEnchantLuckStoneClientBundle(contents) {
  let patched = replaceOnce(contents, NATIVE_STANDARD_SUCCESS_RATE,
    MATCHED_STANDARD_SUCCESS_RATE, 'regular enchant luck-stone tier check');
  patched = replaceOnce(patched, NATIVE_ADVANCED_SUCCESS_RATE,
    MATCHED_ADVANCED_SUCCESS_RATE, 'advanced enchant luck-stone tier check');
  patched = replaceOnce(patched, NATIVE_LUCK_STONE_PICKER_FILTER,
    MATCHED_LUCK_STONE_PICKER_FILTER, 'enchant luck-stone picker tier filter');
  return patched;
}

module.exports = { patchEnchantLuckStoneClientBundle };
