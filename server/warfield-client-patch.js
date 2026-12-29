'use strict';

// Warfield (Campo de Batalha) client patch — lower the Battlefield level gate.
//
// The client gates the Battlefield (Arena) card at level 30: the system-open
// enum carries `RVR = 30` (`ar.RVR = 30` in the 4.2 bundle family,
// `cr.RVR = 30` in the legacy family), and below that level the Arena card
// shows locked ("opens at level 30") and tapping it only shows the level
// message. A new character — the Termux Dex is level 5 — therefore never
// sees a way into the Battlefield at all.
//
// The local Warfield is implemented server-side (server/warfield.js):
// one free attempt per day against a bot opponent scaled to the player's
// own battle power, settled with the configured honor rewards. That
// implementation works at any grade — the bracket lookup falls back to the
// first bracket below 30 and the bot is generated at the player's own
// grade — so the level-30 gate is the only thing standing between a new
// character and the mode. This patch lowers the gate to 1 in the served
// bundle, the same precedent as the quest-100 fix, which shows bot cities
// below level 15.
//
// `RVR=30` occurs exactly once in each bundle (verified across all four
// served bundles and the official 4.2.1.0 bundle), so the replacement is
// a unique string swap, checked by count. The official schedule gate
// (Battlefield only open 13:00-23:20) needs no patch: the client only uses
// the schedule to display which session is nearest, and the enter flow
// only checks the attempt count.

const WARFIELD_MARKER = '__elWarfieldPatched';

function patchWarfieldClientBundle(source) {
  if (typeof source !== 'string' || !source) {
    throw new Error('Warfield patch needs a non-empty bundle string');
  }
  if (source.includes(WARFIELD_MARKER)) return source;

  const original = 'RVR=30';
  const patched = 'RVR=1';
  let count = 0;
  let result = source;
  let index = result.indexOf(original);
  while (index !== -1) {
    result = result.slice(0, index) + patched + result.slice(index + original.length);
    count += 1;
    index = result.indexOf(original, index + patched.length);
  }
  if (count !== 1) {
    throw new Error(`Expected exactly 1 RVR=30 to patch, found ${count}`);
  }
  return result + `\n// ${WARFIELD_MARKER}\n`;
}

module.exports = { patchWarfieldClientBundle };
