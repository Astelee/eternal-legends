'use strict';

// Regression: a mass level-up (grade 3 -> 100) with max Balens/vipGp must
// not break a fresh WS login. Mirrors the live incident (9,999 EXP Book
// Lv.4 + max Balens grant, books used to jump to grade 100), then checks
// a FRESH WS login succeeds. Guards the level-up + login path.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const EXP_BOOK = 2030706;
const MAX_CURRENCY = 2147483647;
// The safe wallet cap (INT32_MAX minus 100,000 headroom): admin grants and
// all currency gains clamp here, because the client black-screens when a
// currency sits exactly at INT32_MAX (Ivoneide / Neide, Dec 31, 2026).
const { SAFE_CURRENCY_CAP } = require('./currencies');

function checksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function transformPacket(input, key, encrypt) {
  const output = Buffer.alloc(input.length);
  for (let index = 0; index < input.length; index += 1) {
    if (index === 0) output[index] = input[index] ^ key[0];
    else {
      const previous = encrypt ? output[index - 1] : input[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      output[index] = encrypt
        ? ((input[index] ^ key[index % 8]) + previous) & 0xff
        : (input[index] - previous ^ key[index % 8]) & 0xff;
    }
  }
  return output;
}

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
  return transformPacket(packet, key, true);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(predicate, child, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function spawnServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mass-levelup-'));
  const logDir = path.join(dataDir, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  await waitFor(async () => {
    try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
  }, child, 'isolated game server health');
  return {
    child, gameBase, adminBase, gamePort, databasePath,
    diagnostics: () => output.slice(-3000),
  };
}

async function wsLogin(gamePort, accountId, child) {
  const received = [];
  const packetErrors = [];
  const socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const rxKey = DEFAULT_KEY.slice();
  socket.addEventListener('message', (event) => {
    try {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      received.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    } catch (error) {
      packetErrors.push(error);
    }
  });
  let txKey = DEFAULT_KEY.slice();
  const send = (code, messageType, payload, clientId) => {
    const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
    socket.send(encodePacket(code, clientId, body, txKey));
  };
  send(20001, gameProto.player.LoginReqMsg, { playerId: accountId, ekeys: DEFAULT_KEY }, 61);
  txKey = DEFAULT_KEY.slice();
  const ok = await (async () => {
    try {
      await waitFor(() => received.some((packet) => packet.code === 3), child, 'game gateway login (PlayerMsg code 3)');
      return true;
    } catch {
      return false;
    }
  })();
  return { socket, received, packetErrors, loggedIn: ok, send };
}

async function gameState(gameBase, token) {
  const response = await fetch(`${gameBase}/api/game/save`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text).state;
}

function readAccountRow(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade) || 0, gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

test('mass level-up state: grade 100 + max Balens/vipGp, then fresh WS login', {
  timeout: 60000,
}, async () => {
  const { child, gameBase, gamePort, databasePath, diagnostics } = await spawnServer();
  try {
    const login = await registerAndLogin(gameBase, `mass-levelup-state-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account, token } = await login.json();
    // Mirror the live incident: Mage (job 3), grade 100, max currencies, max vipGp /
    // rechargedBalens (the live grant set both to INT32_MAX), firstCharge.
    // The values are written straight to the DB at the absolute max (the
    // broken live state); the load clamp must repair them to the safe cap
    // so the fresh login succeeds.
    const setupDb = new DatabaseSync(databasePath);
    const row = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const state = JSON.parse(row.game_state || '{}');
    state.tutorialCompletedAt = Date.now();
    state.gold = MAX_CURRENCY;
    state.balens = MAX_CURRENCY;
    state.boundBalens = MAX_CURRENCY;
    state.vipGp = MAX_CURRENCY;
    state.rechargedBalens = MAX_CURRENCY;
    state.firstCharge = true;
    state.gp = 0;
    setupDb.prepare(`UPDATE accounts SET grade = 100, has_character = 1, nick_name = ?,
      sex = 0, job = 3, head_id = 4, game_state = ? WHERE user_id = ?`)
      .run('MassLevelupState', JSON.stringify(state), account.userId);
    setupDb.close();

    const first = await wsLogin(gamePort, account.userId, child);
    assert.equal(first.loggedIn, true,
      `fresh WS login must return PlayerMsg (code 3) for the mass-level-up state; diagnostics: ${diagnostics()}`);
    assert.equal(first.socket.readyState, WebSocket.OPEN, 'socket stays open after login');
    if (first.socket.readyState < WebSocket.CLOSING) first.socket.close();
  } finally {
    child.kill();
  }
});

test('mass level-up live path: grant max Balens + 9999 EXP books, use them to grade 100, fresh login', {
  timeout: 120000,
}, async () => {
  const { child, gameBase, adminBase, gamePort, databasePath, diagnostics } = await spawnServer();
  let socket = null;
  try {
    const login = await registerAndLogin(gameBase, `mass-levelup-live-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account, token } = await login.json();
    const setupDb = new DatabaseSync(databasePath);
    const row = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const state = JSON.parse(row.game_state || '{}');
    state.tutorialCompletedAt = Date.now();
    setupDb.prepare(`UPDATE accounts SET grade = 3, has_character = 1, nick_name = ?,
      sex = 0, job = 3, head_id = 4, game_state = ? WHERE user_id = ?`)
      .run('MassLevelupLive', JSON.stringify(state), account.userId);
    setupDb.close();

    // Exact live grant, at the safe cap: max gold/Balens/boundBalens + 9999 EXP books.
    // (The admin grant caps at SAFE_CURRENCY_CAP — the absolute INT32_MAX
    // black-screens the client, so grants top up to the safe cap instead.)
    const grant = await fetch(`${adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        currencies: { gold: SAFE_CURRENCY_CAP - 500000, balens: SAFE_CURRENCY_CAP, boundBalens: SAFE_CURRENCY_CAP },
        item: { templateId: EXP_BOOK, count: 9999 },
      }),
    });
    const grantText = await grant.text();
    assert.equal(grant.status, 200, grantText);
    const grantBody = JSON.parse(grantText);
    assert.equal(grantBody.ok, true);

    // WS login #1, claim the mail, use the books until grade 100.
    const first = await wsLogin(gamePort, account.userId, child);
    assert.equal(first.loggedIn, true, `first WS login must succeed; diagnostics: ${diagnostics()}`);
    socket = first.socket;
    const send = first.send;
    let current = await gameState(gameBase, token);
    const mail = (current.mailbox || []).find((entry) =>
      (entry.attachments || []).some((a) => Number(a.templateId) === EXP_BOOK));
    assert.ok(mail, 'grant mail with EXP books is present');
    send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: [mail.id] }, 63);
    await waitFor(() => first.received.some((p) => p.clientId === 63 && p.code === 114),
      child, 'claim EXP book mail');
    current = await gameState(gameBase, token);
    let book = current.inventory.find((e) => Number(e.templateId) === EXP_BOOK && (Number(e.bagType) || 1) === 1);
    assert.ok(book, 'EXP books land in the bag after claiming the mail');

    let grade = 3;
    for (let round = 0; round < 60 && grade < 100; round += 1) {
      current = await gameState(gameBase, token);
      book = current.inventory.find((e) => Number(e.templateId) === EXP_BOOK && (Number(e.bagType) || 1) === 1);
      if (!book) break;
      const useCount = Math.min(200, Number(book.count) || 0);
      if (useCount <= 0) break;
      const mark = first.received.length;
      send(5006, gameProto.item.ItemUseMsg, { bagType: Number(book.bagType) || 1, pos: Number(book.pos), count: useCount }, 62);
      await waitFor(() => first.received.slice(mark).some((p) => p.code === 3),
        child, `use EXP books round ${round}`);
      grade = readAccountRow(databasePath, account.userId).grade || grade;
    }
    assert.ok(grade >= 100, `using the EXP books must reach grade 100 (got ${grade})`);
    assert.equal(socket.readyState, WebSocket.OPEN, 'using the books keeps the socket open (no freeze/disconnect)');
    socket.close();
    socket = null;

    // Fresh login after the mass level-up — this is what fails live.
    const second = await wsLogin(gamePort, account.userId, child);
    assert.equal(second.loggedIn, true,
      `fresh WS login after the mass level-up must return PlayerMsg (code 3); diagnostics: ${diagnostics()}`);
    assert.equal(second.socket.readyState, WebSocket.OPEN, 'socket stays open after fresh login');
    if (second.socket.readyState < WebSocket.CLOSING) second.socket.close();
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
  }
});
