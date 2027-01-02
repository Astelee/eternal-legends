'use strict';

// Entrada do jogo (index.html): a tela inicial do cliente É o login
// (Diego, 2 jan 2027). Não há mais formulário web antes do jogo: a página
// carrega o cliente direto na tela inicial, e quando não há sessão um
// overlay de login/criação de conta aparece SOBRE a tela inicial.
// Logado, o botão do cliente vira "Iniciar" com o ID da conta acima dele
// (patch server/start-screen-login-client-patch.js); clicar em "Iniciar"
// entra no jogo ou mostra a seleção de campeão (o cliente mostra a criação
// quando a conta não tem personagem).
//
// - Sem sessão: o cliente carrega direto no boot; o overlay aparece quando
//   a tela inicial fica pronta (evento local-game-start-screen-ready) ou
//   após 15 s. O login no overlay recarrega a página com ?user=.
// - Com sessão (cookie injetado pelo servidor ou token salvo válido): o
//   cliente carrega já logado, sem overlay.
// - Autostart do app de login (?autostart=1 + sessão válida): entra direto.
// - Falha ao carregar o jogo: o overlay mostra um erro com "Tentar novamente".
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

function createDom({ url = 'http://localhost:18099/', profile = null, preset = null, autostart = null, sessionUser = null } = {}) {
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
      // Sessão do cookie: o servidor injeta window.__elSessionUser quando
      // o crossAccountSession é válido (vale com ou sem ?autostart=1).
      if (sessionUser) window.__elSessionUser = sessionUser;
      // matchMedia não existe no jsdom: só `.matches` é usado.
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

function indexJsCount(document) {
  return [...document.querySelectorAll('script')].filter(
    (script) => script.getAttribute('src') === 'index.js',
  ).length;
}

const run = test;
const maybeTest = (name, fn) => run(name, { skip: !JSDOM }, async (t) => {
  if (!JSDOM) t.skip('jsdom não instalado: ' + (jsdomError && jsdomError.message));
  await fn(t);
});

maybeTest('não há mais formulário web de login nem tela de carregamento', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  // Nenhum elemento do overlay antigo nem do formulário web existe.
  assert.equal(document.getElementById('game-loading'), null);
  assert.equal(document.getElementById('game-loading-status'), null);
  assert.equal(document.getElementById('game-loading-back'), null);
  assert.equal(document.getElementById('account-gate'), null);
  assert.equal(document.getElementById('account-form'), null);
  assert.equal(document.getElementById('account-username'), null);
  assert.equal(document.getElementById('settings-overlay'), null);
  // Nem as funções que os mostravam/escondiam.
  assert.equal(typeof window.__elShowGameLoading, 'undefined');
  assert.equal(typeof window.__elHideGameLoading, 'undefined');
  // A entrada é o overlay de login sobre a tela inicial (escondido até a
  // tela inicial ficar pronta e só quando não há sessão).
  assert.ok(document.getElementById('start-login-overlay'));
  assert.ok(document.getElementById('start-login-form'));
  assert.ok(document.getElementById('start-login-username'));
  assert.equal(typeof window.__elShowStartLogin, 'function');
  assert.equal(typeof window.__elHideStartLogin, 'function');
  // O cliente já começou a carregar direto no boot (sem clique).
  assert.equal(indexJsInjected(document), true);
  dom.window.close();
});

maybeTest('sem sessão, o overlay de login aparece quando a tela inicial fica pronta', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  // O cliente carrega direto; o overlay ainda está escondido (a tela
  // inicial do cliente ainda não sinalizou que está pronta).
  assert.equal(indexJsInjected(document), true);
  assert.equal(document.getElementById('start-login-overlay').hidden, true);
  // A tela inicial do cliente ficou pronta: o overlay de login aparece.
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  assert.equal(document.getElementById('start-login-overlay').hidden, false);
  assert.equal(document.getElementById('start-login-form').hidden, false);
  assert.equal(document.getElementById('start-login-username').type, 'text');
  assert.equal(document.getElementById('start-login-password').type, 'password');
  assert.equal(document.getElementById('start-login-tab').getAttribute('aria-pressed'), 'true');
  dom.window.close();
});

maybeTest('startLocalGame é idempotente (não duplica o cliente)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  // O boot já injetou o index.js uma vez.
  assert.equal(indexJsCount(document), 1);
  window.startLocalGame();
  window.startLocalGame();
  await sleep(50);
  assert.equal(indexJsCount(document), 1, 'startLocalGame não duplica o cliente');
  dom.window.close();
});

maybeTest('falha ao carregar o jogo mostra o erro com "Tentar novamente"', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  const firstScript = [...document.querySelectorAll('script')].find(
    (script) => script.getAttribute('src') === 'index.js',
  );
  assert.ok(firstScript, 'index.js injetado no boot');
  // O script falhou ao carregar (erro de rede): o overlay mostra o erro e
  // libera a flag para uma nova tentativa.
  firstScript.dispatchEvent(new window.Event('error'));
  await sleep(50);
  assert.equal(document.getElementById('start-login-overlay').hidden, false);
  assert.equal(document.getElementById('start-login-form').hidden, true);
  assert.equal(document.getElementById('start-login-error').hidden, false);
  assert.match(document.getElementById('start-login-error-message').textContent, /Não foi possível carregar o jogo/);
  assert.equal(window.__localGameStarted, false);
  // "Tentar novamente" injeta o index.js de novo e esconde o erro.
  document.getElementById('start-login-retry').click();
  assert.equal(indexJsCount(document), 2, 'a segunda tentativa injeta o index.js de novo');
  assert.equal(document.getElementById('start-login-error').hidden, true);
  dom.window.close();
});

maybeTest('autostart entra direto no jogo, sem overlay', async () => {
  const { dom } = createDom({
    url: 'http://localhost:18099/?autostart=1',
    autostart: { user: 'testelogin' },
    sessionUser: { user: 'testelogin', userId: 7 },
  });
  const { window, document } = dom.window;
  await sleep(200);
  // O cliente começa a carregar direto e o overlay nunca aparece.
  assert.equal(indexJsInjected(document), true);
  assert.equal(document.getElementById('start-login-overlay').hidden, true);
  assert.equal(document.getElementById('game-loading'), null);
  assert.equal(window.location.search, '?user=testelogin&from=WAN&autostart=1');
  assert.deepEqual(window.__elAccount, { userName: 'testelogin', userId: 7 });
  dom.window.close();
});

maybeTest('sessão do cookie carrega o cliente já logado, sem overlay', async () => {
  const { dom } = createDom({
    sessionUser: { user: 'testelogin', userId: 7 },
  });
  const { window, document } = dom.window;
  await sleep(100);
  assert.equal(indexJsInjected(document), true);
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.deepEqual(window.__elAccount, { userName: 'testelogin', userId: 7 });
  // Mesmo com a tela inicial pronta, o overlay não aparece (há sessão).
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  assert.equal(document.getElementById('start-login-overlay').hidden, true);
  dom.window.close();
});

maybeTest('token salvo válido carrega o cliente já logado, sem overlay', async () => {
  const { dom } = createDom({
    preset: { localAccountToken: 'test-token' },
  });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(indexJsInjected(document), true);
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.deepEqual(window.__elAccount, { userName: 'testelogin', userId: 7 });
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  assert.equal(document.getElementById('start-login-overlay').hidden, true);
  dom.window.close();
});

maybeTest('sessão expirada limpa o token e o overlay aparece na tela inicial', async () => {
  const { dom } = createDom({
    profile: { __httpStatus: 401, __error: 'Session expired.' },
    preset: { localAccountToken: 'test-token', localAccountUsername: 'testelogin' },
  });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  // O cliente carregou sem conta; na tela inicial pronta o overlay aparece.
  assert.equal(indexJsInjected(document), true);
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  assert.equal(document.getElementById('start-login-overlay').hidden, false);
  assert.equal(document.getElementById('start-login-form').hidden, false);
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
