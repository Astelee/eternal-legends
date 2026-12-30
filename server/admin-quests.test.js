'use strict';

// Admin quest completion endpoint (POST /api/admin/quests, action
// 'complete') — Dec 30, 2026.
//
// Quest 921 "Despertar do Silfo": Dex had won the Sylph Awakening
// challenge several times and the live counter was already 921:1 = 1,
// but the client never showed the quest as complete and the Resgatar
// claim never landed on his session. The server-side evaluation says
// the quest is complete, so the admin endpoint recognizes the win
// already recorded (same remedy as the quest 411 counter pre-fill)
// through the exact claim path the client uses (finishRequestedQuest).
// This test drives the endpoint against an isolated server seeded with
// Dex's exact state and pins down:
//
//   - GET shows 921 active, not completed, counter 921:1 = 1;
//   - POST complete moves 921 to completed and delivers Mahra x5 +
//     Sylph Sepulcrum x5 (no double delivery);
//   - a second POST answers alreadyCompleted and grants nothing more;
//   - a quest that is not active (953) and an unknown template
//     (999999) are rejected without touching anything.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 12000;
  let lastError = 'server did not become healthy';
  while (Date.now() + 50 < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

function seedDexLikeState(databasePath, userId) {
  const database = new DatabaseSync(databasePath);
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    // Mainline completed up to 920 (921's prerequisite) plus 922, as live.
    const completed = [51, 52, 70, 80, 81, 82, 101, 120, 130, 944, 121, 160, 181,
      182, 225, 265, 264, 210, 190, 312, 230, 240, 250, 351, 281, 270, 188, 391,
      280, 412, 300, 310, 441, 471, 360, 945, 461, 769, 946, 472, 764, 350, 380,
      400, 410, 420, 502, 551, 6, 430, 440, 581, 460, 470, 480, 621, 3, 623,
      681, 711, 500, 510, 721, 731, 550, 560, 751, 590, 610, 620, 630, 670,
      660, 700, 720, 730, 750, 740, 922, 920];
    gameState.tutorialCompletedAt = Date.now();
    gameState.questProgress = {
      active: [{ templateId: 921, conditions: [0, 0, 0, 0], addDate: '2026-12-30 05:00:00', source: 'targeted' }],
      completed,
    };
    gameState.questCounters = { '921:1': 1 };
    gameState.sylphAwakeningChallengeWon = true;
    // The character has entered the game (has_character = 1), as live.
    database.prepare('UPDATE accounts SET grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally {
    database.close();
  }
}

function readAccount(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade), gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

function itemCount(gameState, templateId) {
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  return inventory.filter((item) => Number(item.templateId) === templateId)
    .reduce((sum, item) => sum + Number(item.count || 0), 0);
}

test('admin quests endpoint completes 921 once and never grants twice', {
  timeout: 30000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-quests-'));
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const diagnostics = () => output;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const guestResponse = await registerAndLogin(baseUrl, 'admin-quests-smoke');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();
    seedDexLikeState(databasePath, account.userId);
    const before = readAccount(databasePath, account.userId);
    const mahraBefore = itemCount(before.gameState, 208023);
    const sepulcrumBefore = itemCount(before.gameState, 3040001);

    // GET: 921 is active, not completed, counter 1.
    const summary = await (await fetch(
      `${baseUrl}/api/admin/quests?accountId=${account.userId}&characterId=${account.userId}&questId=921`,
    )).json();
    assert.equal(summary.ok, true, 'quest summary answers ok');
    assert.deepEqual(summary.active, [921], '921 is the only active quest');
    assert.equal(summary.isCompleted, false, '921 is not completed yet');
    assert.deepEqual(summary.counters, { '921:1': 1 }, 'counter is already 1');

    // POST complete: the win already recorded is recognized.
    const completeResponse = await fetch(`${baseUrl}/api/admin/quests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        questId: 921,
        action: 'complete',
      }),
    });
    assert.equal(completeResponse.status, 200, 'completing 921 answers 200');
    const completed = await completeResponse.json();
    assert.equal(completed.ok, true);
    assert.equal(completed.questId, 921);
    assert.equal(completed.isCompleted, true, '921 is completed after the call');
    const after = readAccount(databasePath, account.userId);
    assert.ok(after.gameState.questProgress.completed.includes(921), '921 is in completed');
    assert.equal(after.gameState.questProgress.active
      .some((entry) => Number(entry.templateId) === 921), false, '921 leaves the active list');
    assert.equal(itemCount(after.gameState, 208023), mahraBefore + 5, 'Mahra x5 delivered');
    assert.equal(itemCount(after.gameState, 3040001), sepulcrumBefore + 5, 'Sylph Sepulcrum x5 delivered');

    // Second POST: already completed, nothing granted again.
    const repeatResponse = await fetch(`${baseUrl}/api/admin/quests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        questId: 921,
        action: 'complete',
      }),
    });
    assert.equal(repeatResponse.status, 200, 'repeating the completion still answers 200');
    const repeated = await repeatResponse.json();
    assert.equal(repeated.ok, true);
    assert.equal(repeated.alreadyCompleted, true, 'second call reports alreadyCompleted');
    const afterRepeat = readAccount(databasePath, account.userId);
    assert.equal(itemCount(afterRepeat.gameState, 208023), mahraBefore + 5, 'no second Mahra grant');
    assert.equal(itemCount(afterRepeat.gameState, 3040001), sepulcrumBefore + 5, 'no second Sepulcrum grant');

    // A quest that is not active is rejected.
    const notActiveResponse = await fetch(`${baseUrl}/api/admin/quests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        questId: 953,
        action: 'complete',
      }),
    });
    assert.equal(notActiveResponse.status, 400, 'completing a non-active quest is rejected');

    // An unknown template is rejected.
    const unknownResponse = await fetch(`${baseUrl}/api/admin/quests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        questId: 999999,
        action: 'complete',
      }),
    });
    assert.equal(unknownResponse.status, 400, 'completing an unknown quest is rejected');

    // A missing account/character/quest is rejected.
    const missingResponse = await fetch(`${baseUrl}/api/admin/quests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'complete' }),
    });
    assert.equal(missingResponse.status, 400, 'completing without an account is rejected');
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
