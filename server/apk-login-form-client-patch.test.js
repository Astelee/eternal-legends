'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchApkLoginFormClientBundle,
  SCENE_ORIGINAL,
  SCENE_PATCHED,
  LOGIN_GAME_ORIGINAL,
  LOGIN_GAME_PATCHED,
  DEBUG_LOGIN_INIT_ORIGINAL,
  DEBUG_LOGIN_INIT_PATCHED,
  LOGIN_WND_ADD_EVENT_ORIGINAL,
  LOGIN_WND_ADD_EVENT_PATCHED,
  NATIVE_REGISTER_INSTALL,
} = require('./apk-login-form-client-patch');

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

test('bundle replaces platform/account/password rows with a native account-registration form', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  assert.equal(countOccurrences(source, SCENE_ORIGINAL), 1);
  assert.equal(countOccurrences(source, DEBUG_LOGIN_INIT_ORIGINAL), 1);
  assert.equal(countOccurrences(source, LOGIN_GAME_ORIGINAL), 1);
  assert.equal(countOccurrences(source, LOGIN_WND_ADD_EVENT_ORIGINAL), 2);

  const patched = patchApkLoginFormClientBundle(source);
  assert.ok(patched.startsWith(NATIVE_REGISTER_INSTALL));
  assert.equal(countOccurrences(patched, SCENE_PATCHED), 1);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_GAME_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_WND_ADD_EVENT_PATCHED), 2);
  assert.ok(DEBUG_LOGIN_INIT_PATCHED.includes('__elInstallAccountRegisterForm(this)'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('setPrompt(user,"Criar conta")'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('setPrompt(pass,"Senha")'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('setPrompt(repeat,"Repetir senha")'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('createObject("Login","Btn_Common")'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('buttonWidth=280,buttonHeight=64'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('oldButton.visible=false'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('submit.title="Criar conta"'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('/api/auth/register'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('/api/auth/login'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('isDebug:false'));
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('position:fixed'));
  assert.equal(patchApkLoginFormClientBundle(patched), patched);
  new vm.Script(patched, { filename: 'bundle_release-6476d7123a.js' });
});

test('form validates confirmation, registers, signs in, and opens server selection', async () => {
  const makeInput = (text) => {
    const label = { text, visible: true, numChildren: 0 };
    const parent = { numChildren: 1, getChildAt: () => label };
    return { text: '', promptText: '', visible: true, parent, label };
  };
  const user = makeInput('Plataforma');
  const pass = makeInput('Conta');
  const repeat = makeInput('Senha');
  const calls = [];
  const opened = [];
  const added = [];
  const oldButton = {
    x: 800, y: 400, width: 150, height: 150, visible: true, enabled: true,
    parent: { addChild(child) { added.push(child); } },
  };
  const w = {
    ITextPlatfrom: user,
    ITextAccount: pass,
    ITextPassword: repeat,
    btnEnterGame: oldButton,
    contentPane: { addChild(child) { added.push(child); } },
    checkSaveAccount: { visible: true },
    checkSavePwd: { visible: true },
  };
  const sandbox = {
    window: {},
    fgui: { UIPackage: { createObject(pkg, name) {
      assert.equal(pkg, 'Login');
      assert.equal(name, 'Btn_Common');
      return {
        title: '', name: '', enabled: false, visible: false, x: 0, y: 0,
        setSize(width, height) { this.width = width; this.height = height; },
        onClick(owner, handler) { this.handler = handler; },
      };
    } } },
    Va: { Instance: { show(message) { sandbox.lastMessage = message; } } },
    _0: { Instance: { open(...args) { opened.push(args); } } },
    Hht: { Login: 'Login' },
    Cn: { Instance: { setProperty() {} } },
    console,
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ token: 'session-token' }) };
  };
  vm.createContext(sandbox);
  vm.runInContext(NATIVE_REGISTER_INSTALL, sandbox);
  vm.runInContext('window.__elInstallAccountRegisterForm(w)', Object.assign(sandbox, { w }));

  assert.equal(user.promptText, 'Criar conta');
  assert.equal(pass.promptText, 'Senha');
  assert.equal(repeat.promptText, 'Repetir senha');
  assert.equal(user.visible, true);
  assert.equal(pass.displayAsPassword, true);
  assert.equal(repeat.displayAsPassword, true);
  assert.equal(user.label.text, 'Criar conta');
  assert.equal(pass.label.text, 'Senha');
  assert.equal(repeat.label.text, 'Repetir senha');
  assert.equal(w.checkSaveAccount.visible, false);
  assert.equal(w.checkSavePwd.visible, false);
  assert.equal(oldButton.visible, false);
  assert.equal(oldButton.enabled, false);
  assert.equal(added.length, 1);
  const button = w.__elRegisterAccountButton;
  assert.equal(button.title, 'Criar conta');
  assert.equal(button.width, 280);
  assert.equal(button.height, 64);
  assert.equal(button.visible, true);
  assert.equal(typeof button.handler, 'function');

  user.text = 'jogador123';
  pass.text = 'senha-forte-123';
  repeat.text = 'senha-diferente';
  await button.handler();
  assert.equal(calls.length, 0);
  assert.equal(sandbox.lastMessage, 'As senhas não coincidem.');

  repeat.text = 'senha-forte-123';
  await button.handler();
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/api\/auth\/register$/);
  assert.match(calls[1].url, /\/api\/auth\/login$/);
  assert.deepEqual(calls[0].body, { username: 'jogador123', password: 'senha-forte-123' });
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], 'Login');
  assert.equal(opened[0][1].user.user, 'jogador123');
  assert.equal(opened[0][1].isDebug, false);
});

test('patch refuses an unknown upstream bundle instead of serving a broken client', () => {
  assert.throws(
    () => patchApkLoginFormClientBundle('var x = 1;'),
    /Could not find the login scene entry/,
  );
});
