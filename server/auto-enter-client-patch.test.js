'use strict';

// Auto-enter the game from the client's start screen (WAN) and dispatch
// local-game-scene-ready when the castle scene starts
// (server/auto-enter-client-patch.js).
//
// The 4.2 bundle and the legacy (4.1.12) bundle use different minified
// identifiers ($It/ha/jo/J2 vs f_t/sa/Uo/G$), so the patch is verified
// against both.
//
// Besides the string-level checks (the patch is present, idempotent and the
// bundle stays valid JS), this file runs the patched autoEnterGame for real:
// the method is extracted from the patched bundle and executed against a
// fake login window and a mock Laya.timer with a virtual clock. That is how
// the reported defect is reproduced — the old patch scheduled onEnterGame
// exactly once and never retried — and how the retry tick is verified.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { patchAutoEnterClientBundle } = require('./auto-enter-client-patch');

const BUNDLE_42_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);
const BUNDLE_LEGACY_PATH = path.join(
  __dirname, '..', 'js', 'bundle_release-ad60bfe795.js',
);

function checkPatchedBundle(bundlePath, label) {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchAutoEnterClientBundle(source);
  assert.notEqual(patched, source, `${label}: patch should change the bundle`);

  // Auto-enter: WAN + botão habilitado agenda onEnterGame; QQ Hall mantém
  // o comportamento original (30 s).
  assert.ok(
    patched.includes('this.objData&&this.objData.isWan'),
    `${label}: patched bundle should auto-enter for WAN`,
  );
  assert.ok(
    patched.includes('Laya.timer.once(600,this,this.onEnterGame)'),
    `${label}: patched bundle should schedule onEnterGame shortly after the server list loads`,
  );
  assert.ok(
    patched.includes('Laya.timer.once(3e4,this,this.onEnterGame)'),
    `${label}: patched bundle should keep the QQ Hall 30 s auto-enter`,
  );
  // O auto-enter original (só QQ Hall) não pode permanecer.
  assert.ok(
    !patched.includes('autoEnterGame(){$It.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}')
    && !patched.includes('autoEnterGame(){f_t.isQQHall()&&(Laya.timer.clear(this,this.onEnterGame),Laya.timer.once(3e4,this,this.onEnterGame))}'),
    `${label}: patched bundle should not keep the QQ-Hall-only autoEnterGame`,
  );

  // Retry tick (o defeito relatado): uma tentativa única não basta — o tick
  // observa o estado real do botão e repete a entrada se for cancelada.
  assert.ok(
    patched.includes('Laya.timer.loop(500,this,this.__elAutoEnterTick)'),
    `${label}: patched bundle should poll the Enter button state with a retry tick`,
  );
  assert.ok(
    patched.includes('__elAutoEnterTries>=3'),
    `${label}: patched bundle should cap the enter attempts`,
  );
  assert.ok(
    patched.includes('__elAutoEnterWaits>240'),
    `${label}: patched bundle should cap how long the tick waits for the button`,
  );
  assert.ok(
    patched.includes('now-this.__elAutoEnterLastTry<3000'),
    `${label}: patched bundle should space the enter attempts`,
  );

  // OnHideWind também limpa o tick (senão ele entraria no jogo depois da
  // janela fechar). A guarda (`&&`) existe porque o Timer.clear do Laya
  // lança exceção quando o método é undefined.
  assert.ok(
    patched.includes('this.__elAutoEnterTick&&Laya.timer.clear(this,this.__elAutoEnterTick)'),
    `${label}: OnHideWind should clear the auto-enter tick`,
  );

  // Retry da lista de servidores com atraso (antes era imediato, 3 vezes
  // seguidas, e depois desistia para sempre com o botão desabilitado).
  // O atraso é aplicado à nova requisição em si (requestServerList com os
  // mesmos argumentos) — reagendar o reRequest só queimaria o contador sem
  // pedir a lista de novo.
  assert.ok(
    patched.includes('Laya.timer.once(2e3,this,this.requestServerList,[this.requestPID,this.userName,""!=this.userSite])'),
    `${label}: server-list retry should re-request the list after 2 s`,
  );
  assert.ok(
    !patched.includes('reRequestServerList(){this.requestServerTimes<=this.requestServerMaxTimes?(this.requestServerTimes++,this.requestServerList(this.requestPID,this.userName,""!=this.userSite))'),
    `${label}: server-list retry should not call requestServerList immediately`,
  );

  // Aviso de cena: entrar no castelo dispara local-game-scene-ready.
  assert.ok(
    patched.includes('window.dispatchEvent(new CustomEvent("local-game-scene-ready"))'),
    `${label}: patched bundle should dispatch local-game-scene-ready when the castle scene starts`,
  );

  // Idempotente: aplicar duas vezes é no-op na segunda.
  assert.equal(patchAutoEnterClientBundle(patched), patched, `${label}: patch must be idempotent`);

  // O bundle corrigido continua sendo JavaScript válido.
  new (require('node:vm').Script)(patched);
  return patched;
}

test('auto-enter patch works on the 4.2 bundle', () => {
  checkPatchedBundle(BUNDLE_42_PATH, '4.2');
});

test('auto-enter patch works on the legacy bundle', () => {
  checkPatchedBundle(BUNDLE_LEGACY_PATH, 'legacy');
});

test('auto-enter patch is a no-op when the anchors are absent', () => {
  assert.throws(
    () => patchAutoEnterClientBundle('var x = 1;'),
    /Could not find autoEnterGame/,
  );
});

// --- Execução real do autoEnterGame corrigido -----------------------------
//
// Extrai o método do bundle corrigido e o executa contra uma janela de login
// falsa e um Laya.timer falso com relógio virtual. O método usa Date.now()
// para espaçar as tentativas, então o relógio virtual também alimenta o
// Date.now durante a simulação.

function extractMethod(source, name) {
  const head = `${name}(){`;
  const start = source.indexOf(head);
  assert.ok(start >= 0, `method ${name} not found in the patched bundle`);
  const bodyStart = source.indexOf('{', start + head.length - 1);
  let depth = 1;
  let j = bodyStart + 1;
  let quote = null;
  while (j < source.length && depth > 0) {
    const ch = source[j];
    if (quote) {
      if (ch === '\\') { j += 2; continue; }
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
    }
    j++;
  }
  assert.equal(depth, 0, `unbalanced braces in ${name}`);
  return source.slice(start, j);
}

function createMockTimer() {
  let now = 0;
  const handlers = [];
  const timer = {
    loop(delay, caller, method, args, coverBefore = true) {
      if (coverBefore !== false) timer.clear(caller, method);
      handlers.push({ delay, caller, method, args: args || null, next: now + delay, repeat: true });
    },
    once(delay, caller, method, args, coverBefore = true) {
      if (coverBefore !== false) timer.clear(caller, method);
      handlers.push({ delay, caller, method, args: args || null, next: now + delay, repeat: false });
    },
    clear(caller, method) {
      // O Timer.clear do Laya lança exceção com método undefined
      // (lê method.$_TID); o mock reproduz isso para o teste da guarda.
      if (method === undefined) throw new TypeError('Cannot read properties of undefined');
      for (let i = handlers.length - 1; i >= 0; i--) {
        if (handlers[i].caller === caller && handlers[i].method === method) handlers.splice(i, 1);
      }
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let due = null;
        let dueIndex = -1;
        for (let i = 0; i < handlers.length; i++) {
          if (handlers[i].next <= end && (due === null || handlers[i].next < due.next)) {
            due = handlers[i];
            dueIndex = i;
          }
        }
        if (!due) break;
        now = due.next;
        if (!due.repeat) handlers.splice(dueIndex, 1);
        else due.next += due.delay;
        // O Timer do Laya aplica os args do once/loop no método.
        due.method.apply(due.caller, due.args || []);
      }
      now = end;
    },
    pending() { return handlers.length; },
  };
  return { timer, getNow: () => now };
}

// Roda o autoEnterGame corrigido (extraído do bundle) numa janela falsa.
// `enterBehavior`: o que o onEnterGame falso faz quando dispara — 'launch'
// (entra no jogo e desabilita o botão, como o real) ou 'refuse' (recusa e
// deixa o botão habilitado, como servidor em manutenção).
// `autostart`: se a URL tem ?autostart=1 (fluxo do app de login). Sem ele o
// auto-enter NÃO dispara — o jogador já logado vê "Iniciar" na tela inicial
// e clica para entrar (Diego, 2 jan 2027).
function runAutoEnter(patchedBundle, { buttonEnabledAtStart = true, enterBehavior = 'launch', autostart = true } = {}) {
  const { timer, getNow } = createMockTimer();
  const Laya = { timer };
  // O método referencia $It (4.2) ou f_t (legacy) — ambos existem no escopo.
  const $It = { isQQHall: () => false, GetUrlQueryString: (k) => (k === 'autostart' && autostart ? '1' : null) };
  const f_t = { isQQHall: () => false, GetUrlQueryString: (k) => (k === 'autostart' && autostart ? '1' : null) };
  const methodSrc = extractMethod(patchedBundle, 'autoEnterGame');
  const holder = eval(`({ ${methodSrc} })`);
  const enterCalls = [];
  const fakeWindow = {
    objData: { isWan: true },
    btnEnterGame: { enabled: buttonEnabledAtStart },
    onEnterGame() {
      enterCalls.push(getNow());
      if (enterBehavior === 'launch') this.btnEnterGame.enabled = false;
    },
  };
  const realDateNow = Date.now;
  Date.now = () => getNow();
  try {
    holder.autoEnterGame.call(fakeWindow);
    return { timer, getNow, enterCalls, fakeWindow, Laya, $It, f_t };
  } finally {
    Date.now = realDateNow;
  }
}

test('auto-enter: botão já habilitado entra sozinho após 600 ms', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: true });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    assert.equal(sim.enterCalls.length, 0, 'nada antes dos 600 ms');
    sim.timer.advance(500);
    assert.equal(sim.enterCalls.length, 0, 'o tick ainda não agendou (500 ms)');
    sim.timer.advance(600);
    assert.equal(sim.enterCalls.length, 1, 'onEnterGame disparou uma vez');
    // O tick percebe na próxima volta (botão desabilitado após a entrada) e
    // para — ele não fica rodando depois que o jogo começou.
    sim.timer.advance(600);
    assert.equal(sim.timer.pending(), 0, 'o tick parou depois que o jogo começou');
  } finally {
    Date.now = realDateNow;
  }
});

test('auto-enter: lista lenta (botão desabilitado) espera e entra quando habilita', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: false });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    // A lista demora 5 s para carregar: nada acontece enquanto o botão está
    // desabilitado — o defeito antigo nem chegava aqui (a tentativa única já
    // tinha sido descartada).
    sim.timer.advance(5000);
    assert.equal(sim.enterCalls.length, 0, 'sem entrada enquanto o botão está desabilitado');
    assert.ok(sim.timer.pending() > 0, 'o tick continua esperando');
    // A lista carregou e habilitou o botão.
    sim.fakeWindow.btnEnterGame.enabled = true;
    sim.timer.advance(500);
    sim.timer.advance(600);
    assert.equal(sim.enterCalls.length, 1, 'onEnterGame disparou depois que o botão habilitou');
  } finally {
    Date.now = realDateNow;
  }
});

test('auto-enter: tentativa cancelada (janela escondeu) é repetida', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: true });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    sim.timer.advance(1100);
    assert.equal(sim.enterCalls.length, 1, 'primeira tentativa agendada');
    // A janela escondeu e o OnHideWind limpou o timer do onEnterGame antes
    // dele disparar — simula cancelando o once pendente. O botão continua
    // habilitado (a entrada não aconteceu).
    sim.fakeWindow.btnEnterGame.enabled = true;
    sim.timer.clear(sim.fakeWindow, sim.fakeWindow.onEnterGame);
    // O tick percebe (botão ainda habilitado após 3 s) e agenda de novo.
    sim.timer.advance(3500);
    assert.equal(sim.enterCalls.length, 2, 'a tentativa cancelada foi repetida');
  } finally {
    Date.now = realDateNow;
  }
});

test('auto-enter: entrada recusada tenta de novo, mas para após 3 tentativas', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: true, enterBehavior: 'refuse' });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    sim.timer.advance(30000);
    assert.equal(sim.enterCalls.length, 3, 'no máximo 3 tentativas de entrada');
    assert.equal(sim.timer.pending(), 0, 'o tick para depois das 3 tentativas');
    assert.equal(sim.fakeWindow.btnEnterGame.enabled, true, 'o botão continua habilitado para o clique manual');
  } finally {
    Date.now = realDateNow;
  }
});

test('auto-enter: botão nunca habilita para após o limite de espera', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: false });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    sim.timer.advance(130000);
    assert.equal(sim.enterCalls.length, 0, 'nenhuma entrada sem o botão habilitado');
    assert.equal(sim.timer.pending(), 0, 'o tick para após 120 s esperando');
  } finally {
    Date.now = realDateNow;
  }
});

test('auto-enter: fora do WAN não agenda nada', () => {
  const patched = checkPatchedBundle(BUNDLE_LEGACY_PATH, 'legacy');
  const { timer } = createMockTimer();
  const Laya = { timer };
  const $It = { isQQHall: () => false };
  const f_t = { isQQHall: () => false };
  const methodSrc = extractMethod(patched, 'autoEnterGame');
  const holder = eval(`({ ${methodSrc} })`);
  const fakeWindow = {
    objData: { isWan: false },
    btnEnterGame: { enabled: true },
    onEnterGame() { throw new Error('should not be called'); },
  };
  holder.autoEnterGame.call(fakeWindow);
  assert.equal(timer.pending(), 0, 'sem tick fora do WAN');
});

test('auto-enter: sem ?autostart=1 não agenda nada (o jogador clica em Iniciar)', () => {
  // Fluxo normal (entrada direta no jogo, já logado): a tela inicial é o
  // login — o botão mostra "Iniciar" e o jogador clica. Auto-enter aqui
  // pularia a tela inicial e o jogador nunca veria qual conta vai entrar.
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: true, autostart: false });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    sim.timer.advance(30000);
    assert.equal(sim.enterCalls.length, 0, 'nenhuma entrada sem ?autostart=1');
    assert.equal(sim.timer.pending(), 0, 'nenhum tick sem ?autostart=1');
  } finally {
    Date.now = realDateNow;
  }
});

test('auto-enter: com ?autostart=1 entra sozinho (fluxo do app de login)', () => {
  // O app de login navega para a raiz com ?autostart=1 e sessão válida:
  // entra direto, sem passar pela tela de login.
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runAutoEnter(patched, { buttonEnabledAtStart: true, autostart: true });
  const realDateNow = Date.now;
  Date.now = () => sim.getNow();
  try {
    sim.timer.advance(1100);
    assert.equal(sim.enterCalls.length, 1, 'onEnterGame disparou com ?autostart=1');
  } finally {
    Date.now = realDateNow;
  }
});

// --- Execução real do reRequestServerList corrigido ----------------------
//
// O retry da lista de servidores tem que pedir a lista de novo (com os
// mesmos argumentos), não só reagendar a si mesmo: reagendar o reRequest
// queimaria o contador sem nenhuma requisição e o erro apareceria sem
// nenhuma nova tentativa. Este teste roda o método corrigido contra uma
// janela falsa cujo requestServerList falha N vezes (o callback de erro do
// HTTP chama reRequestServerList, como no cliente real) e depois recupera.

// Roda o reRequestServerList corrigido (extraído do bundle) numa janela
// falsa. `failures`: quantas chamadas do requestServerList falso falham
// antes de uma ter sucesso (Infinity = falha sempre).
function runReRequest(patchedBundle, { failures = Infinity } = {}) {
  const { timer, getNow } = createMockTimer();
  const Laya = { timer };
  const popupShown = [];
  let networkAlertShown = 0;
  const Va = { Instance: { show(msg) { popupShown.push(msg); } } };
  const B = { Instance: { GetTranslation(key) { return key; } } };
  const f1 = { Instance: { getChannel() { return { showNetworkAlert() { networkAlertShown++; } }; } } };
  const igt = { yyz() {} };
  const methodSrc = extractMethod(patchedBundle, 'reRequestServerList');
  const holder = eval(`({ ${methodSrc} })`);
  const requests = [];
  let attempts = 0;
  const fakeWindow = {
    requestServerTimes: 0,
    requestServerMaxTimes: 3,
    requestPID: 'pid-1',
    userName: 'teste1',
    userSite: 'wan',
    requestServerList(pid, userName, siteFlag) {
      requests.push([pid, userName, siteFlag, getNow()]);
      attempts++;
      // Falha: o callback de erro do HTTP chama reRequestServerList.
      if (attempts <= failures) holder.reRequestServerList.call(fakeWindow);
    },
  };
  return {
    timer, getNow, requests, popupShown,
    get networkAlertShown() { return networkAlertShown; },
    fakeWindow, holder,
  };
}

test('reRequest: falha na lista pede a lista de novo após 2 s, até 4 tentativas', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runReRequest(patched, { failures: Infinity });
  // Simula a primeira falha: o callback de erro chama reRequestServerList.
  sim.holder.reRequestServerList.call(sim.fakeWindow);
  assert.equal(sim.requests.length, 0, 'nada antes dos 2 s');
  assert.equal(sim.timer.pending(), 1, 'um retry agendado');
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 1, 'primeira nova requisição após 2 s');
  assert.deepEqual(
    sim.requests[0].slice(0, 3),
    ['pid-1', 'teste1', true],
    'a requisição usa os mesmos argumentos da original (site não vazio)',
  );
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 2, 'segunda tentativa após mais 2 s');
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 3, 'terceira tentativa');
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 4, 'quarta tentativa');
  // A quarta falhou e o contador estourou: mostra o erro e para.
  assert.equal(sim.popupShown.length, 1, 'o erro failedReadServerList aparece após esgotar as tentativas');
  assert.equal(sim.popupShown[0], 'login.failedReadServerList', 'o erro é o da lista de servidores');
  assert.equal(sim.networkAlertShown, 1, 'o alerta de rede aparece');
  assert.equal(sim.timer.pending(), 0, 'nenhum retry pendente depois do erro');
  sim.timer.advance(30000);
  assert.equal(sim.requests.length, 4, 'nenhuma requisição depois do erro');
});

test('reRequest: falha temporária recupera na terceira tentativa, sem erro', () => {
  const patched = checkPatchedBundle(BUNDLE_42_PATH, '4.2');
  const sim = runReRequest(patched, { failures: 2 });
  sim.holder.reRequestServerList.call(sim.fakeWindow);
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 1, 'primeira nova requisição após 2 s');
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 2, 'segunda tentativa após mais 2 s');
  sim.timer.advance(2000);
  assert.equal(sim.requests.length, 3, 'terceira tentativa recupera (não falhou)');
  assert.equal(sim.popupShown.length, 0, 'sem erro quando a lista recupera');
  assert.equal(sim.networkAlertShown, 0, 'sem alerta de rede quando a lista recupera');
  assert.equal(sim.timer.pending(), 0, 'sem retry pendente depois do sucesso');
  sim.timer.advance(30000);
  assert.equal(sim.requests.length, 3, 'nenhuma requisição extra depois do sucesso');
});
