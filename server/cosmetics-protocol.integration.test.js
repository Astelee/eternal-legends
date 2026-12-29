'use strict';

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
const FASHION_IDS = [1098057, 1108057, 1118057, 1128057];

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
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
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

test('fashion wear preserves clothing, engulf consumes selected items but retains collection styles, and updates live', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-cosmetics-'));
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
  const diagnostics = () => {
    let events = [];
    if (fs.existsSync(databasePath)) {
      try {
        const database = new DatabaseSync(databasePath, { readOnly: true });
        events = database.prepare("SELECT name, details_json FROM events WHERE name LIKE 'fashion-%' ORDER BY id DESC LIMIT 5")
          .all().map((event) => ({ name: event.name, details: JSON.parse(event.details_json || '{}') }));
        database.close();
      } catch (error) {
        events = [{ error: error.message }];
      }
    }
    return `${output}\nreceived codes: ${received.map((packet) => packet.code).join(',')}`
      + `\nfashion events: ${JSON.stringify(events)}`
      + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  };
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated cosmetics server health');

    const login = await registerAndLogin(gameBase, `cosmetics-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account, token } = await login.json();
    const saveUrl = `${gameBase}/api/game/save`;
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
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 61);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'game login');

    for (const templateId of FASHION_IDS) {
      const grant = await fetch(`${adminBase}/api/admin/grants`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: account.userId, characterId: account.userId, item: { templateId, count: 1 } }),
      });
      assert.equal(grant.status, 200, await grant.text());
    }
    const mailedStateResponse = await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } });
    const mailedState = (await mailedStateResponse.json()).state;
    const fashionMailIds = (mailedState.mailbox || []).filter((mail) => (
      (mail.attachments || []).some((attachment) => FASHION_IDS.includes(Number(attachment.templateId)))
    )).map((mail) => Number(mail.id));
    assert.ok(fashionMailIds.length >= FASHION_IDS.length, 'admin grant delivers fashion items through game mail');
    send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: fashionMailIds }, 64);
    await waitFor(() => received.some((packet) => packet.clientId === 64 && packet.code === 114),
      child, diagnostics, 'claim fashion items from mail');
    const pickup = gameProto.mail.MailPickupRspMsg.decode(
      received.find((packet) => packet.clientId === 64 && packet.code === 114).body,
    );
    assert.equal(pickup.pickupResult.filter((entry) => entry.result).length, FASHION_IDS.length);

    send(8224, gameProto.player.PlayerDataMsg, { army: true, bag: true }, 62);
    await waitFor(() => received.some((packet) => packet.code === 115)
      && received.some((packet) => packet.code === 150), child, diagnostics, 'initial bag and hero load');

    const initialArmy = gameProto.army.ArmyMsg.decode(
      received.find((packet) => packet.code === 150).body,
    );
    for (const field of ['arm', 'cloth', 'wing', 'hat', 'fashionArm', 'fashionCloth', 'hide']) {
      assert.equal(initialArmy[field], initialArmy.simpleHeroInfo[field],
        `outer army appearance field ${field} matches the nested hero record for the shared preview`);
    }
    assert.equal(Number(initialArmy.appellid) || 0, 0,
      'outer army packet supplies an appell id even though SimpleHeroInfoMsg does not carry it');

    const bookStart = received.length;
    send(8625, null, {}, 65);
    await waitFor(() => received.slice(bookStart).some((packet) => packet.clientId === 65 && packet.code === 4542),
      child, diagnostics, 'native fashion book response');
    const fashionBook = gameProto.fashion.FashionMsg.decode(
      received.slice(bookStart).find((packet) => packet.clientId === 65 && packet.code === 4542).body,
    );
    assert.deepEqual(fashionBook.info, [],
      'unengulfed clothing in the bag is not active in the collection');
    assert.deepEqual(fashionBook.fashionIds, [],
      'the collection contains only styles activated by engulfing');

    const stateBeforeFashionShop = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state;
    const fashionShopStart = received.length;
    send(8592, gameProto.shop.FashionShopMsg, {
      buyInfos: [{ goodId: 999999, count: 1, receiveId: account.userId, type: 1 }],
      payType: 0,
    }, 70);
    await waitFor(() => received.slice(fashionShopStart)
      .some((packet) => packet.clientId === 70 && packet.code === 4486),
    child, diagnostics, 'native fashion-shop purchase response');
    const fashionShopResponse = gameProto.shop.FashionShopMsg.decode(
      received.slice(fashionShopStart).find((packet) => packet.clientId === 70 && packet.code === 4486).body,
    );
    assert.equal(fashionShopResponse.result, false,
      'the release has no fashion offer for this shop ID, so the request fails explicitly');
    assert.equal(fashionShopResponse.buyInfos[0].result, 3, 'unknown fashion offers use the native not-found result');
    assert.deepEqual(received.slice(fashionShopStart).map((packet) => packet.code), [4486],
      'an unavailable fashion purchase only returns its native response');
    const stateAfterFashionShop = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state;
    assert.equal(stateAfterFashionShop.gold, stateBeforeFashionShop.gold);
    assert.equal(stateAfterFashionShop.balens, stateBeforeFashionShop.balens);
    assert.equal(stateAfterFashionShop.boundBalens, stateBeforeFashionShop.boundBalens);
    assert.deepEqual(stateAfterFashionShop.inventory, stateBeforeFashionShop.inventory);
    assert.equal(socket.readyState, WebSocket.OPEN, 'an unavailable fashion offer does not disconnect the client');

    const exchangeStart = received.length;
    send(9582, gameProto.simple.FashionInfoMsg, {
      wingAvata: FASHION_IDS[0],
      hatAvata: FASHION_IDS[1],
      armAvata: FASHION_IDS[2],
      clothAvata: FASHION_IDS[3],
      status: '1,1,1,1',
      isHidenHatAvat: false,
      isHidenClothAvata: false,
      isHidenArmAvata: false,
      isHidenWingAvata: false,
      flag: 1,
    }, 63);
    await waitFor(() => received.slice(exchangeStart).some((packet) => packet.code === 4542)
      && received.slice(exchangeStart).some((packet) => packet.code === 301)
      && received.slice(exchangeStart).some((packet) => packet.code === 113),
    child, diagnostics, 'live fashion book, appearance, and hero refresh');

    const updatePackets = received.slice(exchangeStart);
    const heroPacket = gameProto.army.SimpleHeroInfoMsg.decode(
      updatePackets.find((packet) => packet.code === 113).body,
    );
    assert.ok(String(heroPacket.fashionCloth).length > 0, 'hero info includes the selected clothing asset');
    assert.ok(String(heroPacket.fashionArm).length > 0, 'hero info includes the selected weapon asset');
    assert.ok(String(heroPacket.hat).length > 0, 'hero info includes the selected hair asset');
    assert.ok(String(heroPacket.wing).length > 0, 'hero info includes the selected wing asset');
    const fashionPacket = gameProto.simple.FashionInfoMsg.decode(
      updatePackets.find((packet) => packet.code === 301).body,
    );
    assert.equal(Number(fashionPacket.clothAvata), FASHION_IDS[3]);
    assert.equal(Number(fashionPacket.grades), 1, 'fashion level is independent from character level');
    assert.equal(Number(fashionPacket.gp), 0, 'fashion progress is independent from character EXP');
    assert.equal(socket.readyState, WebSocket.OPEN, 'changing fashion keeps the session connected');

    const refreshedArmyStart = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { army: true }, 66);
    await waitFor(() => received.slice(refreshedArmyStart).some((packet) => packet.code === 150),
      child, diagnostics, 'refreshed army appearance');
    const refreshedArmy = gameProto.army.ArmyMsg.decode(
      received.slice(refreshedArmyStart).find((packet) => packet.code === 150).body,
    );
    for (const field of ['arm', 'cloth', 'wing', 'hat', 'fashionArm', 'fashionCloth', 'hide']) {
      assert.equal(refreshedArmy[field], heroPacket[field],
        `outer army packet carries the live ${field} appearance for the shared preview`);
    }
    assert.ok(String(refreshedArmy.fashionCloth).length > 0,
      'the outer army packet carries the selected clothing asset used by the shared preview');
    assert.ok(String(refreshedArmy.fashionArm).length > 0,
      'the outer army packet carries the selected weapon asset used by the shared preview');

    const attackBeforeEngulf = Number(heroPacket.totalPhyAttack) || 0;

    const savedResponse = await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } });
    const savedState = (await savedResponse.json()).state;
    assert.deepEqual(savedState.unlockedFashionIds, [],
      'wearing clothing does not activate it in the collection');
    assert.deepEqual(savedState.fashionAppearance, {
      wingAvata: FASHION_IDS[0],
      hatAvata: FASHION_IDS[1],
      armAvata: FASHION_IDS[2],
      clothAvata: FASHION_IDS[3],
    });
    for (const templateId of FASHION_IDS) {
      assert.equal(savedState.inventory.some((item) => Number(item.templateId) === templateId), true,
        `wearing preserves item ${templateId} for later engulfing`);
    }

    const coreGrant = await fetch(`${adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId: account.userId, characterId: account.userId, item: { templateId: 208020, count: 4 } }),
    });
    assert.equal(coreGrant.status, 200, await coreGrant.text());
    const stateWithCore = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    const coreMailIds = (stateWithCore.mailbox || []).filter((mail) => (
      (mail.attachments || []).some((attachment) => Number(attachment.templateId) === 208020)
    )).map((mail) => Number(mail.id));
    assert.ok(coreMailIds.length > 0, 'admin grant delivers fashion cores through game mail');
    send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: coreMailIds }, 66);
    await waitFor(() => received.some((packet) => packet.clientId === 66 && packet.code === 114),
      child, diagnostics, 'claim fashion-core mail');
    send(8224, gameProto.player.PlayerDataMsg, { army: false, bag: true }, 67);
    await waitFor(() => received.some((packet) => packet.clientId === 67 && packet.code === 115),
      child, diagnostics, 'refresh bag after claiming fashion core');
    const beforeEngulfState = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    const coreItem = beforeEngulfState.inventory.find((item) => Number(item.templateId) === 208020);
    assert.ok(coreItem && Number(coreItem.count) === 4);

    const engulfStart = received.length;
    send(8594, gameProto.store.StoreReqMsg, {
      count: 2,
      bagType: 1,
      bagPos: Number(coreItem.pos),
      composeId: 208020,
      composeNum: 4,
    }, 68);
    await waitFor(() => received.slice(engulfStart).some((packet) => packet.clientId === 68 && packet.code === 4487)
      && received.slice(engulfStart).some((packet) => packet.clientId === 68 && packet.code === 115)
      && received.slice(engulfStart).some((packet) => packet.clientId === 68 && packet.code === 301)
      && received.slice(engulfStart).some((packet) => packet.clientId === 68 && packet.code === 113),
    child, diagnostics, 'fashion engulf result, bag, and progress refresh');
    const engulfResult = gameProto.store.StoreRspMsg.decode(
      received.slice(engulfStart).find((packet) => packet.clientId === 68 && packet.code === 4487).body,
    );
    assert.equal(engulfResult.composeResult, true);
    const afterEngulfState = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    assert.equal(afterEngulfState.inventory.find((item) => Number(item.templateId) === 208020).count, 2,
      'engulf consumes only the requested count from the selected material stack');
    assert.equal(afterEngulfState.fashionGrade, 2);
    assert.equal(afterEngulfState.fashionGp, 0, '400 fashion EXP reaches grade 2 with no remainder');
    assert.equal(afterEngulfState.gp, savedState.gp, 'engulf does not grant player EXP');
    assert.deepEqual(afterEngulfState.fashionAppearance, savedState.fashionAppearance);
    const heroAfterEngulf = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(engulfStart).find((packet) => packet.clientId === 68 && packet.code === 113).body,
    );
    assert.ok(Number(heroAfterEngulf.totalPhyAttack) > attackBeforeEngulf,
      'the shared clothing level applies release-configured combat stats immediately');
    assert.ok(Number(heroAfterEngulf.fightingCapacity) > Number(heroPacket.fightingCapacity),
      'clothing Engulf stat gains are reflected in live Battle Rating');

    const unrelatedSave = await fetch(saveUrl, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ state: { gold: savedState.gold } }),
    });
    assert.equal(unrelatedSave.status, 200, await unrelatedSave.text());
    const resavedResponse = await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } });
    const resavedState = (await resavedResponse.json()).state;
      assert.deepEqual(resavedState.unlockedFashionIds, [],
      'client save updates cannot erase server-owned fashion unlocks');
    assert.deepEqual(resavedState.fashionAppearance, savedState.fashionAppearance,
      'client save updates cannot erase the current outfit');
    assert.equal(resavedState.fashionGrade, 2, 'client saves cannot overwrite the server-owned fashion level');
    assert.equal(resavedState.fashionGp, 0, 'client saves cannot overwrite server-owned fashion progress');

    const clothingToEngulf = resavedState.inventory.find((item) => Number(item.templateId) === FASHION_IDS[0]);
    assert.ok(clothingToEngulf, 'the selected clothing piece is still in the bag before engulfing');
    const clothingEngulfStart = received.length;
    send(8594, gameProto.store.StoreReqMsg, {
      count: 1,
      bagType: 1,
      bagPos: Number(clothingToEngulf.pos),
      composeId: FASHION_IDS[0],
      composeNum: 1,
    }, 69);
    await waitFor(() => received.slice(clothingEngulfStart).some((packet) => packet.clientId === 69 && packet.code === 4487)
      && received.slice(clothingEngulfStart).some((packet) => packet.clientId === 69 && packet.code === 115)
      && received.slice(clothingEngulfStart).some((packet) => packet.clientId === 69 && packet.code === 4542),
    child, diagnostics, 'fashion clothing engulf result, bag, and collection refresh');
    const clothingEngulfResult = gameProto.store.StoreRspMsg.decode(
      received.slice(clothingEngulfStart).find((packet) => packet.clientId === 69 && packet.code === 4487).body,
    );
    assert.equal(clothingEngulfResult.composeResult, true);
    const refreshedBook = gameProto.fashion.FashionMsg.decode(
      received.slice(clothingEngulfStart).find((packet) => packet.clientId === 69 && packet.code === 4542).body,
    );
    assert.deepEqual(refreshedBook.info.map((entry) => Number(entry.tempId)), [FASHION_IDS[0]],
      'engulf activates only the consumed piece in the Fashion Book collection');
    assert.deepEqual(refreshedBook.fashionIds, [FASHION_IDS[0]],
      'unengulfed clothing from the bag stays out of the collection');
    assert.equal(refreshedBook.info[0].isSwitch, false,
      'a just-unlocked style is marked new in the collection');
    const markBookEntryStart = received.length;
    send(8595, gameProto.fashion.FashionMsg, { templateId: FASHION_IDS[0] }, 71);
    await waitFor(() => received.slice(markBookEntryStart)
      .some((packet) => packet.clientId === 71 && packet.code === 4542),
    child, diagnostics, 'Fashion Book save/read-marker acknowledgement');
    const seenBook = gameProto.fashion.FashionMsg.decode(
      received.slice(markBookEntryStart).find((packet) => packet.clientId === 71 && packet.code === 4542).body,
    );
    assert.equal(seenBook.info[0].isSwitch, true,
      'opening a newly unlocked style clears its new marker');
    const afterClothingEngulf = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    assert.equal(afterClothingEngulf.inventory.some((item) => Number(item.templateId) === FASHION_IDS[0]), false,
      'engulf consumes the physical clothing item');
    assert.deepEqual(afterClothingEngulf.unlockedFashionIds, [FASHION_IDS[0]],
      'engulf permanently adds only that style to the character collection');
    assert.deepEqual(afterClothingEngulf.fashionBookSeenIds, [FASHION_IDS[0]],
      'the collection read marker persists with the character');
    assert.equal(afterClothingEngulf.fashionAppearance.wingAvata, FASHION_IDS[0],
      'the unlocked appearance remains equipped after its item is consumed');
    const unrelatedBookSave = await fetch(saveUrl, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ state: { gold: afterClothingEngulf.gold } }),
    });
    assert.equal(unrelatedBookSave.status, 200, await unrelatedBookSave.text());
    const bookAfterUnrelatedSave = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state;
    assert.deepEqual(bookAfterUnrelatedSave.fashionBookSeenIds, [FASHION_IDS[0]],
      'unrelated client saves cannot erase the server-owned collection read marker');
    const duplicateSeenStart = received.length;
    send(8631, gameProto.fashion.FashionMsg, { templateId: FASHION_IDS[0] }, 72);
    await waitFor(() => received.slice(duplicateSeenStart)
      .some((packet) => packet.clientId === 72 && packet.code === 4542),
    child, diagnostics, 'idempotent fashion collection read');
    assert.equal(socket.readyState, WebSocket.OPEN, 'duplicate collection reads keep the session connected');
    assert.deepEqual(packetErrors, []);

    // Exercise the real identify packet against an isolated character. This
    // release style has a 50% first-identification chance, so retry sequentially
    // with a bounded Gold grant rather than flooding the socket.
    const appraisalFashionId = 1090201;
    const appraisalGrant = await fetch(`${adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        currencies: { gold: 5_000_000 },
        item: { templateId: appraisalFashionId, count: 1 },
      }),
    });
    assert.equal(appraisalGrant.status, 200, await appraisalGrant.text());
    const stateWithAppraisalFashion = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state;
    const appraisalMailIds = (stateWithAppraisalFashion.mailbox || []).filter((mail) => (
      (mail.attachments || []).some((attachment) => Number(attachment.templateId) === appraisalFashionId)
    )).map((mail) => Number(mail.id));
    assert.ok(appraisalMailIds.length > 0, 'the appraisal test style is delivered through game mail');
    send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: appraisalMailIds }, 73);
    await waitFor(() => received.some((packet) => packet.clientId === 73 && packet.code === 114),
      child, diagnostics, 'claim appraisal fashion item');
    const appraisalItem = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state.inventory.find((item) => Number(item.templateId) === appraisalFashionId);
    assert.ok(appraisalItem, 'claimed fashion piece is in the bag before collection activation');
    const appraisalEngulfStart = received.length;
    send(8594, gameProto.store.StoreReqMsg, {
      count: 1,
      bagType: 1,
      bagPos: Number(appraisalItem.pos),
      composeId: appraisalFashionId,
      composeNum: 1,
    }, 74);
    await waitFor(() => received.slice(appraisalEngulfStart)
      .some((packet) => packet.clientId === 74 && packet.code === 4542),
    child, diagnostics, 'activate appraisal style in collection');
    const appraisalProfile = await fetch(`${gameBase}/api/profile`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ grade: 27 }),
    });
    assert.equal(appraisalProfile.status, 200, await appraisalProfile.text());
    const goldBeforeAppraisal = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state.gold;
    const appraisalBaselineStart = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { army: true }, 75);
    await waitFor(() => received.slice(appraisalBaselineStart)
      .some((packet) => packet.clientId === 75 && packet.code === 150),
    child, diagnostics, 'baseline hero state before appraisal');
    const appraisalBaselineArmy = gameProto.army.ArmyMsg.decode(
      received.slice(appraisalBaselineStart).find((packet) => packet.clientId === 75 && packet.code === 150).body,
    );
    const appraisalBaselinePower = Number(appraisalBaselineArmy.simpleHeroInfo.fightingCapacity) || 0;

    let successfulAppraisal = null;
    let attempts = 0;
    for (; attempts < 12 && !successfulAppraisal;) {
      const clientId = 100 + attempts;
      attempts += 1;
      const attemptStart = received.length;
      send(8781, gameProto.fashion.FashionMsg, { templateId: appraisalFashionId }, clientId);
      await waitFor(() => received.slice(attemptStart)
        .some((packet) => packet.clientId === clientId && packet.code === 4542),
      child, diagnostics, `fashion identification attempt ${attempts + 1}`);
      const attemptPacketsBeforeHeroRefresh = received.slice(attemptStart)
        .filter((packet) => packet.clientId === clientId);
      const book = gameProto.fashion.FashionMsg.decode(
        attemptPacketsBeforeHeroRefresh.find((packet) => packet.code === 4542).body,
      );
      successfulAppraisal = Number(book.info.find((entry) => Number(entry.tempId) === appraisalFashionId)?.appraisalSkill)
        ? { clientId, skillId: Number(book.info.find((entry) => Number(entry.tempId) === appraisalFashionId).appraisalSkill) }
        : null;
      if (successfulAppraisal) {
        await waitFor(() => received.slice(attemptStart)
          .some((packet) => packet.clientId === clientId && packet.code === 113),
        child, diagnostics, 'live hero refresh after fashion identification');
        successfulAppraisal.attemptPackets = received.slice(attemptStart)
          .filter((packet) => packet.clientId === clientId);
        break;
      }
      const afterFailure = (await (await fetch(saveUrl, {
        headers: { authorization: `Bearer ${token}` },
      })).json()).state;
      assert.ok(Number(afterFailure.gold) < Number(goldBeforeAppraisal),
        'a failed first identification still consumes the release Gold cost');
    }
    assert.ok(successfulAppraisal, 'the 50% release chance succeeds within the bounded retry count');
    assert.equal(socket.readyState, WebSocket.OPEN, 'identification keeps the client connected');
    assert.ok(successfulAppraisal.attemptPackets.some((packet) => packet.code === 113),
      'successful identification refreshes live hero stats');
    const appraisalHero = gameProto.army.SimpleHeroInfoMsg.decode(
      successfulAppraisal.attemptPackets.find((packet) => packet.code === 113).body,
    );
    assert.ok(Number(appraisalHero.fightingCapacity) > appraisalBaselinePower,
      'identified passive fashion skill increases live Battle Rating');
    const afterAppraisal = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state;
    assert.equal(afterAppraisal.fashionAppraisals[appraisalFashionId], successfulAppraisal.skillId,
      'the appraisal skill persists on the character');
    assert.equal(Number(afterAppraisal.gold), Number(goldBeforeAppraisal) - attempts * 400_000,
      'each sequential failed/successful initial attempt charges the release Gold amount once');
    const appraisalStateSave = await fetch(saveUrl, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ state: { gold: afterAppraisal.gold } }),
    });
    assert.equal(appraisalStateSave.status, 200, await appraisalStateSave.text());
    const appraisalAfterClientSave = (await (await fetch(saveUrl, {
      headers: { authorization: `Bearer ${token}` },
    })).json()).state;
    assert.equal(appraisalAfterClientSave.fashionAppraisals[appraisalFashionId], successfulAppraisal.skillId,
      'client save requests cannot erase server-owned appraisal skills');

    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const event = database.prepare("SELECT details_json FROM events WHERE name = 'fashion-appearance-updated' ORDER BY id DESC LIMIT 1").get();
      assert.ok(event, 'successful appearance change is recorded');
      assert.deepEqual(JSON.parse(event.details_json).newlyUnlockedTemplateIds, []);
      const engulfEvents = database.prepare("SELECT details_json FROM events WHERE name = 'fashion-item-engulfed' ORDER BY id").all();
      assert.equal(engulfEvents.length, 3, 'material and both clothing engulfs are recorded');
      const engulfDetails = engulfEvents.map((event) => JSON.parse(event.details_json));
      assert.deepEqual(engulfDetails.map((event) => event.count).sort(), [1, 1, 2]);
      assert.ok(engulfDetails.some((event) => event.collectionUnlocked
        && event.newlyUnlockedTemplateIds.includes(FASHION_IDS[0])),
      'the first clothing engulf event records its collection activation');
      assert.ok(engulfDetails.some((event) => event.collectionUnlocked
        && event.newlyUnlockedTemplateIds.includes(appraisalFashionId)),
      'the appraisal target must be collected before it can be identified');
      const appraisalEvent = database.prepare("SELECT details_json FROM events WHERE name = 'fashion-appraisal-attempted' ORDER BY id DESC LIMIT 1").get();
      assert.ok(appraisalEvent, 'a successful clothing appraisal attempt is recorded');
      assert.equal(JSON.parse(appraisalEvent.details_json).succeeded, true);
    } finally {
      database.close();
    }
  } finally {
    if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('fashion change refreshes the Cloud City actor immediately, without a relog', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-cosmetics-scene-'));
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
  const diagnostics = () => `${output}\nreceived codes: ${received.map((packet) => packet.code).join(',')}`
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated cosmetics scene server health');

    const login = await registerAndLogin(gameBase, `cosmetics-scene-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account, token } = await login.json();
    const saveUrl = `${gameBase}/api/game/save`;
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
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 61);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'game login');

    // A second wing, so the swap-back is a real outfit change, not an unequip.
    const SECOND_WING = 1090201;
    for (const templateId of [...FASHION_IDS, SECOND_WING]) {
      const grant = await fetch(`${adminBase}/api/admin/grants`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: account.userId, characterId: account.userId, item: { templateId, count: 1 } }),
      });
      assert.equal(grant.status, 200, await grant.text());
    }
    const mailedState = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    const fashionMailIds = (mailedState.mailbox || []).filter((mail) => (
      (mail.attachments || []).some((attachment) => [...FASHION_IDS, SECOND_WING].includes(Number(attachment.templateId)))
    )).map((mail) => Number(mail.id));
    assert.ok(fashionMailIds.length >= FASHION_IDS.length + 1, 'admin grant delivers fashion items through game mail');
    send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: fashionMailIds }, 64);
    await waitFor(() => received.some((packet) => packet.clientId === 64 && packet.code === 114),
      child, diagnostics, 'claim fashion items from mail');

    // Cloud City unlocks at level 10.
    const gradeResponse = await fetch(`${gameBase}/api/profile`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ grade: 27 }),
    });
    assert.equal(gradeResponse.status, 200, await gradeResponse.text());

    const entryStart = received.length;
    send(8688, gameProto.simple.PropertyMsg, { param1: 10000 }, 80);
    await waitFor(() => received.slice(entryStart).some((packet) => packet.code === 4595),
      child, diagnostics, 'cloud city entry scene');
    const entryScene = gameProto.room.RoomEnterMsg.decode(
      received.slice(entryStart).find((packet) => packet.code === 4595).body,
    );
    assert.equal(String(entryScene.player[0].wing || ''), '',
      'no fashion is worn yet, so the city actor starts with the default outfit');

    const exchange = (wingAvata, clientId) => {
      send(9582, gameProto.simple.FashionInfoMsg, {
        wingAvata,
        hatAvata: FASHION_IDS[1],
        armAvata: FASHION_IDS[2],
        clothAvata: FASHION_IDS[3],
        status: '1,1,1,1',
        isHidenHatAvat: false,
        isHidenClothAvata: false,
        isHidenArmAvata: false,
        isHidenWingAvata: false,
        flag: 1,
      }, clientId);
    };

    // (a)(b)(c) Exchange to the first wing while standing in Cloud City: the
    // server must record it AND push the scene refresh on the same socket,
    // with no new login in between.
    const exchangeAStart = received.length;
    exchange(FASHION_IDS[0], 81);
    await waitFor(() => received.slice(exchangeAStart).some((packet) => packet.code === 301)
      && received.slice(exchangeAStart).some((packet) => packet.code === 113)
      && received.slice(exchangeAStart).some((packet) => packet.code === 4597),
    child, diagnostics, 'fashion exchange pushes the cloud city appearance refresh');
    const updateA = received.slice(exchangeAStart);
    const heroA = gameProto.army.SimpleHeroInfoMsg.decode(
      updateA.find((packet) => packet.code === 113).body,
    );
    assert.equal(String(heroA.wing), '/wing_elf_song', 'hero info carries the new wing asset');
    const sceneA = gameProto.room.RoomEnterMsg.decode(
      updateA.find((packet) => packet.code === 4597).body,
    );
    assert.ok(sceneA.userIds.map(Number).includes(Number(account.userId)),
      'the scene refresh names the character whose outfit changed');
    assert.equal(String(sceneA.player[0].wing), String(heroA.wing),
      'the city actor wears the new wing immediately, matching the hero record');
    assert.equal(String(sceneA.player[0].fashionCloth), String(heroA.fashionCloth),
      'the city actor wears the new clothing immediately');
    assert.equal(String(sceneA.player[0].fashionArm), String(heroA.fashionArm),
      'the city actor wears the new weapon immediately');
    const savedAfterA = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    assert.deepEqual(savedAfterA.fashionAppearance, {
      wingAvata: FASHION_IDS[0],
      hatAvata: FASHION_IDS[1],
      armAvata: FASHION_IDS[2],
      clothAvata: FASHION_IDS[3],
    }, 'the server records the new outfit');

    // (d) Swap to the second wing: the city actor must follow immediately,
    // still on the same socket, with no relog.
    const refreshCountBeforeB = received.filter((packet) => packet.code === 4597).length;
    const exchangeBStart = received.length;
    exchange(SECOND_WING, 82);
    await waitFor(() => received.filter((packet) => packet.code === 4597).length > refreshCountBeforeB
      && received.slice(exchangeBStart).some((packet) => packet.code === 113),
    child, diagnostics, 'second fashion exchange pushes a new cloud city appearance refresh');
    const updateB = received.slice(exchangeBStart);
    const heroB = gameProto.army.SimpleHeroInfoMsg.decode(
      updateB.find((packet) => packet.code === 113).body,
    );
    assert.equal(String(heroB.wing), '/wing_angle_big01', 'hero info carries the second wing asset');
    assert.notEqual(String(heroB.wing), String(heroA.wing), 'the two wings are distinct outfits');
    const sceneB = gameProto.room.RoomEnterMsg.decode(
      updateB.filter((packet) => packet.code === 4597).map((packet) => packet.body).at(-1),
    );
    assert.equal(String(sceneB.player[0].wing), String(heroB.wing),
      'the city actor switches to the second wing immediately');
    const savedAfterB = (await (await fetch(saveUrl, { headers: { authorization: `Bearer ${token}` } })).json()).state;
    assert.equal(Number(savedAfterB.fashionAppearance.wingAvata), SECOND_WING,
      'the server records the swapped outfit');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'both outfit changes update the world on the same session, with no relog');
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
