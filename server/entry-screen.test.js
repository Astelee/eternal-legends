'use strict';

// Tela inicial como login (Diego, 2 jan 2027): a página carrega o cliente
// direto na tela inicial do jogo e, sem sessão, um overlay de login/criação
// de conta aparece SOBRE a tela inicial (quando ela fica pronta). O overlay
// tem abas "Entrar"/"Criar conta", usuário, senha com mostrar/ocultar e
// "Lembrar-me". O login recarrega a página com ?user= (o cliente inicia já
// logado e o botão vira "Iniciar" com o ID da conta acima dele); o registro
// cria a conta e volta para a aba de login.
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

function createDom({ url = 'http://localhost:18099/', loginFails = false, preset = null } = {}) {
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
      if (preset) {
        for (const [key, value] of Object.entries(preset)) {
          if (key.startsWith('session:')) window.sessionStorage.setItem(key.slice(8), value);
          else window.localStorage.setItem(key, value);
        }
      }
      window.fetch = async (input, init = {}) => {
        const target = String(input);
        const json = async () => {
          if (target.includes('/api/auth/login')) {
            if (loginFails) return { error: 'Username or password is incorrect.' };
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
        if (target.includes('/api/auth/login') && loginFails) {
          return { ok: false, status: 401, json };
        }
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

function showOverlay(window, document) {
  window.dispatchEvent(new window.CustomEvent('local-game-start-screen-ready'));
  assert.equal(document.getElementById('start-login-overlay').hidden, false);
}

function fillLogin(document, { username = 'testelogin', password = 'senha1234', confirm = null } = {}) {
  document.getElementById('start-login-username').value = username;
  document.getElementById('start-login-password').value = password;
  if (confirm !== null) document.getElementById('start-login-confirm').value = confirm;
}

function submitForm(window, document) {
  document.getElementById('start-login-form').dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }),
  );
}

const run = test;
const maybeTest = (name, fn) => run(name, { skip: !JSDOM }, async (t) => {
  if (!JSDOM) t.skip('jsdom não instalado: ' + (jsdomError && jsdomError.message));
  await fn(t);
});

maybeTest('sem sessão, o overlay de login aparece sobre a tela inicial pronta', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  // O cliente já começou a carregar direto no boot; o overlay ainda está
  // escondido até a tela inicial do cliente ficar pronta.
  assert.equal(document.getElementById('start-login-overlay').hidden, true);
  showOverlay(window, document);
  // O overlay tem o formulário de login (aba Entrar ativa), sem formulário web.
  assert.equal(document.getElementById('account-form'), null);
  assert.equal(document.getElementById('start-login-form').hidden, false);
  assert.equal(document.getElementById('start-login-tab').getAttribute('aria-pressed'), 'true');
  assert.equal(document.getElementById('start-register-tab').getAttribute('aria-pressed'), 'false');
  assert.equal(document.getElementById('start-confirm-field').hidden, true);
  assert.equal(document.getElementById('start-login-submit').textContent, 'Entrar no Reino');
  assert.ok(document.getElementById('start-remember-me').checked, 'Lembrar-me marcado por padrão');
  dom.window.close();
});

maybeTest('login no overlay recarrega a página com ?user= (cliente inicia logado)', async () => {
  const { dom, navigations } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  showOverlay(window, document);
  fillLogin(document);
  submitForm(window, document);
  await sleep(100);
  // O login guarda o token e recarrega com ?user= — o cliente inicia já
  // logado e a tela inicial mostra "Iniciar" com o ID da conta.
  assert.deepEqual(navigations, ['/?user=testelogin&from=WAN']);
  assert.equal(window.localStorage.getItem('localAccountToken'), 'test-token');
  assert.equal(window.localStorage.getItem('localAccountUsername'), 'testelogin');
  assert.equal(window.localStorage.getItem('localAccountUserId'), '7');
  dom.window.close();
});

maybeTest('criar conta no overlay cria e volta para a aba de login', async () => {
  const { dom, navigations } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  showOverlay(window, document);
  document.getElementById('start-register-tab').click();
  assert.equal(document.getElementById('start-register-tab').getAttribute('aria-pressed'), 'true');
  assert.equal(document.getElementById('start-confirm-field').hidden, false);
  assert.equal(document.getElementById('start-login-submit').textContent, 'Criar conta');
  fillLogin(document, { confirm: 'senha1234' });
  submitForm(window, document);
  await sleep(100);
  // Conta criada: volta para a aba de login com a mensagem de sucesso e o
  // usuário pré-preenchido; não navega (o jogador entra com a senha).
  assert.deepEqual(navigations, []);
  assert.equal(document.getElementById('start-login-tab').getAttribute('aria-pressed'), 'true');
  assert.match(document.getElementById('start-login-message').textContent, /Conta criada/);
  assert.equal(document.getElementById('start-login-username').value, 'testelogin');
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  dom.window.close();
});

maybeTest('criar conta com senhas diferentes mostra o erro e não envia', async () => {
  const { dom, navigations } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  showOverlay(window, document);
  document.getElementById('start-register-tab').click();
  fillLogin(document, { confirm: 'outra-senha' });
  submitForm(window, document);
  await sleep(100);
  assert.deepEqual(navigations, []);
  assert.match(document.getElementById('start-login-message').textContent, /As senhas não coincidem/);
  dom.window.close();
});

maybeTest('login com senha errada mostra a mensagem traduzida', async () => {
  const { dom, navigations } = createDom({ loginFails: true });
  const { window, document } = dom.window;
  await sleep(50);
  showOverlay(window, document);
  fillLogin(document, { password: 'senha-errada' });
  submitForm(window, document);
  await sleep(100);
  assert.deepEqual(navigations, []);
  assert.match(document.getElementById('start-login-message').textContent, /Usuário ou senha incorretos/);
  assert.equal(window.localStorage.getItem('localAccountToken'), null);
  dom.window.close();
});

maybeTest('mostrar/ocultar senha alterna o tipo do campo', async () => {
  const { dom } = createDom();
  const { window, document } = dom.window;
  await sleep(50);
  showOverlay(window, document);
  const password = document.getElementById('start-login-password');
  assert.equal(password.type, 'password');
  document.getElementById('start-password-toggle').click();
  assert.equal(password.type, 'text');
  document.getElementById('start-password-toggle').click();
  assert.equal(password.type, 'password');
  dom.window.close();
});

maybeTest('aviso de logout aparece no overlay e o usuário é pré-preenchido', async () => {
  const { dom } = createDom({
    preset: {
      'session:localLogoutNotice': 'Você saiu. Seu personagem e seu progresso estão salvos.',
      'session:localLogoutRevoked': 'true',
      'session:localLogoutUsername': 'testelogin',
    },
  });
  const { window, document } = dom.window;
  await sleep(50);
  showOverlay(window, document);
  assert.match(document.getElementById('start-login-message').textContent, /Você saiu/);
  assert.equal(document.getElementById('start-login-username').value, 'testelogin');
  dom.window.close();
});
