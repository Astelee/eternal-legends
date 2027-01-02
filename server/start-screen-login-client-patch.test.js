'use strict';

// Tests for server/start-screen-login-client-patch.js — the start screen IS
// the login (Diego, 2 Jan 2027): once logged in, the enter button reads
// "Iniciar" and the account ID shows above it.

const assert = require('node:assert');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { patchStartScreenLoginClientBundle } = require('./start-screen-login-client-patch.js');

const BUNDLE_42_PATH = path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js');

// The patch prepends its bootstrap, so the bootstrap is the prefix of the
// patched bundle minus the original source.
function extractBootstrap(source) {
  const patched = patchStartScreenLoginClientBundle(source);
  assert.ok(patched.startsWith('(function(){'), 'patched bundle should start with the bootstrap');
  assert.ok(patched.endsWith(source), 'patched bundle should end with the original source');
  return patched.slice(0, patched.length - source.length);
}

function createFakeTimers() {
  const queue = [];
  return {
    setTimeout(fn) { queue.push(fn); return queue.length; },
    runAll(limit = 1000) {
      let steps = 0;
      while (queue.length && steps < limit) { queue.shift()(); steps++; }
      return steps;
    },
    pending() { return queue.length; },
  };
}

// A minimal FairyGUI GTextField stand-in: the bootstrap creates the label
// from the button's title object's constructor, so this class plays that
// role (and its instances play the title object too).
class FakeGTextField {
  constructor() {
    this.text = '';
    this.fontSize = 20;
    this.color = 0;
    this.stroke = 0;
    this.strokeColor = 0;
    this.touchable = true;
    this.isDisposed = false;
    this.name = '';
    this.x = 0;
    this.y = 0;
    this.width = 0;
    this.height = 0;
    this.parent = null;
  }
  get textWidth() { return this.text ? this.text.length * this.fontSize * 0.6 : 0; }
  get textHeight() { return this.fontSize + 4; }
  setXY(x, y) { this.x = x; this.y = y; }
}

function createFakeLoginWindow() {
  const titleObj = new FakeGTextField();
  titleObj.fontSize = 24;
  const parent = {
    _children: [],
    addChild(child) { child.parent = this; this._children.push(child); return child; },
  };
  const btn = {
    title: 'Começar Jogo',
    titleObject: titleObj,
    x: 400,
    y: 300,
    width: 200,
    height: 60,
    parent,
  };
  parent._children.push(btn);
  return { win: { btnEnterGame: btn, contentPane: parent }, btn, parent, titleObj };
}

// Runs the bootstrap in a vm sandbox with fake timers and a fake window.
// `account` is window.__elAccount (null = no session); `loginWindow` is
// window.__elLoginWindow (null = the client has not booted yet).
function runBootstrap(bootstrap, { account = null, loginWindow = null, search = '' } = {}) {
  const timers = createFakeTimers();
  const fakeWindow = {
    location: { search },
  };
  if (account) fakeWindow.__elAccount = account;
  if (loginWindow) fakeWindow.__elLoginWindow = loginWindow;
  const sandbox = {
    window: fakeWindow,
    setTimeout: timers.setTimeout,
    URLSearchParams,
    console,
  };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(bootstrap, sandbox, { filename: 'start-screen-login-bootstrap.js' });
  return { timers, fakeWindow, sandbox };
}

test('start-screen-login patch works on the 4.2 bundle', () => {
  const source = fs.readFileSync(BUNDLE_42_PATH, 'utf8');
  const patched = patchStartScreenLoginClientBundle(source);
  assert.notEqual(patched, source, 'patch should change the bundle');
  assert.ok(patched.includes('window.__elStartScreenLogin'), 'patched bundle should carry the bootstrap');
  assert.equal(patchStartScreenLoginClientBundle(patched), patched, 'patch must be idempotent');
  new vm.Script(patched);
});

test('start-screen-login patch is a no-op on the already-patched bundle', () => {
  const source = 'window.__elStartScreenLogin = {}; var x = 1;';
  assert.equal(patchStartScreenLoginClientBundle(source), source);
});

test('logged in: button becomes "Iniciar" with the account ID above it', () => {
  const bootstrap = extractBootstrap('var game = 1;');
  const { win, btn, parent } = createFakeLoginWindow();
  const { timers, fakeWindow } = runBootstrap(bootstrap, {
    account: { userName: 'Dex', userId: 23 },
    loginWindow: win,
  });
  timers.runAll();
  assert.equal(btn.title, 'Iniciar', 'the enter button should read "Iniciar"');
  const label = parent._children.find((c) => c.name === '__elAccountLabel');
  assert.ok(label, 'an account label should be added to the button parent');
  assert.equal(label.text, 'Conta: Dex · ID 23', 'the label should show the account name and ID');
  assert.ok(label.y + label.height <= btn.y, 'the label should sit above the button');
  assert.ok(Math.abs((label.x + label.width / 2) - (btn.x + btn.width / 2)) < 2, 'the label should be centred over the button');
  assert.equal(label.touchable, false, 'the label should not block clicks');
  assert.equal(fakeWindow.__elStartScreenLogin.applied, true, 'state should record applied');
  assert.equal(fakeWindow.__elStartScreenLogin.labelText, 'Conta: Dex · ID 23');
  assert.equal(fakeWindow.__elAccountLabel, label, 'the label should be kept for re-application');
});

test('logged in via ?user= only: button becomes "Iniciar", label shows the name', () => {
  const bootstrap = extractBootstrap('var game = 1;');
  const { win, btn, parent } = createFakeLoginWindow();
  const { timers, fakeWindow } = runBootstrap(bootstrap, {
    account: null,
    loginWindow: win,
    search: '?user=Dex&from=WAN',
  });
  timers.runAll();
  assert.equal(btn.title, 'Iniciar');
  const label = parent._children.find((c) => c.name === '__elAccountLabel');
  assert.ok(label, 'a label should be added');
  assert.equal(label.text, 'Conta: Dex', 'without a userId the label shows only the name');
  assert.equal(fakeWindow.__elStartScreenLogin.applied, true);
});

test('no session: button is untouched and the client native login is the login', () => {
  const bootstrap = extractBootstrap('var game = 1;');
  const { win, btn, parent } = createFakeLoginWindow();
  const { timers, fakeWindow } = runBootstrap(bootstrap, {
    account: null,
    loginWindow: win,
    search: '',
  });
  timers.runAll();
  assert.equal(btn.title, 'Começar Jogo', 'the button should keep its default title');
  assert.equal(parent._children.filter((c) => c.name === '__elAccountLabel').length, 0, 'no label without a session');
  assert.equal(fakeWindow.__elStartScreenLogin.applied, false);
  assert.equal(fakeWindow.__elStartScreenLogin.reason, 'no-session');
});

test('login window appears late: the bootstrap waits and then applies', () => {
  const bootstrap = extractBootstrap('var game = 1;');
  const { win, btn } = createFakeLoginWindow();
  const { timers, fakeWindow } = runBootstrap(bootstrap, {
    account: { userName: 'Dex', userId: 23 },
    loginWindow: null, // the client has not booted yet
  });
  timers.runAll(3);
  assert.equal(fakeWindow.__elStartScreenLogin.reason, 'waiting', 'still waiting for the window');
  assert.equal(btn.title, 'Começar Jogo', 'nothing applied yet');
  // The client boots and the login-logo patch sets the window.
  fakeWindow.__elLoginWindow = win;
  timers.runAll();
  assert.equal(btn.title, 'Iniciar', 'applied once the window appeared');
  assert.equal(fakeWindow.__elStartScreenLogin.applied, true);
});

test('login window never appears: the bootstrap stops after ~30 s', () => {
  const bootstrap = extractBootstrap('var game = 1;');
  const { timers, fakeWindow } = runBootstrap(bootstrap, {
    account: { userName: 'Dex', userId: 23 },
    loginWindow: null,
  });
  const steps = timers.runAll();
  assert.ok(steps >= 60, 'the bootstrap should poll ~60 times');
  assert.equal(fakeWindow.__elStartScreenLogin.applied, false);
  assert.equal(fakeWindow.__elStartScreenLogin.reason, 'window-not-found');
  assert.equal(timers.pending(), 0, 'no timers left running');
});
