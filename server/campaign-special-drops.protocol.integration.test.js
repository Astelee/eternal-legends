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
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('campaign special-drop preview returns release-configured IDs without mutating campaign state', {
  timeout: 30000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-campaign-special-drops-'));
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    const healthDeadline = Date.now() + 12000;
    let healthy = false;
    while (!healthy && Date.now() < healthDeadline) {
      try { healthy = (await fetch(`${baseUrl}/health`)).ok; } catch {}
      if (!healthy) await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(healthy, true, `isolated server did not become healthy: ${diagnostics()}`);

    const login = await registerAndLogin(baseUrl, `cdrops-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const database = new DatabaseSync(databasePath);
    database.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'SpecialDropsProbe', JSON.stringify({ tutorialCompletedAt: Date.now(), inventory: [] }), account.userId,
    );
    database.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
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
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 1;
    const send = (code, proto, payload) => {
      const clientId = nextClientId++;
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const waitResponse = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId
        && packet.code === code), child, diagnostics, label);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };

    const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitResponse(loginClientId, 3841, 'gateway game login');
    const beforeRequests = new DatabaseSync(databasePath, { readOnly: true });
    const gameStateBefore = beforeRequests.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state;
    beforeRequests.close();

    const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');
    const campaignConfigFile = fs.readdirSync(configDirectory)
      .find((filename) => filename.startsWith('t_s_campaign-') && filename.endsWith('.json'));
    assert.ok(campaignConfigFile, 'bundled campaign release table exists');
    const campaignRows = JSON.parse(fs.readFileSync(path.join(configDirectory, campaignConfigFile), 'utf8'))
      .t_s_campaign;
    const configuredCampaigns = [8401, 8402].map((campaignId) => {
      const row = campaignRows.find((candidate) => Number(candidate.CampaignId) === campaignId);
      assert.ok(row, `release campaign ${campaignId} exists`);
      assert.ok(Array.isArray(row.Item), `release campaign ${campaignId} has its special-drop list`);
      return { campaignId, items: row.Item };
    });
    for (const expected of configuredCampaigns) {
      const clientId = send(8612, gameProto.campaign.CampaignSpecialDropsReqMsg, {
        campaignId: expected.campaignId,
      });
      const packet = await waitResponse(clientId, 33, `special drops for ${expected.campaignId}`);
      const response = gameProto.campaign.CampaignSpecialDropsRspMsg.decode(packet.body);
      assert.equal(response.campaignId, expected.campaignId);
      assert.deepEqual(response.items, expected.items);
    }

    const unknownCampaignId = 999999;
    const unknownClientId = send(8612, gameProto.campaign.CampaignSpecialDropsReqMsg, {
      campaignId: unknownCampaignId,
    });
    const unknownPacket = await waitResponse(unknownClientId, 33, 'unknown campaign special drops');
    const unknownResponse = gameProto.campaign.CampaignSpecialDropsRspMsg.decode(unknownPacket.body);
    assert.equal(unknownResponse.campaignId, unknownCampaignId);
    assert.deepEqual(unknownResponse.items, []);
    assert.equal(socket.readyState, WebSocket.OPEN, 'valid and unknown requests keep the session open');

    const after = new DatabaseSync(databasePath, { readOnly: true });
    const events = after.prepare('SELECT name, details_json FROM events').all()
      .map((row) => ({ name: row.name, details: JSON.parse(row.details_json || '{}') }));
    const served = events.filter((event) => event.name === 'campaign-special-drops-served');
    assert.deepEqual(served.map((event) => [Number(event.details.campaignId), event.details.itemIds]), [
      ...configuredCampaigns.map(({ campaignId, items }) => [campaignId, items]),
      [unknownCampaignId, []],
    ]);
    assert.ok(served.filter((event) => [8401, 8402].includes(Number(event.details.campaignId)))
      .every((event) => event.details.campaignFound));
    const gameStateAfter = after.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state;
    const campaignState = (serialized) => {
      const state = JSON.parse(serialized);
      return JSON.stringify({
        inventory: state.inventory || [],
        campaignPositions: state.campaignPositions || {},
        completedCampaignNodes: state.completedCampaignNodes || [],
        completedCampaignIds: state.completedCampaignIds || [],
        campaignSweep: state.campaignSweep || null,
      });
    };
    assert.equal(campaignState(gameStateAfter), campaignState(gameStateBefore),
      'a display-only preview does not alter inventory or campaign progression');
    assert.ok(!events.some((event) => event.name === 'protocol-unhandled'
      && Number(event.details.code) === 8612));
    after.close();
    assert.deepEqual(packetErrors, [], 'all encrypted response packets decode cleanly');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 1000);
        socket.addEventListener('close', () => {
          clearTimeout(timeout);
          resolve();
        }, { once: true });
        socket.close();
      });
    }
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', resolve);
      });
    }
    const relativeTempRoot = path.relative(os.tmpdir(), tempRoot);
    assert.ok(relativeTempRoot.startsWith('wartune-campaign-special-drops-')
      && !relativeTempRoot.startsWith('..'), 'test cleanup stays inside its generated temp folder');
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (error) {
      if (error.code !== 'EPERM') throw error;
    }
  }
});
