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
  // createInstance() does not exist on FairyGUI GButton: the installer must
  // not depend on it. It creates the button via UIPackage and falls back to
  // createObject(pkg, res) and finally new fgui.GButton(), and it reports
  // which path succeeded (or failed) instead of returning silently.
  // (The game's own bundle code still contains createInstance() elsewhere;
  // the assertion is on the installer, not the whole patched bundle.)
  assert.ok(!NATIVE_REGISTER_INSTALL.includes('createInstance()'));
  assert.ok(patched.includes('fgui.UIPackage.createObjectFromURL'));
  assert.ok(patched.includes('fgui.UIPackage.createObject('));
  assert.ok(patched.includes('new fgui.GButton()'));
  assert.ok(patched.includes('window.__elRegisterButtonStatus'));
  assert.ok(patched.includes('/clientlog'));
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

test('native register installer creates the button without createInstance', () => {
  // Execute the installer in a VM with mocked FairyGUI objects: a GButton-like
  // with NO createInstance, resourceURL returning a URL, and resourceURL
  // returning null. This proves each creation path instead of only checking
  // strings, which is how the broken createInstance() call shipped.
  function runInstaller({ resourceURL, packageItem, withGButton }) {
    const added = [];
    const makeButton = (kind) => ({
      kind,
      title: '',
      enabled: false,
      width: 200,
      height: 60,
      isDisposed: false,
      setSize(w, h) { this.width = w; this.height = h; },
      onClick() {},
      offClick() {},
      dispose() {},
    });
    const base = makeButton('base');
    base.resourceURL = resourceURL;
    base.packageItem = packageItem;
    base.x = 0;
    base.y = 100;
    const parent = { addChild(child) { added.push(child); } };
    const w = {
      width: 800,
      btnEnterGame: base,
      contentPane: parent,
      ITextAccount: { text: '' },
      ITextPassword: { text: '' },
      loginGame() {},
    };
    const sandbox = {
      window: {},
      fgui: {
        UIPackage: {
          createObjectFromURL: (url) => (url === 'ui://pkg1btn1' ? makeButton('from-url') : null),
          createObject: (pkgName, resName) => (
            pkgName === 'Login' && resName === 'btnEnterGame' ? makeButton('from-pkg-res') : null
          ),
        },
      },
      Va: { Instance: { show() {} } },
      console,
    };
    if (withGButton) {
      sandbox.fgui.GButton = class {
        constructor() {
          const b = makeButton('new-GButton');
          Object.assign(this, b);
        }
      };
    }
    sandbox.window.window = sandbox.window;
    sandbox.window.fgui = sandbox.fgui;
    sandbox.window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    sandbox.w = w;
    vm.createContext(sandbox);
    vm.runInContext(NATIVE_REGISTER_INSTALL, sandbox);
    vm.runInContext('window.__elInstallNativeRegisterButton(w)', sandbox, { filename: 'install.js' });
    return { added, base, w, status: sandbox.window.__elRegisterButtonStatus, error: sandbox.window.__elRegisterButtonError };
  }

  // Path 1: resourceURL set -> createObjectFromURL.
  const viaUrl = runInstaller({ resourceURL: 'ui://pkg1btn1', packageItem: null, withGButton: true });
  assert.equal(viaUrl.status, 'installed');
  assert.equal(viaUrl.added.length, 1);
  assert.equal(viaUrl.added[0].title, 'Criar conta');
  assert.equal(viaUrl.base.width, 110); // max(110, floor((200 - 8) / 2))

  // Path 2: resourceURL null, packageItem set -> createObject(pkg, res).
  const viaPkg = runInstaller({
    resourceURL: null,
    packageItem: { owner: { name: 'Login' }, name: 'btnEnterGame' },
    withGButton: true,
  });
  assert.equal(viaPkg.status, 'installed');
  assert.equal(viaPkg.added.length, 1);
  assert.equal(viaPkg.added[0].title, 'Criar conta');

  // Path 3: neither -> new fgui.GButton().
  const viaNew = runInstaller({ resourceURL: null, packageItem: null, withGButton: true });
  assert.equal(viaNew.status, 'installed');
  assert.equal(viaNew.added.length, 1);
  assert.equal(viaNew.added[0].title, 'Criar conta');

  // All paths fail -> reported, no silent return, no button added.
  const failed = runInstaller({ resourceURL: null, packageItem: null, withGButton: false });
  assert.equal(failed.status, 'create-failed');
  assert.equal(failed.added.length, 0);
});

test('patch refuses an unknown upstream bundle instead of serving a broken client', () => {
  assert.throws(
    () => patchApkLoginFormClientBundle('var x = 1;'),
    /Could not find the login scene entry/,
  );
});
