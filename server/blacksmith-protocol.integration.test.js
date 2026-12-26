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

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const releaseConfigDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const skillConfigFile = fs.readdirSync(releaseConfigDir)
  .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
const blacksmithSkillTemplates = new Map(JSON.parse(
  fs.readFileSync(path.join(releaseConfigDir, skillConfigFile), 'utf8'),
).t_s_skilltemplate.map((template) => [Number(template.TemplateId), template]));

function refinementStatFamily(templateId) {
  const template = blacksmithSkillTemplates.get(Number(templateId));
  return String(template && template.TemplateName_en || '')
    .replace(/[+\-−]?\s*[\d,.]+\s*$/u, '')
    .replace(/[^a-z0-9]+/gi, '').toLowerCase();
}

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
  const port = socket.address().port;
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

test('Blacksmith requests return native results and update gear, inventory, and resources in-session', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-blacksmith-'));
  const logDir = path.join(dataDir, 'logs');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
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
  const diagnostics = () => `${output}\nrecent packets: ${received.slice(-60)
    .map((packet) => `${packet.code}/${packet.clientId}`).join(', ')}\npacket errors: `
    + packetErrors.map((error) => error.message).join('; ');
  let socket;

  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `blacksmith-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const state = {
      ...(account.gameState || {}),
      gold: 2000000,
      balens: 100,
      boundBalens: 100,
      tutorialCompletedAt: Date.now(),
      questProgress: {
        active: [
          { templateId: 121, conditions: [0, 0, 0, 0] },
          { templateId: 281, conditions: [0, 0, 0, 0] },
          { templateId: 311, conditions: [0, 0, 0, 0] },
        ],
        completed: [52, 70, 80, 81, 82, 101, 110, 120, 130, 944],
      },
      inventory: [
        { id: 1001, templateId: 1011103, count: 1, bagType: 4, objectId: Number(account.userId), pos: 0, strengthenGrade: 2 },
        { id: 1002, templateId: 2040101, count: 1, bagType: 1, objectId: 0, pos: 0 },
        { id: 1003, templateId: 1991101, count: 1, bagType: 1, objectId: 0, pos: 10, mouldGrade: 0, blessValue: 100,
          randomSkill_1: 81, randomSkill_2: 82, randomSkill_3: 83, randomSkill_4: 84, randomSkill_5: 85 },
        { id: 1004, templateId: 2120100, count: 5, bagType: 1, objectId: 0, pos: 11 },
        { id: 1005, templateId: 2120101, count: 15, bagType: 1, objectId: 0, pos: 12 },
        { id: 1006, templateId: 208004, count: 1, bagType: 1, objectId: 0, pos: 13 },
        { id: 1007, templateId: 2050101, count: 1, bagType: 1, objectId: 0, pos: 14 },
        { id: 1008, templateId: 2129001, count: 5, bagType: 1, objectId: 0, pos: 15 },
        { id: 1009, templateId: 2127004, count: 36, bagType: 1, objectId: 0, pos: 16 },
        { id: 1010, templateId: 208027, count: 2, bagType: 1, objectId: 0, pos: 17 },
        { id: 1011, templateId: 2050101, count: 3, bagType: 1, objectId: 0, pos: 18, bind: true },
        { id: 1012, templateId: 2050201, count: 4, bagType: 1, objectId: 0, pos: 19, bind: false },
        { id: 1013, templateId: 2127004, count: 18, bagType: 1, objectId: 0, pos: 20, bind: true },
        { id: 1014, templateId: 2120200, count: 300, bagType: 1, objectId: 0, pos: 21 },
        { id: 1015, templateId: 2120204, count: 10, bagType: 1, objectId: 0, pos: 22 },
        { id: 1016, templateId: 2120501, count: 25, bagType: 1, objectId: 0, pos: 23 },
        { id: 1017, templateId: 2120200, count: 300, bagType: 1, objectId: 0, pos: 24 },
        { id: 1018, templateId: 2120203, count: 10, bagType: 1, objectId: 0, pos: 25 },
        { id: 1019, templateId: 2120502, count: 25, bagType: 1, objectId: 0, pos: 26 },
        { id: 1020, templateId: 2050601, count: 4, bagType: 1, objectId: 0, pos: 27 },
      ],
    };
    db.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
      .run(80, JSON.stringify(state), Number(account.userId));
    db.close();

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
    await waitFor(() => received.some((packet) => packet.code === 4184), child, diagnostics,
      'Blacksmith recipe catalogue');
    const recipeCatalog = gameProto.item.ItemSmithyMsg.decode(
      received.find((packet) => packet.code === 4184).body,
    );
    assert.ok(recipeCatalog.composeId.includes(356),
      'the Lv. 2 HP Gem recipe is available to inspect before owning its materials');
    for (const invalidReleaseRecipeId of [2001, 2002, 2003, 2004, 2005, 2006]) {
      assert.equal(recipeCatalog.composeId.includes(invalidReleaseRecipeId), false,
        'recipes with a missing output template are omitted to protect the native client recipe loader');
    }

    let start = received.length;
    send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 4, beginObjId: Number(account.userId), beginPos: 0,
      endBagType: 0, endObjId: 0, endPos: 0, count: 1,
    }, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'stage equipped gear');

    start = received.length;
    send(5152, gameProto.store.StoreReqMsg, { operate: true }, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5152)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'open a gear socket');
    const socketResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5152).body,
    );
    assert.equal(socketResponse.strengResult, true);
    const socketDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const socketState = JSON.parse(socketDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    socketDb.close();
    const drilledGear = socketState.inventory.find((item) => item.id === 1001);
    assert.equal(drilledGear.socketCount, 0, 'drilling decreases the locked socket count');
    assert.equal(drilledGear.join_1, 0, 'the previously locked socket becomes available');
    assert.equal(socketState.inventory.some((item) => item.id === 1006), false,
      'the configured Socketing Rod is consumed by the successful open');

    start = received.length;
    send(5151, gameProto.store.StoreReqMsg, { bagType: 1, bagPos: 14, mountPos: 1 }, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5151)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113), child, diagnostics, 'inlay a gem');
    const inlayResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5151).body,
    );
    assert.equal(inlayResponse.strengResult, true);
    await waitFor(() => received.some((packet) => packet.clientId === 62 && packet.code === 112),
      child, diagnostics, 'live socket quest progress update');
    const inlayDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const inlayState = JSON.parse(inlayDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    inlayDb.close();
    assert.equal(inlayState.inventory.find((item) => item.id === 1001).join_1, 2050101);
    assert.equal(inlayState.inventory.some((item) => item.id === 1007), false,
      'the selected gem is consumed and saved in the socket');
    assert.equal(inlayState.questCounters['281:1'], 1,
      'a successful gem inlay advances the active Socket a gem objective');

    start = received.length;
    send(5152, gameProto.store.StoreReqMsg, { holePos: 1, operate: false }, 64);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5152)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113), child, diagnostics, 'remove the socketed gem');
    const removalResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5152).body,
    );
    assert.equal(removalResponse.strengResult, true);
    const removalDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const removalState = JSON.parse(removalDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    removalDb.close();
    const removedGear = removalState.inventory.find((item) => item.id === 1001);
    assert.equal(removedGear.join_1, 0, 'the installed gem is removed from the persisted gear');
    assert.equal(removalState.inventory.some((item) => item.templateId === 2050101), true,
      'the removed gem returns to the player bag');
    assert.ok(Number(removalState.gold) < Number(inlayState.gold),
      'the release-configured gem removal fee is charged');

    start = received.length;
    send(5153, gameProto.store.StoreReqMsg, { composeId: 101, composeNum: 1, autoBuy: false }, 63);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5153)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'synthesize a release recipe');
    const composeResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5153).body,
    );
    assert.equal(composeResponse.composeResult, true);
    assert.equal(Number(composeResponse.composeTemplateId), 1991011);
    const composeDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const composeState = JSON.parse(composeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    composeDb.close();
    assert.equal(composeState.inventory.some((item) => item.id === 1008), false,
      'the exact five configured recipe ingredients are consumed');
    assert.equal(composeState.inventory.find((item) => item.templateId === 1991011).count, 1);

    start = received.length;
    send(5153, gameProto.store.StoreReqMsg, { composeId: 801, composeNum: 1, autoBuy: false }, 66);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5153)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics,
    'synthesize a Farm Magic Workshop recipe');
    const farmComposeResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5153).body,
    );
    assert.equal(farmComposeResponse.composeResult, true);
    assert.equal(Number(farmComposeResponse.composeTemplateId), 2060901,
      'the Farm panel receives the native Mount Cultivation Chest recipe result');
    const farmComposeDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const farmComposeState = JSON.parse(farmComposeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    farmComposeDb.close();
    assert.equal(farmComposeState.inventory.some((item) => item.id === 1014), false,
      'Farm workshop consumes all 300 Fresh Milk');
    assert.equal(farmComposeState.inventory.some((item) => item.id === 1015), false,
      'Farm workshop consumes all 10 Horse Hooves');
    assert.equal(farmComposeState.inventory.some((item) => item.id === 1016), false,
      'Farm workshop consumes all 25 Red Magic Essence');
    assert.equal(farmComposeState.inventory.find((item) => item.templateId === 2060901).count, 1);

    start = received.length;
    send(5153, gameProto.store.StoreReqMsg, { composeId: 802, composeNum: 1, autoBuy: false }, 67);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5153)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics,
    'synthesize the Green Magic Workshop recipe');
    const greenFarmComposeResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5153).body,
    );
    assert.equal(greenFarmComposeResponse.composeResult, true);
    assert.equal(Number(greenFarmComposeResponse.composeTemplateId), 2060902);
    const greenFarmComposeDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const greenFarmComposeState = JSON.parse(greenFarmComposeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    greenFarmComposeDb.close();
    assert.equal(greenFarmComposeState.inventory.some((item) => item.id === 1017), false,
      'Green recipe consumes all 300 Fresh Milk');
    assert.equal(greenFarmComposeState.inventory.some((item) => item.id === 1018), false,
      'Green recipe consumes all 10 Goat Horns');
    assert.equal(greenFarmComposeState.inventory.some((item) => item.id === 1019), false,
      'Green recipe consumes all 25 Green Magic Essence');
    assert.equal(greenFarmComposeState.inventory.find((item) => item.templateId === 2060902).count, 1);

    start = received.length;
    send(5153, gameProto.store.StoreReqMsg, { composeId: 356, composeNum: 1, autoBuy: false }, 68);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 5153)
      && received.slice(start).some((packet) => packet.code === 112)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics,
    'synthesize the Lv. 2 HP Gem and publish its quest progress');
    const hpGemResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5153).body,
    );
    assert.equal(hpGemResponse.composeResult, true);
    assert.equal(Number(hpGemResponse.composeTemplateId), 2050602);
    const hpGemQuestUpdate = gameProto.quest.QuestUpdatedRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 112).body,
    );
    const hpGemQuest = hpGemQuestUpdate.quest.find((entry) => Number(entry.templateId) === 311);
    assert.ok(hpGemQuest, 'the active Lv. 2 HP Gem quest remains visible');
    assert.equal(hpGemQuest.condition_1, 1);
    assert.equal(hpGemQuest.isComplete, true);
    const hpGemDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const hpGemState = JSON.parse(hpGemDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    hpGemDb.close();
    assert.equal(hpGemState.questCounters['311:1'], 1,
      'successful synthesis of the exact release-defined output persists quest progress');
    assert.equal(hpGemState.inventory.some((item) => item.id === 1020), false,
      'all four Lv. 1 HP Gems are consumed');
    assert.equal(hpGemState.inventory.find((item) => item.templateId === 2050602).count, 1);

    start = received.length;
    send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 1, beginObjId: 0, beginPos: 0,
      endBagType: 0, endObjId: 0, endPos: 1, count: 1,
    }, 53);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'stage enchant material');

    let forgeResponse;
    let questUpdate;
    let enchantAttempts = 0;
    do {
      start = received.length;
      send(5150, null, null, 54);
      await waitFor(() => received.slice(start).some((packet) => packet.code === 5150), child, diagnostics, 'enchant response');
      const newPackets = received.slice(start);
      forgeResponse = gameProto.store.StoreRspMsg.decode(newPackets.find((packet) => packet.code === 5150).body);
      enchantAttempts += 1;
      if (forgeResponse.strengResult) {
        const questPacket = newPackets.find((packet) => packet.code === 112);
        assert.ok(questPacket, 'successful enchant publishes a live quest update');
        questUpdate = gameProto.quest.QuestUpdatedRspMsg.decode(questPacket.body);
      }
    } while (!forgeResponse.strengResult && enchantAttempts < 16);
    assert.equal(forgeResponse.strengResult, true, 'retries until the configured enchant roll succeeds');
    assert.equal(forgeResponse.strengthenGrade, 3);
    const enchantQuest = questUpdate.quest.find((entry) => Number(entry.templateId) === 121);
    assert.ok(enchantQuest, 'active Equipment Enchantment quest remains visible');
    assert.equal(enchantQuest.condition_1, 1);
    assert.equal(enchantQuest.isComplete, true);
    assert.ok(received.slice(start).some((packet) => packet.code === 115), 'bag staging and consumed material update immediately');
    assert.ok(received.slice(start).some((packet) => packet.code === 3), 'Gold and equipped rating refresh immediately');

    const persistedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const persisted = JSON.parse(persistedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    persistedDb.close();
    assert.equal(persisted.inventory.find((item) => item.id === 1001).strengthenGrade, 3);
    assert.equal(persisted.inventory.find((item) => item.id === 1001).forgeOriginBagType, 4,
      'the server remembers the gear was equipped before staging');
    assert.equal(persisted.inventory.some((item) => item.id === 1002), false,
      'the staged Luck Stone is consumed by the enchant attempt');
    assert.ok(persisted.gold < 2000000);

    start = received.length;
    send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 0, beginObjId: 0, beginPos: 0,
      endBagType: 1, endObjId: 0, endPos: 9, count: 1,
    }, 55);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'restore equipped gear after forge');
    const restoredDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const restored = JSON.parse(restoredDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    restoredDb.close();
    const equipped = restored.inventory.find((item) => item.id === 1001);
    assert.equal(equipped.bagType, 4);
    assert.equal(equipped.objectId, Number(account.userId));
    assert.equal(equipped.pos, 0);
    assert.equal(equipped.forgeOriginBagType, undefined);

    start = received.length;
    send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 1, beginObjId: 0, beginPos: 10,
      endBagType: 0, endObjId: 0, endPos: 0, count: 1,
    }, 64);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'stage refinement equipment');

    start = received.length;
    send(8464, gameProto.store.RefreshPropertyReqMsg, { itemId: 1003 }, 65);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4368), child, diagnostics, 'read refinement state');
    let refineProperty = gameProto.store.RefreshPropertyRepMsg.decode(
      received.slice(start).find((packet) => packet.code === 4368).body,
    );
    assert.equal(refineProperty.result, 1);
    assert.equal(refineProperty.randomSkill.length, 5);
    assert.ok(refineProperty.randomSkill.every((skillId) => blacksmithSkillTemplates.has(Number(skillId))),
      'newly initialized refinement slots use real shipped stat templates');
    assert.equal(new Set(refineProperty.randomSkill.map(refinementStatFamily)).size, 5,
      'newly initialized refinement slots contain distinct stat families');
    assert.deepEqual(refineProperty.lockPos, [false, false, false, false, false]);

    start = received.length;
    send(8336, gameProto.store.SmithFreshReqMsg, {
      lock: [true, false, false, false, false], bindType: 0, payType: 0,
    }, 66);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4258)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'roll refinement with owned locks');
    const firstRoll = gameProto.store.SmithFreshRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4258).body,
    );
    assert.equal(firstRoll.randomSkill[0], refineProperty.randomSkill[0], 'the selected refinement slot stays locked');
    assert.ok(firstRoll.randomSkill.slice(1).every((id) => blacksmithSkillTemplates.has(Number(id))),
      'unlocked slots receive valid configured refinement candidates');
    const firstRollDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const firstRollState = JSON.parse(firstRollDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    firstRollDb.close();
    assert.equal(firstRollState.inventory.find((item) => item.id === 1009).count, 36);
    assert.equal(firstRollState.inventory.some((item) => item.id === 1013), false,
      'the default binding mode accepts and consumes bound refinement crystals');
    assert.equal(firstRollState.inventory.find((item) => item.id === 1010).count, 1,
      'an owned Refinement Lock is consumed before charging Balens');
    assert.equal(firstRollState.boundBalens, 100);
    assert.equal(firstRollState.balens, 100);

    start = received.length;
    send(8339, null, null, 67);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4259)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'replace refinement attributes');
    const firstReplace = gameProto.store.SmithFreshReplaceRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4259).body,
    );
    assert.equal(firstReplace.result, true);

    start = received.length;
    send(8464, gameProto.store.RefreshPropertyReqMsg, { itemId: 1003 }, 68);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4368), child, diagnostics, 'reload replaced refinement state');
    refineProperty = gameProto.store.RefreshPropertyRepMsg.decode(
      received.slice(start).find((packet) => packet.code === 4368).body,
    );
    assert.deepEqual(refineProperty.randomSkill, firstRoll.randomSkill);
    assert.deepEqual(refineProperty.lockPos, [true, false, false, false, false]);

    start = received.length;
    send(8336, gameProto.store.SmithFreshReqMsg, {
      lock: [true, true, false, false, false], bindType: 0, payType: 0,
    }, 69);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4258)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'roll refinement using a paid bound lock');
    const paidBoundLockDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const paidBoundLockState = JSON.parse(paidBoundLockDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    paidBoundLockDb.close();
    assert.equal(paidBoundLockState.boundBalens, 85, 'payType 0 charges only bound Balens for missing locks');
    assert.equal(paidBoundLockState.balens, 100, 'bound-lock payment leaves paid Balens unchanged');

    start = received.length;
    send(8339, null, null, 70);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4259), child, diagnostics, 'replace second refinement roll');
    assert.equal(gameProto.store.SmithFreshReplaceRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4259).body,
    ).result, true);
    const replaceDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const replacedState = JSON.parse(replaceDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    replaceDb.close();
    assert.equal(replacedState.blacksmithPendingRandom, undefined,
      'a successful Replace clears its pending preview');

    start = received.length;
    send(8336, gameProto.store.SmithFreshReqMsg, {
      lock: [true, true, true, false, false], bindType: 0, payType: 1,
    }, 71);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4258)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'roll refinement using paid Balens');
    const paidLockDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const paidLockState = JSON.parse(paidLockDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    paidLockDb.close();
    assert.equal(paidLockState.balens, 55, 'payType 1 charges only paid Balens for three missing locks');
    assert.equal(paidLockState.boundBalens, 85, 'paid-lock payment leaves bound Balens unchanged');
    assert.equal(paidLockState.inventory.some((item) => item.id === 1009), false,
      'each of the three rolls consumes its configured 18 crystals');
    start = received.length;
    send(8339, null, null, 72);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4259), child, diagnostics, 'replace third refinement roll');
    assert.equal(gameProto.store.SmithFreshReplaceRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4259).body,
    ).result, true);

    start = received.length;
    send(8339, null, null, 74);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4259), child, diagnostics, 'reject replace without a pending roll');
    assert.equal(gameProto.store.SmithFreshReplaceRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4259).body,
    ).result, false);

    start = received.length;
    send(8538, gameProto.store.StoreReqMsg, { srcItemid: 2050101, desItemid: 2050201, count: 2 }, 73);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 8538)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'convert a stack of Blacksmith materials');
    const transformResponse = gameProto.store.SmithTransformRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 8538).body,
    );
    assert.equal(transformResponse.result, true);
    const transformDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const transformState = JSON.parse(transformDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    transformDb.close();
    assert.equal(transformState.inventory.find((item) => item.id === 1011).count, 1);
    assert.equal(transformState.inventory.find((item) => item.id === 1012).count, 4,
      'conversion does not merge bound output into an unbound stack');
    assert.equal(transformState.inventory.find((item) => item.templateId === 2050201 && item.bind).count, 2,
      'converted material preserves its binding');

    start = received.length;
    send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 1, beginObjId: 0, beginPos: 10,
      endBagType: 0, endObjId: 0, endPos: 0, count: 1,
    }, 56);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'stage Mould equipment');
    start = received.length;
    send(8644, null, null, 57);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4558), child, diagnostics, 'Mould result');
    const mouldResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4558).body,
    );
    assert.equal(mouldResponse.strengResult, true);
    assert.equal(mouldResponse.strengthenGrade, 1);
    assert.equal(mouldResponse.pos, 0);
    assert.equal(mouldResponse.bagType, 0);
    assert.ok(received.slice(start).some((packet) => packet.code === 115), 'Mould grade, pity, and consumed materials update live');
    assert.ok(received.slice(start).some((packet) => packet.code === 3), 'Gold updates live after Mould');
    assert.ok(received.slice(start).some((packet) => packet.code === 113), 'the hero rating refreshes after Mould');

    const mouldDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const mouldState = JSON.parse(mouldDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    mouldDb.close();
    const mouldedGear = mouldState.inventory.find((item) => item.id === 1003);
    assert.equal(mouldedGear.mouldGrade, 1);
    assert.equal(mouldedGear.blessValue, 0);
    assert.equal(mouldState.inventory.some((item) => item.id === 1004 || item.id === 1005), false);
    assert.ok(mouldState.gold < 2000000);

    start = received.length;
    send(8340, null, null, 58);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4260)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'disassemble staged bag equipment');
    const bagDisassembly = gameProto.store.SmithResolveRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4260).body,
    );
    assert.equal(bagDisassembly.result, true);
    const bagDisassembledDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const bagDisassembled = JSON.parse(bagDisassembledDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    bagDisassembledDb.close();
    assert.equal(bagDisassembled.inventory.some((item) => item.id === 1003), false,
      'the staged equipment is permanently removed');
    assert.equal(bagDisassembled.inventory.some((item) => item.id === 1004 || item.id === 1005), false,
      'Mould materials already consumed stay consumed');

    start = received.length;
    send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 4, beginObjId: Number(account.userId), beginPos: 0,
      endBagType: 0, endObjId: 0, endPos: 0, count: 1,
    }, 59);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'stage another equipped item for disassembly');
    start = received.length;
    send(8340, null, null, 60);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4260)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'disassemble equipment from a hero slot');
    const equippedDisassembly = gameProto.store.SmithResolveRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4260).body,
    );
    assert.equal(equippedDisassembly.result, true);
    const equippedDisassembledDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const equippedDisassembled = JSON.parse(equippedDisassembledDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    equippedDisassembledDb.close();
    assert.equal(equippedDisassembled.inventory.some((item) => item.id === 1001), false,
      'the previously equipped weapon is permanently removed');
    assert.ok(received.slice(start).some((packet) => packet.code === 113),
      'the hero panel receives an updated equipment rating without reconnecting');
    assert.ok(received.slice(start).some((packet) => packet.code === 3),
      'the player Battle Power updates without reconnecting');

    start = received.length;
    send(8340, null, null, 75);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4260), child, diagnostics, 'reject disassembly without staged equipment');
    assert.equal(gameProto.store.SmithResolveRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4260).body,
    ).result, false);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timeout = setTimeout(resolve, 2000);
      child.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
