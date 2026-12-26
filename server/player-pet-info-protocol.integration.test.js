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

async function waitFor(predicate, child, label, getOutput, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function releaseRows(name) {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `release config ${name} exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

test('Cloud City, Sylph realm, and Warlords requests follow their native contracts', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-pet-info-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const base = `http://127.0.0.1:${gamePort}`;
  const remoteDbPath = path.join(dataDir, 'remote.sqlite');
  const realmConfigPath = path.join(dataDir, 'realms.json');
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    realms: [
      { id: 'ragezone', siteId: 1, name: 'RageZone', siteName: 'RageZone', databaseFile: 'game.sqlite' },
      { id: 'ragezone1', siteId: 2, name: 'RageZone1', siteName: 'RageZone1', databaseFile: 'remote.sqlite' },
    ],
  }));
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_REALM_MODE: 'multi',
      WARTUNE_REALM_ID: 'ragezone',
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const received = [];
  const packetErrors = [];
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, 'isolated server health', () => output);
    const login = await registerAndLogin(base, `pet-info-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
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
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const waitPacket = async (clientId, code, label, timeoutMs = 12000) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`,
        timeoutMs);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitPacket(1, 3, 'game login');
    await new Promise((resolve) => setTimeout(resolve, 600));
    const localState = {
      ...account.gameState,
      gold: 1_000_000,
      balens: 1000,
      inventory: [
        ...(Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [])
          .filter((item) => !(Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0
            && Number(item.pos) === 80)),
        { id: 8801, templateId: 1201020, count: 1, pos: 80, bagType: 1, objectId: 0,
          bind: false, used: false },
        { id: 8802, templateId: 1201020, count: 1, pos: 81, bagType: 1, objectId: 0,
          bind: false, used: false },
        { id: 8803, templateId: 1201021, count: 1, pos: 82, bagType: 1, objectId: 0,
          bind: false, used: false },
        { id: 8804, templateId: 3040001, count: 5, pos: 83, bagType: 1, objectId: 0,
          bind: false, used: false },
        { id: 8805, templateId: 208059, count: 1, pos: 84, bagType: 1, objectId: 0,
          bind: false, used: false },
      ],
      sylphCapacity: 10,
      sylphs: [
        { petId: 77, templateId: 101101, curGrade: 5,
          power: 59, intel: 59, physi: 59, armor: 59, remainPoints: 20 },
        { petId: 78, templateId: 102101, curGrade: 5,
          power: 59, intel: 59, physi: 59, armor: 59, remainPoints: 20 },
      ],
      outerCityArmyPosition: { mapId: 5, posX: 800, posY: 400, leftEnergy: 0 },
    };
    const localDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    localDb.prepare('UPDATE accounts SET nick_name = ?, game_state = ?, grade = 80, has_character = 1 WHERE user_id = ?')
      .run('Local Target', JSON.stringify(localState), Number(account.userId));
    localDb.exec(`VACUUM INTO '${remoteDbPath.replace(/'/g, "''")}'`);
    localDb.close();
    const remoteDb = new DatabaseSync(remoteDbPath);
    const remoteSeed = remoteDb.prepare('SELECT user_id, has_character, nick_name FROM accounts WHERE user_id = ?')
      .get(Number(account.userId));
    const remoteState = { ...localState, sylphs: [{ petId: 99, templateId: 2002 }] };
    remoteDb.prepare('UPDATE accounts SET nick_name = ?, game_state = ? WHERE user_id = ?')
      .run('Remote Target', JSON.stringify(remoteState), Number(account.userId));
    remoteDb.close();

    send(9609, gameProto.store.StoreReqMsg, { bagPos: 80 }, 14);
    await waitPacket(14, 115, 'artifact appraisal bag refresh');
    await waitPacket(14, 4540, 'artifact appraisal Sylph refresh');
    await waitPacket(14, 4623, 'artifact appraisal detail refresh');
    const appraisalDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const appraisedState = JSON.parse(appraisalDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const appraisedArtifact = appraisedState.inventory.find((item) => Number(item.templateId) === 1201020
      && Number(item.pos) === 80);
    appraisalDb.close();
    assert.equal(Number(appraisedState.gold), 700_000, 'release appraisal cost is charged once');
    assert.ok(appraisedArtifact, 'the artifact remains in its bag slot');
    const appraisalConfig = releaseRows('t_s_petartifactproperty')
      .find((row) => Number(row.ItemId) === 1201020);
    assert.ok(appraisalConfig, 'the appraised artifact has a release property row');
    assert.ok([10, 11, 12, 13, 14].some((field) => Number(appraisedArtifact[`randomSkill_${field - 9}`]) > 0),
      'release appraisal blessing fields are generated');
    for (const [field, minField, maxField] of [['randomSkill_1', 'MinAtk', 'MaxAtk'],
      ['randomSkill_2', 'MinMat', 'MaxMat'], ['randomSkill_3', 'MinDef', 'MaxDef'],
      ['randomSkill_4', 'MinMdf', 'MaxMdf'], ['randomSkill_5', 'MinHp', 'MaxHp']]) {
      const value = Number(appraisedArtifact[field]) || 0;
      const minimum = Number(appraisalConfig[minField]) || 0;
      const maximum = Number(appraisalConfig[maxField]) || 0;
      assert.ok(value >= minimum && value <= maximum, `${field} stays within its release bounds`);
    }
    send(9609, gameProto.store.StoreReqMsg, { bagPos: 80 }, 15);
    const duplicateAppraisal = gameProto.chat.ChatChannelMsg.decode(
      (await waitPacket(15, 111, 'already identified artifact rejection')).body,
    );
    assert.match(duplicateAppraisal.encodeMsg, /cannot be identified/i);
    const duplicateAppraisalDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const afterDuplicateAppraisal = JSON.parse(duplicateAppraisalDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    duplicateAppraisalDb.close();
    assert.equal(Number(afterDuplicateAppraisal.gold), 700_000,
      'a second appraisal does not charge Gold');

    const sendSylphOperation = async (clientId, payload, label) => {
      send(8621, gameProto.pet.PlayerPetOpMsg, payload, clientId);
      const response = gameProto.pet.PlayerPetOpRes.decode(
        (await waitPacket(clientId, 4707, label)).body,
      );
      assert.equal(Number(response.result), 1, `${label} succeeds`);
    };
    await sendSylphOperation(40, { petId: 77, opType: 2, attributes: [1, 0, 0, 0] },
      'Sylph attribute allocation');
    const allocationDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const allocatedState = JSON.parse(allocationDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    allocationDb.close();
    assert.equal(Number(allocatedState.sylphs.find((pet) => Number(pet.petId) === 77).power), 60,
      'attribute allocation persists against the release baseline');

    await sendSylphOperation(41, { petId: 77, opType: 3, payType: 1 }, 'Sylph attribute reset');
    await sendSylphOperation(42, { petId: 77, opType: 7, itemPos: 0, value: 1 },
      'Sylph aptitude enchant');
    await sendSylphOperation(43, { opType: 12, value: 1, payType: 1 }, 'Sylph capacity expansion');
    await sendSylphOperation(44, { petId: 77, opType: 15, value: 78 }, 'Sylph conversion');
    const sylphOperationDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const operatedState = JSON.parse(sylphOperationDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    sylphOperationDb.close();
    assert.equal(Number(operatedState.sylphCapacity), 11, 'capacity expansion persists');
    assert.equal(operatedState.inventory.some((item) => Number(item.templateId) === 3040001), true,
      'enchant consumes one Sepulcrum and retains the remaining stack');
    assert.equal(operatedState.inventory.some((item) => Number(item.templateId) === 208059), false,
      'conversion consumes its release-defined token');
    assert.equal(Number(operatedState.balens), 600,
      'reset and capacity expansion charge their configured balances once');
    assert.equal(Number(operatedState.sylphs.find((pet) => Number(pet.petId) === 77).templateId), 102101,
      'conversion exchanges the compatible release Sylph templates');

    const promotionSeed = JSON.parse(JSON.stringify(operatedState));
    promotionSeed.gold = 5_700_000;
    promotionSeed.inventory.push(
      { id: 8810, templateId: 2125126, count: 2000, pos: 85, bagType: 1, objectId: 0, bind: false, used: false },
      { id: 8811, templateId: 2125127, count: 2000, pos: 86, bagType: 1, objectId: 0, bind: false, used: false },
      { id: 8812, templateId: 2125134, count: 500, pos: 87, bagType: 1, objectId: 0, bind: false, used: false },
    );
    const promotionPet = promotionSeed.sylphs.find((pet) => Number(pet.petId) === 77);
    Object.assign(promotionPet, {
      templateId: 101307,
      quality: 31,
      powerApti: 14000,
      intelApti: 2100,
      physiApti: 17100,
      armorApti: 10000,
      changeSkills: '704001,708101',
    });
    const promotionSeedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    promotionSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(promotionSeed), Number(account.userId));
    promotionSeedDb.close();
    await sendSylphOperation(45, { petId: 77, opType: 21, payType: 1 },
      'release-backed Sylph rank-three to rank-four promotion');
    const promotionDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const promotedState = JSON.parse(promotionDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    promotionDb.close();
    const promotedPet = promotedState.sylphs.find((pet) => Number(pet.petId) === 77);
    assert.equal(Number(promotedPet.templateId), 101407,
      'rank-three Sylph promotion advances to the release-defined rank-four template');
    assert.equal(Number(promotedState.gold), 700_000, 'promotion charges its 5,000,000 Gold cost once');
    for (const [templateId, expected] of [[2125126, 0], [2125127, 0], [2125134, 0]]) {
      assert.equal(promotedState.inventory.filter((item) => Number(item.templateId) === templateId)
        .reduce((sum, item) => sum + Number(item.count || 0), 0), expected,
      `promotion consumes the release-defined material ${templateId}`);
    }
    assert.equal(promotedPet.changeSkills, '704001,708101',
      'promotion preserves acquired skills supported by the target template');

    const activeOperationsSeedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const activeOperationsSeed = JSON.parse(activeOperationsSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    activeOperationsSeed.boundBalens = 1000;
    activeOperationsSeed.inventory.push({ id: 8813, templateId: 208023, count: 1, pos: 93,
      bagType: 1, objectId: 0, bind: false, used: false });
    activeOperationsSeed.inventory.push({ id: 8814, templateId: 208061, count: 12, pos: 94,
      bagType: 1, objectId: 0, bind: false, used: false });
    const activeOperationsPet = activeOperationsSeed.sylphs.find((pet) => Number(pet.petId) === 77);
    activeOperationsPet.quality = 31;
    activeOperationsPet.curQualityGp = 0;
    activeOperationsSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(activeOperationsSeed), Number(account.userId));
    activeOperationsSeedDb.close();
    await sendSylphOperation(48, { petId: 77, opType: 4, value: 1, payType: 1, itemPos: 0 },
      'release-backed Sylph quality growth');
    await sendSylphOperation(58, { petId: 77, opType: 5, skillId: 705101, payType: 0 },
      'learn release-backed Sylph skill');
    await sendSylphOperation(49, { petId: 77, opType: 14, petName: 'Audit Sprite' },
      'Sylph rename');
    await sendSylphOperation(50, { petId: 77, opType: 11, petName: '7040,-1,-1,-1,-1,-1,' },
      'Sylph fast-key selection');
    await sendSylphOperation(51, { petId: 77, opType: 9 }, 'send Sylph to battle');
    await sendSylphOperation(52, { petId: 77, opType: 10 }, 'rest Sylph');
    await sendSylphOperation(53, { petId: 77, opType: 19, payType: 0 },
      'activate Sylph second skill slot');
    await sendSylphOperation(54, { petId: 77, opType: 20, value: 1 }, 'select Sylph second skill');
    await sendSylphOperation(55, { petId: 77, opType: 20, value: 0 }, 'restore Sylph first skill');
    const activeOperationsDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const activeOperationsState = JSON.parse(activeOperationsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    activeOperationsDb.close();
    const activeOperationsPetSaved = activeOperationsState.sylphs.find((pet) => Number(pet.petId) === 77);
    assert.equal(Number(activeOperationsPetSaved.quality), 31);
    assert.equal(Number(activeOperationsPetSaved.curQualityGp), 10,
      'one growth stone applies ten release-backed quality points');
    assert.equal(activeOperationsState.inventory.some((item) => Number(item.id) === 8813), false,
      'the selected growth stone is consumed');
    assert.equal(activeOperationsState.inventory.some((item) => Number(item.id) === 8814), false,
      'learning consumes the release-defined count of Sylph skill scrolls');
    assert.ok(activeOperationsPetSaved.changeSkills.split(',').includes('705101'),
      'the release-defined active skill is added to the learned Sylph skills');
    assert.equal(Number(activeOperationsState.balens), 600,
      'growth and bound-paid skill activation do not spend unbound Balens');
    assert.equal(Number(activeOperationsState.boundBalens), 700,
      'activating the second skill slot consumes its configured bound-Balens price');
    assert.equal(activeOperationsPetSaved.petName, 'Audit Sprite');
    assert.equal(activeOperationsPetSaved.fastKey, '7040,-1,-1,-1,-1,-1,');
    assert.equal(Boolean(activeOperationsPetSaved.isActiveSecond), true);
    assert.equal(Number(activeOperationsPetSaved.skillIndex), 0);
    assert.equal(Boolean(activeOperationsPetSaved.isFight), false,
      'the rest operation clears the earlier battle selection');

    const equipmentSeed = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const equipmentState = JSON.parse(equipmentSeed.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    equipmentState.petEquipStrengNum = 0;
    const occupiedResolvePositions = new Set(equipmentState.inventory
      .filter((item) => Number(item.bagType) === 27 && Number(item.objectId) === 0)
      .map((item) => Number(item.pos)));
    let resolveEquipmentPosition = 0;
    while (occupiedResolvePositions.has(resolveEquipmentPosition)) resolveEquipmentPosition += 1;
    equipmentState.inventory.push(
      { id: 8820, templateId: 5010105, count: 1, pos: 0, bagType: 28, objectId: 77,
        strengthenGrade: 0, bind: false, used: false },
      { id: 8821, templateId: 5010105, count: 1, pos: resolveEquipmentPosition, bagType: 27, objectId: 0,
        strengthenGrade: 1, bind: false, used: false },
      { id: 8822, templateId: -910, count: 200, pos: 90, bagType: 1, objectId: 0,
        bind: false, used: false },
    );
    equipmentSeed.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(equipmentState), Number(account.userId));
    equipmentSeed.close();

    send(8860, gameProto.pet.PetEquipReqMsg,
      { petId: 77, bagType: 28, pos: 0, isContinue: false }, 46);
    await waitPacket(46, 115, 'Sylph equipment strengthening bag refresh');
    await waitPacket(46, 3, 'Sylph equipment strengthening player refresh');
    const strengthenedResultPacket = received.find((packet) => packet.clientId === 46 && packet.code === 86);
    assert.ok(strengthenedResultPacket,
      `Sylph equipment strengthening result packet 86; received: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
    const strengthenedEquipment = gameProto.store.StoreRspMsg.decode(strengthenedResultPacket.body);
    assert.equal(strengthenedEquipment.strengResult, true);
    assert.equal(Number(strengthenedEquipment.strengthenGrade), 1);
    assert.equal(Number(strengthenedEquipment.objectId), 77);
    const strengthenedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const strengthenedState = JSON.parse(strengthenedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const strengthenedEvent = JSON.parse(strengthenedDb.prepare(`SELECT details_json FROM events
      WHERE name = 'sylph-equipment-strengthened' ORDER BY id DESC LIMIT 1`).get().details_json);
    strengthenedDb.close();
    assert.equal(Number(strengthenedState.gold), 650_000,
      'one release-backed strengthening level charges 50,000 Gold');
    assert.equal(Number(strengthenedState.inventory.find((item) => Number(item.id) === 8820).strengthenGrade), 1);
    assert.equal(Number(strengthenedState.inventory.find((item) => Number(item.templateId) === -910).count), 100,
      'strengthening consumes exactly 100 Sylph Soul Crystals');
    assert.equal(Number(strengthenedEvent.attempts), 1);
    assert.equal(Number(strengthenedEvent.successes), 1);

    send(8862, gameProto.pet.PetEquipResolveReqMsg, { pos: String(resolveEquipmentPosition) }, 47);
    await waitPacket(47, 115, 'Sylph equipment resolve bag refresh');
    await waitPacket(47, 3, 'Sylph equipment resolve player refresh');
    await waitFor(() => {
      const eventDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      try {
        return Boolean(eventDb.prepare(`SELECT 1 FROM events
          WHERE name = 'sylph-equipment-resolved' ORDER BY id DESC LIMIT 1`).get());
      } finally { eventDb.close(); }
    }, child, 'Sylph equipment resolve settlement event', () => output);
    const resolvedEquipmentDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const resolvedEquipmentState = JSON.parse(resolvedEquipmentDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    const resolveEvent = JSON.parse(resolvedEquipmentDb.prepare(`SELECT details_json FROM events
      WHERE name = 'sylph-equipment-resolved' ORDER BY id DESC LIMIT 1`).get().details_json);
    resolvedEquipmentDb.close();
    assert.equal(resolvedEquipmentState.inventory.some((item) => Number(item.id) === 8821), false,
      'resolution consumes the selected unequipped Sylph gear');
    assert.equal(Number(resolvedEquipmentState.inventory.find((item) => Number(item.templateId) === -910).count), 300,
      'resolution returns the release base crystals plus the configured strengthening refund');
    assert.equal(Number(resolvedEquipmentState.petEquipStrengNum), 300);
    assert.equal(Number(resolveEvent.selectedCount), 1);
    assert.equal(Number(resolveEvent.soulCrystalAdded), 200);

    send(9611, gameProto.store.StoreReqMsg, {
      holePos: 81,
      bagPos: 82,
      srcItemid: 0,
      desItemid: 0,
    }, 16);
    await waitPacket(16, 115, 'artifact reforge bag refresh');
    await waitPacket(16, 4540, 'artifact reforge Sylph refresh');
    await waitPacket(16, 4623, 'artifact reforge detail refresh');
    const artifactReforgeResponse = gameProto.store.StoreRspMsg.decode(
      (await waitPacket(16, 4869, 'artifact reforge result')).body,
    );
    assert.equal(artifactReforgeResponse.composeResult, true);
    const artifactRows = releaseRows('t_s_petartifactproperty');
    assert.ok(artifactRows.some((row) => Number(row.ItemId) === Number(artifactReforgeResponse.composeTemplateId)),
      'reforge returns a release-defined artifact template');
    const reforgeDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const reforgedState = JSON.parse(reforgeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const reforgeEvent = JSON.parse(reforgeDb.prepare(`SELECT details_json FROM events
      WHERE name = 'sylph-artifact-reforged' ORDER BY id DESC LIMIT 1`).get().details_json);
    reforgeDb.close();
    assert.equal(Number(reforgedState.balens), 570, 'release reforge cost is charged once');
    assert.equal(reforgedState.inventory.some((item) => Number(item.id) === 8802
      || Number(item.id) === 8803), false, 'source and fodder artifacts are consumed');
    assert.ok(reforgedState.inventory.some((item) => Number(item.templateId)
      === Number(artifactReforgeResponse.composeTemplateId)), 'the result artifact is persisted');
    assert.equal(Number(reforgeEvent.balensSpent), 30);
    assert.equal(Number(reforgeEvent.resultTemplateId), Number(artifactReforgeResponse.composeTemplateId));

    send(8725, gameProto.pet.PlayerPetMsg,
      { chaPos: '77,0,-1', fightIndex: '1,2,3' }, 10);
    const savedFormation = gameProto.pet.PlayerPetMsg.decode(
      (await waitPacket(10, 4540, 'saved Sylph challenge formation')).body,
    );
    assert.equal(savedFormation.chaPos, '77,0,-1');
    assert.equal(savedFormation.fightIndex, '1,2,3');
    send(8725, gameProto.pet.PlayerPetMsg, { chaPos: '77,77', fightIndex: '' }, 11);
    await waitFor(() => {
      const eventDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      try {
        return Boolean(eventDb.prepare("SELECT 1 FROM events WHERE name='sylph-challenge-formation-rejected'").get());
      } finally { eventDb.close(); }
    }, child, 'duplicate Sylph formation rejection', () => output);
    const formationDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const formationState = JSON.parse(formationDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    formationDb.close();
    assert.equal(formationState.petChallengeFormation, '77,0,-1',
      'invalid duplicate formation leaves the accepted saved formation unchanged');
    send(8726, gameProto.pet.PetInfoMsg,
      { petId: 77, chaSkillIndexs: '-1,-1,-1,' }, 12);
    const savedSkills = gameProto.pet.PlayerPetMsg.decode(
      (await waitPacket(12, 4540, 'saved Sylph challenge skills')).body,
    );
    assert.equal(savedSkills.petInfo[0].chaSkillIndexs, '-1,-1,-1,');
    send(8726, gameProto.pet.PetInfoMsg,
      { petId: 77, chaSkillIndexs: '99,99,99,' }, 13);
    const rejectedSkills = gameProto.pet.PlayerPetMsg.decode(
      (await waitPacket(13, 4540, 'invalid Sylph challenge skill selection rejection')).body,
    );
    assert.equal(rejectedSkills.petInfo[0].chaSkillIndexs, '-1,-1,-1,',
      'invalid skill slots do not overwrite the accepted selection');
    send(8701, gameProto.campaign.SpacePlayerArmyInfoReqMsg, { userList: [account.userId] }, 8);
    const army = gameProto.army.ArmyMsg.decode((await waitPacket(8, 150, 'Cloud City player army info')).body);
    assert.equal(Number(army.playerId), Number(account.userId));
    assert.equal(Number(army.mapId), 5);
    assert.equal(Number(army.curPosX), 800);
    assert.equal(Number(army.curPosY), 400);
    send(8688, gameProto.simple.PropertyMsg, {}, 6);
    await waitPacket(6, 4595, 'Cloud City entry');
    send(8700, null, null, 7);
    const moveCorrection = gameProto.campaign.SpacePlayerMoveMsg.decode(
      (await waitPacket(0, 4594, 'Cloud City position correction')).body,
    );
    assert.equal(moveCorrection.players.length, 1);
    assert.equal(Number(moveCorrection.players[0].playerId), Number(account.userId));
    assert.equal(moveCorrection.players[0].path.length, 1);
    assert.ok(Number(moveCorrection.players[0].path[0].x) >= 0);
    assert.ok(Number(moveCorrection.players[0].path[0].y) >= 0);
    send(8702, gameProto.pet.PlayerPetOpMsg,
      { targetUserid: account.userId, targetSite: 'RageZone1', petId: 99 }, 2);
    const remoteList = gameProto.pet.PlayerPetMsg.decode((await waitPacket(2, 4540, 'remote pet list')).body);
    assert.equal(remoteList.nickName, 'Remote Target', `server output: ${output}; seed: ${JSON.stringify(remoteSeed)}`);
    assert.deepEqual(remoteList.petInfo.map((pet) => Number(pet.petId)), [99]);
    const detail = gameProto.pet.PetDetailMsg.decode((await waitPacket(2, 4608, 'remote pet detail')).body);
    assert.equal(Number(detail.petmsg.userId), Number(account.userId));
    assert.equal(Number(detail.petmsg.petInfo[0].petId), 99);
    send(8701, gameProto.pet.PlayerPetOpMsg, { targetUserid: account.userId }, 4);
    const remoteArtifacts = gameProto.pet.PetDetailMsgList.decode(
      (await waitPacket(4, 4623, 'remote pet artifacts')).body,
    );
    assert.equal(Number(remoteArtifacts.petList[0].petmsg.petInfo[0].petId), 99,
      'artifact lookup inherits the realm selected by the preceding player-pet request');

    send(8702, gameProto.pet.PlayerPetOpMsg,
      { targetUserid: account.userId, targetSite: 'UnknownRealm', petId: 77 }, 3);
    const missingRealmList = gameProto.pet.PlayerPetMsg.decode(
      (await waitPacket(3, 4540, 'unknown realm empty pet list')).body,
    );
    assert.deepEqual(missingRealmList.petInfo || [], [], 'an unknown site does not fall back to a same-ID local player');
    send(8701, gameProto.pet.PlayerPetOpMsg, { targetUserid: account.userId }, 5);
    const missingRealmArtifacts = gameProto.pet.PetDetailMsgList.decode(
      (await waitPacket(5, 4623, 'unknown realm empty artifact list')).body,
    );
    assert.deepEqual(missingRealmArtifacts.petList || [], [],
      'artifact lookup preserves unknown-site isolation from the preceding request');
    const localAfter = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const localRow = localAfter.prepare('SELECT nick_name, game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId));
    localAfter.close();
    assert.equal(localRow.nick_name, 'Local Target');
    assert.deepEqual((JSON.parse(localRow.game_state).sylphs || []).map((pet) => pet.petId), [77, 78], localRow.game_state);
    send(8710, null, null, 9);
    const unavailableWarlords = gameProto.chat.ChatChannelMsg.decode(
      (await waitPacket(9, 111, 'Warlords matchmaking unavailable notice')).body,
    );
    assert.match(unavailableWarlords.encodeMsg, /not available in the local realm/i);
    for (const [index, code] of [8714, 8715, 8716, 8717, 8718, 8720, 8721].entries()) {
      const clientId = 20 + index;
      const type = code === 8716 ? gameProto.simple.PropertyMsg : null;
      const request = code === 8716 ? { param1: 1, param4: 2, param5: 3, param6: 4 } : null;
      send(code, type, request, clientId);
      const notice = gameProto.chat.ChatChannelMsg.decode(
        (await waitPacket(clientId, 111, `Warlords unavailable notice ${code}`)).body,
      );
      assert.match(notice.encodeMsg, /not available in the local realm/i, `request ${code}`);
    }
    const arenaPetIds = [77, 78, 79];
    const arenaPetTemplates = [101101, 102101, 103101];
    const arenaState = {
      ...localState,
      sylphs: arenaPetIds.map((petId, index) => ({
        petId,
        templateId: arenaPetTemplates[index],
        curGrade: 10,
        curGp: 100,
        isFight: true,
      })),
      petChallengeFormation: '77,78,79,0,0,0',
      petChallengeFightIndex: '77,78,79',
    };
    const arenaSeed = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    arenaSeed.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(arenaState), Number(account.userId));
    arenaSeed.close();
    const practiceOpponentId = 1900000000 + (Number(account.userId) % 40000) * 4;
    send(8724, gameProto.player.ChallengeMsg, { tarUserId: practiceOpponentId }, 30);
    const prepare = gameProto.battle.BattlePrepareMsg.decode(
      (await waitPacket(30, 157, 'Sylph Arena battle preparation')).body,
    );
    assert.equal(Number(prepare.battleType), 35);
    assert.equal(prepare.pets.filter((pet) => Number(pet.side) === 1).length, 3);
    assert.equal(prepare.pets.filter((pet) => Number(pet.side) === 2).length, 3);
    assert.ok(prepare.pets.some((pet) => Number(pet.userId) === Number(account.userId)));
    const reservedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const reservedState = JSON.parse(reservedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    reservedDb.close();
    assert.equal(Number(reservedState.petChallenge.attemptsUsed), 1,
      'one attempt is reserved only after native battle preparation succeeds');
    send(10007, gameProto.battle.LoadOverMsg, { battleId: String(prepare.battleId) }, 31);
    const started = gameProto.battle.BattleStartMsg.decode(
      (await waitPacket(31, 156, 'Sylph Arena battle ready')).body,
    );
    assert.equal(Number(started.mainType), 35);
    const firstOrder = gameProto.battle.AttackOrderMsg.decode(
      (await waitPacket(31, 153, 'first server-simulated Sylph action')).body,
    );
    assert.ok(Number(firstOrder.orderId) > 0);
    send(8727, gameProto.battle.BattleReqMsg, { battleId: String(prepare.battleId) }, 32);
    await waitFor(() => {
      const eventDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      try {
        return Boolean(eventDb.prepare(
          "SELECT 1 FROM events WHERE name='sylph-arena-client-completion-hint'",
        ).get());
      } finally { eventDb.close(); }
    }, child, 'Sylph Arena client completion hint handling', () => output);
    const hintDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const hint = JSON.parse(hintDb.prepare(
      "SELECT details_json FROM events WHERE name='sylph-arena-client-completion-hint' ORDER BY id DESC LIMIT 1",
    ).get().details_json);
    const hintState = JSON.parse(hintDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    hintDb.close();
    assert.equal(hint.requestedBattleId, String(prepare.battleId));
    assert.equal(hint.ignored, true);
    assert.equal(hint.reason, 'server-turn-loop-owns-battle-result-and-settlement');
    assert.notEqual(hint.serverState, 'finished', 'the matching battle is still active at the hint');
    assert.equal(hintState.petChallenge.challengeLog.length, 0,
      'a client completion hint cannot settle an active battle or create a score report');
    assert.equal(Number(hintState.petChallenge.score) || 0, 0,
      'a client completion hint cannot change Arena score');
    assert.equal(Number(hintState.petChallenge.attemptsUsed), 1,
      'a client completion hint cannot consume another challenge attempt');
    send(8742, gameProto.watch.HeroWatchOpMsg,
      { opType: 99, gridType: 2, gridPos: 1, jionPos: 1, itemPos: 0 }, 33);
    const battleGuardSnapshot = gameProto.watch.HeroWatchMsg.decode(
      (await waitPacket(33, 4631, 'Battle Protection rejection snapshot')).body,
    );
    assert.equal(Number(battleGuardSnapshot.userId), Number(account.userId));
    const guardDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const guardAccount = JSON.parse(guardDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const guardEvent = JSON.parse(guardDb.prepare(
      "SELECT details_json FROM events WHERE name='battle-guard-operation-rejected' ORDER BY id DESC LIMIT 1",
    ).get().details_json);
    guardDb.close();
    assert.equal(guardEvent.reason, 'invalid-operation');
    assert.deepEqual(guardAccount.battleGuard || null, null,
      'an invalid Battle Protection operation returns its snapshot without mutating state');
    const seedGuardDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const guardSeedState = JSON.parse(seedGuardDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    guardSeedState.inventory = Array.isArray(guardSeedState.inventory) ? guardSeedState.inventory : [];
    const occupiedBagPositions = new Set((guardSeedState.inventory || [])
      .filter((item) => Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0)
      .map((item) => Number(item.pos)));
    let crystalPosition = 0;
    while (occupiedBagPositions.has(crystalPosition)) crystalPosition += 1;
    guardSeedState.inventory.push({ id: 7001, templateId: 3120101, count: 1,
      pos: crystalPosition, bagType: 1, objectId: 0, bind: false, used: false });
    seedGuardDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(guardSeedState), Number(account.userId));
    seedGuardDb.close();
    send(8742, gameProto.watch.HeroWatchOpMsg,
      { opType: 1, gridType: 2, gridPos: 1 }, 34);
    const openedGuards = gameProto.watch.HeroWatchMsg.decode(
      (await waitPacket(34, 4631, 'open Battle Protection elemental grid')).body,
    );
    assert.ok(openedGuards.watchInfo.some((entry) => Number(entry.gridType) === 2
      && Number(entry.gridPos) === 1), 'the level-55 release grid opens for this level-80 account');
    send(8742, gameProto.watch.HeroWatchOpMsg,
      { opType: 2, gridType: 2, gridPos: 1, jionPos: 1, itemPos: crystalPosition }, 35);
    const socketedGuards = gameProto.watch.HeroWatchMsg.decode(
      (await waitPacket(35, 4631, 'socket Battle Protection resistance crystal')).body,
    );
    assert.equal(Number(socketedGuards.watchInfo.find((entry) => Number(entry.gridType) === 2
      && Number(entry.gridPos) === 1).jion1), 3120101);
    const socketedGuardDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const socketedGuardState = JSON.parse(socketedGuardDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    socketedGuardDb.close();
    assert.equal(socketedGuardState.inventory.some((item) => Number(item.pos) === crystalPosition
      && Number(item.templateId) === 3120101), false, 'socketing consumes the selected main-bag crystal');
    send(8742, gameProto.watch.HeroWatchOpMsg,
      { opType: 3, gridType: 2, gridPos: 1, jionPos: 1 }, 36);
    const removedGuards = gameProto.watch.HeroWatchMsg.decode(
      (await waitPacket(36, 4631, 'remove Battle Protection resistance crystal')).body,
    );
    assert.equal(Number(removedGuards.watchInfo.find((entry) => Number(entry.gridType) === 2
      && Number(entry.gridPos) === 1).jion1), 0);
    const removedGuardDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const removedGuardState = JSON.parse(removedGuardDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    removedGuardDb.close();
    assert.ok(removedGuardState.inventory.some((item) => Number(item.templateId) === 3120101
      && Number(item.count) === 1), 'removal returns the crystal to the main bag');

    const compositionSeedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const compositionSeedState = JSON.parse(compositionSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    compositionSeedState.gold = 5_000_000;
    compositionSeedState.inventory = Array.isArray(compositionSeedState.inventory)
      ? compositionSeedState.inventory : [];
    const bagPositions = new Set(compositionSeedState.inventory
      .filter((item) => Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0)
      .map((item) => Number(item.pos)));
    let firstMaterialPosition = 0;
    while (bagPositions.has(firstMaterialPosition)) firstMaterialPosition += 1;
    bagPositions.add(firstMaterialPosition);
    let secondMaterialPosition = 0;
    while (bagPositions.has(secondMaterialPosition)) secondMaterialPosition += 1;
    compositionSeedState.inventory.push(
      { id: 8830, templateId: 2125051, count: 10, pos: firstMaterialPosition,
        bagType: 1, objectId: 0, bind: false, used: false },
      { id: 8831, templateId: 2125057, count: 1000, pos: secondMaterialPosition,
        bagType: 1, objectId: 0, bind: false, used: false },
    );
    const nextSylphId = compositionSeedState.sylphs.reduce((max, pet) =>
      Math.max(max, Number(pet.petId) || 0), 0) + 1;
    compositionSeedState.sylphs.push({
      ...compositionSeedState.sylphs.find((pet) => Number(pet.petId) === 77),
      petId: nextSylphId,
      templateId: 101101,
      petName: '',
      quality: 1,
      curQualityGp: 0,
      isFight: false,
      isPractice: false,
      isRemote: false,
      isEquip: false,
      isEquiped: false,
    });
    const sacrificeSylphId = nextSylphId + 1;
    compositionSeedState.sylphs.push({
      ...compositionSeedState.sylphs.find((pet) => Number(pet.petId) === 77),
      petId: sacrificeSylphId,
      templateId: 102101,
      petName: '',
      quality: 3,
      curQualityGp: 0,
      isFight: false,
      isPractice: false,
      isRemote: false,
      isEquip: false,
      isEquiped: false,
    });
    const enchantStoneCountBeforeSacrifice = compositionSeedState.inventory
      .filter((item) => Number(item.templateId) === 3040001)
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    compositionSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(compositionSeedState), Number(account.userId));
    compositionSeedDb.close();
    await sendSylphOperation(56, { petId: nextSylphId, opType: 13 },
      'release-backed Sylph composition');
    const composedStateDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const composedState = JSON.parse(composedStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    composedStateDb.close();
    assert.equal(Number(composedState.sylphs.find((pet) => Number(pet.petId) === nextSylphId).templateId),
      101201, 'composition advances through its release recipe to the matching Sylph template');
    assert.equal(composedState.inventory.some((item) => Number(item.id) === 8830
      || Number(item.id) === 8831), false, 'composition consumes both configured recipe materials');
    await sendSylphOperation(57, { petId: sacrificeSylphId, opType: 6 },
      'release-backed Sylph sacrifice');
    const sacrificedStateDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const sacrificedState = JSON.parse(sacrificedStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    sacrificedStateDb.close();
    assert.equal(sacrificedState.sylphs.some((pet) => Number(pet.petId) === sacrificeSylphId), false,
      'sacrifice removes the selected eligible Sylph');
    assert.equal(sacrificedState.inventory.filter((item) => Number(item.templateId) === 3040001)
      .reduce((sum, item) => sum + Number(item.count || 0), 0), enchantStoneCountBeforeSacrifice + 16,
    `a quality-three sacrifice adds sixteen enchant stones to the prior stack of ${enchantStoneCountBeforeSacrifice}`);
    await sendSylphOperation(59, { opType: 16, petIds: [nextSylphId] }, 'resolve selected Sylph');
    const resolvedSylphList = gameProto.pet.PlayerPetMsg.decode(
      (await waitPacket(59, 4540, 'resolved Sylph tombstone refresh')).body,
    );
    assert.ok(resolvedSylphList.petInfo.some((pet) => Number(pet.petId) === nextSylphId && pet.isDel),
      'the native Sylph list includes a tombstone so the resolved entry is removed from the client');
    const compositionResultDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const compositionResultState = JSON.parse(compositionResultDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    compositionResultDb.close();
    assert.equal(compositionResultState.sylphs.some((pet) => Number(pet.petId) === nextSylphId), false,
      'resolve persists the removed Sylph after emitting its client tombstone');
    assert.deepEqual(packetErrors, [], `protocol packet errors: ${packetErrors.map((error) => error.message).join('; ')}`);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 2500);
        timer.unref();
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});
