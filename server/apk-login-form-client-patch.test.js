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
  LOGIN_WND_ADD_EVENT_ORIGINAL,
  LOGIN_WND_ADD_EVENT_PATCHED,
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
  // createInstance() does not exist on FairyGUI GButton: the installer must
  // not depend on it. It creates the button via UIPackage and falls back to
  // createObject(pkg, res), pkg.createObject by package id, and finally a
  // bare GButton skinned from base via packageItem + constructFromResource().
  // It reports which path succeeded (or failed) instead of returning
  // silently. (The game's own bundle code still contains createInstance()
  // elsewhere; the assertion is on the installer, not the whole bundle.)
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('createInstance()'));
  assert.ok(patched.includes('fgui.UIPackage.createObjectFromURL'));
  assert.ok(patched.includes('fgui.UIPackage.createObject('));
  assert.ok(patched.includes('fgui.UIPackage.getById'));
  assert.ok(patched.includes('new fgui.GButton()'));
  assert.ok(patched.includes('constructFromResource'));
  assert.ok(patched.includes('window.__elRegisterButtonStatus'));
  assert.ok(patched.includes('/clientlog'));
  // The button creation is shared by both windows through one helper.
  assert.ok(patched.includes('window.__elCreateButtonFrom=function'));
  // The first screen (LoginWnd / LoginWndOS) gets its own installer: it
  // creates "Criar conta" from btnEnterGame (a real FUI button, so the
  // clone is a proper button), places it beside btnLoginGame ("Logar"),
  // opens the DebugLogin form on click, and renames the "Plataforma"
  // label to "Eternal Legends".
  assert.ok(patched.includes('window.__elInstallLoginWndRegisterButton=function'));
  assert.ok(patched.includes('btnLoginGame'));
  assert.ok(patched.includes('__elInstallLoginWndRegisterButton'));
  assert.ok(patched.includes('Eternal Legends'));
  // The register button lives ONLY on the first screen: the DebugLogin
  // init must not install one (Diego: it appeared there giant, and the
  // second screen must not have it at all).
  assert.ok(!DEBUG_LOGIN_INIT_PATCHED.includes('__elInstallNativeRegisterButton'));
  assert.equal(countOccurrences(patched, LOGIN_WND_ADD_EVENT_PATCHED), 2);
  // The two buttons stay where the original button was (its own x), instead
  // of being centered over the login form.
  assert.ok(patched.includes('originalX=base.x'));
  assert.ok(patched.includes('button.x=originalX+buttonWidth+gap'));
  assert.ok(!patched.includes('start=Math.max(0,(w.width-total)/2)'));
  // The platform label is hidden by name, by its "Plataforma" text, and as a
  // sibling of the platform input, so it hides even when the runtime name
  // differs from the three known names.
  assert.ok(patched.includes('==="Plataforma"'));
  assert.ok(patched.includes('root.ITextPlatfrom'));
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

test('debug-login register installer is a no-op: no button on the second screen', () => {
  // The DebugLogin "Criar conta" button is removed by Diego's order: it
  // must live only on the first screen. The installer is now a no-op so
  // no code path can put a button on the second screen again, even if an
  // old call survives somewhere.
  const added = [];
  const makeButton = (kind) => ({
    kind, title: '', enabled: false, width: 200, height: 60,
    isDisposed: false,
    setSize(w, h) { this.width = w; this.height = h; },
    onClick() {}, offClick() {}, dispose() {},
  });
  const base = makeButton('base');
  base.x = 1500; base.y = 100;
  const w = {
    width: 1920, btnEnterGame: base,
    contentPane: { addChild(child) { added.push(child); } },
    ITextAccount: { text: '' }, ITextPassword: { text: '' },
    loginGame() {},
  };
  const sandbox = {
    window: {}, fgui: { UIPackage: { createObjectFromURL: () => null, createObject: () => null, getById: () => null } },
    Va: { Instance: { show() {} } }, console,
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.fgui = sandbox.fgui;
  sandbox.window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  sandbox.w = w;
  vm.createContext(sandbox);
  vm.runInContext(NATIVE_REGISTER_INSTALL, sandbox);
  vm.runInContext('window.__elInstallNativeRegisterButton(w)', sandbox, { filename: 'install.js' });
  assert.equal(added.length, 0);
  assert.equal(sandbox.window.__elRegisterButtonStatus, 'disabled');
  assert.equal(base.x, 1500);
  assert.equal(base.width, 200);
  assert.equal(typeof w.__elRegisterClick, 'undefined');
});

test('login-window installer clones Logar, opens DebugLogin, renames Plataforma', () => {
  // Execute the LoginWnd installer in a VM with mocked FairyGUI objects.
  // It must create "Criar conta" from btnEnterGame (a real FUI button
  // with package info, so the clone is a proper button), place it beside
  // btnLoginGame ("Logar"), open the DebugLogin form on click, and rename
  // the "Plataforma" label to "Eternal Legends" — the first screen never
  // had these before. Cloning from the runtime-built "Logar" button
  // produced a giant unclickable panel, so it is only the position
  // target now, never the clone source.
  const added = [];
  const makeButton = (kind) => ({
    kind,
    title: '',
    enabled: false,
    width: 200,
    height: 60,
    scaleX: 1,
    scaleY: 1,
    isDisposed: false,
    visible: true,
    setSize(w, h) { this.width = w; this.height = h; },
    onClick() {},
    offClick() {},
    dispose() {},
  });
  const btnLoginGame = makeButton('btnLoginGame');
  btnLoginGame.resourceURL = 'ui://pkg1btnLogin';
  btnLoginGame.packageItem = null;
  btnLoginGame.x = 1200;
  btnLoginGame.y = 400;
  // Before layout the buttons still carry their FUI design size
  // (the "Logar" button reads 1178x189) — the size that made the
  // "Criar conta" button 585x189 on the live client.
  btnLoginGame.width = 1178;
  btnLoginGame.height = 189;
  const btnEnterGame = makeButton('btnEnterGame');
  btnEnterGame.resourceURL = 'ui://pkg1btnEnter';
  btnEnterGame.packageItem = null;
  btnEnterGame.x = 1400;
  btnEnterGame.y = 400;
  const platformLabel = { name: 'platformTitle', text: 'Plataforma', visible: true, numChildren: 0 };
  const parent = { addChild(child) { if (!added.includes(child)) added.push(child); } };
  const w = {
    width: 1920,
    btnLoginGame,
    btnEnterGame,
    contentPane: parent,
    numChildren: 1,
    getChildAt: () => platformLabel,
  };
  let openedDebugLogin = false;
  const sandbox = {
    window: {},
    fgui: {
      UIPackage: {
        createObjectFromURL: (url) => {
          if (url !== 'ui://pkg1btnEnter') return null;
          const b = makeButton('from-url');
          // The background image overflows the component's logical size
          // (200x60) — the visual is 800x240. The scale must shrink the
          // whole visual, not just the logical box.
          b.numChildren = 1;
          b.getChildAt = () => ({ x: 0, y: 0, width: 800, height: 240 });
          return b;
        },
        createObject: () => null,
        getById: () => null,
      },
    },
    Va: { Instance: { show() {} } },
    console,
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.fgui = sandbox.fgui;
  sandbox.window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  sandbox.w = w;
  sandbox.openDebugLogin = () => { openedDebugLogin = true; };
  // Capture the deferred placement instead of running it: the
  // installer waits for the window layout before placing the button.
  let deferredPlace = null;
  sandbox.Laya = { timer: { once: (ms, target, fn) => { deferredPlace = fn; } } };
  vm.createContext(sandbox);
  vm.runInContext(NATIVE_REGISTER_INSTALL, sandbox);
  vm.runInContext('window.__elInstallLoginWndRegisterButton(w, openDebugLogin)', sandbox, { filename: 'install-loginwnd.js' });
  // Placed immediately, synchronously: build 94 placed it only on a
  // deferred timer and the button never appeared on the live client.
  // The FUI design size (1178x189) is capped to the 440x64 row, so
  // the immediate placement is already the right size (216x64).
  assert.equal(typeof deferredPlace, 'function');
  assert.equal(added.length, 1);
  assert.equal(added[0].title, 'Criar conta');
  assert.equal(btnLoginGame.width, 216);
  assert.equal(btnLoginGame.x, 1200);
  assert.equal(added[0].x, 1200 + 216 + 8);
  // The layout runs: the "Logar" button now has its real on-screen
  // size (440x64). The deferred re-placement refines the button to
  // the same row — and does not duplicate it.
  btnLoginGame.width = 440;
  btnLoginGame.height = 64;
  deferredPlace();
  assert.equal(added.length, 1);
  assert.equal(btnLoginGame.width, 216);
  assert.equal(added[0].y, 400);
  // The new button is scaled to the split size (216x64) from its full
  // visual extent (800x240), not its logical size — scaling by the
  // logical size would leave the 800px-wide image giant on screen.
  // With the FUI design size (1178x189) the cap would have forced the
  // same 216x64 row instead of a 585x189 button.
  assert.equal(added[0].scaleX, 216 / 800);
  assert.equal(added[0].scaleY, 64 / 240);
  assert.equal(platformLabel.text, 'Eternal Legends');
  // Clicking the new button opens the DebugLogin form.
  assert.equal(typeof w.__elRegisterClickLoginWnd, 'function');
  w.__elRegisterClickLoginWnd();
  assert.equal(openedDebugLogin, true);
});

test('login-window installer creates the button by component name when the base has no package info', () => {
  // Regression: on the live client the LoginWnd "Logar" button is built
  // at runtime, so it has no resourceURL and no packageItem — all four
  // creation paths failed and the client reported "create-failed".
  // The installer must fall back to creating a fresh button from the
  // Login package by component name (LoginAccountBtn / Btn_Enter).
  const added = [];
  const makeButton = (kind) => ({
    kind,
    name: kind,
    title: '',
    enabled: false,
    width: 200,
    height: 60,
    isDisposed: false,
    visible: true,
    setSize(w, h) { this.width = w; this.height = h; },
    onClick() {},
    offClick() {},
    dispose() {},
  });
  const btnLoginGame = makeButton('btnLoginGame');
  btnLoginGame.resourceURL = null;
  btnLoginGame.packageItem = null;
  btnLoginGame.x = 1200;
  btnLoginGame.y = 400;
  const btnEnterGame = makeButton('btnEnterGame');
  btnEnterGame.resourceURL = null;
  btnEnterGame.packageItem = null;
  btnEnterGame.x = 1400;
  btnEnterGame.y = 400;
  const parent = { addChild(child) { if (!added.includes(child)) added.push(child); } };
  const w = {
    width: 1920,
    btnLoginGame,
    btnEnterGame,
    contentPane: parent,
    numChildren: 0,
    getChildAt: () => null,
  };
  let openedDebugLogin = false;
  const sandbox = {
    window: {},
    fgui: {
      UIPackage: {
        createObjectFromURL: () => null,
        createObject: (pkgName, resName) => (
          pkgName === 'Login' && resName === 'Btn_Common' ? makeButton('from-Btn_Common')
            : pkgName === 'Login' && resName === 'LoginAccountBtn' ? makeButton('from-LoginAccountBtn') : null
        ),
        getById: () => null,
      },
    },
    Va: { Instance: { show() {} } },
    console,
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.fgui = sandbox.fgui;
  sandbox.window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  sandbox.w = w;
  sandbox.openDebugLogin = () => { openedDebugLogin = true; };
  let deferredPlace = null;
  sandbox.Laya = { timer: { once: (ms, target, fn) => { deferredPlace = fn; } } };
  vm.createContext(sandbox);
  vm.runInContext(NATIVE_REGISTER_INSTALL, sandbox);
  vm.runInContext('window.__elInstallLoginWndRegisterButton(w, openDebugLogin)', sandbox, { filename: 'install-loginwnd-by-name.js' });
  assert.equal(typeof deferredPlace, 'function');
  // Placed synchronously already; the deferred re-placement must not
  // duplicate it.
  assert.equal(added.length, 1);
  deferredPlace();
  assert.equal(added.length, 1);
  assert.equal(added[0].title, 'Criar conta');
  // Btn_Common is tried first now: it is the generic button, so it is
  // the right size, while LoginAccountBtn rendered giant.
  assert.equal(added[0].kind, 'from-Btn_Common');
  assert.equal(btnLoginGame.width, 110);
  assert.equal(btnLoginGame.x, 1200);
  assert.equal(added[0].x, 1200 + 110 + 8);
  assert.equal(added[0].y, 400);
  // The installer finishes by reporting the Plataforma rename (which
  // overwrites the "installed" status), so the button itself — not the
  // final status — proves the by-name creation path ran.
  w.__elRegisterClickLoginWnd();
  assert.equal(openedDebugLogin, true);
});

test('patch refuses an unknown upstream bundle instead of serving a broken client', () => {
  assert.throws(
    () => patchApkLoginFormClientBundle('var x = 1;'),
    /Could not find the login scene entry/,
  );
});
