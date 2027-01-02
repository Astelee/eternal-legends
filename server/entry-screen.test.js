'use strict';

// Tela de entrada combinada: login + "Começar Jogo" numa única tela
// (index.html), como no jogo oficial.
//
// Ao abrir o app, cai direto nessa tela: identidade Eternal Legends, o
// formulário de login (abas "Entrar"/"Criar conta", usuário, senha com
// mostrar/ocultar, "Lembrar-me"), a exibição do servidor ("Eternal
// Legends"), a engrenagem de configurações e o botão "Começar Jogo".
//
// - Sem login: mostra o formulário. Ao logar, a tela passa a mostrar o
//   botão "Começar Jogo" em destaque (sem recarregar e sem avançar sozinho
//   para o cliente).
// - Com sessão lembrada: mostra direto o botão "Começar Jogo" com a conta
//   conectada.
// - Ao clicar em "Começar Jogo": carrega o cliente LayaAir diretamente
//   (o download de ~11 MB acontece DEPOIS do clique, não antes).
// - "Mudar de conta" (engrenagem) volta para o formulário de login.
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

function createDom({ url = 'http://localhost:18099/', token = null } = {}) {
  const navigations = [];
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
      if (token) {
        window.localStorage.setItem('localAccountToken', token);
        window.localStorage.setItem('localAccountUsername', 'testelogin');
      }
      window.fetch = async (input, init = {}) => {
        const target = String(input);
        const json = async () => {
          if (target.includes('/api/auth/login')) {
            return {
              token: 'test-token',
              account: { userName: 'testelogin', nickName: 'testelogin', userId: 7, hasCharacter: false },
            };
          }
          if (target.includes('/api/auth/register')) {
            return { account: { userName: 'testelogin' } };
          }
          if (target.includes('/api/profile')) {
            return {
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
  return { dom, navigations };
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

maybeTest('abre na tela combinada: formulário de login visível, "Começar Jogo" escondido', async () => {
  const { dom } = createDom();
  const { document } = dom.window;
  // Identidade do jogo e servidor exibidos.
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.match(document.querySelector('.gate-title').textContent, /ETERNAL LEGENDS/);
  assert.match(document.querySelector('.gate-realm').textContent, /Eternal Legends/);
  assert.ok(document.getElementById('settings-open'), 'engrenagem de configurações presente');
  // Formulário de login visível; o "Começar Jogo" só aparece depois do login.
  assert.equal(document.getElementById('account-form').hidden, false);
  assert.equal(document.getElementById('account-tabs').hidden, false);
  assert.equal(document.getElementById('login-tab').getAttribute('aria-pressed'), 'true');
  assert.equal(document.getElementById('account-ready').hidden, true);
  assert.equal(document.getElementById('game-loading'), null);
  dom.window.close();
});

maybeTest('login mostra o botão "Começar Jogo" com a conta e o reino', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  // O formulário some e o estado "pronto para jogar" aparece na mesma tela.
  assert.equal(document.getElementById('account-form').hidden, true);
  assert.equal(document.getElementById('account-tabs').hidden, true);
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.equal(document.getElementById('account-card-title').textContent, 'Pronto para jogar');
  assert.match(
    document.getElementById('account-ready-message').textContent,
    /testelogin/,
  );
  assert.match(document.getElementById('account-ready-message').textContent, /ainda não tem personagem/);
  assert.equal(document.querySelector('.account-server').textContent, 'Reino: Eternal Legends');
  assert.equal(document.getElementById('launch-game').textContent, 'Começar Jogo');
  // Sem avançar sozinho: a tela de entrada continua visível e o cliente não
  // começou a carregar.
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(window.location.search, '');
  assert.equal(
    [...document.querySelectorAll('script')].some((s) => s.getAttribute('src') === 'index.js'),
    false,
  );
  dom.window.close();
});

maybeTest('sessão lembrada mostra o botão "Começar Jogo" direto com a conta conectada', async () => {
  const { dom } = createDom({ token: 'test-token' });
  const { window, document } = dom.window;
  await sleep(150);
  assert.equal(document.getElementById('account-gate').hidden, false);
  assert.equal(document.getElementById('account-form').hidden, true);
  assert.equal(document.getElementById('account-ready').hidden, false);
  assert.equal(document.getElementById('launch-game').textContent, 'Começar Jogo');
  assert.match(
    document.getElementById('account-ready-message').textContent,
    /Bem-vindo de volta, testelogin/,
  );
  // Nada do cliente foi carregado e a URL não mudou.
  assert.equal(document.getElementById('game-loading').hidden, true);
  assert.equal(window.location.search, '');
  assert.equal(
    [...document.querySelectorAll('script')].some((s) => s.getAttribute('src') === 'index.js'),
    false,
  );
  dom.window.close();
});

maybeTest('clicar em "Começar Jogo" carrega o cliente diretamente, sem overlay', async () => {
  const { dom, navigations } = createDom();
  const { window, document } = dom.window;
  login(window, document);
  await sleep(100);
  document.getElementById('launch-game').click();
  assert.equal(window.location.search, '?user=testelogin&from=WAN');
  assert.deepEqual(navigations, []);
  assert.equal(document.getElementById('account-gate').hidden, true);
  assert.equal(document.getElementById('game-loading'), null);
  assert.equal(
    [...document.querySelectorAll('script')].some((s) => s.getAttribute('src') === 'index.js'),
    true,
  );
  dom.window.close();
});

maybeTest('engrenagem mostra a conta conectada e "Mudar de conta" volta ao login', async () => {
  const { dom } = createDom({ token: 'test-token' });
  const { window, document } = dom.window;
  await sleep(150);
  // A engrenagem mostra a conta conectada e libera a troca de conta.
  document.getElementById('settings-open').click();
  assert.equal(document.getElementById('settings-overlay').hidden, false);
  assert.match(
    document.getElementById('settings-account-name').textContent,
    /Conectado como testelogin/,
  );
  assert.equal(document.getElementById('settings-switch-account').disabled, false);
  // "Mudar de conta" revoga a sessão e limpa o token. Na página real o
  // reload seguinte mostra o formulário de login (sem token salvo); no
  // jsdom o reload não acontece, então valida-se o logout em si.
  document.getElementById('settings-switch-account').click();
  await sleep(100);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  assert.equal(window.localStorage.getItem('localAccountUsername'), null);
  assert.match(window.sessionStorage.getItem('localLogoutNotice') || '', /Você saiu/);
  dom.window.close();
});

maybeTest('sem conta conectada a engrenagem mostra "Nenhuma conta conectada" e desabilita a troca', async () => {
  const { dom } = createDom();
  const { document } = dom.window;
  document.getElementById('settings-open').click();
  assert.equal(
    document.getElementById('settings-account-name').textContent,
    'Nenhuma conta conectada',
  );
  assert.equal(document.getElementById('settings-switch-account').disabled, true);
  dom.window.close();
});
