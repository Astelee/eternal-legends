'use strict';

// Login nativo do APK sem sessão: mostrar o formulário do jogo e autenticar
// via /api/auth/login (server/apk-login-form-client-patch.js).
//
// Diego, 2 Jan 2027: depois de limpar o cache o APK continuava em
// "Outro erro" com "Começar Jogo" cinza, e depois nem o navegador entrava
// mais (o cookie expirou). A tela inicial não autentica: o cliente recebe
// o usuário pela URL (?user=...) mas nunca envia a senha — envia um
// loginKey aleatório como `pass` no L_CREATE_LOGIN. A única autenticação
// real é /api/auth/login, que o formulário web removido no b234525
// chamava e nada substituiu na tela nativa.
//
// Estes testes verificam, no bundle 4.2.1.0 ao vivo:
//   * as 2 substituições acontecem nas quantidades certas (cena 1×,
//     loginGame 1×) e o L_CREATE_LOGIN não é alterado (continua enviando
//     o loginKey — a senha não entra no pacote do jogo);
//   * o patch é idempotente e o bundle remendado continua sendo JS válido;
//   * a decisão da cena: sem usuário → formulário DebugLogin (mesmo no
//     app); com usuário (sessão) → janela Login normal;
//   * o loginGame remendado, executado de verdade com fetch falso:
//     sucesso → abre a janela Login (o cookie do fetch autentica o
//     WebSocket; nada é salvo no localStorage); 401 → mostra
//     "Conta ou senha incorreta." e fica no formulário; falha de rede →
//     mostra a mensagem de conexão e fica no formulário.
//   * o patch não cria nenhum campo HTML (não volta o overlay web do
//     b234525): nenhuma referência a document nem a overlay.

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
  REGISTER_UI_INSTALL,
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

test('apk login form patch applies both replacements to the live 4.2.1.0 bundle', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  assert.equal(countOccurrences(source, SCENE_ORIGINAL), 1, 'login scene entry');
  assert.equal(countOccurrences(source, LOGIN_GAME_ORIGINAL), 1, 'DebugLogin loginGame');
  assert.equal(countOccurrences(source, DEBUG_LOGIN_INIT_ORIGINAL), 1, 'DebugLogin form init');
  assert.equal(countOccurrences(source, DEBUG_LOGIN_INIT_ORIGINAL), 1, 'DebugLogin form init');
  assert.equal(countOccurrences(source, LOGIN_GAME_PATCHED), 0, 'not already patched');

  const patched = patchApkLoginFormClientBundle(source);
  assert.equal(countOccurrences(patched, SCENE_ORIGINAL), 0);
  assert.equal(countOccurrences(patched, SCENE_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_GAME_ORIGINAL), 0);
  assert.equal(countOccurrences(patched, LOGIN_GAME_PATCHED), 1);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_ORIGINAL), 0);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
  assert.ok(patched.startsWith(REGISTER_UI_INSTALL));
  assert.match(patched, /Criar conta/);
  assert.match(patched, /api\/auth\/register/);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_ORIGINAL), 0);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
  assert.ok(patched.startsWith(REGISTER_UI_INSTALL));
  assert.match(patched, /Criar conta/);
  assert.match(patched, /api\\/auth\\/register/);

  // O L_CREATE_LOGIN NÃO é alterado: continua enviando o loginKey como
  // `pass` (a senha não entra no pacote do jogo — a autenticação é o
  // fetch a /api/auth/login no loginGame).
  assert.equal(
    countOccurrences(patched, 'f1.Instance.getChannel().createLoginReq(e.user,e.loginKey,this.serverInfoItem.serverInfo.siteName,this.serverInfoItem.serverInfo.siteId,this._appData)'),
    3,
    'launchCallBack createLoginReq calls unchanged',
  );
  assert.equal(countOccurrences(patched, 'typedPassword'), 0, 'no password threading');

  // Nenhum campo HTML é criado (não volta o overlay web do b234525).
  assert.equal(LOGIN_GAME_PATCHED.includes('document.'), false);
  assert.equal(LOGIN_GAME_PATCHED.includes('overlay'), false);
  assert.equal(LOGIN_GAME_PATCHED.includes('/api/auth/login'), true);

  // Idempotente: a segunda aplicação não muda nada.
  assert.equal(patchApkLoginFormClientBundle(patched), patched);

  // O bundle remendado continua sendo JavaScript válido.
  new vm.Script(patched, { filename: 'bundle_release-6476d7123a.js' });
});

test('apk login form patch is wired into the persistent 4.2 chain', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = applyPersistentClientFixes(source, '4.2');
  assert.equal(countOccurrences(patched, SCENE_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_GAME_PATCHED), 1);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
});

// A decisão da cena, extraída do ternário remendado: sem usuário o
// formulário abre mesmo no app; com usuário (sessão) vai para Login.
function sceneDecision(isDebug, frameData) {
  const decide = new Function(
    'n', 'e', '_0', 'Hht',
    `return ${SCENE_PATCHED};`,
  );
  const fakeWindowManager = {
    Instance: {
      open: (which) => which,
    },
  };
  return decide(
    { isDebug },
    frameData,
    fakeWindowManager,
    { DebugLogin: 'DebugLogin', Login: 'Login' },
  );
}

test('login scene opens the form when there is no user, Login when there is a session', () => {
  // APK sem sessão (cache limpo): sem frameData → formulário.
  assert.equal(sceneDecision(false, null), 'DebugLogin');
  // APK sem sessão, frameData vazio → formulário.
  assert.equal(sceneDecision(false, {}), 'DebugLogin');
  // APK com sessão (cookie/token resolvido pela página) → Login normal.
  assert.equal(sceneDecision(false, { user: { user: 'wisadex' } }), 'Login');
  // Modo debug continua abrindo o formulário.
  assert.equal(sceneDecision(true, { user: { user: 'wisadex' } }), 'DebugLogin');
});

// Executa o loginGame remendado com um fetch falso: `e` é a conta e `i`
// é a senha digitadas no formulário nativo.
async function runLoginGameTail({ status, body, fetchRejects }) {
  const opened = [];
  const shown = [];
  const storage = new Map();
  const fakeWindow = {
    fetch: fetchRejects
      ? async () => { throw new Error('network down'); }
      : async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }),
  };
  const fakeThis = { btnEnterGame: { enabled: true } };
  const fakeManager = { Instance: { open: (which, arg) => { opened.push({ which, arg }); } } };
  const fakeVa = { Instance: { show: (msg) => { shown.push(msg); } } };
  const fakeStorage = {
    setItem: (k, v) => { storage.set(k, v); },
    getItem: (k) => storage.get(k),
  };
  const runner = new Function('window', '_0', 'Va', 'localStorage', 'Hht', `
    var e = 'testuser';
    var i = 'testpass';
    var s = { user: e, platform: 1 };
    (function () { ${LOGIN_GAME_PATCHED} }).call(this);
  `);
  runner.call(fakeThis, fakeWindow, fakeManager, fakeVa, fakeStorage, { Login: 'Login' });
  // Deixa as microtasks do fetch terminarem.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return { opened, shown, storage, buttonEnabled: fakeThis.btnEnterGame.enabled, elAccount: fakeWindow.__elAccount };
}

test('loginGame authenticates via /api/auth/login and opens Login only on success', async () => {
  const ok = await runLoginGameTail({
    status: 200,
    body: { token: 'tok123', account: { userId: 42, userName: 'testuser' } },
  });
  assert.equal(ok.opened.length, 1);
  assert.equal(ok.opened[0].which, 'Login');
  assert.equal(ok.opened[0].arg.user.user, 'testuser');
  // Nada é salvo localmente (Diego, 2 jan 2027): o cookie do fetch é o
  // que autentica o WebSocket; localStorage e __elAccount não são tocados.
  assert.equal(ok.storage.size, 0);
  assert.equal(ok.elAccount, undefined);
  assert.deepEqual(ok.shown, []);

  const denied = await runLoginGameTail({
    status: 401,
    body: { error: 'Username or password is incorrect.' },
  });
  assert.deepEqual(denied.opened, []);
  assert.deepEqual(denied.shown, ['Conta ou senha incorreta.']);
  assert.equal(denied.buttonEnabled, true);
  assert.equal(denied.storage.get('localAccountToken'), undefined);

  const offline = await runLoginGameTail({ fetchRejects: true });
  assert.deepEqual(offline.opened, []);
  assert.deepEqual(offline.shown, ['Não foi possível conectar. Verifique sua conexão.']);
  assert.equal(offline.buttonEnabled, true);
});

test('apk login form patch throws when a needle is missing', () => {
  assert.throws(
    () => patchApkLoginFormClientBundle('var x = 1;'),
    /Could not find the login scene entry/,
  );
});
