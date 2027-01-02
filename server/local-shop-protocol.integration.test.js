'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { promotionPeriodKey } = require('./local-shop');
const { dailyRechargePeriod, localMonthKey } = require('./hot-events');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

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
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('native game shop purchases debit the SQL wallet and replay safely over encrypted packets', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-local-shop-'));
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
  const received = [];
  const packetErrors = [];
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(gameBase, `local-shop-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

    const grant = await fetch(`${adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        currencies: { adminCoins: 5 },
      }),
    });
    assert.equal(grant.status, 200);

    const storeCatalogResponse = await fetch(`${adminBase}/api/admin/catalog?section=store`);
    assert.equal(storeCatalogResponse.status, 200);
    const storeCatalog = await storeCatalogResponse.json();
    const freePointProducts = storeCatalog.rechargePackages
      .filter((product) => Number(product.unsettledFreePoint) > 0);
    assert.equal(freePointProducts.length, 33, 'all six Balens and twenty-seven Star Coin bonus rows appear in the admin catalog');
    assert.ok(freePointProducts.every((product) => product.available),
      'all FreePoint-tagged rows have a local Admin Coin settlement path for their game rewards');
    assert.ok(freePointProducts.some((product) => product.id === 'wartuneh5.gem.pay0.99plus'));
    assert.ok(freePointProducts.some((product) => product.id === 'wartuneh5.starcoins.pay0.99'));

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload, clientId) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'player login');

    let activeStart = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, { activeId: 1, op: 0 }, 69);
    await waitFor(() => received.slice(activeStart).some((packet) => packet.code === 272),
      child, diagnostics, 'Daily Recharge PlanInfo request');
    const dailyRechargeInfo = gameProto.active.PlanInfoMsg.decode(
      received.slice(activeStart).find((packet) => packet.code === 272).body,
    );
    assert.equal(Number(dailyRechargeInfo.plan), 1,
      'C_NEW_ACTIVE_OP returns the native Daily Recharge plan snapshot');
    assert.ok(Array.isArray(dailyRechargeInfo.chargeTypeInfo),
      'the response includes the configured recharge thresholds and claim state');

    const calendarRosterResponse = await fetch(`${adminBase}/api/admin/event-calendar`);
    assert.equal(calendarRosterResponse.status, 200);
    const calendarRoster = await calendarRosterResponse.json();
    const managedGroup = calendarRoster.releaseEvents.find((entry) => entry.editable && entry.sourceActiveId);
    assert.ok(managedGroup, 'the admin calendar lists existing release-backed Hot Events groups as manageable');
    const calendarNow = Date.now();
    const calendarSaveResponse = await fetch(`${adminBase}/api/admin/event-calendar/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceActiveId: managedGroup.sourceActiveId,
        name: 'Integration event group',
        description: 'Extra package integration check',
        startsAt: new Date(calendarNow - 10_000).toISOString(),
        endsAt: new Date(calendarNow + 60_000).toISOString(),
        rewards: [{ type: 'gold', amount: 777 }],
      }),
    });
    assert.equal(calendarSaveResponse.status, 200);
    const savedCalendar = await calendarSaveResponse.json();
    assert.equal(savedCalendar.event.sourceActiveId, managedGroup.sourceActiveId);
    const savedEventId = Number(savedCalendar.event.id);
    const extraPackageId = String(1_000_000_000 + savedEventId);

    let start = received.length;
    send(8586, gameProto.active.SumActiveGetPackageMsg, {
      activeId: managedGroup.sourceActiveId, packageId: extraPackageId, type: 2, count: 1,
    }, 70);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4496)
      && received.slice(start).some((packet) => packet.code === 4476),
    child, diagnostics, 'managed Hot Events package claim');
    const eventClaim = gameProto.active.SumActiveActivateRespMsg.decode(
      received.slice(start).find((packet) => packet.code === 4496).body,
    );
    assert.equal(Number(eventClaim.ret), 1, 'the native Hot Events request accepts the additional package');
    const eventStatus = gameProto.active.SumActiveDataMsg.decode(
      received.slice(start).find((packet) => packet.code === 4476).body,
    );
    const managedStatus = eventStatus.datas.find((entry) => entry.activeId === managedGroup.sourceActiveId);
    assert.ok(managedStatus, 'the native status packet still includes the release-backed group');
    const extraPackageStatus = managedStatus.packdata.find((entry) => entry.packId === extraPackageId);
    assert.ok(extraPackageStatus);
    assert.equal(Number(extraPackageStatus.status), 2, 'the additional reward is marked claimed in native status');
    assert.equal(Boolean(extraPackageStatus.isShow), false);

    const eventDb = new DatabaseSync(databasePath, { readOnly: true });
    const postClaimState = JSON.parse(eventDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(Number(postClaimState.gold), 777, 'the package reward settles through the character currency state');
    eventDb.close();

    start = received.length;
    send(8586, gameProto.active.SumActiveGetPackageMsg, {
      activeId: managedGroup.sourceActiveId, packageId: extraPackageId, type: 2, count: 1,
    }, 71);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4496),
      child, diagnostics, 'duplicate managed package claim');
    const duplicateEventClaim = gameProto.active.SumActiveActivateRespMsg.decode(
      received.slice(start).find((packet) => packet.code === 4496).body,
    );
    assert.equal(Number(duplicateEventClaim.ret), 0, 'a character cannot claim the calendar reward package twice');

    const rechargeNow = Date.now();
    const rechargeCalendarResponse = await fetch(`${adminBase}/api/admin/event-calendar/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceActiveId: 'new-active:1',
        name: 'Daily Recharge claim integration',
        description: 'Native 9984 claim contract',
        startsAt: new Date(rechargeNow - 10_000).toISOString(),
        endsAt: new Date(rechargeNow + 120_000).toISOString(),
        rewards: [],
      }),
    });
    assert.equal(rechargeCalendarResponse.status, 200);
    const rechargeCalendar = await rechargeCalendarResponse.json();
    const rechargeEventId = Number(rechargeCalendar.event.id);
    const realmConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'realms.local.json'), 'utf8'));
    const realm = realmConfig.realms.find((entry) => entry.id === 'ragezone');
    const realmServerDay = Math.floor((rechargeNow - Date.parse(realm.serverDayOneAt)) / 86400000) + 1;
    const rechargePeriod = dailyRechargePeriod(rechargeNow, { serverDay: realmServerDay });
    const rechargeSeedDb = new DatabaseSync(databasePath);
    const rechargeSeed = JSON.parse(rechargeSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    rechargeSeed.hotEvents = {
      ...(rechargeSeed.hotEvents || {}),
      dailyRecharge: {
        periodKey: rechargePeriod.periodKey,
        amountByDay: Object.fromEntries(
          Array.from({ length: Math.min(rechargePeriod.day, 14) }, (_, index) => [String(index + 1), 99]),
        ),
        claimedAwards: {},
        claimedContinuousAwards: {},
      },
    };
    rechargeSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(rechargeSeed), account.userId);
    rechargeSeedDb.close();
    const dailyRechargeItemIds = [2060009, 2030502];
    const inventoryCount = (state, templateId) => (state.inventory || [])
      .filter((entry) => Number(entry.templateId) === templateId)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    const rechargeBefore = JSON.parse(JSON.stringify(rechargeSeed));

    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, {
      activeId: 1, op: 1, param1: 1, param2: 1,
    }, 74);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 272),
      child, diagnostics, 'Daily Recharge native package claim');
    const rechargeClaimState = gameProto.active.PlanInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 272).body,
    );
    assert.equal(Number(rechargeClaimState.plan), 1);
    assert.equal(Number(rechargeClaimState.chargeTypeInfo.find((entry) => Number(entry.type) === 1)
      .award.find((entry) => Number(entry.day) === 1).status), 2,
    'the claimed release award is marked complete in PlanInfo');
    const rechargeAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const rechargeAfter = JSON.parse(rechargeAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    rechargeAfterDb.close();
    assert.deepEqual(rechargeAfter.hotEvents.dailyRecharge.claimedAwards['1'], [1]);
    for (const templateId of dailyRechargeItemIds) {
      assert.equal(inventoryCount(rechargeAfter, templateId) - inventoryCount(rechargeBefore, templateId), 1,
        `the release award grants item ${templateId} exactly once`);
    }

    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, {
      activeId: 1, op: 1, param1: 1, param2: 1,
    }, 75);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 272),
      child, diagnostics, 'duplicate Daily Recharge claim response');
    const rechargeDuplicateState = gameProto.active.PlanInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 272).body,
    );
    assert.equal(Number(rechargeDuplicateState.chargeTypeInfo.find((entry) => Number(entry.type) === 1)
      .award.find((entry) => Number(entry.day) === 1).status), 2);
    const rechargeDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const rechargeDuplicate = JSON.parse(rechargeDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    rechargeDuplicateDb.close();
    for (const templateId of dailyRechargeItemIds) {
      assert.equal(inventoryCount(rechargeDuplicate, templateId), inventoryCount(rechargeAfter, templateId),
        `a duplicate cannot grant item ${templateId} twice`);
    }

    const continuousRewardDay = 3;
    const boundBalensBeforeContinuous = Number(rechargeDuplicate.boundBalens || 0);
    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, {
      activeId: 1, op: 1, param1: 1, param2: continuousRewardDay, param3: 1,
    }, 76);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 272),
      child, diagnostics, 'Daily Recharge continuous-award claim');
    const continuousClaimState = gameProto.active.PlanInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 272).body,
    );
    assert.equal(Number(continuousClaimState.chargeTypeInfo.find((entry) => Number(entry.type) === 1)
      .award2.find((entry) => Number(entry.day) === continuousRewardDay).status), 2,
    'the continuous reward is marked complete in PlanInfo');
    const continuousClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const continuousClaim = JSON.parse(continuousClaimDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    continuousClaimDb.close();
    assert.deepEqual(continuousClaim.hotEvents.dailyRecharge.claimedContinuousAwards['1'], [continuousRewardDay]);
    assert.equal(Number(continuousClaim.boundBalens || 0) - boundBalensBeforeContinuous, 60,
      'the release-defined continuous award grants 60 Bound Balens');

    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, {
      activeId: 1, op: 1, param1: 1, param2: continuousRewardDay, param3: 1,
    }, 77);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 272),
      child, diagnostics, 'duplicate Daily Recharge continuous-award response');
    const continuousDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const continuousDuplicate = JSON.parse(continuousDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    continuousDuplicateDb.close();
    assert.equal(Number(continuousDuplicate.boundBalens || 0), Number(continuousClaim.boundBalens || 0),
      'a duplicate continuous claim cannot grant Bound Balens twice');

    const privilegeNow = Date.now();
    const privilegeCalendarResponse = await fetch(`${adminBase}/api/admin/event-calendar/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceActiveId: 'new-active:10001',
        name: 'Lord Privilege claim integration',
        description: 'Native 9984 card claim contract',
        startsAt: new Date(privilegeNow - 10_000).toISOString(),
        endsAt: new Date(privilegeNow + 120_000).toISOString(),
        rewards: [],
      }),
    });
    assert.equal(privilegeCalendarResponse.status, 200);
    const privilegeCalendar = await privilegeCalendarResponse.json();
    const privilegeEventId = Number(privilegeCalendar.event.id);
    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, { activeId: 10001, op: 0 }, 78);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 508),
      child, diagnostics, 'Lord Privilege Card status before purchase');
    const privilegeInitialState = gameProto.active.LordPrivilegePlayerInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 508).body,
    );
    assert.equal(Number(privilegeInitialState.state), 0);

    const releaseConfigDir = path.join(__dirname, '..', 'res', 'release', 'config');
    const privilegeConfigName = fs.readdirSync(releaseConfigDir)
      .find((name) => name.startsWith('t_s_privilegecardawardtemplate-') && name.endsWith('.json'));
    assert.ok(privilegeConfigName, 'the Lord Privilege award table is loaded from the release bundle');
    const privilegeConfig = JSON.parse(fs.readFileSync(path.join(releaseConfigDir, privilegeConfigName), 'utf8'));
    const privilegeRows = Object.values(privilegeConfig)[0].filter((row) => Number(row.Plan) === 2);
    const privilegeEligibleDay = Math.min(new Date(privilegeNow).getDate(),
      privilegeRows.reduce((maximum, row) => Math.max(maximum, Number(row.Day) || 0), 0));
    assert.ok(privilegeEligibleDay > 0);
    const privilegeAward = privilegeRows.find((row) => Number(row.Day) === privilegeEligibleDay);
    assert.ok(privilegeAward, 'the release table contains the currently claimable card day');
    const privilegeSeedDb = new DatabaseSync(databasePath);
    const privilegeSeed = JSON.parse(privilegeSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    privilegeSeed.lordPrivilegeCard = {
      periodKey: localMonthKey(privilegeNow),
      receiveDay: Math.max(0, privilegeEligibleDay - 1),
    };
    privilegeSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(privilegeSeed), account.userId);
    privilegeSeedDb.close();

    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, { activeId: 10001, op: 0 }, 79);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 508),
      child, diagnostics, 'purchased Lord Privilege Card status');
    const purchasedPrivilegeState = gameProto.active.LordPrivilegePlayerInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 508).body,
    );
    assert.equal(Number(purchasedPrivilegeState.state), 1);
    assert.equal(Number(purchasedPrivilegeState.receiveDay), privilegeSeed.lordPrivilegeCard.receiveDay);
    const privilegeBeforeClaim = JSON.parse(JSON.stringify(privilegeSeed));

    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, { activeId: 10001, op: 1 }, 80);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 508),
      child, diagnostics, 'Lord Privilege daily claim');
    const privilegeClaimState = gameProto.active.LordPrivilegePlayerInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 508).body,
    );
    assert.equal(Number(privilegeClaimState.receiveDay), privilegeEligibleDay);
    const privilegeClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const privilegeClaim = JSON.parse(privilegeClaimDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    privilegeClaimDb.close();
    assert.equal(Number(privilegeClaim.lordPrivilegeCard.receiveDay), privilegeEligibleDay);
    const privilegeItemId = Number(privilegeAward.ItemId);
    const privilegeItemCount = Number(privilegeAward.Count);
    const privilegeCurrencyBonus = privilegeItemId === -500 ? privilegeItemCount : 0;
    if (privilegeItemId > 0) {
      assert.equal(inventoryCount(privilegeClaim, privilegeItemId) - inventoryCount(privilegeBeforeClaim, privilegeItemId),
        privilegeItemCount, 'the card claim grants the current release item in the bound bag');
    } else {
      assert.equal(Number(privilegeClaim.boundBalens || 0) - Number(privilegeBeforeClaim.boundBalens || 0),
        privilegeItemCount, 'the card claim grants the current release-defined Bound Balens');
    }

    start = received.length;
    send(9984, gameProto.newactive.NewActiveClientReq, { activeId: 10001, op: 1 }, 81);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 508),
      child, diagnostics, 'duplicate Lord Privilege daily claim');
    const privilegeDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const privilegeDuplicate = JSON.parse(privilegeDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    privilegeDuplicateDb.close();
    assert.equal(Number(privilegeDuplicate.lordPrivilegeCard.receiveDay), privilegeEligibleDay);
    if (privilegeItemId > 0) {
      assert.equal(inventoryCount(privilegeDuplicate, privilegeItemId), inventoryCount(privilegeClaim, privilegeItemId),
        'a duplicate card claim cannot grant the release item twice');
    } else {
      assert.equal(Number(privilegeDuplicate.boundBalens || 0), Number(privilegeClaim.boundBalens || 0),
        'a duplicate card claim cannot grant Bound Balens twice');
    }

    const rechargeCalendarCancel = await fetch(`${adminBase}/api/admin/event-calendar/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: rechargeEventId }),
    });
    assert.equal(rechargeCalendarCancel.status, 200);
    const privilegeCalendarCancel = await fetch(`${adminBase}/api/admin/event-calendar/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: privilegeEventId }),
    });
    assert.equal(privilegeCalendarCancel.status, 200);

    const newServerEventId = 'local-new-server-seven-day-login';
    start = received.length;
    send(8586, gameProto.active.SumActiveGetPackageMsg, {
      activeId: newServerEventId, packageId: '', type: 1, count: 1,
    }, 72);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4476)
      && received.slice(start).some((packet) => packet.code === 499),
    child, diagnostics, 'New Server SevenLogin status request');
    const sevenLoginRosters = received.filter((packet) => packet.code === 4475)
      .map((packet) => gameProto.active.SumActivesMsg.decode(packet.body));
    assert.ok(sevenLoginRosters.some((roster) => Number(roster.mainType) === 2
      && roster.actives.some((active) => active.activeId === newServerEventId
        && active.packages.some((entry) => entry.packageId === '1'))),
    'the native Open Server roster exposes the release-backed day-one package');
    const sevenLoginStatusPacket = received.slice(start).find((packet) => packet.code === 4476);
    const sevenLoginStatus = gameProto.active.SumActiveDataMsg.decode(sevenLoginStatusPacket.body)
      .datas.find((entry) => entry.activeId === newServerEventId);
    assert.ok(sevenLoginStatus);
    assert.equal(Number(sevenLoginStatus.packdata.find((entry) => entry.packId === '1').status), 1,
      'the newly created local account is eligible for its first daily package');
    const sevenLoginInfo = gameProto.newactive.SevenLoginInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 499).body,
    );
    assert.ok(Number(sevenLoginInfo.loginDays) >= 1);
    assert.equal(Number(sevenLoginInfo.stage), 1);
    const sevenLoginBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const sevenLoginBefore = JSON.parse(sevenLoginBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    sevenLoginBeforeDb.close();

    start = received.length;
    send(8586, gameProto.active.SumActiveGetPackageMsg, {
      activeId: newServerEventId, packageId: '1', type: 2, count: 1,
    }, 73);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4496)
      && received.slice(start).some((packet) => packet.code === 4476)
      && received.slice(start).some((packet) => packet.code === 499),
    child, diagnostics, 'New Server SevenLogin package claim');
    const sevenLoginClaim = gameProto.active.SumActiveActivateRespMsg.decode(
      received.slice(start).find((packet) => packet.code === 4496).body,
    );
    assert.equal(Number(sevenLoginClaim.ret), 1,
      'the day-one package claims after the missing reward templates are substituted');
    const claimedSevenLoginInfo = gameProto.newactive.SevenLoginInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 499).body,
    );
    assert.deepEqual(claimedSevenLoginInfo.awardRecord.map(Number), [1],
      'a claimed package is recorded in the award record');
    const claimedSevenLoginStatus = gameProto.active.SumActiveDataMsg.decode(
      received.slice(start).find((packet) => packet.code === 4476).body,
    ).datas.find((entry) => entry.activeId === newServerEventId);
    assert.equal(Number(claimedSevenLoginStatus.packdata.find((entry) => entry.packId === '1').status), 2,
      'the package shows as claimed after a successful claim');
    const sevenLoginAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const sevenLoginAfter = JSON.parse(sevenLoginAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    sevenLoginAfterDb.close();
    // Day 1 (substituted): Lv. 1-5 Gem Pack x5 + Lv. 1-5 Gem Pack x2 + 300,000 gold.
    assert.equal(Number(sevenLoginAfter.gold) - Number(sevenLoginBefore.gold), 300000,
      'the day-one gold reward is delivered');
    assert.equal(inventoryCount(sevenLoginAfter, 2060014) - inventoryCount(sevenLoginBefore, 2060014), 7,
      'the day-one gem packs are delivered (substituted for the missing War God Shield)');
    assert.deepEqual((sevenLoginAfter.newServerSevenDayLogin || {}).claimedIds, [1],
      'the claimed package ID is persisted');

    const cancelCalendarResponse = await fetch(`${adminBase}/api/admin/event-calendar/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: savedEventId }),
    });
    assert.equal(cancelCalendarResponse.status, 200);
    const cancelledRosterResponse = await fetch(`${adminBase}/api/admin/event-calendar`);
    const cancelledRoster = await cancelledRosterResponse.json();
    const restoredGroup = cancelledRoster.releaseEvents.find((entry) => entry.sourceActiveId === managedGroup.sourceActiveId);
    assert.equal(restoredGroup.status, 'cancelled');

    start = received.length;
    const rechargeRequest = {
      productId: 'wartuneh5.gem.pay0.99', count: 1, templateId: 0, activeType: 0,
    };
    send(8797, gameProto.mall.ChargeOrderReq, rechargeRequest, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710),
      child, diagnostics, 'native recharge response');
    const rechargeResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(rechargeResponse.result), 1);
    assert.equal(rechargeResponse.productId, rechargeRequest.productId);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 3),
      child, diagnostics, 'recharge Balens HUD refresh');
    const rechargePlayerPacket = received.slice(start).find((packet) => packet.code === 3);
    assert.ok(rechargePlayerPacket, 'player Balens refresh without reconnecting');
    const refreshedPlayer = gameProto.player.PlayerMsg.decode(rechargePlayerPacket.body);
    assert.equal(Number(refreshedPlayer.point), 100, 'the live HUD packet carries the new Balens balance');
    assert.equal(Boolean(refreshedPlayer.firstCharge), true, 'the live HUD packet marks the first recharge');
    assert.ok(received.slice(start).some((packet) => packet.code === 4410), 'VIP refresh without reconnecting');

    start = received.length;
    const bonusBalensRequest = {
      productId: 'wartuneh5.gem.pay0.99plus', count: 1, templateId: 0, activeType: 0,
    };
    send(8797, gameProto.mall.ChargeOrderReq, bonusBalensRequest, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710)
      && received.slice(start).some((packet) => packet.code === 3),
    child, diagnostics, 'FreePoint-tagged Balens purchase');
    const bonusBalensResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(bonusBalensResponse.result), 1);
    const bonusBalensPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(start).find((packet) => packet.code === 3).body,
    );
    assert.equal(Number(bonusBalensPlayer.point), 200,
      'the bonus row spends Admin Coins and grants its configured Balens through the live HUD packet');
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4410),
      child, diagnostics, 'FreePoint-tagged Balens VIP refresh');

    start = received.length;
    send(8797, gameProto.mall.ChargeOrderReq, rechargeRequest, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710),
      child, diagnostics, 'immediate native purchase retry response');
    const retryResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(retryResponse.result), 1);
    assert.equal(retryResponse.orderId, rechargeResponse.orderId,
      'an immediate retransmission reuses the original order safely');

    await new Promise((resolve) => setTimeout(resolve, 1600));
    start = received.length;
    send(8797, gameProto.mall.ChargeOrderReq, rechargeRequest, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710),
      child, diagnostics, 'repeat native recharge response');
    const repeatRechargeResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(repeatRechargeResponse.result), 1);
    assert.notEqual(repeatRechargeResponse.orderId, rechargeResponse.orderId,
      'a later intentional purchase gets a new order even when the client reuses its request ID');

    start = received.length;
    const starCoinRequest = {
      productId: 'wartuneh5.starcoins.pay0.99', count: 1, templateId: 0, activeType: 0,
    };
    send(8797, gameProto.mall.ChargeOrderReq, starCoinRequest, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710)
      && received.slice(start).some((packet) => packet.code === 3),
    child, diagnostics, 'FreePoint-tagged Star Coin purchase');
    const starCoinResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(starCoinResponse.result), 1);
    const starCoinPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(start).find((packet) => packet.code === 3).body,
    );
    assert.equal(Number(starCoinPlayer.starpoint), 10,
      'the Star Coin row grants its configured Star Points through the live HUD packet');
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4178),
      child, diagnostics, 'Star panel snapshot refresh');
    assert.ok(received.slice(start).some((packet) => packet.code === 4178),
      'the Star panel receives a fresh snapshot after the purchase');

    const giftConfigPath = path.join(__dirname, '..', 'res', 'release', 'config');
    const giftConfigFile = fs.readdirSync(giftConfigPath).find((name) => name.startsWith('t_s_giftpackage-'));
    const giftRows = JSON.parse(fs.readFileSync(path.join(giftConfigPath, giftConfigFile), 'utf8')).t_s_giftpackage;
    const giftPack = giftRows.find((row) => row.ProductId === 'wartuneh5.giftpack.pay0.99'
      && Number(row.NeedGrades) <= Number(account.grade));
    assert.ok(giftPack, 'the bundled release has a starter gift pack for this character level');
    const giftRequest = {
      productId: giftPack.ProductId,
      count: 1,
      templateId: Number(giftPack.Id),
      activeType: Number(giftPack.Type) || 0,
    };
    start = received.length;
    send(8797, gameProto.mall.ChargeOrderReq, giftRequest, 53);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710),
      child, diagnostics, 'native pack purchase response');
    const giftResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(giftResponse.result), 1);
    assert.equal(giftResponse.productId, giftPack.ProductId);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 109),
      child, diagnostics, 'gift-pack Gold HUD refresh');
    assert.ok(received.slice(start).some((packet) => packet.code === 109),
      'gift-pack Gold refreshes the city HUD without reconnecting');
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4971),
      child, diagnostics, 'Promotion pack availability refresh');
    const paidPackTotalsPacket = received.slice(start).find((packet) => packet.code === 4971);
    assert.ok(paidPackTotalsPacket, 'a Promotion purchase refreshes pack availability immediately');
    const paidPackTotals = gameProto.giftpackage.GiftPackageTotalInfo.decode(paidPackTotalsPacket.body);
    assert.equal(Number(paidPackTotals.infos.find((entry) => Number(entry.id) === Number(giftPack.Id)).num), 1);

    const freePack = giftRows.find((row) => !row.ProductId && Number(row.NeedGrades) <= Number(account.grade));
    assert.ok(freePack, 'the bundled release has a free starter Promotion pack');
    start = received.length;
    send(9061, gameProto.giftpackage.GiftPackageReqInfo, { op: 1, id: Number(freePack.Id) }, 54);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4971),
      child, diagnostics, 'free Promotion pack claim response');
    const freePackTotals = gameProto.giftpackage.GiftPackageTotalInfo.decode(
      received.slice(start).find((packet) => packet.code === 4971).body,
    );
    assert.equal(Number(freePackTotals.infos.find((entry) => Number(entry.id) === Number(freePack.Id)).num), 1);
    const freePackPlayerPacket = received.slice(start).find((packet) => packet.code === 3);
    assert.ok(freePackPlayerPacket, 'free pack currency refreshes the HUD without reconnecting');
    assert.equal(Number(gameProto.player.PlayerMsg.decode(freePackPlayerPacket.body).giftToken), 70 + privilegeCurrencyBonus,
      'the free pack refresh reflects the earlier Hot Events Bound Balens awards');

    start = received.length;
    send(9061, gameProto.giftpackage.GiftPackageReqInfo, { op: 1, id: Number(freePack.Id) }, 54);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4971),
      child, diagnostics, 'repeated free pack claim response');
    const repeatedPackTotals = gameProto.giftpackage.GiftPackageTotalInfo.decode(
      received.slice(start).find((packet) => packet.code === 4971).body,
    );
    assert.equal(Number(repeatedPackTotals.infos.find((entry) => Number(entry.id) === Number(freePack.Id)).num), 1,
      'duplicate claim count remains visible as already claimed');

    start = received.length;
    send(8791, null, {}, 55);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4706),
      child, diagnostics, 'legacy Growth Fund status');
    const initialFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(initialFundInfo.isPay), 1, 'an unpaid account sees the fund as available for purchase');
    assert.equal(initialFundInfo.fundMsg.length, 14, 'all release milestones are returned');
    assert.ok(initialFundInfo.fundMsg.every((entry) => Number(entry.status) === 1));

    start = received.length;
    send(8792, gameProto.fund.GrowthFundRecReq, { grade: 15 }, 56);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4706),
      child, diagnostics, 'unpaid Growth Fund claim rejection');
    const unpaidFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(unpaidFundInfo.isPay), 1);
    assert.equal(Number(unpaidFundInfo.recNum), 0);

    const fundWalletGrant = await fetch(`${adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        currencies: { adminCoins: 15 },
      }),
    });
    assert.equal(fundWalletGrant.status, 200);

    const fundPurchase = {
      productId: 'wartuneh5.growthfund.pay14.99', count: 1, templateId: 0, activeType: 0,
    };
    start = received.length;
    send(8797, gameProto.mall.ChargeOrderReq, fundPurchase, 57);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710)
      && received.slice(start).some((packet) => packet.code === 4706),
    child, diagnostics, 'local Growth Fund purchase');
    const fundPurchaseResponse = gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    );
    assert.equal(Number(fundPurchaseResponse.result), 1);
    const purchasedFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(purchasedFundInfo.isPay), 2);
    assert.equal(Number(purchasedFundInfo.fundMsg.find((entry) => Number(entry.grade) === 15).status), 1);
    assert.equal(Number(purchasedFundInfo.fundMsg.find((entry) => Number(entry.grade) === 20).status), 1);

    start = received.length;
    send(8792, gameProto.fund.GrowthFundRecReq, { grade: 20 }, 58);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4706),
      child, diagnostics, 'locked Growth Fund milestone');
    const lockedFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(lockedFundInfo.recNum), 0);
    assert.equal(Number(lockedFundInfo.fundMsg.find((entry) => Number(entry.grade) === 20).status), 1);

    start = received.length;
    send(8792, gameProto.fund.GrowthFundRecReq, { grade: 15 }, 59);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4706)
      , child, diagnostics, 'locked Growth Fund level reward');
    const levelFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(levelFundInfo.recNum), 0);
    assert.equal(Number(levelFundInfo.fundMsg.find((entry) => Number(entry.grade) === 15).status), 1);

    start = received.length;
    send(8792, gameProto.fund.GrowthFundRecReq, { grade: 0 }, 59);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4706),
      child, diagnostics, 'Growth Fund initial reward');
    const duplicateFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(duplicateFundInfo.recNum), 1500);
    assert.equal(Number(duplicateFundInfo.isPay), 4);
    const initialFundPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(start).find((packet) => packet.code === 3).body,
    );
    assert.equal(Number(initialFundPlayer.giftToken), 1570 + privilegeCurrencyBonus,
      'Bound Balens refresh live after the claim');

    start = received.length;
    send(8792, gameProto.fund.GrowthFundRecReq, { grade: 0 }, 60);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4706),
      child, diagnostics, 'duplicate Growth Fund claim');
    const completedFundInfo = gameProto.fund.GrowthFundDataInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4706).body,
    );
    assert.equal(Number(completedFundInfo.isPay), 4);
    assert.equal(Number(completedFundInfo.recNum), 1500, 'a duplicate cannot grant the reward twice');

    start = received.length;
    send(8797, gameProto.mall.ChargeOrderReq, giftRequest, 53);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4710),
      child, diagnostics, 'duplicate native pack response');
    assert.equal(Number(gameProto.mall.ChargeOrderRsp.decode(
      received.slice(start).find((packet) => packet.code === 4710).body,
    ).result), 1);

    const database = new DatabaseSync(databasePath, { readOnly: true });
    const row = database.prepare('SELECT admin_coins, game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const ledgerCount = database.prepare("SELECT COUNT(*) AS count FROM admin_coin_ledger WHERE user_id = ? AND kind = 'purchase'")
      .get(account.userId).count;
    database.close();
    const state = JSON.parse(row.game_state);
    assert.equal(Number(row.admin_coins), 0,
      'base and FreePoint-tagged top-ups, the Star Coin row, gift pack, and Growth Fund use their configured wallet charges');
    assert.equal(Number(ledgerCount), 6, 'the retry was deduplicated but all six intentional purchases were charged');
    assert.equal(Number(state.balens), 300);
    assert.equal(Number(state.rechargedBalens), 300);
    assert.equal(Number(state.vipGp), 300 + Number(giftPack.Item.split('|').find((item) => item.startsWith('-5500,'))?.split(',')[1] || 0));
    assert.equal(Number(state.starpoint), 10);
    const giftPeriod = promotionPeriodKey(Number(giftPack.Type));
    assert.equal(Number(state.localShopPurchases.lifetime[`4:${giftPack.Id}:period:${giftPeriod}`]), 1);
    assert.equal(Number(state.boundBalens), 1570 + privilegeCurrencyBonus,
      'Hot Events, free pack, and Growth Fund rewards are persisted');
    assert.deepEqual(state.legacyGrowthFund.claimedGrades, [0]);
    assert.equal(state.legacyGrowthFund.purchased, true);
    const freePeriod = promotionPeriodKey(Number(freePack.Type));
    assert.equal(Number(state.localShopPurchases.promotionClaims[freePeriod][freePack.Id]), 1);

    const cartSeedDb = new DatabaseSync(databasePath);
    const cartSeedRow = cartSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const cartSeedState = JSON.parse(cartSeedRow.game_state || '{}');
    cartSeedState.balens = 2000;
    cartSeedState.boundBalens = 0;
    cartSeedState.inventory = [];
    cartSeedState.shopPurchaseCounts = {};
    cartSeedDb.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(cartSeedState), account.userId);
    cartSeedDb.close();

    start = received.length;
    send(9070, gameProto.shop.ShopCarMsg, {
      carBuyInfo: [
        { goodId: 10002, count: 1, receiveId: account.userId, payType: 1 },
        { goodId: 10006, count: 1, receiveId: account.userId, payType: 1 },
      ],
      discountTempId: 0,
      result: 0,
    }, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 806),
      child, diagnostics, 'native multi-item shop cart success');
    const cartResponse = gameProto.shop.ShopCarMsg.decode(
      received.slice(start).find((packet) => packet.code === 806).body,
    );
    assert.equal(Number(cartResponse.result), 1, 'a valid cart returns the native success result');
    const cartAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const cartAfterState = JSON.parse(cartAfterDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    cartAfterDb.close();
    assert.equal(Number(cartAfterState.balens), 1371,
      'each cart row charges the configured paid-Balens price exactly once');
    assert.deepEqual(cartAfterState.inventory.map((item) => Number(item.templateId)).sort((a, b) => a - b),
      [208018, 2013002], 'both release items are granted and persisted');
    assert.equal(Number(cartAfterState.shopPurchaseCounts.daily[
      new Date().toISOString().slice(0, 10)
    ][10006]), 1, 'the cart persists the daily limit count');

    const beforeRollback = {
      balens: cartAfterState.balens,
      inventory: cartAfterState.inventory,
      counts: cartAfterState.shopPurchaseCounts,
    };
    start = received.length;
    send(9070, gameProto.shop.ShopCarMsg, {
      carBuyInfo: [
        { goodId: 10002, count: 1, receiveId: account.userId, payType: 1 },
        { goodId: 99999999, count: 1, receiveId: account.userId, payType: 1 },
      ],
      discountTempId: 0,
      result: 0,
    }, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 806),
      child, diagnostics, 'invalid shop-cart line rejection');
    const rejectedCart = gameProto.shop.ShopCarMsg.decode(
      received.slice(start).find((packet) => packet.code === 806).body,
    );
    assert.equal(Number(rejectedCart.result), 3, 'an unavailable catalogue item is rejected natively');
    const afterRollbackDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterRollbackState = JSON.parse(afterRollbackDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    afterRollbackDb.close();
    assert.deepEqual({
      balens: afterRollbackState.balens,
      inventory: afterRollbackState.inventory,
      counts: afterRollbackState.shopPurchaseCounts,
    }, beforeRollback, 'a later invalid line rolls back the full cart without charging or granting');

    const fullBagDb = new DatabaseSync(databasePath);
    const fullBagState = JSON.parse(fullBagDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    fullBagState.balens = 1000;
    fullBagState.inventory = Array.from({ length: 100 }, (_, index) => ({
      id: 10000 + index,
      templateId: 208018,
      count: 9999,
      bagType: 1,
      objectId: 0,
      pos: index,
    }));
    fullBagState.shopPurchaseCounts = {};
    fullBagDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(fullBagState), account.userId);
    fullBagDb.close();
    start = received.length;
    send(9070, gameProto.shop.ShopCarMsg, {
      carBuyInfo: [{ goodId: 10002, count: 1, receiveId: account.userId, payType: 1 }],
      discountTempId: 0,
      result: 0,
    }, 63);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4131)
      && received.slice(start).some((packet) => packet.code === 806),
    child, diagnostics, 'full-bag shop-cart mail delivery');
    const mailedCart = gameProto.shop.ShopCarMsg.decode(
      received.slice(start).find((packet) => packet.code === 806).body,
    );
    assert.equal(Number(mailedCart.result), 12, 'mail overflow returns the native success-with-mail result');
    const fullBagAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const fullBagAfterState = JSON.parse(fullBagAfterDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    fullBagAfterDb.close();
    assert.equal(Number(fullBagAfterState.balens), 970, 'the mailed item is charged once');
    assert.equal(fullBagAfterState.inventory.length, 100, 'mail delivery does not displace bag items');
    const cartMail = fullBagAfterState.mailbox.find((mail) =>
      (mail.attachments || []).some((item) => Number(item.templateId) === 2013002));
    assert.ok(cartMail, 'the cart item is attached to persisted mail');

    const beforeUnsupported = {
      balens: fullBagAfterState.balens,
      inventory: fullBagAfterState.inventory,
      mailbox: fullBagAfterState.mailbox,
      counts: fullBagAfterState.shopPurchaseCounts,
    };
    start = received.length;
    send(9070, gameProto.shop.ShopCarMsg, {
      carBuyInfo: [{ goodId: 10002, count: 1, receiveId: account.userId, payType: 1 }],
      discountTempId: 1,
      result: 0,
    }, 64);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 806),
      child, diagnostics, 'unsupported cart discount rejection');
    const discountReject = gameProto.shop.ShopCarMsg.decode(
      received.slice(start).find((packet) => packet.code === 806).body,
    );
    assert.equal(Number(discountReject.result), 5, 'unavailable discounts fail without a charge');

    start = received.length;
    send(9070, gameProto.shop.ShopCarMsg, {
      carBuyInfo: [{ goodId: 10002, count: 1, receiveId: Number(account.userId) + 1, payType: 1 }],
      discountTempId: 0,
      result: 0,
    }, 65);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 806),
      child, diagnostics, 'unsupported cart gift recipient rejection');
    const giftReject = gameProto.shop.ShopCarMsg.decode(
      received.slice(start).find((packet) => packet.code === 806).body,
    );
    assert.equal(Number(giftReject.result), 2, 'cross-character cart delivery is rejected');
    const afterUnsupportedDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterUnsupported = JSON.parse(afterUnsupportedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    afterUnsupportedDb.close();
    assert.deepEqual({
      balens: afterUnsupported.balens,
      inventory: afterUnsupported.inventory,
      mailbox: afterUnsupported.mailbox,
      counts: afterUnsupported.shopPurchaseCounts,
    }, beforeUnsupported, 'unsupported discount and gift modes do not mutate account state');
    assert.equal(socket.readyState, WebSocket.OPEN, 'cart success and rejection keep the encrypted socket open');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 4000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
