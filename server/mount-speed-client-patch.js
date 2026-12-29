'use strict';

// Mount movement speed client patch.
//
// The client displays the mount speed bonus in the Stables panel
// ("Velocidade de Movimento + 60%") but never applies it: `speedAdd`
// (`20 + 10 * Math.ceil(grade / 2)`) is only used for the panel text, and
// the character keeps walking at the base speed. This patch makes the bonus
// real, using the same formula the client already shows:
//   grade 1-2 -> +30%, grade 3-4 -> +40%, grade 5-6 -> +50%,
//   grade 7-8 -> +60% (max). On foot the speed stays the base speed.
//
// How it works (two hooks, both local-hero-only):
// 1. `getMoveSpeed` — the helper the client already uses to set the speed
//    of every army avatar at creation and on showAvatar. When the role is
//    the local player's army, it returns the base speed (7) scaled by
//    `speedAdd` when a mount is equipped, and the base speed when not
//    riding. Other players fall through to the original formula, so their
//    speed is untouched. Any failure falls back to the original formula.
// 2. `__onMountInfoUpdate` — after the mount manager applies a mount
//    update (mount/switch mount, train grade-up), the patch re-applies the
//    (patched) `getMoveSpeed` to the current map's self army view, so the
//    speed changes immediately without re-creating the avatar. Heavily
//    guarded: it never throws into the mount update.
//
// The 4.2 and legacy bundles use different minified identifiers, so the
// patch carries one variant per bundle family and detects which one is
// present. The live game uses 4.2.1.0; legacy is covered the same way.

const MOUNT_SPEED_MARKER = '__elMountSpeedPatched';

// Minified identifiers per bundle family.
const VARIANTS = [
  {
    name: '4.2',
    speedClass: 'fB',
    mountEnum: 'Mp',
    mountManager: 'Jp',
    playerManager: 'g3',
    playerModel: 'J2',
    mapManager: 'W7',
    readBodyType: 'jp',
    propertyEnum: 'Bp',
  },
  {
    name: 'legacy',
    speedClass: 'YN',
    mountEnum: 'Xp',
    mountManager: 'dm',
    playerManager: 'n0',
    playerModel: 'G$',
    mapManager: 'b6',
    readBodyType: 'nm',
    propertyEnum: 'Qp',
  },
];

function getMoveSpeedOriginal(v) {
  return `class ${v.speedClass}{static getMoveSpeed(t=null){var e=7;return t&&(t.mountTemplate?t.mountTemplate.MountType==${v.mountEnum}.NORMAL?(e=8+Math.ceil(t.mountGrade/2),e=Math.min(11,e)):(e=8+Math.ceil(t.mountGrade/2)+parseInt((t.mountTemplate.Speed/10).toString()),e=Math.min(11,e)):e=7),e}}`;
}

function getMoveSpeedPatched(v) {
  return `class ${v.speedClass}{static getMoveSpeed(t=null){var e=7;try{var __s=t&&(t===${v.playerManager}.Instance.army||(t.userId!=null&&${v.playerModel}.Instance.currentPlayerModel&&${v.playerModel}.Instance.currentPlayerModel.playerInfo&&t.userId===${v.playerModel}.Instance.currentPlayerModel.playerInfo.userId));if(__s&&typeof ${v.mountManager}!=="undefined"&&${v.mountManager}.Instance&&${v.mountManager}.Instance.mountInfo){var __m=${v.mountManager}.Instance.mountInfo;return __m.templateId>0?Math.round(7*(1+__m.speedAdd/100)*100)/100:7}}catch(__e){}return t&&(t.mountTemplate?t.mountTemplate.MountType==${v.mountEnum}.NORMAL?(e=8+Math.ceil(t.mountGrade/2),e=Math.min(11,e)):(e=8+Math.ceil(t.mountGrade/2)+parseInt((t.mountTemplate.Speed/10).toString()),e=Math.min(11,e)):e=7),e}}`;
}

function mountInfoUpdateOriginal(v) {
  return `__onMountInfoUpdate(t){let e=t.readBody(${v.readBodyType});var i;this._mountInfo.templateId=e.mountTempId,this._mountInfo.growExp=e.mountTotalGp,this._mountInfo.propertyGradeMax=e.levelMax,this._mountInfo.discount=e.discount,(i=this._mountInfo.getProperty(${v.propertyEnum}.STRENGTH)).addition=e.power,i.propGp=e.powerGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.INTELLECT)).addition=e.intellect,i.propGp=e.intellectGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.STAMINA)).addition=e.physique,i.propGp=e.physiqueGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.ARMOR)).addition=e.agility,i.propGp=e.agilityGp,this._mountInfo.dispatchChangeEvent()}`;
}

function mountInfoUpdatePatched(v) {
  return `__onMountInfoUpdate(t){let e=t.readBody(${v.readBodyType});var i;this._mountInfo.templateId=e.mountTempId,this._mountInfo.growExp=e.mountTotalGp,this._mountInfo.propertyGradeMax=e.levelMax,this._mountInfo.discount=e.discount,(i=this._mountInfo.getProperty(${v.propertyEnum}.STRENGTH)).addition=e.power,i.propGp=e.powerGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.INTELLECT)).addition=e.intellect,i.propGp=e.intellectGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.STAMINA)).addition=e.physique,i.propGp=e.physiqueGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.ARMOR)).addition=e.agility,i.propGp=e.agilityGp,this._mountInfo.dispatchChangeEvent();try{var __v=${v.mapManager}.Instance.controller.getArmyView(${v.mapManager}.Instance.mapModel.selfMemberData);if(__v&&__v.info){__v.info.speed=${v.speedClass}.getMoveSpeed(${v.playerManager}.Instance.army)}}catch(__e){}}`;
}

function patchAll(source, original, patched) {
  let count = 0;
  let result = source;
  let index = result.indexOf(original);
  while (index !== -1) {
    result = result.slice(0, index) + patched + result.slice(index + original.length);
    count += 1;
    index = result.indexOf(original, index + patched.length);
  }
  return { result, count };
}

function patchMountSpeedClientBundle(source) {
  if (typeof source !== 'string' || !source) {
    throw new Error('Mount speed patch needs a non-empty bundle string');
  }
  if (source.includes(MOUNT_SPEED_MARKER)) return source;

  const variant = VARIANTS.find((v) => source.includes(getMoveSpeedOriginal(v)));
  if (!variant) {
    throw new Error('Could not find getMoveSpeed in the client bundle');
  }
  if (!source.includes(mountInfoUpdateOriginal(variant))) {
    throw new Error('Could not find __onMountInfoUpdate in the client bundle');
  }

  const speed = patchAll(source, getMoveSpeedOriginal(variant), getMoveSpeedPatched(variant));
  if (speed.count !== 1) {
    throw new Error(`Expected exactly 1 getMoveSpeed to patch, found ${speed.count}`);
  }
  const update = patchAll(speed.result, mountInfoUpdateOriginal(variant), mountInfoUpdatePatched(variant));
  if (update.count !== 1) {
    throw new Error(`Expected exactly 1 __onMountInfoUpdate to patch, found ${update.count}`);
  }
  return update.result + `\n// ${MOUNT_SPEED_MARKER} (${variant.name})\n`;
}

module.exports = { patchMountSpeedClientBundle };
