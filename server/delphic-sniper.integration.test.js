'use strict';

// Delphic Sniper (Atirador Délfico, 21051) damage reproduction.
//
// Diego reported (29/12 ~22:44 -03) that the Archer EX dealt 1 damage.
// Root cause (proven by the Wilds test below): the talent skill
// Perseverance (Perseverança, 920010, grade 10) is a self-immunity buff
// ("Immune to the DMG from the next attack"), but the server resolved it
// as an attack on the first living enemy with 100% ATK damage (P1=0 falls
// back to 100) and applied its "DMG Taken -200%" buffer to that enemy.
// The next strike on the boss — the Delphic Sniper — was then multiplied
// by max(0, 1 - 2.0) = 0, so it dealt exactly 1 damage.
//
// These tests drive the real server with a Dex-like Archer (grade 160, the
// Transcendent Fire Wolf set at +160, Delphic Sniper Nv. 5 learned) and
// assert the 476% PDMG the skill promises. Crit and block are forced off
// (env overrides) so the damage is exact: baseAttack 45,580 x 476% =
// 216,960.

const test = require('node:test');
const { registerAndLogin, TEST_PASSWORD } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function calculateChecksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function encryptPacket(plain, key) {
  const encrypted = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) encrypted[index] = plain[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      encrypted[index] = ((plain[index] ^ key[index % 8]) + encrypted[index - 1]) & 0xff;
    }
  }
  return encrypted;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodeGamePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(calculateChecksum(packet), 4);
  return encryptPacket(packet, key);
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated server did not become healthy: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function waitForEvent(databasePath, child, getOutput, predicate, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    const database = new DatabaseSync(databasePath, { readOnly: true });
    let rows;
    try {
      rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 80').all();
    } finally {
      database.close();
    }
    const event = rows.find((row) => predicate(row.name, JSON.parse(row.details_json || '{}')));
    if (event) return JSON.parse(event.details_json || '{}');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
}

// Dex's equipped set from the Dec 28 Railway backup (inventory-23.json):
// Transcendent Fire Wolf (Lv. 80 Legendary), all +160, plus the two
// finished artifacts. Attack sums to 45,580 before gems/passives.
const DEX_EQUIPMENT = [
  { templateId: 2019201, pos: 0 },
  { templateId: 2019203, pos: 1 },
  { templateId: 2019204, pos: 2 },
  { templateId: 2019206, pos: 3 },
  { templateId: 2019217, pos: 4 },
  { templateId: 2019227, pos: 5 },
  { templateId: 2019218, pos: 6 },
  { templateId: 2019228, pos: 7 },
  { templateId: 1170010, pos: 12 },
  { templateId: 1180010, pos: 13 },
];

// Boots an isolated server with a Dex-like Archer (job 2, grade 160, Fire
// Wolf set, Delphic Sniper Nv. 5) and connects a WS game client. Returns
// the handles the tests drive the battle with.
async function bootDexArcher(t, {
  critChance = '0',
  blockChance = '0',
  username = 'delphic-sniper-dex',
  talentSkill = '',
} = {}) {
  const tempRoot = createTestWorkspace(t, 'delphic-sniper');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
      WARTUNE_BATTLE_CRIT_CHANCE: critChance,
      WARTUNE_BATTLE_BLOCK_CHANCE: blockChance,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const diagnostics = () => {
    if (!fs.existsSync(databasePath)) return output;
    let database;
    try {
      database = new DatabaseSync(databasePath, { readOnly: true });
      const rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 8').all();
      return `${output}\nrecent events: ${JSON.stringify(rows)}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
    } catch (error) {
      return `${output}\nevents unavailable: ${error.message}`;
    } finally {
      database?.close();
    }
  };

  let socket;
  let account;
  const cleanup = async () => {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: TEST_PASSWORD }),
    });
    assert.ok(registration.ok || registration.status === 409,
      `Archer registration failed (${registration.status}): ${await registration.text()}`);
    const login = await registerAndLogin(baseUrl, username);
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    account = loginBody.account;
    assert.ok(account);
    // The register endpoint takes no job/grade; PATCH /api/profile does.
    const profile = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${loginBody.token}`,
      },
      body: JSON.stringify({ job: 2, grade: 160 }),
    });
    assert.equal(profile.status, 200);
    account = (await profile.json()).account;
    assert.equal(Number(account.job), 2, 'test character is an Archer');
    assert.equal(Number(account.grade), 160, 'test character is grade 160');

    // Seed Dex-like state: full rage, Delphic Sniper Nv. 5 learned
    // (skill-tree index 8), the Fire Wolf set equipped, and optionally a
    // learned talent skill (e.g. Perseverance 920010).
    const setupDb = new DatabaseSync(databasePath);
    try {
      const row = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      gameState.heroRage = 100;
      gameState.skillTree = { 8: 21051 };
      if (talentSkill) gameState.talentSkill = talentSkill;
      gameState.inventory = DEX_EQUIPMENT.map((entry, index) => ({
        id: 9000 + index,
        templateId: entry.templateId,
        count: 1,
        bagType: 4,
        objectId: account.userId,
        pos: entry.pos,
        strengthenGrade: 160,
      }));
      setupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(gameState), account.userId);
    } finally {
      setupDb.close();
    }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.ok(packet.length >= 20);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 17;
    const send = (code, proto, payload) => {
      const body = Buffer.from(proto.encode(payload).finish());
      socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, diagnostics, 'archer login');

    const helpers = {
      tempRoot, baseUrl, databasePath, child, childExited, diagnostics,
      socket, received, packetErrors, account, send, cleanup,
      waitPackets: (predicate, label) => waitForPackets(received, predicate, child, diagnostics, label),
      waitEvent: (predicate, label) => waitForEvent(databasePath, child, diagnostics, predicate, label),
    };
    return helpers;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function decodeAttack(received, battleId, orderId) {
  const packet = received.find((entry) => {
    if (entry.code !== 153) return false;
    const attack = gameProto.battle.AttackOrderMsg.decode(entry.body);
    return attack.battleId === battleId && Number(attack.orderId) === orderId;
  });
  assert.ok(packet, `no AttackOrderMsg for skill ${orderId}`);
  return gameProto.battle.AttackOrderMsg.decode(packet.body);
}

async function waitHeroTurn(ctx, battleId, minRound = 0) {
  const event = await ctx.waitEvent(
    (name, details) => name === 'tutorial-battle-awaiting-player-action'
      && Number(details.userId) === ctx.account.userId
      && details.battleId === battleId
      && Number(details.round) >= minRound,
    'hero turn to act',
  );
  return Number(event.round) || 0;
}

test('Delphic Sniper Nv. 5 deals 476% PDMG instead of 1 damage', {
  timeout: 60000,
}, async (t) => {
  const ctx = await bootDexArcher(t, {});
  try {
    ctx.send(5127, gameProto.campaign.CampaignReqMsg, {});
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 125
      && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 10001),
    'new-character tutorial map');
    await ctx.waitEvent(
      (name, details) => name === 'tutorial-started' && Number(details.userId) === ctx.account.userId,
      'new-character tutorial setup');

    ctx.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 1000103 });
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 157),
      'first Huntera battle setup');
    const preparePacket = ctx.received.find((packet) => packet.code === 157);
    const battle = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);
    const battleHero = battle.heros[0];
    assert.equal(Number(battleHero.phyAttack), 45580,
      'battle attack is the Fire Wolf set Attack (template 0 + equipment 45,580)');
    assert.ok((battle.heros[0].skillId || []).map(Number).includes(21051),
      'Delphic Sniper Nv. 5 is in the battle skill list');

    ctx.send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 156),
      'battle start');
    await waitHeroTurn(ctx, battle.battleId);

    ctx.send(10008, gameProto.battle.UseSkillMsg, {
      battleId: battle.battleId,
      heroId: 1,
      skillId: 21051,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 21051;
    }), 'Delphic Sniper attack packet');
    const attack = decodeAttack(ctx.received, battle.battleId, 21051);
    assert.equal(Number(attack.orderId), 21051);
    assert.ok(attack.damages.length >= 1, 'Delphic Sniper hits a target');
    // 45,580 base Attack x 476% = 216,960 (crit/block forced off).
    assert.equal(Number(attack.damages[0].damageValue), 216960,
      'Delphic Sniper Nv. 5 deals 476% of base Attack, never 1 by miscalculation');
    assert.ok(Number(attack.damages[0].damageValue) > 1);
    // Both configured secondary buffers ride the attack.
    const bufferTemplateIds = (attack.buffers || []).map((entry) => Number(entry.templateId));
    assert.ok(bufferTemplateIds.includes(21051), 'Crit DMG +35% buffer rides the attack');
    assert.ok(bufferTemplateIds.includes(21052), 'Awakening Points -750 buffer rides the attack');
    assert.deepEqual(ctx.packetErrors, []);
    const action = await ctx.waitEvent(
      (name, details) => name === 'tutorial-battle-action'
        && Number(details.userId) === ctx.account.userId
        && details.attacker === 'hero'
        && Number(details.skillId) === 21051,
      'server accepted the Delphic Sniper order');
    assert.equal(Number(action.skillId), 21051);
  } finally {
    await ctx.cleanup();
  }
});

// Diego's exact report, reproduced in the Wilds: cast Perseverance
// (Perseverança Nv. 10, 920010) and then the Delphic Sniper on the Wind
// Beast Chimera (Quimera, 72M HP — it survives the immunity hit, unlike
// the 1-HP tutorial soldiers). Before the fix the Sniper dealt exactly 1
// damage: Perseverance's "DMG Taken -200%" buffer landed on the boss, so
// the Sniper was multiplied by max(0, 1 - 2.0) = 0.
test('Delphic Sniper still deals 476% after Perseverance (Wilds Chimera)', {
  timeout: 90000,
}, async (t) => {
  const ctx = await bootDexArcher(t, { username: 'delphic-sniper-perseverance', talentSkill: '920010' });
  try {
    // C_MAP_PHYSIC_ATTACK (5160) on the Wind Beast Chimera, Wilds map 5,
    // position row 419 (the only generated spawn for that row).
    ctx.send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: 5, posX: 0, posY: 0, nodeId: 419, sonNodeId: 0, op: 0,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 157),
      'Wilds Chimera battle setup');
    const preparePacket = ctx.received.find((packet) => packet.code === 157);
    const battle = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);
    assert.equal(Number(battle.heros[0].phyAttack), 45580,
      'battle attack is the Fire Wolf set Attack (template 0 + equipment 45,580)');
    const skillIds = (battle.heros[0].skillId || []).map(Number);
    assert.ok(skillIds.includes(21051), 'Delphic Sniper Nv. 5 is in the battle skill list');
    assert.ok(skillIds.includes(920010), 'Perseverance Nv. 10 is in the battle skill list');

    ctx.send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 156),
      'battle start');
    const firstRound = await waitHeroTurn(ctx, battle.battleId);

    // Perseverance is a self-immunity buff: it must not hit the boss and
    // its buffer must land on the hero (livingId 1), never on the enemy.
    ctx.send(10008, gameProto.battle.UseSkillMsg, {
      battleId: battle.battleId,
      heroId: 1,
      skillId: 920010,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 920010;
    }), 'Perseverance attack packet');
    const perseverance = decodeAttack(ctx.received, battle.battleId, 920010);
    const perseveranceDamage = (perseverance.damages || [])
      .reduce((sum, entry) => sum + Number(entry.damageValue || 0), 0);
    const perseveranceBuffer = (perseverance.buffers || [])
      .find((entry) => Number(entry.templateId) === 920010);
    assert.ok(perseveranceBuffer, 'Perseverance buffer rides the action');

    // Next hero turn: the Delphic Sniper must deal its full 476%.
    await waitHeroTurn(ctx, battle.battleId, firstRound + 1);
    ctx.send(10008, gameProto.battle.UseSkillMsg, {
      battleId: battle.battleId,
      heroId: 1,
      skillId: 21051,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 21051;
    }), 'Delphic Sniper attack packet after Perseverance');
    const attack = decodeAttack(ctx.received, battle.battleId, 21051);
    assert.ok(attack.damages.length >= 1, 'Delphic Sniper hits the Chimera');
    assert.equal(Number(attack.damages[0].damageValue), 216960,
      'Delphic Sniper Nv. 5 deals 476% of base Attack after Perseverance, never 1');
    assert.equal(perseveranceDamage, 0,
      'Perseverance is a pure self-buff and deals no damage to the boss');
    assert.equal(Number(perseveranceBuffer.targetId), 1,
      'Perseverance immunity lands on the hero, not on the boss');
    assert.deepEqual(ctx.packetErrors, []);
  } finally {
    await ctx.cleanup();
  }
});

// The +35% Crit DMG secondary effect (buffer 21051, AttackType 525) must
// change the next crit: with crits forced on, the Sniper itself crits at
// x1.5 (the buff applies after its own damage), and the following basic
// attack crits at 1.5 x 1.35 = 2.025 (45,580 x 2.025 = 92,299).
test('Delphic Sniper Crit DMG +35% buff raises the next crit (always crit)', {
  timeout: 90000,
}, async (t) => {
  const ctx = await bootDexArcher(t, {
    critChance: '1', blockChance: '0', username: 'delphic-sniper-crit',
  });
  try {
    // Wilds Chimera again: its 72M HP survives both crits, unlike the
    // 1-HP tutorial soldiers (one Sniper crit ends that battle).
    ctx.send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: 5, posX: 0, posY: 0, nodeId: 419, sonNodeId: 0, op: 0,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 157),
      'Wilds Chimera battle setup');
    const preparePacket = ctx.received.find((packet) => packet.code === 157);
    const battle = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);

    ctx.send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
    await ctx.waitPackets((packets) => packets.some((packet) => packet.code === 156),
      'battle start');
    const firstRound = await waitHeroTurn(ctx, battle.battleId);

    ctx.send(10008, gameProto.battle.UseSkillMsg, {
      battleId: battle.battleId,
      heroId: 1,
      skillId: 21051,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 21051;
    }), 'Delphic Sniper crit attack packet');
    const sniper = decodeAttack(ctx.received, battle.battleId, 21051);
    // 216,960 x 1.5 = 325,440: the Sniper crits, but its own +35% buff is
    // applied after its damage, so it does not raise this hit.
    assert.equal(Number(sniper.damages[0].damageValue), 325440,
      'Delphic Sniper crits at x1.5 before its own Crit DMG buff applies');
    const sniperBuffer = (sniper.buffers || [])
      .find((entry) => Number(entry.templateId) === 21051);
    assert.ok(sniperBuffer, 'Crit DMG +35% buffer rides the Sniper attack');
    assert.equal(Number(sniperBuffer.targetId), 1,
      'Crit DMG +35% buffer lands on the hero');

    // Next hero turn: the basic attack must crit with the +35% buff.
    await waitHeroTurn(ctx, battle.battleId, firstRound + 1);
    ctx.send(10008, gameProto.battle.UseSkillMsg, {
      battleId: battle.battleId,
      heroId: 1,
      skillId: 20000,
    });
    await ctx.waitPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 20000;
    }), 'basic attack packet after the Crit DMG buff');
    const basic = decodeAttack(ctx.received, battle.battleId, 20000);
    // 45,580 x 1.5 x 1.35 = 92,299 (floor of 92,299.5).
    assert.equal(Number(basic.damages[0].damageValue), 92299,
      'basic attack crits at 1.5 x 1.35 with the Delphic Sniper Crit DMG buff');
    assert.deepEqual(ctx.packetErrors, []);
  } finally {
    await ctx.cleanup();
  }
});
