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

// 4.2.1.0 live bundle. The live bundle minifies the shared helpers under
// different names (w0/ln/vc instead of cJ/nn/Uc), so the legacy markers do
// not match. JOB_CHANGE_GRADES is 80 and advanced equipment needs
// NeedGrades >= 81 in both bundles. The static getSuccessRate has no
// JOB_CHANGE_GRADES reference in scope, so the 4.2 variant hardcodes the
// constant's value (80). The picker filter is relaxed to show every luck
// stone: the live filter hides the advance stones (Property6 1) whenever its
// parameter is 0, and the parameter is only recomputed on bag updates, so a
// job-change item staged at grade 80+ never shows its stone. The server
// still enforces the tier, and the success-rate patches above make the wrong
// tier display its real (base-only) rate, so the player is guided to the
// matching stone.
const NATIVE_STANDARD_SUCCESS_RATE_42 = 'static getSuccessRate(t,e){let i;return t&&(i=w0.SUCCESS_RATE-t.strengthenGrade*w0.RATE_STEP,i=i>100?100:i<10?10:i),e&&(i+=e.templateInfo.Property1),i=i>100?100:i,i}';
const MATCHED_STANDARD_SUCCESS_RATE_42 = 'static getSuccessRate(t,e){let i;return t&&(i=w0.SUCCESS_RATE-t.strengthenGrade*w0.RATE_STEP,i=i>100?100:i<10?10:i),e&&t&&(((t.isJobChange&&t.strengthenGrade>=80)?Number(e.templateInfo.NeedGrades)>=81:Number(e.templateInfo.NeedGrades)<81)&&(i+=e.templateInfo.Property1)),i=i>100?100:i,i}';

const NATIVE_ADVANCED_SUCCESS_RATE_42 = 'this.equip2&&this.equip2.info&&(i+=this.equip2.info.templateInfo.Property1)';
const MATCHED_ADVANCED_SUCCESS_RATE_42 = 'this.equip2&&this.equip2.info&&(((t.isJobChange&&t.strengthenGrade>=vc.JOB_CHANGE_GRADES)?Number(this.equip2.info.templateInfo.NeedGrades)>=81:Number(this.equip2.info.templateInfo.NeedGrades)<81)&&(i+=this.equip2.info.templateInfo.Property1))';

const NATIVE_LUCK_STONE_PICKER_FILTER_42 = 'if(t.templateInfo.SonType==ln.SONTYPE_INTENSIFY)return t.templateInfo.Property6==e';
const MATCHED_LUCK_STONE_PICKER_FILTER_42 = 'if(t.templateInfo.SonType==ln.SONTYPE_INTENSIFY)return!0';

function patchEnchantLuckStoneClientBundle42(contents) {
  let patched = replaceOnce(contents, NATIVE_STANDARD_SUCCESS_RATE_42,
    MATCHED_STANDARD_SUCCESS_RATE_42, '4.2 regular enchant luck-stone tier check');
  patched = replaceOnce(patched, NATIVE_ADVANCED_SUCCESS_RATE_42,
    MATCHED_ADVANCED_SUCCESS_RATE_42, '4.2 advanced enchant luck-stone tier check');
  patched = replaceOnce(patched, NATIVE_LUCK_STONE_PICKER_FILTER_42,
    MATCHED_LUCK_STONE_PICKER_FILTER_42, '4.2 enchant luck-stone picker filter');
  return patched;
}

module.exports = { patchEnchantLuckStoneClientBundle, patchEnchantLuckStoneClientBundle42 };
