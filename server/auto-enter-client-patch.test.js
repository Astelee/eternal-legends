'use strict';

// Auto-enter the game from the client's start screen (WAN) and dispatch
// local-game-scene-ready when the castle scene starts
// (server/auto-enter-client-patch.js).
//
// The 4.2 bundle and the legacy (4.1.12) bundle use different minified
// identifiers ($It/ha/jo/J2 vs f_t/sa/Uo/G$), so the patch is verified
// against both.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { patchAutoEnterClientBundle } = require('./auto-enter-client-patch');

const BUNDLE_42_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);
const BUNDLE_LEGACY_PATH = path.join(
  __dirname, '..', 'js', 'bundle_release-ad60bfe795.js',
);

function checkPatchedBundle(bundlePath, label) {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchAutoEnterClientBundle(source);
  assert.notEqual(patched, source, `${label}: patch should change the bundle`);

  // Auto-enter: WAN + botão habilitado agenda onEnterGame; QQ Hall mantém
  // o comportamento original (30 s).
  assert.ok(
    patched.includes('this.objData&&this.objData.isWan&&this.btnEnterGame&&this.btnEnterGame.enabled'),
    `${label}: patched bundle should auto-enter for WAN when the Enter button is enabled`,
  );
  assert.ok(
    patched.includes('Laya.timer.once(600,this,this.onEnterGame)'),
    `${label}: patched bundle should schedule onEnterGame shortly after the server list loads`,
  );
  assert.ok(
    patched.includes('Laya.timer.once(3e4,this,this.onEnterGame)'),
    `${label}: patched bundle should keep the QQ Hall 30 s auto-enter`,
  );
  // O auto-enter original (só QQ Hall) não pode permanecer.
  assert.ok(
    !patched.includes('autoEnterGame(){$It.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}')
    && !patched.includes('autoEnterGame(){f_t.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}'),
    `${label}: patched bundle should not keep the QQ-Hall-only autoEnterGame`,
  );

  // Aviso de cena: entrar no castelo dispara local-game-scene-ready.
  assert.ok(
    patched.includes('window.dispatchEvent(new CustomEvent("local-game-scene-ready"))'),
    `${label}: patched bundle should dispatch local-game-scene-ready when the castle scene starts`,
  );

  // Idempotente: aplicar duas vezes é no-op na segunda.
  assert.equal(patchAutoEnterClientBundle(patched), patched, `${label}: patch must be idempotent`);

  // O bundle corrigido continua sendo JavaScript válido.
  new (require('node:vm').Script)(patched);
  return patched;
}

test('auto-enter patch works on the 4.2 bundle', () => {
  checkPatchedBundle(BUNDLE_42_PATH, '4.2');
});

test('auto-enter patch works on the legacy bundle', () => {
  checkPatchedBundle(BUNDLE_LEGACY_PATH, 'legacy');
});

test('auto-enter patch is a no-op when the anchors are absent', () => {
  assert.throws(
    () => patchAutoEnterClientBundle('var x = 1;'),
    /Could not find autoEnterGame/,
  );
});
