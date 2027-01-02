'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { TEST_PASSWORD } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const loginProto = globalThis.com.road.yishi.proto.login;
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
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodeLoginPacket(code, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(1, 8);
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
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`isolated server did not become healthy: ${getOutput()}`);
}

function connectCookieWebSocket(url, cookie) {
  const target = new URL(url);
  const listeners = new Map();
  const raw = net.connect({ host: target.hostname, port: Number(target.port) || 80 });
  const key = crypto.randomBytes(16).toString('base64');
  let buffer = Buffer.alloc(0);
  let handshakeComplete = false;
  let readyState = 0;
  let fragments = [];
  const dispatch = (type, event = {}) => {
    for (const listener of [...(listeners.get(type) || [])]) {
      listener(event);
      if (event.once) listeners.get(type)?.delete(listener);
    }
  };
  const websocket = {
    binaryType: 'arraybuffer',
    get readyState() { return readyState; },
    addEventListener(type, listener, options = {}) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      if (options.once) {
        const wrapped = (event) => {
          listeners.get(type)?.delete(wrapped);
          listener(event);
        };
        listeners.get(type).add(wrapped);
      } else listeners.get(type).add(listener);
    },
    send(value) {
      if (readyState !== 1) throw new Error('WebSocket is not open');
      const payload = Buffer.from(value);
      const mask = crypto.randomBytes(4);
      let header;
      if (payload.length < 126) {
        header = Buffer.from([0x82, 0x80 | payload.length]);
      } else if (payload.length <= 0xffff) {
        header = Buffer.alloc(4);
        header[0] = 0x82;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x82;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(payload.length), 2);
      }
      const masked = Buffer.alloc(payload.length);
      for (let index = 0; index < payload.length; index += 1) masked[index] = payload[index] ^ mask[index % 4];
      raw.write(Buffer.concat([header, mask, masked]));
    },
    close() {
      if (readyState >= 2) return;
      readyState = 2;
      if (handshakeComplete) raw.write(Buffer.from([0x88, 0x80, ...crypto.randomBytes(4)]));
      raw.end();
    },
  };
  const emitError = (error) => dispatch('error', error);
  const processFrames = () => {
    while (buffer.length >= 2) {
      const frame = buffer;
      const first = buffer[0];
      const second = buffer[1];
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const largeLength = buffer.readBigUInt64BE(2);
        if (largeLength > 1_048_576n) return emitError(new Error('WebSocket frame exceeds test limit'));
        length = Number(largeLength);
        offset = 10;
      }
      const masked = Boolean(second & 0x80);
      const maskOffset = offset;
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      let payload = Buffer.from(buffer.subarray(offset, offset + length));
      const mask = masked ? Buffer.from(frame.subarray(maskOffset, maskOffset + 4)) : null;
      buffer = buffer.subarray(offset + length);
      if (masked) {
        for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
      }
      const opcode = first & 0x0f;
      if (opcode === 0x8) {
        readyState = 3;
        raw.end();
        continue;
      }
      if (opcode === 0x9) {
        const mask = crypto.randomBytes(4);
        const maskedPayload = Buffer.alloc(payload.length);
        for (let index = 0; index < payload.length; index += 1) maskedPayload[index] = payload[index] ^ mask[index % 4];
        const pong = Buffer.concat([Buffer.from([0x8a, 0x80 | payload.length]), mask, maskedPayload]);
        raw.write(pong);
        continue;
      }
      if (opcode === 0x0) fragments.push(payload);
      else if (opcode === 0x2 || opcode === 0x1) fragments = [payload];
      else continue;
      if (first & 0x80) {
        payload = Buffer.concat(fragments);
        fragments = [];
        const data = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
        dispatch('message', { data });
      }
    }
  };
  raw.on('connect', () => {
    const pathname = `${target.pathname}${target.search}`;
    raw.write([
      `GET ${pathname} HTTP/1.1`,
      `Host: ${target.host}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
      `Cookie: ${cookie}`,
      '',
      '',
    ].join('\r\n'));
  });
  raw.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!handshakeComplete) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const response = buffer.subarray(0, end).toString('latin1');
      buffer = buffer.subarray(end + 4);
      const expectedAccept = crypto.createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      if (!/^HTTP\/1\.1 101\b/.test(response)
        || !response.toLowerCase().includes(`sec-websocket-accept: ${expectedAccept.toLowerCase()}`)) {
        emitError(new Error(`WebSocket upgrade failed: ${response.split('\r\n')[0]}`));
        raw.destroy();
        return;
      }
      handshakeComplete = true;
      readyState = 1;
      dispatch('open');
    }
    processFrames();
  });
  raw.on('error', emitError);
  raw.on('close', () => {
    readyState = 3;
    dispatch('close');
  });
  return websocket;
}

function connectLogin(baseUrl, username, endpoint = '/ws/login', cookie = '') {
  const socket = cookie
    ? connectCookieWebSocket(baseUrl.replace(/^http/, 'ws') + endpoint, cookie)
    : new WebSocket(baseUrl.replace(/^http/, 'ws') + endpoint);
  socket.binaryType = 'arraybuffer';
  const queue = [];
  const waiters = [];
  const errors = [];
  const serverRxKey = DEFAULT_KEY.slice();
  socket.addEventListener('message', (event) => {
    try {
      // The login server starts each reply with the negotiated default key.
      // Keep the stream key rolling across multiple replies to one request,
      // such as the timezone and synchronized-time packets for L_SYNC_TIME.
      const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
      if (packet.length < 20 || packet.readUInt16BE(0) !== 29099
        || packet.readUInt16BE(2) !== packet.length
        || packet.readUInt16BE(4) !== calculateChecksum(packet)) {
        throw new Error('Malformed encrypted login response');
      }
      const decoded = { code: packet.readUInt16BE(6), body: packet.subarray(20) };
      const waiterIndex = waiters.findIndex((waiter) => waiter.code === decoded.code);
      if (waiterIndex >= 0) waiters.splice(waiterIndex, 1)[0].resolve(decoded);
      else queue.push(decoded);
    } catch (error) {
      errors.push(error);
    }
  });
  const open = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('error', (error) => errors.push(error));
  const send = (code, type, payload, encryptionKey = DEFAULT_KEY) => {
    if ([28672, 28674, 28676, 28678, 28680].includes(Number(code))) {
      serverRxKey.splice(0, serverRxKey.length, ...DEFAULT_KEY);
    }
    const body = Buffer.from(type.encode(payload).finish());
    socket.send(encodeLoginPacket(code, body, encryptionKey.slice()));
  };
  const setServerRxKey = (key) => serverRxKey.splice(0, serverRxKey.length, ...key);
  const waitFor = (code) => {
    const queuedIndex = queue.findIndex((packet) => packet.code === code);
    if (queuedIndex >= 0) return Promise.resolve(queue.splice(queuedIndex, 1)[0]);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Timed out waiting for login response ${code}; ${errors.map((error) => error.message).join('; ')}`)), 5000);
      waiters.push({ code, resolve: (packet) => { clearTimeout(timeout); resolve(packet); } });
    });
  };
  return { socket, open, send, waitFor, setServerRxKey, username };
}

async function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('registration and native character creation hand off to the local game gateway', {
  timeout: 45000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-native-character-'));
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
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', resolve));
  const sockets = [];

  try {
    await waitForHealth(baseUrl, child, () => output);
    const servedSiteConfig = await fetch(`${baseUrl}/siteConfig.json`).then((response) => response.json());
    const requestPath = servedSiteConfig.siteConfig[0].REQUEST_PATH;
    assert.equal(requestPath, '/', 'the native client uses the local origin for account-service requests');
    const releaseXml = await fetch(`${baseUrl}/res/release/xml/config-d52e78fd8d.xml`).then((response) => response.text());
    const betaXml = await fetch(`${baseUrl}/res/beta/xml/config-d52e78fd8d.xml`).then((response) => response.text());
    assert.match(releaseXml, /<REQUEST_PATH value="\/"\s*\/>/,
      'the packaged release creator does not send nickname checks to the remote test server');
    assert.match(betaXml, /<REQUEST_PATH value="\/"\s*\/>/,
      'the packaged beta creator does not send nickname checks to the remote test server');
    const clientBundle = await fetch(`${baseUrl}/js/bundle_release-ad60bfe795.js`).then((response) => response.text());
    assert.ok(clientBundle.includes('Ga.httpRequest(window.location.origin+"/","nicknamecheck",a,"POST","arraybuffer",'),
      'the shipped creator always checks names against the same local origin as the game');
    assert.ok(!clientBundle.includes('Ga.httpRequest(Ba.info.REQUEST_PATH,"nicknamecheck",a,"POST","arraybuffer",'),
      'the create flow does not depend on a stale or remote REQUEST_PATH');
    const nicknameCheckUrl = new URL(`${requestPath}nicknamecheck`, baseUrl);
    assert.equal(nicknameCheckUrl.pathname, '/nicknamecheck',
      'the native character creator resolves its nickname preflight to the local endpoint');

    for (const path of ['undefinednicknamecheck', 'nested/undefinednicknamecheck']) {
      const legacyNicknameCheckResponse = await fetch(new URL(path, baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ nickname: 'CompatHero', rnd: '0.25' }),
      });
      assert.equal(legacyNicknameCheckResponse.status, 200,
        'a cached client with a missing or relative REQUEST_PATH can reach name-check');
      assert.match(await legacyNicknameCheckResponse.text(),
        /<Result><value>true<\/value><message>Web\.NickNameCheck\.USER_NAME_CAN_USE<\/message><\/Result>/,
        'the compatibility route returns the same native-client XML response');
    }

    const choices = [
      { icon: 1, job: 1, sex: 1 }, { icon: 4, job: 1, sex: 0 },
      { icon: 2, job: 2, sex: 1 }, { icon: 5, job: 2, sex: 0 },
      { icon: 3, job: 3, sex: 1 }, { icon: 6, job: 3, sex: 0 },
    ];

    for (let index = 0; index < choices.length; index += 1) {
      const username = `native-hero-${index + 1}`;
      const characterName = `Hero${index + 1}`;
      const registration = await postJson(`${baseUrl}/api/auth/register`, {
        username, password: TEST_PASSWORD,
      });
      assert.equal(registration.status, 201);
      const registrationResult = await registration.json();
      assert.equal(registrationResult.token, undefined, 'registration does not sign the user in');
      assert.equal(registrationResult.account.hasCharacter, false);
      assert.equal(registrationResult.server.playinfo, null);

      const guest = await postJson(`${baseUrl}/api/auth/guest`, {});
      assert.equal(guest.status, 410, 'guest logins are disabled');

      const invalidLogin = await postJson(`${baseUrl}/api/auth/login`, {
        username, password: 'wrong-password',
      });
      assert.equal(invalidLogin.status, 401);
      const login = await postJson(`${baseUrl}/api/auth/login`, { username, password: TEST_PASSWORD });
      assert.equal(login.status, 200);
      const loginResult = await login.json();
      assert.equal(loginResult.account.userId, index + 1, 'every new account receives the next SQL UID');
      assert.equal(loginResult.account.hasCharacter, false);
      assert.ok(loginResult.token);

      const profileBefore = await fetch(`${baseUrl}/api/profile`, {
        headers: { authorization: `Bearer ${loginResult.token}` },
      });
      assert.equal((await profileBefore.json()).account.hasCharacter, false);

      const directoryResponse = await fetch(`${baseUrl}/order/`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username }).toString(),
      });
      const directory = JSON.parse(zlib.inflateSync(Buffer.from(await directoryResponse.arrayBuffer())).toString('utf8'));
      assert.equal(directory.allSites[0].playinfo, null, 'the realm entry advertises no saved character');

      const loginCookie = String(login.headers.get('set-cookie') || '').split(';', 1)[0];
      assert.match(loginCookie, /^crossAccountSession=.+$/, 'the authenticated login response sets its browser session cookie');
      const loginSocket = connectLogin(baseUrl, username, '/ws/login', loginCookie);
      sockets.push(loginSocket.socket);
      await loginSocket.open;
      loginSocket.send(28678, loginProto.createLoginReq, {
        userName: username, pass: TEST_PASSWORD, site: 'Local',
      });
      const createLoginResponse = await loginSocket.waitFor(3846);
      assert.equal(loginProto.createLoginRsp.decode(createLoginResponse.body).result, 0);

      loginSocket.send(28680, loginProto.SynchronizedTimeReq, {
        userName: username,
        site: 'Local',
      });
      const timeZoneResponse = await loginSocket.waitFor(362);
      const timeZone = gameProto.player.TimeZoneMsg.decode(timeZoneResponse.body);
      assert.equal(timeZone.castleZoneId, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
      assert.equal(Number(timeZone.castleOffset), -new Date().getTimezoneOffset());
      const synchronizedTimeResponse = await loginSocket.waitFor(4234);
      const synchronizedTime = gameProto.player.SynchronizedTimeMsg.decode(synchronizedTimeResponse.body);
      assert.match(synchronizedTime.sysCurtime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      assert.ok(Number(synchronizedTime.sysMillisecond) > 0,
        'the login heartbeat receives U_C_SYNCHRONIZED_TIME and clears its retry counter');

      loginSocket.send(28672, loginProto.GetPlayerListReq, { userName: username, site: 'Local' });
      const emptyListResponse = await loginSocket.waitFor(3843);
      assert.deepEqual(loginProto.GetPlayerListRsp.decode(emptyListResponse.body).infoList, []);

      loginSocket.send(28674, loginProto.playerLoginReq, {
        userName: username, loginKey: 'native-create', password: 'native-create',
        site: 'Local', userId: 0,
      });
      const createScreenResponse = await loginSocket.waitFor(3844);
      const createScreen = loginProto.playerLoginRsp.decode(createScreenResponse.body);
      assert.equal(createScreen.result, true);
      assert.equal(createScreen.message, 'Login Succeed No Visualize',
        'the bundled client opens its native character creator for this response');
      assert.equal(createScreen.userId, loginResult.account.userId);
      assert.equal(createScreen.gateIp, '');

      if (index === 0) {
        const tooLongName = await fetch(`${baseUrl}/nicknamecheck`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ nickname: 'ThirteenChars' }),
        });
        assert.equal(tooLongName.status, 200);
        assert.match(await tooLongName.text(), /<Result><value>false<\/value><message>login\.nicknameTooLong<\/message><\/Result>/,
          'the local name check applies the bundled 12-character weighted limit');
      }

      if (index > 0) {
        loginSocket.send(28676, loginProto.registerRoleReq, {
          userId: loginResult.account.userId,
          userName: username,
          nickName: 'Hero1',
          sex: choices[index].sex,
          icon: choices[index].icon,
          camp: 1,
          site: 'Local',
        });
        const duplicateRoleResponse = await loginSocket.waitFor(3845);
        const duplicateRole = loginProto.registerRoleRsp.decode(duplicateRoleResponse.body);
        assert.equal(duplicateRole.value, false, 'role creation rechecks name uniqueness server-side');
        assert.match(duplicateRole.message, /taken/i);
      }

      const nameCheckResponse = await fetch(nicknameCheckUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ nickname: characterName, rnd: String(index + 0.5) }),
      });
      assert.equal(nameCheckResponse.status, 200);
      assert.match(await nameCheckResponse.text(), /<Result><value>true<\/value><message>Web\.NickNameCheck\.USER_NAME_CAN_USE<\/message><\/Result>/,
        'the client receives the XML nickname availability response before role creation');

      loginSocket.send(28676, loginProto.registerRoleReq, {
        userId: loginResult.account.userId,
        userName: username,
        nickName: characterName,
        sex: choices[index].sex,
        icon: choices[index].icon,
        camp: 1,
        site: 'Local',
      });
      const createdResponse = await loginSocket.waitFor(3845);
      const created = loginProto.registerRoleRsp.decode(createdResponse.body);
      assert.equal(created.value, true, `native class/gender choice ${choices[index].icon} is accepted`);
      assert.equal(created.userId, loginResult.account.userId, 'the role keeps the account SQL UID');
      assert.equal(created.gateIp, `ws://127.0.0.1:${port}/ws/game`,
        'the native creator receives the local game gateway URL');
      assert.equal(Number(created.port), 0, 'the full local WebSocket URL carries its own port');

      const duplicateNameCheck = await fetch(nicknameCheckUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ nickname: characterName, rnd: String(index + 1.5) }),
      });
      assert.match(await duplicateNameCheck.text(), /<Result><value>false<\/value><message>Web\.NickNameCheck\.USER_NAME_EXIST<\/message><\/Result>/,
        'the name becomes unavailable as soon as the role is persisted');

      // The bundled RegisterS success handler connects directly to gateIp and
      // sends G_LOGIN_GATEWAY; it does not issue another L_PREPARE_LOGIN here.
      const gatewaySocket = connectLogin(baseUrl, username, '/ws/game');
      sockets.push(gatewaySocket.socket);
      await gatewaySocket.open;
      const ekeys = [11, 23, 37, 41, 53, 67, 79, 83];
      gatewaySocket.setServerRxKey(ekeys);
      gatewaySocket.send(20001, gameProto.player.LoginReqMsg, {
        key: 'native-character-gateway-test',
        ekeys,
        playerId: loginResult.account.userId,
      });
      const gatewayResponse = await gatewaySocket.waitFor(3841);
      assert.equal(gameProto.gateway.GatewayMsg.decode(gatewayResponse.body).notifyMsg, '');
      const initialPlayerRecord = await gatewaySocket.waitFor(3);
      assert.ok(initialPlayerRecord.body.length > 0,
        'Start Game receives the native player record on the new game socket');

      loginSocket.send(28672, loginProto.GetPlayerListReq, { userName: username, site: 'Local' });
      const roleListResponse = await loginSocket.waitFor(3843);
      const roleList = loginProto.GetPlayerListRsp.decode(roleListResponse.body).infoList;
      assert.equal(roleList.length, 1);
      assert.equal(roleList[0].nickName, characterName);
      assert.equal(roleList[0].userId, loginResult.account.userId);

      const profileAfter = await fetch(`${baseUrl}/api/profile`, {
        headers: { authorization: `Bearer ${loginResult.token}` },
      });
      const saved = (await profileAfter.json()).account;
      assert.equal(saved.hasCharacter, true);
      assert.equal(saved.nickName, characterName);
      assert.equal(saved.job, choices[index].job);
      assert.equal(saved.sex, choices[index].sex);
      assert.equal(saved.grade, 1);
      assert.equal(saved.gameState.weary, 120);
      loginSocket.socket.close();
    }

    const unauthenticatedSocket = connectLogin(baseUrl, 'unknown-local-user');
    sockets.push(unauthenticatedSocket.socket);
    await unauthenticatedSocket.open;
    unauthenticatedSocket.send(28678, loginProto.createLoginReq, {
      userName: 'unknown-local-user', pass: 'anything', site: 'Local',
    });
    const rejectedLogin = await unauthenticatedSocket.waitFor(3846);
    assert.equal(loginProto.createLoginRsp.decode(rejectedLogin.body).result, 1,
      'the native login channel cannot create an unregistered guest account');
    unauthenticatedSocket.socket.close();

    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const rows = database.prepare('SELECT user_id, username, has_character FROM accounts ORDER BY user_id').all();
      assert.equal(rows.length, choices.length);
      assert.ok(rows.every((row, index) => Number(row.has_character) === 1
        && Number(row.user_id) === index + 1));
      assert.equal(database.prepare("SELECT COUNT(*) AS n FROM events WHERE name = 'role-created'").get().n, choices.length);
    } finally {
      database.close();
    }
  } finally {
    for (const socket of sockets) {
      if (socket.readyState < WebSocket.CLOSING) {
        try { socket.close(); } catch {}
      }
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('L_CREATE_LOGIN accepts the native client password when there is no browser session', {
  timeout: 45000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-login-password-'));
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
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
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', resolve));
  const sockets = [];

  try {
    await waitForHealth(baseUrl, child, () => output);
    const username = 'password-login-hero';
    const registration = await postJson(`${baseUrl}/api/auth/register`, {
      username, password: TEST_PASSWORD,
    });
    assert.equal(registration.status, 201);

    // The APK WebView keeps its own cookies, separate from the browser, so
    // its login socket carries no browser session: the native login must
    // authenticate with the password the client sends.
    const passwordSocket = connectLogin(baseUrl, username);
    sockets.push(passwordSocket.socket);
    await passwordSocket.open;
    passwordSocket.send(28678, loginProto.createLoginReq, {
      userName: username, pass: TEST_PASSWORD, site: 'Local',
    });
    const passwordLogin = await passwordSocket.waitFor(3846);
    assert.equal(loginProto.createLoginRsp.decode(passwordLogin.body).result, 0,
      'L_CREATE_LOGIN without a browser session accepts the correct password');
    passwordSocket.socket.close();

    const wrongPasswordSocket = connectLogin(baseUrl, username);
    sockets.push(wrongPasswordSocket.socket);
    await wrongPasswordSocket.open;
    wrongPasswordSocket.send(28678, loginProto.createLoginReq, {
      userName: username, pass: 'wrong-password', site: 'Local',
    });
    const wrongPasswordLogin = await wrongPasswordSocket.waitFor(3846);
    assert.equal(loginProto.createLoginRsp.decode(wrongPasswordLogin.body).result, 1,
      'L_CREATE_LOGIN without a browser session rejects a wrong password');
    wrongPasswordSocket.socket.close();

    const unknownSocket = connectLogin(baseUrl, 'unknown-local-user');
    sockets.push(unknownSocket.socket);
    await unknownSocket.open;
    unknownSocket.send(28678, loginProto.createLoginReq, {
      userName: 'unknown-local-user', pass: 'anything', site: 'Local',
    });
    const unknownLogin = await unknownSocket.waitFor(3846);
    assert.equal(loginProto.createLoginRsp.decode(unknownLogin.body).result, 1,
      'L_CREATE_LOGIN without a browser session rejects an unregistered account');
    unknownSocket.socket.close();

    // The cookie path is unchanged: a matching browser session still logs
    // in, and a session for another account still cannot log in as this one.
    const login = await postJson(`${baseUrl}/api/auth/login`, { username, password: TEST_PASSWORD });
    assert.equal(login.status, 200);
    const loginCookie = String(login.headers.get('set-cookie') || '').split(';', 1)[0];
    assert.match(loginCookie, /^crossAccountSession=.+$/, 'the authenticated login response sets its browser session cookie');
    const cookieSocket = connectLogin(baseUrl, username, '/ws/login', loginCookie);
    sockets.push(cookieSocket.socket);
    await cookieSocket.open;
    cookieSocket.send(28678, loginProto.createLoginReq, {
      userName: username, pass: TEST_PASSWORD, site: 'Local',
    });
    const cookieLogin = await cookieSocket.waitFor(3846);
    assert.equal(loginProto.createLoginRsp.decode(cookieLogin.body).result, 0,
      'L_CREATE_LOGIN with a matching browser session still succeeds');
    cookieSocket.send(28678, loginProto.createLoginReq, {
      userName: 'someone-else', pass: 'anything', site: 'Local',
    });
    const mismatchLogin = await cookieSocket.waitFor(3846);
    assert.equal(loginProto.createLoginRsp.decode(mismatchLogin.body).result, 1,
      'L_CREATE_LOGIN with a browser session for another account stays rejected');
    cookieSocket.socket.close();
  } finally {
    for (const socket of sockets) {
      if (socket.readyState < WebSocket.CLOSING) {
        try { socket.close(); } catch {}
      }
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
