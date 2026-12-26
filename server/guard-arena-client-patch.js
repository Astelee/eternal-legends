'use strict';

const AUTO_FIGHT_VISIBLE = String.raw`get isShowAutoFight(){let t;return!!cN.Instance.checkEnterCastle()&&(this.battleType,t=!0,t)}`;
const AUTO_FIGHT_HIDDEN_IN_GUARD_ARENA = String.raw`get isShowAutoFight(){if(this.battleType==TC.GUARD_CHALLENGE)return!1;let t;return!!cN.Instance.checkEnterCastle()&&(this.battleType,t=!0,t)}`;
const AUTO_FIGHT_ENABLED = String.raw`get isEnableAutoFight(){if(!c6.allowAutoFight)return!1;let t;return this.battleType,t=!0,t}`;
const AUTO_FIGHT_DISABLED_IN_GUARD_ARENA = String.raw`get isEnableAutoFight(){if(!c6.allowAutoFight||this.battleType==TC.GUARD_CHALLENGE)return!1;let t;return this.battleType,t=!0,t}`;

function applyGuardArenaGate(source, original, replacement, name) {
  const originalCount = source.split(original).length - 1;
  const replacementCount = source.split(replacement).length - 1;
  if (originalCount === 1 && replacementCount === 0) return source.replace(original, replacement);
  if (originalCount === 0 && replacementCount === 1) return source;
  throw new Error(`Expected one ${name} gate, found ${originalCount} original and ${replacementCount} patched`);
}

function patchGuardArenaClientBundle(source) {
  let contents = String(source);
  contents = applyGuardArenaGate(contents, AUTO_FIGHT_VISIBLE,
    AUTO_FIGHT_HIDDEN_IN_GUARD_ARENA, 'Guard Arena auto-fight visibility');
  contents = applyGuardArenaGate(contents, AUTO_FIGHT_ENABLED,
    AUTO_FIGHT_DISABLED_IN_GUARD_ARENA, 'Guard Arena auto-fight enable');
  return contents;
}

module.exports = { patchGuardArenaClientBundle };
