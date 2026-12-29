'use strict';

// Auto-fight (AFK) client patch — the server is the single source of truth.
//
// The AFK mode lived in three places that disagreed: (1) the server's
// persisted `account.gameState.autoFightMode`; (2) the client's localStorage
// `autoFightSetting<userId>`; (3) the ongoing battle's `battle.autoFightMode`.
// Two client behaviours made AFK re-enable itself after the player turned
// it off:
//
// 1. `initAutoFight(t)` — when the server sent `attackModel = 0` (AFK off),
//    the client IGNORED the 0 and substituted the locally saved value
//    (`if (0 === t) { const e = getAutoFightSetting(); null != e && (t = e) }`),
//    then re-sent that local value to the server, re-writing it. So turning
//    AFK off saved locally 14 (runes+pets+talents sub-flags) while the
//    server got 0; the next fight the server sent 0, the client swapped in
//    14 and re-sent 14, and AFK was back on.
// 2. `setAutoFight(0)` — turning AFK off left the sub-flags
//    (runes/pets/talents) set, so `persistAutoFightSetting()` still saved
//    a non-zero bitmask (14) to localStorage.
//
// This patch makes the server authoritative:
// 1. `initAutoFight` always persists the server's value
//    (`setAutoFightSetting(t)`) and applies it — a server 0 stays 0 and
//    clears the stale local value. The local-override branch is gone.
// 2. `setAutoFight(0)` zeroes all four flags (fight + runes + pets +
//    talents) before persisting, so the saved local value is 0 too.
//
// The maze+hangup force-on (hangup mode deliberately auto-fights) is kept:
// it is a deliberate feature, not the bug. Turning AFK on still works
// exactly as before for players who want it.

const AUTO_FIGHT_MARKER = '__elAutoFightPatched';

// Minified identifiers per bundle family.
const VARIANTS = [
  {
    name: '4.2',
    settingsManager: 'Cn',
    autoFightEnum: 'S7',
    log: 'igt',
    level: 'LV',
  },
  {
    name: 'legacy',
    settingsManager: 'mn',
    autoFightEnum: 'c6',
    log: 'y_t',
    level: 'Xl',
  },
];

// The client-console-english patch runs before this one in both serving
// chains and translates the two Chinese log strings in these methods, so
// the anchor must match either the raw Chinese or the translated English
// text — the patch detects which one is present and preserves it.
const INIT_LOG_TEXTS = ['自动战斗初始值==', 'Auto-battle initial value=='];
const SET_LOG_TEXTS = [
  '自动战斗返回2  this._autoFightFlag=',
  'Auto-battle result 2  this._autoFightFlag=',
];

function initAutoFightOriginal(v, initLog) {
  return `initAutoFight(t){const e=t;if(0===t){const e=${v.settingsManager}.Instance.getAutoFightSetting();null!=e&&(t=e)}else ${v.settingsManager}.Instance.setAutoFightSetting(t);this.applyAutoFightParam(t),${v.log}.info("${initLog}",this._autoFightFlag),${v.autoFightEnum}.allowAutoFight?${v.level}.inMazeFlag&&${v.level}.isHangUp&&this._autoFightFlag!=${v.autoFightEnum}.AUTO_FIGHT?this.setAutoFight(${v.autoFightEnum}.AUTO_FIGHT):t!==e&&this.sendAutoFightToServer():this.setAutoFight(${v.autoFightEnum}.CANCEL_AUTO_FIGHT,!1)}`;
}

function initAutoFightPatched(v, initLog) {
  return `initAutoFight(t){${v.settingsManager}.Instance.setAutoFightSetting(t);this.applyAutoFightParam(t),${v.log}.info("${initLog}",this._autoFightFlag),${v.autoFightEnum}.allowAutoFight?${v.level}.inMazeFlag&&${v.level}.isHangUp&&this._autoFightFlag!=${v.autoFightEnum}.AUTO_FIGHT?this.setAutoFight(${v.autoFightEnum}.AUTO_FIGHT):0:this.setAutoFight(${v.autoFightEnum}.CANCEL_AUTO_FIGHT,!1)}`;
}

function setAutoFightOriginal(v, setLog) {
  return `setAutoFight(t,e=!0){this._autoFightFlag!=t?(this._autoFightFlag=t,${v.level}.inMazeFlag&&${v.level}.isHangUp&&this._autoFightFlag!=${v.autoFightEnum}.AUTO_FIGHT&&(${v.level}.isHangUp=!1),e&&this.persistAutoFightSetting(),this.sendAutoFightToServer()):${v.log}.info("${setLog}",this._autoFightFlag)}`;
}

function setAutoFightPatched(v, setLog) {
  return `setAutoFight(t,e=!0){this._autoFightFlag!=t?(this._autoFightFlag=t,0===t&&(this._autoRuneFlag=0,this._autopetFlag=0,this._autoTalentFlag=0),${v.level}.inMazeFlag&&${v.level}.isHangUp&&this._autoFightFlag!=${v.autoFightEnum}.AUTO_FIGHT&&(${v.level}.isHangUp=!1),e&&this.persistAutoFightSetting(),this.sendAutoFightToServer()):${v.log}.info("${setLog}",this._autoFightFlag)}`;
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

function patchAutoFightClientBundle(source) {
  if (typeof source !== 'string' || !source) {
    throw new Error('Auto-fight patch needs a non-empty bundle string');
  }
  if (source.includes(AUTO_FIGHT_MARKER)) return source;

  // Detect the bundle family and which log language it carries (raw
  // Chinese, or English after the console-english patch ran first).
  let variant = null;
  let initLog = null;
  let setLog = null;
  for (const candidate of VARIANTS) {
    for (const candidateInitLog of INIT_LOG_TEXTS) {
      if (source.includes(initAutoFightOriginal(candidate, candidateInitLog))) {
        variant = candidate;
        initLog = candidateInitLog;
        break;
      }
    }
    if (variant) break;
  }
  if (!variant) {
    throw new Error('Could not find initAutoFight in the client bundle');
  }
  for (const candidateSetLog of SET_LOG_TEXTS) {
    if (source.includes(setAutoFightOriginal(variant, candidateSetLog))) {
      setLog = candidateSetLog;
      break;
    }
  }
  if (!setLog) {
    throw new Error('Could not find setAutoFight in the client bundle');
  }

  const init = patchAll(source, initAutoFightOriginal(variant, initLog), initAutoFightPatched(variant, initLog));
  if (init.count !== 1) {
    throw new Error(`Expected exactly 1 initAutoFight to patch, found ${init.count}`);
  }
  const set = patchAll(init.result, setAutoFightOriginal(variant, setLog), setAutoFightPatched(variant, setLog));
  if (set.count !== 1) {
    throw new Error(`Expected exactly 1 setAutoFight to patch, found ${set.count}`);
  }
  return set.result + `\n// ${AUTO_FIGHT_MARKER} (${variant.name})\n`;
}

module.exports = { patchAutoFightClientBundle };
