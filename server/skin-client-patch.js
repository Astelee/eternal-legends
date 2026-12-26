'use strict';

const SKIN_EXPIRE_DATE_SETTER =
  'set expireDate(t){this._expireDate=t,+this.template.Time>0&&(this._expireTime=mo.parse(this._expireDate,"YYYY-MM-DD hh:mm:ss"))}';
const SKIN_EXPIRE_DATE_SETTER_WITH_MISSING_TEMPLATE_GUARD =
  'set expireDate(t){this._expireDate=t;const e=this.template;e&&+e.Time>0&&(this._expireTime=mo.parse(this._expireDate,"YYYY-MM-DD hh:mm:ss"))}';

function replaceUnique(source, before, after, label) {
  const occurrences = source.split(before).length - 1;
  const patchedOccurrences = source.split(after).length - 1;
  if (occurrences === 0 && patchedOccurrences === 1) return source;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label}, found ${occurrences}`);
  }
  return source.replace(before, after);
}

function patchSkinClientBundle(source) {
  return replaceUnique(String(source), SKIN_EXPIRE_DATE_SETTER,
    SKIN_EXPIRE_DATE_SETTER_WITH_MISSING_TEMPLATE_GUARD, 'Skin expiry template guard');
}

module.exports = { patchSkinClientBundle };
