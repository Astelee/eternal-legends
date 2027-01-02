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

test('register button is installed on DebugLogin, not the server-selection LoginWnd', () => {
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
  assert.ok(DEBUG_LOGIN_INIT_PATCHED.includes('window.__elInstallNativeRegisterButton(this)'));
  assert.ok(LOGIN_WND_ADD_EVENT_PATCHED.includes('window.__elHidePlatformLabel(this)'));
  assert.ok(!LOGIN_WND_ADD_EVENT_PATCHED.includes('__elInstallLoginWndRegisterButton'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('window.__elInstallNativeRegisterButton=function(w)'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('button.title="Criar conta"'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('window.__elHidePlatformLabel(w)'));
  assert.ok(NATIVE_REGISTER_INSTALL.includes('button.onClick(w,w.__elRegisterClickDebugLogin)'));
  assert.ok(patched.includes('this.ITextPlatfrom.visible=!1'));
  assert.ok(patched.includes('child.name==="platformTitle"'));
  assert.equal(patchApkLoginFormClientBundle(patched), patched);
  new vm.Script(patched, { filename: 'bundle_release-6476d7123a.js' });
});

test('DebugLogin installer creates a native register button beside the login button and hides Plataforma', () => {
  const added = [];
  const makeButton = (kind) => ({
    kind, name: kind, title: '', enabled: false, width: 440, height: 64,
    x: 400, y: 300, scaleX: 1, scaleY: 1, visible: true, isDisposed: false,
    setSize(w, h) { this.width = w; this.height = h; },
    onClick(owner, callback) { this.callback = callback; },
    offClick() {}, dispose() {},
  });
  const base = makeButton('btnEnterGame');
  base.resourceURL = 'ui://pkg1btnEnter';
  const platformLabel = { name: 'platformTitle', text: 'Plataforma', visible: true, numChildren: 0 };
  const platformInput = { text: '1', visible: true, parent: { numChildren: 1, getChildAt: () => platformLabel } };
  const parent = { addChild(child) { if (!added.includes(child)) added.push(child); } };
  const w = {
    btnEnterGame: base, ITextPlatfrom: platformInput, contentPane: parent,
    numChildren: 1, getChildAt: () => platformLabel, loginGame() { this.didLogin = true; },
  };
  const sandbox = {
    window: {},
    fgui: { UIPackage: {
      createObjectFromURL: () => {
        const b = makeButton('clone');
        b.numChildren = 1;
        b.getChildAt = () => ({ x: 0, y: 0, width: 440, height: 64 });
        return b;
      },
      createObject: () => null, getById: () => null,
    } },
    console,
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.fgui = sandbox.fgui;
  sandbox.window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  sandbox.Laya = { timer: { once() {} } };
  sandbox.w = w;
  vm.createContext(sandbox);
  vm.runInContext(NATIVE_REGISTER_INSTALL, sandbox);
  vm.runInContext('window.__elInstallNativeRegisterButton(w)', sandbox);
  assert.equal(added.length, 1);
  assert.equal(added[0].title, 'Criar conta');
  assert.equal(platformInput.visible, false);
  assert.equal(platformLabel.visible, false);
  assert.equal(typeof w.__elRegisterClickDebugLogin, 'function');
  w.__elRegisterClickDebugLogin();
  assert.equal(w.didLogin, true);
});

test('patch rejects an unknown upstream bundle instead of serving a broken client', () => {
  assert.throws(
    () => patchApkLoginFormClientBundle('var x = 1;'),
    /Could not find the login scene entry/,
  );
});
