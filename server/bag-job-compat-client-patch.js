'use strict';

// Some legacy item rows arrive without a Job array. The release client assumes
// every equipment template has one while recalculating the inventory red dot,
// which can throw during home-scene startup and leave the UI dimmed.
const JOB_CHECK = 'static isJobFix(t,e,i){let s=e.Job;for(const e in s)if(s.hasOwnProperty(e)){let i=s[e];if(0==i||i==t.templateInfo.Job)return!0}return i&&a6.Instance.show(B.Instance.GetTranslation("bag.helper.GoodsCheck.command01")),!1}';
const SAFE_JOB_CHECK = 'static isJobFix(t,e,i){let s=Array.isArray(e.Job)?e.Job:[];if(!s.length)return!0;for(const e in s)if(s.hasOwnProperty(e)){let i=s[e];if(0==i||i==t.templateInfo.Job)return!0}return i&&a6.Instance.show(B.Instance.GetTranslation("bag.helper.GoodsCheck.command01")),!1}';

function patchBagJobCompatibilityClientBundle(source) {
  const contents = String(source);
  const occurrences = contents.split(JOB_CHECK).length - 1;
  const patchedOccurrences = contents.split(SAFE_JOB_CHECK).length - 1;
  if (occurrences === 0 && patchedOccurrences === 1) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one inventory equipment Job check, found ${occurrences}`);
  }
  return contents.replace(JOB_CHECK, SAFE_JOB_CHECK);
}

module.exports = { patchBagJobCompatibilityClientBundle };
