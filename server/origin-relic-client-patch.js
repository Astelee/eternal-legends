'use strict';

// The 4.2 release data incorrectly marks Origin Relic (SystemID 10109) as
// visible at level 999 even though the feature and server operations unlock at
// level 70. Its English row also lacks the derived IconNameLang on this client.
// Return a corrected view of that one system row wherever the client checks
// feature availability, chooses a level-gated button, or draws its label.
const SYSTEM_OPEN_ACCESSOR_OLD = `getOneSystemOpenCfg(t){return JIt.Instance.getTemplateByID(VIt.t_s_systemopen,t)}`;
const SYSTEM_OPEN_ACCESSOR_NEW = `getOneSystemOpenCfg(t){const e=JIt.Instance.getTemplateByID(VIt.t_s_systemopen,t);return e&&Number(e.SystemID)===10109?Object.assign({},e,{ShowGrades:Number(e.ShowGrades)>Number(e.Grades)?Number(e.Grades):Number(e.ShowGrades),IconNameLang:String(e.IconNameLang||e.IconName_en||"Origin Relic")}):e}`;

function patchOriginRelicVisibility(source) {
  const bundle = String(source || '');
  if (bundle.includes(SYSTEM_OPEN_ACCESSOR_NEW)) return bundle;
  const occurrences = bundle.split(SYSTEM_OPEN_ACCESSOR_OLD).length - 1;
  if (occurrences !== 1) {
    throw new Error(`expected one system-open config accessor, found ${occurrences}`);
  }
  return bundle.replace(SYSTEM_OPEN_ACCESSOR_OLD, SYSTEM_OPEN_ACCESSOR_NEW);
}

module.exports = { patchOriginRelicVisibility };