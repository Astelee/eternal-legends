'use strict';

// Entrada do jogo (index.html): a tela inicial do cliente É o login
// (Diego, 2 jan 2027). Não há mais NENHUM formulário web na página: o
// overlay de login/criação do d2f8699 foi removido. Sem sessão, a entrada
// carrega o cliente direto na tela inicial e o login é o NATIVO do
// cliente (Conta/Senha/Começar a Jogar). Logado (cookie injetado pelo
// servidor ou token salvo válido), o cliente carrega já logado e o botão
// continua "Começar Jogo" (o "Iniciar" foi removido a pedido do Diego,
// 2 jan 2027); clicar nele entra no jogo ou mostra a seleção de campeão.
//
// Requer jsdom (não é dependência do repo): rode com
//   NODE_PATH=/caminho/para/node_modules node --test server/entry-screen.test.js
// Os testes são pulados quando o jsdom não está disponível.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let JSDOM = null;
let jsdomError = null;
try {
  ({ JSDOM } = require('jsdom'));
} catch (error) {
  jsdomError = error;
}

const INDEX_HTML = path.join(__dirname, '..', 'index.html');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createDom({ url = 'http://localhost:18099/', profile = null, preset = null, sessionUser = null } = {}) {
  const fetchCalls = [];
  const { VirtualConsole } = require('jsdom');
  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(fs.readFileSync(INDEX_HTML, 'utf8'), {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.matchMedia = (query) => ({
        matches: false,
        media: query,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      });
      if (preset) {
        for (const [key, value] of Object.entries(preset)) {
          window.localStorage.setItem(key, value);
        }
      }
      // Sessão do cookie: o servidor injeta window.__elSessionUser quando
      // o crossAccountSession é válido.
      if (sessionUser) window.__elSessionUser = sessionUser;
      window.fetch = async (input, init = {}) => {
        const target = String(input);
        fetchCalls.push(target);
        if (target.includes('/clientlog')) {
          return { ok: true, status: 204, json: async () => ({}) };
        }
        if (target.includes('/api/profile') && profile && profile.__httpStatus) {
          return {
            ok: false,
            status: profile.__httpStatus,
            json: async () => ({ error: profile.__error || 'Session expired.' }),
          };
        }
        const json = async () => {
          if (target.includes('/api/profile')) {
            return profile || {
              account: {
                userName: 'testelogin',
                nickName: 'testelogin',
                userId: 7,
                hasCharacter: true,
              },
            };
          }
          if (target.includes('/api/auth/logout')) return {};
          return {};
        };
        return { ok: true, status: 200, json };
      };
    },
  });
  return { dom, fetchCalls };
}

function indexJsInjected(document) {
  return [...document.querySelectorAll('script')].some(
    (script) => script.getAttribute('src') === 'index.js',
  );
}

const run = test;
const maybeTest = (name, fn) => run(name, { skip: !JSDOM }, async (t) => {
  if (!JSDOM) t.skip('jsdom não instalado: ' + (jsdomError && jsdomError.message));
  await fn(t);
});

maybeTest('não há mais nenhuma tela de login web na página', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  assert.equal(document.getElementById('account-form'), null);
  assert.equal(document.getElementById('account-gate'), null);
  assert.equal(document.getElementById('start-login-overlay'), null);
  assert.equal(document.getElementById('start-login-form'), null);
  assert.equal(document.getElementById('start-login-username'), null);
  assert.equal(document.getElementById('settings-overlay'), null);
  assert.equal(typeof window.__elShowStartLogin, 'undefined');
  assert.equal(typeof window.__elHideStartLogin, 'undefined');
  // O cliente já começou a carregar direto no boot (sem clique).
  assert.equal(indexJsInjected(document), true);
  // Sem sessão: nenhum login web aparece — o login é o nativo do cliente.
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  await sleep(50);
  assert.equal(document.getElementById('start-login-overlay'), null);
  assert.equal(document.getElementById('el-load-error'), null);
  dom.window.close();
});

maybeTest('sessão do cookie carrega o cliente já logado, sem login web', async () => {
  const { dom } = createDom({
    sessionUser: { user: 'testelogin', userId: 7 },
  });
  const { window, document } = dom.window;
  await sleep(100);
  assert.equal(indexJsInjected(document), true);
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.equal(window.__elAccount.userName, 'testelogin');
  assert.equal(window.__elAccount.userId, 7);
  assert.equal(document.getElementById('start-login-overlay'), null);
  dom.window.close();
});

maybeTest('token salvo válido carrega o cliente já logado, sem login web', async () => {
  const { dom } = createDom({
    preset: { localAccountToken: 'test-token' },
  });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(indexJsInjected(document), true);
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.equal(window.__elAccount.userName, 'testelogin');
  assert.equal(window.__elAccount.userId, 7);
  assert.equal(document.getElementById('start-login-overlay'), null);
  dom.window.close();
});

maybeTest('token expirado limpa o token e carrega sem conta, sem login web', async () => {
  const { dom } = createDom({
    profile: { __httpStatus: 401, __error: 'Session expired.' },
    preset: { localAccountToken: 'test-token', localAccountUsername: 'testelogin' },
  });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  // O cliente carregou sem conta; nenhum nome antigo pode permanecer
  // na URL nem no armazenamento usado pelo login nativo.
  assert.equal(indexJsInjected(document), true);
  assert.equal(window.location.search, '');
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.equal(window.localStorage.getItem('localAccountNickname'), null);
  assert.equal(window.localStorage.getItem('localAccountUserId'), null);
  assert.equal(window.__elAccount, null);
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  await sleep(50);
  assert.equal(document.getElementById('start-login-overlay'), null);
  dom.window.close();
});

maybeTest('logout revoga a sessão e limpa o token', async () => {
  const { dom, fetchCalls } = createDom({
    preset: { localAccountToken: 'test-token', localAccountUsername: 'testelogin', localAccountUserId: '7' },
    sessionUser: { user: 'testelogin', userId: 7 },
  });
  const { window } = dom.window;
  await sleep(100);
  assert.equal(typeof window.__elPerformLogout, 'function');
  await window.__elPerformLogout();
  assert.ok(fetchCalls.some((url) => url.includes('/api/auth/logout')), 'logout chamado no servidor');
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.equal(window.localStorage.getItem('localAccountUserId'), null);
  dom.window.close();
});


maybeTest('sem sessão remove nome antigo da URL e do armazenamento antes do login nativo', async () => {
  const { dom } = createDom({
    url: 'http://localhost:18099/?user=wisadex&from=WAN&autostart=1&keep=1',
    preset: {
      localAccountUsername: 'wisadex',
      localAccountNickname: 'Dex',
      localAccountUserId: '23',
    },
  });
  const { window, document } = dom.window;
  await sleep(80);
  assert.equal(indexJsInjected(document), true);
  assert.equal(window.location.search, '?keep=1', 'parâmetros de conta antigos foram removidos');
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.equal(window.localStorage.getItem('localAccountNickname'), null);
  assert.equal(window.localStorage.getItem('localAccountUserId'), null);
  assert.equal(window.__elAccount, null);
  dom.window.close();
});

maybeTest('falha ao carregar o jogo mostra o aviso mínimo com "Tentar novamente"', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  const firstScript = [...document.querySelectorAll('script')].find(
    (script) => script.getAttribute('src') === 'index.js',
  );
  assert.ok(firstScript, 'index.js injetado no boot');
  assert.equal(document.getElementById('el-load-error'), null);
  firstScript.dispatchEvent(new window.Event('error'));
  await sleep(50);
  const errorBox = document.getElementById('el-load-error');
  assert.ok(errorBox, 'aviso de falha aparece');
  assert.match(errorBox.textContent, /Não foi possível carregar o jogo/);
  assert.equal(window.__localGameStarted, false);
  // "Tentar novamente" injeta o index.js de novo e remove o aviso.
  const retry = errorBox.querySelector('button');
  assert.equal(retry.textContent, 'Tentar novamente');
  retry.click();
  assert.equal(document.getElementById('el-load-error'), null);
  assert.equal([...document.querySelectorAll('script')].filter(
    (script) => script.getAttribute('src') === 'index.js',
  ).length, 2, 'a segunda tentativa injeta o index.js de novo');
  dom.window.close();
});
