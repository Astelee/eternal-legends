'use strict';

// Entrada do jogo (index.html) — sem tela de login e sem tela de
// carregamento.
//
// A tela de login antiga (formulário usuário/senha) foi removida em
// 78cd798 e a tela de carregamento ("Preparando o reino…", overlay
// #game-loading entre o login e o jogo) foi removida por ordem do Diego
// em 1º/jan/2027: o app de login baixa os arquivos e o jogo carrega
// direto, sem overlay. Este arquivo cobre o que restou da entrada:
// o aviso do aplicativo (sem sessão), a entrada direta (autostart e
// startLocalGame), a falha ao carregar e o comportamento de boot
// (siteData). Ele também trava a remoção: se o overlay voltar, o
// teste de regressão falha.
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

maybeTest('a tela de carregamento foi removida (regressão)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  // Nenhum elemento do overlay existe na página.
  assert.equal(document.getElementById('game-loading'), null);
  assert.equal(document.getElementById('game-loading-status'), null);
  assert.equal(document.getElementById('game-loading-back'), null);
  // Nem as funções que o mostravam/escondiam.
  assert.equal(typeof window.__elShowGameLoading, 'undefined');
  assert.equal(typeof window.__elHideGameLoading, 'undefined');
  // O aviso do aplicativo continua existindo (é a única entrada sem sessão).
  assert.ok(document.getElementById('account-gate'));
  assert.ok(document.getElementById('gate-notice'));
  dom.window.close();
});

maybeTest('sem sessão, a entrada mostra o aviso do aplicativo (sem formulário de login)', async () => {
  const { dom } = createDom();
  const { document } = dom.window;
  // O aviso está visível e diz para entrar pelo aplicativo.
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.match(document.getElementById('account-gate').textContent, /Entre pelo aplicativo/);
  // Não existe mais formulário de login nem botão "Começar Jogo".
  assert.equal(document.getElementById('account-form'), null);
  assert.equal(document.getElementById('account-username'), null);
  assert.equal(document.getElementById('account-password'), null);
  assert.equal(document.getElementById('launch-game'), null);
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

maybeTest('falha ao carregar o jogo mostra o aviso e libera nova tentativa', async () => {
  const { dom } = createDom();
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
  assert.match(
    document.getElementById('gate-notice').textContent,
    /Não foi possível carregar o jogo/,
  );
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

maybeTest('sessão expirada limpa o token e mostra o aviso do aplicativo', async () => {
  const { dom } = createDom({
    profile: { __httpStatus: 401, __error: 'Session expired.' },
    preset: { localAccountToken: 'test-token', localAccountUsername: 'testelogin' },
  });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.match(document.getElementById('account-gate').textContent, /Entre pelo aplicativo/);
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
