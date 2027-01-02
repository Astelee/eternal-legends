'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchApkLoginFormClientBundle,
  API_BASE_URL,
  SCENE_ORIGINAL,
  SCENE_PATCHED,
  LOGIN_GAME_ORIGINAL,
  LOGIN_GAME_PATCHED,
  DEBUG_LOGIN_INIT_ORIGINAL,
  DEBUG_LOGIN_INIT_PATCHED,
  NATIVE_REGISTER_INSTALL,
} = require('./apk-login-form-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

function countOccurrences(contents, needle) {
  let count = 0;
  let index = -1;
  while ((index = contents.indexOf(needle, index + 1)) !== -1) count += 1;
  return count;
}

test('login uses only native FairyGUI controls and hides the complete platform row', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  assert.equal(countOccurrences(source, SCENE_ORIGINAL), 1);
  assert.equal(countOccurrences(source, DEBUG_LOGIN_INIT_ORIGINAL), 1);
  assert.equal(countOccurrences(source, LOGIN_GAME_ORIGINAL), 1);

  const patched = patchApkLoginFormClientBundle(source);
  assert.ok(patched.startsWith(NATIVE_REGISTER_INSTALL));
  assert.ok(patched.includes('this.ITextPlatfrom.text="1"'));
  assert.ok(patched.includes('this.ITextPlatfrom.visible=!1'));
  assert.ok(patched.includes('child.name==="platformTitle"'));
  assert.ok(patched.includes('(base.parent||w.contentPane||w).addChild(button)'));
  assert.ok(!patched.includes('w.addChild(button)'));
  assert.ok(patched.includes('createInstance()'));
  assert.ok(patched.includes('button.title="Criar conta"'));
  assert.ok(patched.includes(API_BASE_URL + '/api/auth/register'));
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('window.fetch("/api/auth/register"'));
  assert.ok(patched.includes(API_BASE_URL + '/api/auth/login'));
  assert.ok(!LOGIN_GAME_PATCHED.includes('window.fetch("/api/auth/login"'));
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('document.createElement'));
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('el-register-modal'));
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('position:fixed'));
  assert.equal(countOccurrences(patched, SCENE_PATCHED), 1);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_GAME_PATCHED), 1);
  assert.equal(patchApkLoginFormClientBundle(patched), patched);
  new vm.Script(patched, { filename: 'bundle_release-6476d7123a.js' });
});

test('native registration patch remains in the persistent 4.2 client chain', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = applyPersistentClientFixes(source, '4.2');
  assert.ok(patched.startsWith(NATIVE_REGISTER_INSTALL));
  assert.equal(countOccurrences(patched, SCENE_PATCHED), 1);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_GAME_PATCHED), 1);
  new vm.Script(patched, { filename: 'persistent-client-bundle.js' });
});

test('patch refuses an unknown upstream bundle instead of serving a broken client', () => {
  assert.throws(
    () => patchApkLoginFormClientBundle('var x = 1;'),
    /Could not find the login scene entry/,
  );
});
