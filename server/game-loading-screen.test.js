'use strict';

// Entrada do jogo (index.html): login integrado, botão Começar Jogo e
// carregamento direto do cliente, sem overlay intermediário.
// O login usa as rotas de autenticação existentes; o clique em Começar
// Jogo inicia o cliente. Contas sem personagem seguem para a criação
// nativa do cliente; contas com personagem entram no mundo. Este arquivo
// também garante que o overlay antigo não volte e cobre autostart e boot.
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

function createDom({ url = 'http://localhost:18099/', profile = null, preset = null, autostart = null } = {}) {
  const navigations = [];
  const jsdomErrors = [];
  const fetchCalls = [];
  const clientLogEvents = [];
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
      // Valores pré-gravados no localStorage antes dos scripts rodarem
      // (ex.: token de uma sessão lembrada).
      if (preset) {
        for (const [key, value] of Object.entries(preset)) window.localStorage.setItem(key, value);
      }
      // Autostart do app de login: o servidor injeta window.__elAutostart
      // quando a URL traz ?autostart=1 e o cookie de sessão é válido.
      if (autostart) window.__elAutostart = autostart;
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
        fetchCalls.push(target);
        if (target.includes('/clientlog')) {
          try { clientLogEvents.push(JSON.parse(String((init && init.body) || '{}'))); } catch (error) {}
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
  return { dom, navigations, jsdomErrors, fetchCalls, clientLogEvents };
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

maybeTest('a tela de carregamento foi removida e o login integrado está presente', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  // Nenhum elemento do overlay existe na página.
  assert.equal(document.getElementById('game-loading'), null);
  assert.equal(document.getElementById('game-loading-status'), null);
  assert.equal(document.getElementById('game-loading-back'), null);
  // Nem as funções que o mostravam/escondiam.
  assert.equal(typeof window.__elShowGameLoading, 'undefined');
  assert.equal(typeof window.__elHideGameLoading, 'undefined');
  // A entrada principal é o formulário de conta integrado.
  assert.ok(document.getElementById('account-gate'));
  assert.ok(document.getElementById('account-form'));
  assert.ok(document.getElementById('launch-game'));
  dom.window.close();
});

maybeTest('sem sessão, mostra o formulário de login e mantém Começar Jogo escondido', async () => {
  const { dom } = createDom();
  const { document } = dom.window;
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('account-form').hidden, false);
  assert.equal(document.getElementById('account-username').type, 'text');
  assert.equal(document.getElementById('account-password').type, 'password');
  assert.equal(document.getElementById('account-tabs').hidden, false);
  assert.equal(document.getElementById('account-ready').hidden, true);
  assert.equal(document.getElementById('launch-game').textContent, 'Começar Jogo');
  // Nem a tela de carregamento.
  assert.equal(document.getElementById('game-loading'), null);
  dom.window.close();
});

maybeTest('startLocalGame carrega o jogo direto, sem overlay', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  assert.equal(indexJsInjected(document), false);
  window.startLocalGame();
  await sleep(50);
  // O cliente começa a carregar (index.js injetado) e nenhum overlay aparece.
  assert.equal(indexJsInjected(document), true);
  assert.equal(document.getElementById('game-loading'), null);
  dom.window.close();
});

maybeTest('dois startLocalGame injetam o index.js uma só vez', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  window.startLocalGame();
  window.startLocalGame();
  await sleep(50);
  assert.equal(
    [...document.querySelectorAll('script')].filter(
      (script) => script.getAttribute('src') === 'index.js',
    ).length,
    1,
    'startLocalGame é idempotente (não duplica o cliente)',
  );
  dom.window.close();
});

maybeTest('falha ao carregar o jogo retorna ao estado pronto para jogar', async () => {
  const { dom } = createDom({ preset: { localAccountUsername: 'testelogin' } });
  const { window, document } = dom.window;
  window.startLocalGame();
  await sleep(50);
  const firstScript = [...document.querySelectorAll('script')].find(
    (script) => script.getAttribute('src') === 'index.js',
  );
  assert.ok(firstScript, 'index.js injetado');
  // O script falhou ao carregar (erro de rede): a página volta à entrada e
  // libera a flag para uma nova tentativa.
  firstScript.dispatchEvent(new window.Event('error'));
  await sleep(50);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(window.__localGameStarted, false);
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.match(document.getElementById('account-ready-message').textContent, /Não foi possível carregar o jogo/);
  window.startLocalGame();
  assert.equal(
    [...document.querySelectorAll('script')].filter(
      (script) => script.getAttribute('src') === 'index.js',
    ).length,
    2,
    'a segunda tentativa injeta o index.js de novo',
  );
  dom.window.close();
});

maybeTest('autostart entra direto no jogo, sem overlay', async () => {
  const { dom } = createDom({
    url: 'http://localhost:18099/?autostart=1',
    autostart: { user: 'testelogin' },
  });
  const { window, document } = dom.window;
  await sleep(200);
  // O aviso some e o cliente começa a carregar direto.
  assert.equal(document.getElementById('account-gate').hidden, true);
  assert.equal(indexJsInjected(document), true);
  assert.equal(document.getElementById('game-loading'), null);
  assert.equal(window.location.search, '?user=testelogin&from=WAN&autostart=1');
  dom.window.close();
});

maybeTest('sessão expirada limpa o token e mantém o formulário de login', async () => {
  const { dom } = createDom({
    profile: { __httpStatus: 401, __error: 'Session expired.' },
    preset: { localAccountToken: 'test-token', localAccountUsername: 'testelogin' },
  });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('account-form').hidden, false);
  dom.window.close();
});

maybeTest('siteData corrompido com isSwitchSite é descartado no boot', async () => {
  const { VirtualConsole } = require('jsdom');
  const virtualConsole = new VirtualConsole();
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
      window.localStorage.setItem('isSwitchSite', 'true');
      window.localStorage.setItem('siteData', '{corrompido');
      window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    },
  });
  await sleep(100);
  assert.equal(dom.window.localStorage.getItem('isSwitchSite'), null);
  assert.equal(dom.window.localStorage.getItem('siteData'), null);
  dom.window.close();
});

maybeTest('siteData válido com isSwitchSite é preservado no boot', async () => {
  const { VirtualConsole } = require('jsdom');
  const virtualConsole = new VirtualConsole();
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
      window.localStorage.setItem('isSwitchSite', 'true');
      window.localStorage.setItem('siteData', '{"siteId":1}');
      window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    },
  });
  await sleep(100);
  assert.equal(dom.window.localStorage.getItem('isSwitchSite'), 'true');
  assert.equal(dom.window.localStorage.getItem('siteData'), '{"siteId":1}');
  dom.window.close();
});
