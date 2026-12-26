'use strict';

const EMPTY_HOLE_RESPONSE_CHECK = String.raw`null==i.tattooModel.holes){`;
const SAFE_HOLE_RESPONSE_CHECK = String.raw`!Array.isArray(i.tattooModel.holes)||i.tattooModel.holes.length<e.holeInfo.length){`;
const UNSAFE_TATTOO_LIMIT = String.raw`getTotalLimitTattooNum(){let t=0,e=this.getProtertyValueMaxByStep(this.coreStep);for(let i=0,s=this.holes.length;i<s;i++){this.holes[i].oldAddingValue>=e&&t++}return t}`;
const SAFE_TATTOO_LIMIT = String.raw`getTotalLimitTattooNum(){let t=0,e=this.getProtertyValueMaxByStep(this.coreStep),i=Array.isArray(this.holes)?this.holes:[];for(let s=0,n=i.length;s<n;s++){i[s]&&i[s].oldAddingValue>=e&&t++}return t}`;

function replaceExactlyOnce(contents, before, after, name) {
  if (contents.includes(after)) return contents;
  const occurrences = contents.split(before).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${name} anchor, found ${occurrences}`);
  }
  return contents.replace(before, after);
}

function patchTattooClientBundle(source) {
  let contents = String(source);
  contents = replaceExactlyOnce(contents, EMPTY_HOLE_RESPONSE_CHECK, SAFE_HOLE_RESPONSE_CHECK,
    'Dragon Tattoo initialization');
  contents = replaceExactlyOnce(contents, UNSAFE_TATTOO_LIMIT, SAFE_TATTOO_LIMIT,
    'Dragon Tattoo hole limit');
  return contents;
}

module.exports = { patchTattooClientBundle };
