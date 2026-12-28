'use strict';

// Tela de carregamento entre o login e a tela de "Começar jogo" (index.html).
//
// Depois do login, o cliente LayaAir baixa ~11 MB de scripts e inicializa o
// WebGL antes do primeiro quadro. Nesse intervalo a página ficava só com o
// fundo escuro (#06080f) — a "tela preta" de ~3 s. A tela de carregamento
// cobre esse intervalo com a identidade do Eternal Legends e some quando o
// canvas do cliente aparece.
//
// Requer jsdom (não é dependência do repo): rode com
//   NODE_PATH=/caminho/para/node_modules node --test server/game-loading-screen.test.js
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

function createDom({ url = 'http://localhost:18099/', profile = null } = {}) {
  const navigations = [];
  const jsdomErrors = [];
  const { VirtualConsole } = require('jsdom');
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    jsdomErrors.push(String((error && error.message) || error));
  });
  const dom = new JSDOM(fs.readFileSync(INDEX_HTML, 'utf8'), {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      // matchMedia não existe no jsdom: o gate só usa `.matches`.
      window.matchMedia = (query) => ({
        matches: false,
        media: query,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
      });
      // fetch mock: login, perfil, logout e log do cliente.
      window.fetch = async (input, init = {}) => {
        const target = String(input);
        const json = async () => {
          if (target.includes('/api/auth/login')) {
            return {
              token: 'test-token',
              account: { userName: 'testelogin', nickName: 'testelogin', userId: 7 },
            };
          }
          if (target.includes('/api/auth/register')) {
            return { account: { userName: 'testelogin' } };
          }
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
      // jsdom não navega: registra qualquer tentativa de navegação.
      const originalHref = Object.getOwnPropertyDescriptor(window.Location.prototype, 'href');
      Object.defineProperty(window, '__elNavigations', { value: navigations });
      try {
        Object.defineProperty(window.location, 'href', {
          configurable: true,
          get() { return originalHref.get.call(window.location); },
          set(value) { navigations.push(String(value)); },
        });
      } catch (error) {
        // Se não der para interceptar, o jsdom registra o erro no console.
      }
    },
  });
  return { dom, navigations, jsdomErrors };
}

function login(window, document, { username = 'testelogin', password = 'senha1234' } = {}) {
  document.getElementById('account-username').value = username;
  document.getElementById('account-password').value = password;
  document.getElementById('account-form').dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }),
  );
}

const run = test;
const maybeTest = (name, fn) => run(name, { skip: !JSDOM }, async (t) => {
  if (!JSDOM) t.skip('jsdom não instalado: ' + (jsdomError && jsdomError.message));
  await fn(t);
});

maybeTest('tela de carregamento começa escondida e a tela de login visível', async () => {
  const { dom } = createDom();
  const { document } = dom.window;
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('game-loading-status').textContent, 'Carregando o jogo…');
  dom.window.close();
});

maybeTest('login mostra a tela de carregamento sem recarregar a página', async () => {
  const { dom, navigations, jsdomErrors } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  // Sem recarga: a URL muda via replaceState, sem navegação.
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.deepEqual(navigations, []);
  assert.ok(!jsdomErrors.some((message) => /navigation/i.test(message)));
  // A tela de login some e a de carregamento aparece no lugar.
  assert.equal(document.getElementById('account-gate').hidden, true);
  assert.equal(document.getElementById('game-loading').hidden, false);
  assert.equal(document.getElementById('game-loading-status').textContent, 'Carregando o jogo…');
  // O cliente começa a carregar (index.js injetado).
  const injected = [...document.querySelectorAll('script')].some(
    (script) => script.getAttribute('src') === 'index.js',
  );
  assert.equal(injected, true);
  dom.window.close();
});

maybeTest('canvas do jogo faz a tela de carregamento sumir', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  assert.equal(document.getElementById('game-loading').hidden, false);
  // O cliente cria o canvas do LayaAir ao inicializar.
  document.body.appendChild(document.createElement('canvas'));
  await sleep(1100);
  assert.equal(document.getElementById('game-loading').hidden, true);
  // A tela de login continua escondida: o jogo assumiu.
  assert.equal(document.getElementById('account-gate').hidden, true);
  dom.window.close();
});

maybeTest('falha ao carregar o jogo esconde a tela de carregamento e volta ao login', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  assert.equal(document.getElementById('game-loading').hidden, false);
  window.__elGameLoadFailed();
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.match(
    document.getElementById('account-ready-message').textContent,
    /Não foi possível carregar o jogo/,
  );
  dom.window.close();
});

maybeTest('"Voltar para o login" esconde a tela de carregamento e mostra a tela de login', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  assert.equal(document.getElementById('game-loading').hidden, false);
  document.getElementById('game-loading-back').click();
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(document.getElementById('account-gate').hidden, false);
  dom.window.close();
});

maybeTest('canvas já existente não mostra a tela de carregamento (jogo já está na tela)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  // O jogo já carregou antes (ex.: voltou ao login e tocou "Continuar").
  document.body.appendChild(document.createElement('canvas'));
  login(window, document);
  await sleep(100);
  assert.equal(document.getElementById('account-gate').hidden, true);
  assert.equal(document.getElementById('game-loading').hidden, true);
  dom.window.close();
});

maybeTest('sessão lembrada avança direto para a tela de carregamento, sem recarregar', async () => {
  const { VirtualConsole } = require('jsdom');
  const virtualConsole = new VirtualConsole();
  const navigations = [];
  const dom = new JSDOM(fs.readFileSync(INDEX_HTML, 'utf8'), {
    url: 'http://localhost:18099/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.matchMedia = (query) => ({
        matches: false, media: query,
        addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {},
      });
      // Token salvo antes dos scripts rodarem: a verificação de perfil roda.
      window.localStorage.setItem('localAccountToken', 'test-token');
      window.localStorage.setItem('localAccountUsername', 'testelogin');
      window.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          account: { userName: 'testelogin', nickName: 'testelogin', userId: 7, hasCharacter: true },
        }),
      });
      const originalHref = Object.getOwnPropertyDescriptor(window.Location.prototype, 'href');
      try {
        Object.defineProperty(window.location, 'href', {
          configurable: true,
          get() { return originalHref.get.call(window.location); },
          set(value) { navigations.push(String(value)); },
        });
      } catch (error) {}
    },
  });
  await sleep(150);
  assert.equal(dom.window.location.search, '?user=testelogin&from=WAN');
  assert.deepEqual(navigations, []);
  assert.equal(dom.window.document.getElementById('account-gate').hidden, true);
  assert.equal(dom.window.document.getElementById('game-loading').hidden, false);
  dom.window.close();
});

maybeTest('"Lembrar-me" desmarcado guarda o token só na sessão (comportamento preservado)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  document.getElementById('remember-me').checked = false;
  login(window, document);
  await sleep(100);
  assert.equal(window.sessionStorage.getItem('localAccountToken'), 'test-token');
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  dom.window.close();
});

maybeTest('"Sair" limpa o token e mostra o aviso (comportamento preservado)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  window.localStorage.setItem('localAccountToken', 'test-token');
  window.localStorage.setItem('localAccountUsername', 'testelogin');
  document.getElementById('logout-account').click();
  await sleep(100);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.match(
    window.sessionStorage.getItem('localLogoutNotice') || '',
    /Você saiu/,
  );
  dom.window.close();
});
