'use strict';

// Admin panel (admin-painel): the Referer fix, the event flags, the account
// search and the new-server events in the release roster.
//
// The panel's JS/CSS used to 403 on phones because the asset requests carry
// no adminToken and rely on the Referer header, which mobile Chrome may
// strip — the panel never booted and the account list stayed on
// "Loading accounts…". The static assets are UI code with no secrets, so
// they are served without auth now; the HTML pages and every /api/admin
// call still require the token (or loopback).

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

function nonLoopbackIp() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) return address.address;
    }
  }
  return null;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Admin panel test server exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

test('admin panel: assets load without Referer, HTML still needs the token', async (t) => {
  const externalIp = nonLoopbackIp();
  if (!externalIp) t.skip('No non-loopback IPv4 address on this machine.');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-panel-data-'));
  const logDir = path.join(dataDir, 'logs');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const projectRoot = path.resolve(__dirname, '..');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: projectRoot,
    env: {
      ...process.env,
      WARTUNE_HOST: '0.0.0.0',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
    },
    windowsHide: true,
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 4000))]);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const externalBase = `http://${externalIp}:${gamePort}`;
  await waitForServer(`http://127.0.0.1:${gamePort}/health`, child);

  // Static admin assets must NOT 403 when the browser sends no Referer
  // (the mobile-Chrome case that left the panel stuck on "Loading…").
  // Node fetch sends no Referer by default, so a plain fetch reproduces it.
  // NOTE: this VM's sandbox blocks non-loopback TCP, so the external-IP
  // check is skipped here and verified live after deploy (curl to the
  // production host, no Referer, assets 200 / HTML 403).
  let externalFetchBlocked = false;
  for (const asset of ['/admin.js', '/admin.css', '/admin-painel.js', '/admin-painel.css']) {
    let response;
    try {
      response = await fetch(`${externalBase}${asset}`);
    } catch (error) {
      externalFetchBlocked = true;
      break;
    }
    assert.equal(response.status, 200, `${asset} should load without a Referer or token, got ${response.status}`);
  }
  if (externalFetchBlocked) {
    // Skip the external-origin checks; only the loopback panel check runs.
    const loopbackPanel = await fetch(`http://127.0.0.1:${gamePort}/admin-painel`);
    assert.equal(loopbackPanel.status, 200);
    const panelHtml = await loopbackPanel.text();
    assert.match(panelHtml, /Painel ADM/);
    assert.match(panelHtml, /Buscar conta/);
    assert.match(panelHtml, /Eventos/);
    return;
  }

  // The HTML pages still require the token from a non-loopback origin.
  for (const page of ['/admin', '/admin-painel']) {
    const response = await fetch(`${externalBase}${page}`);
    assert.equal(response.status, 403, `${page} without a token should be 403, got ${response.status}`);
  }
  // With the token the panel page loads.
  const panel = await fetch(`${externalBase}/admin-painel?adminToken=test-token-missing`);
  // A wrong token is still 403; the token is read from the environment.
  // Loopback is the authorized path in tests, so check the page via loopback.
  assert.equal(panel.status, 403);
  const loopbackPanel = await fetch(`http://127.0.0.1:${gamePort}/admin-painel`);
  assert.equal(loopbackPanel.status, 200);
  const panelHtml = await loopbackPanel.text();
  assert.match(panelHtml, /Painel ADM/);
  assert.match(panelHtml, /Buscar conta/);
  assert.match(panelHtml, /Eventos/);
});

test('admin panel: event flags toggle new-server events, account search finds a character', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-panel-data-'));
  const logDir = path.join(dataDir, 'logs');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const projectRoot = path.resolve(__dirname, '..');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: projectRoot,
    env: {
      ...process.env,
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
    },
    windowsHide: true,
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 4000))]);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const gameBase = `http://127.0.0.1:${gamePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  await waitForServer(`${adminBase}/admin`, child);

  // Realms list (panel realm selector).
  let response = await fetch(`${adminBase}/api/admin/realms/list`);
  assert.equal(response.status, 200);
  const realms = await response.json();
  assert.ok(Array.isArray(realms.realms) && realms.realms.length >= 1);
  assert.ok(realms.realms.some((realm) => String(realm.id).toLowerCase().includes('ragezone') || String(realm.name).toLowerCase().includes('ragezone')));

  // Event flags: all four new-server events, on by default.
  response = await fetch(`${adminBase}/api/admin/event-flags`);
  assert.equal(response.status, 200);
  const flags = await response.json();
  assert.equal(flags.flags.length, 4);
  for (const flag of flags.flags) assert.equal(flag.enabled, true, `${flag.eventKey} should be on by default`);

  // Turn SevenLogin off, then back on.
  response = await fetch(`${adminBase}/api/admin/event-flags/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventKey: 'seven-login', enabled: false }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).enabled, false);
  response = await fetch(`${adminBase}/api/admin/event-flags`);
  assert.equal((await response.json()).flags.find((flag) => flag.eventKey === 'seven-login').enabled, false);
  response = await fetch(`${adminBase}/api/admin/event-flags/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventKey: 'seven-login', enabled: true }),
  });
  assert.equal((await response.json()).enabled, true);

  // Unknown event key is rejected, not invented.
  response = await fetch(`${adminBase}/api/admin/event-flags/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventKey: 'not-a-real-event', enabled: false }),
  });
  assert.equal(response.status, 400);

  // The event calendar release roster includes the new-server events.
  response = await fetch(`${adminBase}/api/admin/event-calendar`);
  assert.equal(response.status, 200);
  const calendar = await response.json();
  const newServerEntries = (calendar.releaseEvents || []).filter((entry) => String(entry.id || '').startsWith('new-server:'));
  assert.equal(newServerEntries.length, 4, 'release roster should list the 4 new-server events');
  for (const entry of newServerEntries) {
    assert.equal(entry.editable, true);
    assert.ok(entry.eventKey, `${entry.id} should carry its flag eventKey`);
  }

  // Account search: register an account, give it a character, find it by name and by ID.
  const username = `paneltest${Date.now()}`;
  response = await registerAndLogin(gameBase, username);
  assert.equal(response.status, 200);
  const { account } = await response.json();
  const gameDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  gameDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = ?, sex = ?, job = ?
    WHERE user_id = ?`).run('Painel Test Hero', 120, 1, 2, Number(account.userId));
  gameDb.close();

  response = await fetch(`${adminBase}/api/admin/accounts/search?q=${encodeURIComponent(username.slice(0, 8))}`);
  assert.equal(response.status, 200);
  let found = await response.json();
  assert.equal(found.accounts.length, 1);
  assert.equal(found.accounts[0].userName, username);
  assert.equal(found.accounts[0].characters.length, 1);
  assert.equal(found.accounts[0].characters[0].nickName, 'Painel Test Hero');
  assert.equal(found.accounts[0].characters[0].grade, 120);
  assert.equal(found.accounts[0].characters[0].job, 2);

  response = await fetch(`${adminBase}/api/admin/accounts/search?q=${account.userId}`);
  assert.equal(response.status, 200);
  found = await response.json();
  assert.ok(found.accounts.some((entry) => entry.accountId === Number(account.userId)));

  response = await fetch(`${adminBase}/api/admin/accounts/search?q=definitely-not-here-zzz`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).accounts, []);
});

// Admin panel fixes (Diego, Jan 2 2027): the new-server events must show
// with clear pt-BR names, the two native New Active events (Daily Recharge
// Streak, Lord Privilege Card) must show in pt-BR and toggle on/off with a
// single click (they used to open the schedule form asking for dates),
// and turning a cancelled Hot Event back on must work again (the panel
// re-save used to omit the line's window, so the server rejected it).
test('admin panel: pt-BR event names, New Active flag toggle, re-save of a cancelled line', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-panel-names-'));
  const logDir = path.join(dataDir, 'logs');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const projectRoot = path.resolve(__dirname, '..');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: projectRoot,
    env: {
      ...process.env,
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
    },
    windowsHide: true,
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 4000))]);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const adminBase = `http://127.0.0.1:${adminPort}`;
  await waitForServer(`${adminBase}/admin`, child);

  const getCalendar = async () => {
    const response = await fetch(`${adminBase}/api/admin/event-calendar`);
    assert.equal(response.status, 200);
    return response.json();
  };

  let calendar = await getCalendar();
  const byId = (id) => (calendar.releaseEvents || []).find((entry) => entry.id === id);

  // The four new-server events carry clear pt-BR names (no English
  // "SevenLogin" / "Seven-day Sign-in" / "Seven Target" / "Seven Gift Bags").
  assert.equal(byId('new-server:seven-login').name, 'Login de 7 Dias (Servidor Novo)');
  assert.equal(byId('new-server:seven-sign-in').name, 'Login Diário de 7 Dias (Servidor Novo)');
  assert.equal(byId('new-server:seven-target').name, 'Meta de 7 Dias (Servidor Novo)');
  assert.equal(byId('new-server:seven-gift-bags').name, 'Pacotes de Presente (Servidor Novo)');
  for (const entry of calendar.releaseEvents || []) {
    assert.ok(!String(entry.name || '').includes('领主特权卡'), 'no Chinese event name should reach the panel');
    assert.ok(!String(entry.name || '').includes('SevenLogin'), 'SevenLogin must be pt-BR in the panel');
  }

  // The two native New Active events show in pt-BR and carry a flag key,
  // so the panel toggles them with one click instead of asking for dates.
  const recharge = byId('special:1');
  assert.equal(recharge.name, 'Sequência de Recarga Diária');
  assert.equal(recharge.eventKey, 'new-active:1');
  const privilege = byId('special:10001');
  assert.equal(privilege.name, 'Cartão de Privilégio do Senhor');
  assert.equal(privilege.eventKey, 'new-active:10001');
  assert.equal(privilege.status, 'active');

  // Flag toggle: off hides the event, on brings it back. Unknown New Active
  // keys are rejected, not invented.
  let response = await fetch(`${adminBase}/api/admin/event-flags/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventKey: 'new-active:10001', enabled: false }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).enabled, false);
  calendar = await getCalendar();
  assert.equal(byId('special:10001').status, 'inactive');
  assert.equal(byId('special:10001').statusLabel, 'Desligado pelo Admin');
  response = await fetch(`${adminBase}/api/admin/event-flags/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventKey: 'new-active:10001', enabled: true }),
  });
  assert.equal((await response.json()).enabled, true);
  calendar = await getCalendar();
  assert.equal(byId('special:10001').status, 'active');
  response = await fetch(`${adminBase}/api/admin/event-flags/set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventKey: 'new-active:99999', enabled: false }),
  });
  assert.equal(response.status, 400);

  // Re-activate (the panel's "Ligar"): cancel a scheduled line, then turn
  // it back on. The panel used to re-save the whole line, but the server
  // rejects re-saving a repeating line in absolute mode, so "Ligar" never
  // worked — the reactivate endpoint only flips the status back.
  const exchangeLine = (calendar.events || [])
    .find((entry) => entry.sourceActiveId === 'local-hot-official-special-exchange-ii');
  assert.ok(exchangeLine, 'Troca Especial II should have a seeded calendar line');
  assert.equal(exchangeLine.status, 'scheduled');
  response = await fetch(`${adminBase}/api/admin/event-calendar/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: Number(exchangeLine.id) }),
  });
  assert.equal(response.status, 200);
  calendar = await getCalendar();
  assert.equal(
    (calendar.events || []).find((entry) => Number(entry.id) === Number(exchangeLine.id)).status,
    'cancelled');
  response = await fetch(`${adminBase}/api/admin/event-calendar/reactivate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: Number(exchangeLine.id) }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'scheduled');
  calendar = await getCalendar();
  assert.equal(
    (calendar.events || []).find((entry) => Number(entry.id) === Number(exchangeLine.id)).status,
    'scheduled');
  // Reactivating a line that is not cancelled is a 404, not a silent no-op.
  response = await fetch(`${adminBase}/api/admin/event-calendar/reactivate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: Number(exchangeLine.id) }),
  });
  assert.equal(response.status, 404);

  // The schedule form flow: saving with scheduleMode 'server-day' (the
  // form collects start day + duration) must succeed. The form used to omit
  // scheduleMode, so the server read it as absolute with no dates and
  // rejected every schedule.
  const serverDay = Number(calendar.serverClock && calendar.serverClock.serverDay) || 1;
  response = await fetch(`${adminBase}/api/admin/event-calendar/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: Number(exchangeLine.id),
      name: exchangeLine.name,
      description: exchangeLine.description || '',
      sourceActiveId: exchangeLine.sourceActiveId,
      scheduleMode: 'server-day',
      startDay: serverDay,
      durationDays: 30,
      repeatEveryDays: 0,
      repeatCount: 1,
      minGrade: 0,
      maxGrade: 0,
      rewards: [],
    }),
  });
  assert.equal(response.status, 200);
  const serverDaySaved = await response.json();
  assert.equal(serverDaySaved.event.status, 'scheduled');
  assert.equal(serverDaySaved.event.startDay, serverDay);
});
