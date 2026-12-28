'use strict';

// Tela de carregamento entre o clique em "Começar Jogo" e o primeiro quadro
// do cliente (index.html).
//
// A tela de entrada combina login + "Começar Jogo" numa única tela. Depois
// do clique em "Começar Jogo", o cliente LayaAir baixa ~11 MB de scripts e
// inicializa o WebGL antes do primeiro quadro. Nesse intervalo a página
// ficava só com o fundo escuro (#06080f) — a "tela preta" de ~3 s.
//
// Como a tela de carregamento some:
// - Quando o cliente avisa que a cena do castelo começou
//   ("local-game-scene-ready", disparado pelo patch do cliente em
//   SceneManager.setScene). É o sinal de que o jogo está entrando — a tela
//   de carregamento do próprio cliente assume dali.
// - Fallback: se a janela de login do cliente montar
//   ("local-game-start-screen-ready") e o jogo não começar em 15 s (o
//   auto-enter não aconteceu), a tela some para o jogador ver a tela de
//   "Começar" do cliente e clicar manualmente.
// - Limite absoluto de 60 s para nunca prender o jogador.
//
// A tela NÃO some mais quando o canvas aparece: o canvas do LayaAir existe
// bem antes da tela de "Começar" do cliente pintar, e era isso que deixava
// a tela preta (a tela de carregamento sumia e a tela do cliente ainda não
// tinha pintado).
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

function startGame(document) {
  document.getElementById('launch-game').click();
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

maybeTest('tela de carregamento começa escondida e a tela de entrada visível', async () => {
  const { dom } = createDom();
  const { document } = dom.window;
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('game-loading-status').textContent, 'Carregando o jogo…');
  // A tela de entrada começa no formulário de login (o "Começar Jogo" só
  // aparece depois de entrar na conta).
  assert.equal(document.getElementById('account-form').hidden, false);
  assert.equal(document.getElementById('account-ready').hidden, true);
  dom.window.close();
});

maybeTest('login mostra o botão "Começar Jogo" e não avança sozinho para o cliente', async () => {
  const { dom, navigations } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  // A tela de entrada continua visível, agora no estado "pronto para jogar".
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('account-form').hidden, true);
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.equal(document.getElementById('launch-game').textContent, 'Começar Jogo');
  assert.match(
    document.getElementById('account-ready-message').textContent,
    /testelogin/,
  );
  // Nada do cliente foi carregado: nem a tela de carregamento, nem o
  // index.js, nem mudança de URL.
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(indexJsInjected(document), false);
  assert.equal(window.location.search, '');
  assert.deepEqual(navigations, []);
  dom.window.close();
});

maybeTest('"Começar Jogo" mostra a tela de carregamento sem recarregar a página', async () => {
  const { dom, navigations, jsdomErrors } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  startGame(document);
  // Sem recarga: a URL muda via replaceState, sem navegação.
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.deepEqual(navigations, []);
  assert.ok(!jsdomErrors.some((message) => /navigation/i.test(message)));
  // A tela de entrada some e a de carregamento aparece no lugar.
  assert.equal(document.getElementById('account-gate').hidden, true);
  assert.equal(document.getElementById('game-loading').hidden, false);
  assert.equal(document.getElementById('game-loading-status').textContent, 'Carregando o jogo…');
  // O cliente começa a carregar (index.js injetado).
  assert.equal(indexJsInjected(document), true);
  dom.window.close();
});

maybeTest('canvas do jogo NÃO esconde a tela de carregamento (correção da tela preta)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  startGame(document);
  assert.equal(document.getElementById('game-loading').hidden, false);
  // O cliente cria o canvas do LayaAir ao inicializar, mas a tela de
  // "Começar" do cliente ainda não pintou. Antes, a tela de carregamento
  // sumia aqui e a página ficava preta até a tela do cliente pintar.
  document.body.appendChild(document.createElement('canvas'));
  await sleep(1500);
  assert.equal(
    document.getElementById('game-loading').hidden, false,
    'a tela de carregamento deve continuar visível mesmo com o canvas criado',
  );
  // A tela de entrada continua escondida.
  assert.equal(document.getElementById('account-gate').hidden, true);
  dom.window.close();
});

maybeTest('"local-game-scene-ready" (cena do castelo) esconde a tela de carregamento', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  startGame(document);
  assert.equal(document.getElementById('game-loading').hidden, false);
  // O canvas existe, mas a tela continua visível até o jogo avisar que a
  // cena do castelo começou.
  document.body.appendChild(document.createElement('canvas'));
  await sleep(200);
  assert.equal(document.getElementById('game-loading').hidden, false);
  window.dispatchEvent(new window.CustomEvent('local-game-scene-ready'));
  await sleep(1100);
  assert.equal(document.getElementById('game-loading').hidden, true);
  // A tela de entrada continua escondida: o jogo assumiu.
  assert.equal(document.getElementById('account-gate').hidden, true);
  dom.window.close();
});

maybeTest('"local-game-start-screen-ready" não esconde na hora, mas esconde após o fallback', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  startGame(document);
  assert.equal(document.getElementById('game-loading').hidden, false);
  // A janela de login do cliente montou, mas o auto-enter não aconteceu.
  // A tela de carregamento NÃO some na hora (dá tempo para o auto-enter).
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  await sleep(1000);
  assert.equal(document.getElementById('game-loading').hidden, false);
  // Após o fallback (15 s), ela some para o jogador ver a tela do cliente
  // e clicar manualmente no "Começar".
  await sleep(15500);
  assert.equal(document.getElementById('game-loading').hidden, true);
  dom.window.close();
});

maybeTest('falha ao carregar o jogo esconde a tela de carregamento e volta à tela de entrada', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  startGame(document);
  assert.equal(document.getElementById('game-loading').hidden, false);
  window.__elGameLoadFailed();
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(document.getElementById('account-gate').hidden, false);
  // Volta ao estado "pronto para jogar": o botão "Começar Jogo" continua lá.
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.equal(document.getElementById('launch-game').textContent, 'Começar Jogo');
  assert.match(
    document.getElementById('account-ready-message').textContent,
    /Não foi possível carregar o jogo/,
  );
  dom.window.close();
});

maybeTest('"Voltar para o login" esconde a tela de carregamento e mostra a tela de entrada', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  startGame(document);
  assert.equal(document.getElementById('game-loading').hidden, false);
  document.getElementById('game-loading-back').click();
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(document.getElementById('account-gate').hidden, false);
  // Volta ao estado "pronto para jogar" (conta continua conectada).
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.equal(document.getElementById('account-form').hidden, true);
  dom.window.close();
});

maybeTest('canvas já existente não mostra a tela de carregamento (jogo já está na tela)', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  // O jogo já carregou antes (ex.: voltou ao login e tocou "Começar Jogo").
  document.body.appendChild(document.createElement('canvas'));
  login(window, document);
  await sleep(100);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.equal(document.getElementById('game-loading').hidden, true);
  startGame(document);
  assert.equal(document.getElementById('account-gate').hidden, true);
  assert.equal(document.getElementById('game-loading').hidden, true);
  dom.window.close();
});

maybeTest('sessão lembrada mostra o botão "Começar Jogo" direto, sem avançar sozinha', async () => {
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
  // A tela de entrada aparece no estado "pronto para jogar": nada do
  // cliente foi carregado e a URL não mudou.
  assert.equal(dom.window.location.search, '');
  assert.deepEqual(navigations, []);
  assert.equal(dom.window.document.getElementById('account-gate').hidden, false);
  assert.equal(dom.window.document.getElementById('account-ready').hidden, false);
  assert.equal(dom.window.document.getElementById('launch-game').textContent, 'Começar Jogo');
  assert.equal(dom.window.document.getElementById('game-loading').hidden, true);
  assert.equal(indexJsInjected(dom.window.document), false);
  // Só depois do clique em "Começar Jogo" o cliente começa a carregar.
  dom.window.document.getElementById('launch-game').click();
  assert.equal(dom.window.location.search, '?user=testelogin&from=WAN');
  assert.equal(dom.window.document.getElementById('account-gate').hidden, true);
  assert.equal(dom.window.document.getElementById('game-loading').hidden, false);
  assert.equal(indexJsInjected(dom.window.document), true);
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
