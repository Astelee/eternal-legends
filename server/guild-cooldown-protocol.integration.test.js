'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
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
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readAccount(databasePath, userId) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    return JSON.parse(row.game_state || '{}');
  } finally {
    db.close();
  }
}

test('Guild, mail and discovery protocols preserve local data and configured costs', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-guild-quick-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  let socket;
  let applicantSocket;
  const received = [];
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => packet.code).join(',')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');
    const login = await registerAndLogin(gameBase, `guildquick${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const now = Date.now();
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 81,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'GuildQuickProbe', JSON.stringify({
        tutorialCompletedAt: now,
        gold: 20_000_000,
        boundBalens: 3,
        giftToken: 3,
        balens: 20,
        point: 20,
      }), userId,
    );
    db.prepare(`INSERT INTO local_guilds (
      guild_id, name, creator_id, leader_id, level, wealth, supply, levels_json,
      upgrade_cooldown_started_at, upgrade_cooldown_seconds, created_at, updated_at
    ) VALUES (1, 'QuickTest', ?, ?, 1, 0, 0, '{}', ?, 600, ?, ?)`).run(
      userId, userId, now, now, now,
    );
    db.prepare(`INSERT INTO local_guild_members (guild_id, user_id, role, offer, joined_at)
      VALUES (1, ?, 1, 0, ?)`).run(userId, now);
    const seedGuild = db.prepare(`INSERT INTO local_guilds (
      guild_id, name, creator_id, leader_id, level, wealth, supply, levels_json,
      upgrade_cooldown_started_at, upgrade_cooldown_seconds, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 1, 0, 0, '{}', ?, 600, ?, ?)`);
    for (let guildId = 2; guildId <= 9; guildId += 1) {
      seedGuild.run(guildId, `QuickTest-${guildId}`, userId, userId, now, now, now);
    }
    db.prepare(`INSERT INTO local_guild_contributions (
      guild_id, user_id, currency, amount, contribution, created_at
    ) VALUES (1, ?, 'gold', 1000, 1, ?)`).run(userId, now);
    db.prepare(`INSERT INTO local_guild_events (
      guild_id, actor_id, kind, message, created_at
    ) VALUES (1, ?, 'guild-probe', 'Guild probe event', ?)`).run(userId, now);
    db.close();
    const applicantLogin = await registerAndLogin(gameBase, `guildapplicant${Date.now()}`);
    assert.equal(applicantLogin.status, 200);
    const { account: applicantAccount } = await applicantLogin.json();
    const applicantId = Number(applicantAccount.userId);
    const applicationDb = new DatabaseSync(databasePath);
    applicationDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 27,
      job = 3, sex = 0, game_state = ? WHERE user_id = ?`).run(
      'ApplicantProbe', JSON.stringify({ tutorialCompletedAt: now, gold: 12345 }), applicantId,
    );
    applicationDb.prepare('UPDATE local_guilds SET creator_id = ?, leader_id = ? WHERE guild_id = 2')
      .run(applicantId, applicantId);
    applicationDb.prepare(`INSERT INTO local_guild_requests (
      guild_id, user_id, created_by, kind, created_at
    ) VALUES (2, ?, ?, 'invite', ?)`).run(userId, applicantId, now + 2);
    applicationDb.close();
    const mailMemberLogin = await registerAndLogin(gameBase, `guildmember${Date.now()}`);
    assert.equal(mailMemberLogin.status, 200);
    const { account: mailMemberAccount } = await mailMemberLogin.json();
    const mailMemberId = Number(mailMemberAccount.userId);
    const mailMemberDb = new DatabaseSync(databasePath);
    mailMemberDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 24,
      job = 2, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'MailMemberProbe', JSON.stringify({ tutorialCompletedAt: now, gold: 12345 }), mailMemberId,
    );
    mailMemberDb.prepare(`INSERT INTO local_guild_members (guild_id, user_id, role, offer, joined_at)
      VALUES (1, ?, 2, 0, ?)`).run(mailMemberId, now + 3);
    mailMemberDb.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), checksum(packet));
      received.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    });

    let txKey = DEFAULT_KEY.slice();
    const sendLogin = () => {
      const body = Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: userId, ekeys: DEFAULT_KEY }).finish());
      socket.send(encodePacket(20001, 51, body, txKey));
      txKey = DEFAULT_KEY.slice();
    };
    const sendQuick = (payType, clientId) => {
      const body = Buffer.from(gameProto.player.PayTypeMsg.encode({ payType }).finish());
      socket.send(encodePacket(8545, clientId, body, txKey));
    };
    const sendSearch = (pageIndex, clientId) => {
      const body = Buffer.from(gameProto.consortia.SearchConditionMsg.encode({
        consortiaName: 'QuickTest', pageIndex,
      }).finish());
      socket.send(encodePacket(8213, clientId, body, txKey));
    };
    const sendApplications = (pageIndex, clientId) => {
      const body = Buffer.from(gameProto.consortia.SearchConditionMsg.encode({ pageIndex }).finish());
      socket.send(encodePacket(8214, clientId, body, txKey));
    };
    const sendEmptyGuildRequest = (code, clientId) => {
      socket.send(encodePacket(code, clientId, Buffer.alloc(0), txKey));
    };
    const sendGuildSetting = (code, request, clientId) => {
      const body = Buffer.from(gameProto.consortia.ConsortiaMsg.encode(request).finish());
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const sendGuildAltar = (request, clientId) => {
      const body = Buffer.from(gameProto.simple.PropertyMsg.encode(request).finish());
      socket.send(encodePacket(5145, clientId, body, txKey));
    };
    const sendGuildProperty = (code, request, clientId) => {
      const body = Buffer.from(gameProto.simple.PropertyMsg.encode(request).finish());
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const sendGuildRename = (newName, clientId) => {
      const body = Buffer.from(gameProto.consortia.ConsortiaRenameReqMsg.encode({ newName }).finish());
      socket.send(encodePacket(5148, clientId, body, txKey));
    };
    const sendGuildQuit = (clearCdType, clientId) => {
      const body = Buffer.from(gameProto.consortia.ConsortiaQuitReqMsg.encode({ clear_CDType: clearCdType }).finish());
      socket.send(encodePacket(5146, clientId, body, txKey));
    };
    const sendContribution = (request, clientId) => {
      const body = Buffer.from(gameProto.consortia.ConsortiaUserOfferReqMsg.encode(request).finish());
      socket.send(encodePacket(5144, clientId, body, txKey));
    };
    const waitForResponse = async (from, code, clientId, label) => {
      await waitFor(() => received.slice(from).some((packet) => packet.code === code
        && packet.clientId === clientId), child, diagnostics, label);
      return received.find((packet, index) => index >= from && packet.code === code
        && packet.clientId === clientId);
    };
    const waitForApplications = async (from, clientId) => {
      await waitFor(() => received.slice(from).some((packet) => packet.code === 4140
        && packet.clientId === clientId), child, diagnostics, 'Guild application list');
      return gameProto.simple.SimplePlayerListRspMsg.decode(
        received.find((packet, index) => index >= from && packet.code === 4140
          && packet.clientId === clientId).body,
      );
    };
    const waitForSearch = async (from, clientId, label) => {
      await waitFor(() => received.slice(from).some((packet) => packet.code === 4139
        && packet.clientId === clientId), child, diagnostics, label);
      return gameProto.consortia.ConsortiaSearchRspMsg.decode(
        received.find((packet, index) => index >= from && packet.code === 4139
          && packet.clientId === clientId).body,
      );
    };
    const waitForGuildInfo = async (from, clientId, label) => {
      const isClearedGuildInfo = (packet) => packet.code === 4138
        && Number(gameProto.consortia.ConsortiaInfoMsg.decode(packet.body).codeNeedDate) === 0;
      await waitFor(() => received.slice(from).some(isClearedGuildInfo),
        child, diagnostics, label);
      return gameProto.consortia.ConsortiaInfoMsg.decode(
        received.find((packet, index) => index >= from && isClearedGuildInfo(packet)).body,
      );
    };

    sendLogin();
    await waitFor(() => received.some((packet) => packet.code === 553), child, diagnostics,
      'authenticated guild member session');

    applicantSocket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    applicantSocket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      applicantSocket.addEventListener('open', resolve, { once: true });
      applicantSocket.addEventListener('error', reject, { once: true });
    });
    const applicantRxKey = DEFAULT_KEY.slice();
    applicantSocket.addEventListener('message', (event) => {
      const packet = transformPacket(Buffer.from(event.data), applicantRxKey, false);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), checksum(packet));
      received.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    });
    let applicantTxKey = DEFAULT_KEY.slice();
    const applicantLoginBody = Buffer.from(gameProto.player.LoginReqMsg.encode({
      playerId: applicantId, ekeys: DEFAULT_KEY,
    }).finish());
    applicantSocket.send(encodePacket(20001, 201, applicantLoginBody, applicantTxKey));
    await waitFor(() => received.some((packet) => packet.code === 553 && packet.clientId === 201),
      child, diagnostics, 'authenticated applicant session');
    applicantTxKey = DEFAULT_KEY.slice();
    const sendApplication = (clientId) => {
      const body = Buffer.from(gameProto.consortia.ConsortiaMsg.encode({ consortiaId: 1 }).finish());
      applicantSocket.send(encodePacket(5135, clientId, body, applicantTxKey));
    };
    const sendApplicantGuildSetting = (code, request, clientId) => {
      const body = Buffer.from(gameProto.consortia.ConsortiaMsg.encode(request).finish());
      applicantSocket.send(encodePacket(code, clientId, body, applicantTxKey));
    };

    let from = received.length;
    sendEmptyGuildRequest(8207, 64);
    let responsePacket = await waitForResponse(from, 4133, 64, 'Guild member roster');
    let roster = gameProto.simple.SimplePlayerListRspMsg.decode(responsePacket.body);
    assert.equal(Number(roster.totalRows), 2);
    assert.equal(roster.playerInfo.length, 2);
    assert.equal(Number(roster.playerInfo[0].userId), userId);
    assert.equal(roster.playerInfo[0].nickName, 'GuildQuickProbe');
    assert.equal(Number(roster.playerInfo[1].userId), mailMemberId);
    assert.equal(roster.playerInfo[1].nickName, 'MailMemberProbe');

    from = received.length;
    sendEmptyGuildRequest(8208, 65);
    responsePacket = await waitForResponse(from, 4134, 65, 'Guild contribution snapshot');
    const contributionInfo = gameProto.consortia.ConsortiaContributeRspMsg.decode(responsePacket.body);
    assert.equal(Number(contributionInfo.totalRows), 1);
    assert.equal(Number(contributionInfo.selfOrder), 1);
    assert.equal(Number(contributionInfo.selfInfo.totalOffer), 1);
    assert.equal(Number(contributionInfo.selfInfo.todayOffer), 1);

    from = received.length;
    sendEmptyGuildRequest(8210, 66);
    responsePacket = await waitForResponse(from, 4136, 66, 'Guild event history');
    const eventInfo = gameProto.consortia.ConsortiaEventListRspMsg.decode(responsePacket.body);
    assert.equal(eventInfo.eventInfo.length, 1);
    assert.equal(eventInfo.eventInfo[0].remark, 'Guild probe event');

    from = received.length;
    sendEmptyGuildRequest(8211, 67);
    responsePacket = await waitForResponse(from, 4137, 67, 'Guild duty list');
    const dutyInfo = gameProto.consortia.ConsortiaDutyListRspMsg.decode(responsePacket.body);
    assert.equal(dutyInfo.dutyInfo.length, 2);
    assert.equal(dutyInfo.dutyInfo[0].dutyName, 'Guild Leader');
    assert.equal(Buffer.from(dutyInfo.dutyInfo[0].rights).length, 6);
    assert.ok(Buffer.from(dutyInfo.dutyInfo[0].rights).every((byte) => byte === 0xff));
    assert.equal(dutyInfo.dutyInfo[1].dutyName, 'Member');
    assert.ok(Buffer.from(dutyInfo.dutyInfo[1].rights).every((byte) => byte === 0));

    from = received.length;
    sendSearch(1, 61);
    let search = await waitForSearch(from, 61, 'first Guild search page');
    assert.equal(Number(search.totalRows), 9);
    assert.equal(search.consortiaInfo.length, 8);
    assert.deepEqual(search.consortiaInfo.map((entry) => Number(entry.consortiaId)),
      [9, 8, 7, 6, 5, 4, 3, 2]);
    assert.equal(search.isReset, false, 'first page leaves a second page available');

    from = received.length;
    sendSearch(2, 62);
    search = await waitForSearch(from, 62, 'second Guild search page');
    assert.equal(Number(search.totalRows), 9);
    assert.deepEqual(search.consortiaInfo.map((entry) => Number(entry.consortiaId)), [1]);
    assert.equal(search.isReset, true, 'last page marks the search complete');

    from = received.length;
    sendApplication(202);
    responsePacket = await waitForResponse(from, 35, 202, 'local character applies to a Guild');
    const submittedApplication = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(submittedApplication.result, true);
    assert.equal(Number(submittedApplication.consortiaId), 1);
    assert.ok(Number(submittedApplication.applyId) > 0);

    from = received.length;
    sendApplications(1, 63);
    const applications = await waitForApplications(from, 63);
    assert.equal(Number(applications.totalRows), 1);
    assert.equal(applications.playerInfo.length, 1);
    assert.equal(Number(applications.playerInfo[0].userId), applicantId);
    assert.equal(applications.playerInfo[0].nickName, 'ApplicantProbe');
    assert.ok(Number(applications.playerInfo[0].parameter1) > 0, 'application ID is included');

    from = received.length;
    sendEmptyGuildRequest(8209, 68);
    responsePacket = await waitForResponse(from, 4135, 68, 'Guild invitation list');
    const invitationInfo = gameProto.consortia.ConsortiaUserInviteInfoListRspMsg.decode(responsePacket.body);
    assert.equal(invitationInfo.inviteInfo.length, 1);
    assert.equal(Number(invitationInfo.inviteInfo[0].consortiaId), 2);
    assert.equal(invitationInfo.inviteInfo[0].consortiaName, 'QuickTest-2');
    assert.equal(invitationInfo.inviteInfo[0].inviteNickname, 'ApplicantProbe');
    assert.equal(invitationInfo.inviteInfo[0].userNickname, 'GuildQuickProbe');

    const requestIdDb = new DatabaseSync(databasePath, { readOnly: true });
    const pendingApplication = requestIdDb.prepare(`SELECT request_id FROM local_guild_requests
      WHERE guild_id = 1 AND user_id = ? AND kind = 'apply'`).get(applicantId);
    const incomingInvitation = requestIdDb.prepare(`SELECT request_id FROM local_guild_requests
      WHERE guild_id = 2 AND user_id = ? AND kind = 'invite'`).get(userId);
    requestIdDb.close();
    from = received.length;
    sendGuildSetting(5141, { applyId: Number(pendingApplication.request_id) }, 84);
    responsePacket = await waitForResponse(from, 36, 84, 'Guild leader removes application');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    from = received.length;
    sendGuildSetting(5141, { applyId: Number(incomingInvitation.request_id) }, 85);
    responsePacket = await waitForResponse(from, 36, 85, 'player removes incoming Guild invitation');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    const removedRequestsDb = new DatabaseSync(databasePath, { readOnly: true });
    const removedApplication = removedRequestsDb.prepare('SELECT 1 FROM local_guild_requests WHERE request_id = ?')
      .get(Number(pendingApplication.request_id));
    const removedInvitation = removedRequestsDb.prepare('SELECT 1 FROM local_guild_requests WHERE request_id = ?')
      .get(Number(incomingInvitation.request_id));
    removedRequestsDb.close();
    assert.equal(removedApplication, undefined);
    assert.equal(removedInvitation, undefined);

    const declineSeedDb = new DatabaseSync(databasePath);
    const pendingDecline = declineSeedDb.prepare(`INSERT INTO local_guild_requests (
      guild_id, user_id, created_by, kind, created_at
    ) VALUES (2, ?, ?, 'invite', ?)`).run(userId, applicantId, Date.now());
    declineSeedDb.close();
    from = received.length;
    sendGuildSetting(5143, {
      consortiaId: 2, applyId: Number(pendingDecline.lastInsertRowid), result: false,
    }, 89);
    responsePacket = await waitForResponse(from, 37, 89, 'player declines a Guild invitation');
    const declinedInvitation = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(Number(declinedInvitation.applyId), Number(pendingDecline.lastInsertRowid));
    assert.equal(declinedInvitation.result, false);
    const declineCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(declineCheckDb.prepare('SELECT 1 FROM local_guild_requests WHERE request_id = ?')
      .get(Number(pendingDecline.lastInsertRowid)), undefined,
    'declining an invitation removes the pending request');
    declineCheckDb.close();

    from = received.length;
    sendGuildSetting(5142, { otherId: applicantId }, 86);
    responsePacket = await waitForResponse(from, 41, 86, 'Guild leader invites a local character');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    const outgoingInviteDb = new DatabaseSync(databasePath, { readOnly: true });
    const outgoingInvitation = outgoingInviteDb.prepare(`SELECT request_id, created_by FROM local_guild_requests
      WHERE guild_id = 1 AND user_id = ? AND kind = 'invite'`).get(applicantId);
    outgoingInviteDb.close();
    assert.equal(Number(outgoingInvitation.created_by), userId);

    const acceptApplicationSeedDb = new DatabaseSync(databasePath);
    const pendingAcceptedApplication = acceptApplicationSeedDb.prepare(`INSERT INTO local_guild_requests (
      guild_id, user_id, created_by, kind, created_at
    ) VALUES (1, ?, ?, 'apply', ?)`).run(applicantId, applicantId, Date.now());
    acceptApplicationSeedDb.close();
    from = received.length;
    sendGuildSetting(5134, {
      applyId: Number(pendingAcceptedApplication.lastInsertRowid), result: true,
    }, 100);
    responsePacket = await waitForResponse(from, 40, 100, 'Guild leader accepts a local application');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    const acceptApplicationCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.ok(acceptApplicationCheckDb.prepare('SELECT 1 FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(applicantId));
    assert.equal(acceptApplicationCheckDb.prepare('SELECT 1 FROM local_guild_requests WHERE request_id = ?')
      .get(Number(pendingAcceptedApplication.lastInsertRowid)), undefined);
    acceptApplicationCheckDb.close();
    from = received.length;
    sendGuildSetting(5131, { otherId: applicantId }, 104);
    responsePacket = await waitForResponse(from, 47, 104, 'transfer Guild leadership to a current member');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    const firstLeaderTransferDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(Number(firstLeaderTransferDb.prepare('SELECT leader_id FROM local_guilds WHERE guild_id = 1').get().leader_id), applicantId);
    firstLeaderTransferDb.close();
    from = received.length;
    sendApplicantGuildSetting(5131, { otherId: userId }, 203);
    responsePacket = await waitForResponse(from, 47, 203, 'transfer Guild leadership back to the original leader');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    const restoredLeaderDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(Number(restoredLeaderDb.prepare('SELECT leader_id FROM local_guilds WHERE guild_id = 1').get().leader_id), userId);
    restoredLeaderDb.close();
    from = received.length;
    sendGuildSetting(5132, { otherId: applicantId }, 101);
    await waitFor(() => received.slice(from).some(packet => packet.code === 4133),
      child, diagnostics, 'remove the accepted applicant from the Guild roster');

    const declineApplicationSeedDb = new DatabaseSync(databasePath);
    const pendingDeclinedApplication = declineApplicationSeedDb.prepare(`INSERT INTO local_guild_requests (
      guild_id, user_id, created_by, kind, created_at
    ) VALUES (1, ?, ?, 'apply', ?)`).run(applicantId, applicantId, Date.now());
    declineApplicationSeedDb.close();
    from = received.length;
    sendGuildSetting(5134, {
      applyId: Number(pendingDeclinedApplication.lastInsertRowid), result: false,
    }, 102);
    responsePacket = await waitForResponse(from, 40, 102, 'Guild leader declines a local application');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, false);
    const declineApplicationCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(declineApplicationCheckDb.prepare('SELECT 1 FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(applicantId), undefined, 'declining does not create Guild membership');
    assert.equal(declineApplicationCheckDb.prepare('SELECT 1 FROM local_guild_requests WHERE request_id = ?')
      .get(Number(pendingDeclinedApplication.lastInsertRowid)), undefined);
    declineApplicationCheckDb.close();

    from = received.length;
    sendGuildSetting(5137, { otherId: mailMemberId, positionId: 1 }, 103);
    responsePacket = await waitForResponse(from, 50, 103, 'Guild leader changes a member role');
    const updatedMemberRole = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(updatedMemberRole.result, true);
    assert.equal(Number(updatedMemberRole.otherId), mailMemberId);
    assert.equal(Number(updatedMemberRole.positionId), 1);
    const updatedMemberRoleDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(Number(updatedMemberRoleDb.prepare('SELECT role FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(mailMemberId).role), 1);
    updatedMemberRoleDb.close();

    from = received.length;
    sendContribution({ offerGold: 1000, offerPoint: 0, payType: 0 }, 82);
    responsePacket = await waitForResponse(from, 42, 82, 'Gold Guild contribution result');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    responsePacket = await waitForResponse(from, 4134, 82, 'Gold Guild contribution snapshot');
    let updatedContributions = gameProto.consortia.ConsortiaContributeRspMsg.decode(responsePacket.body);
    assert.equal(Number(updatedContributions.selfInfo.totalOffer), 2);
    assert.equal(Number(updatedContributions.selfInfo.todayOffer), 2);
    let contributionDb = new DatabaseSync(databasePath, { readOnly: true });
    let contributionAccountState = JSON.parse(contributionDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(userId).game_state);
    let contributionGuildState = contributionDb.prepare('SELECT wealth FROM local_guilds WHERE guild_id = 1').get();
    contributionDb.close();
    assert.equal(Number(contributionAccountState.gold), 20_000_000 - 1000);
    assert.equal(Number(contributionGuildState.wealth), 1);

    from = received.length;
    sendContribution({ offerGold: 0, offerPoint: 2, payType: 1 }, 83);
    responsePacket = await waitForResponse(from, 42, 83, 'Balens Guild contribution result');
    assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    responsePacket = await waitForResponse(from, 4134, 83, 'Balens Guild contribution snapshot');
    updatedContributions = gameProto.consortia.ConsortiaContributeRspMsg.decode(responsePacket.body);
    assert.equal(Number(updatedContributions.selfInfo.totalOffer), 3);
    contributionDb = new DatabaseSync(databasePath, { readOnly: true });
    contributionAccountState = JSON.parse(contributionDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(userId).game_state);
    contributionGuildState = contributionDb.prepare('SELECT wealth FROM local_guilds WHERE guild_id = 1').get();
    contributionDb.close();
    assert.equal(Number(contributionAccountState.balens), 18);
    assert.equal(Number(contributionGuildState.wealth), 2);

    const skillSeedDb = new DatabaseSync(databasePath);
    contributionAccountState.consortiaOffer = 200;
    contributionAccountState.consortiaBuild = 240;
    skillSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(contributionAccountState), userId);
    skillSeedDb.prepare('UPDATE local_guild_members SET offer = 200 WHERE guild_id = 1 AND user_id = ?')
      .run(userId);
    skillSeedDb.prepare('UPDATE local_guilds SET levels_json = ? WHERE guild_id = 1')
      .run(JSON.stringify({ attackLevel: 1, skill_21: 1 }));
    skillSeedDb.close();

    from = received.length;
    sendGuildSetting(5147, { studySkill: 6 }, 91);
    responsePacket = await waitForResponse(from, 48, 91, 'learn a release-configured character Guild skill');
    const learnedCharacterSkill = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(Number(learnedCharacterSkill.studySkill), 6);
    assert.equal(learnedCharacterSkill.result, true);
    from = received.length;
    sendGuildSetting(5147, { studySkill: 21 }, 92);
    responsePacket = await waitForResponse(from, 48, 92, 'learn a release-configured high Guild skill');
    const learnedHighSkill = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(Number(learnedHighSkill.studySkill), 21);
    assert.equal(learnedHighSkill.result, true);
    const learnedSkillsDb = new DatabaseSync(databasePath, { readOnly: true });
    const learnedSkillsState = JSON.parse(learnedSkillsDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const learnedSkillsMember = learnedSkillsDb.prepare('SELECT offer FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(userId);
    learnedSkillsDb.close();
    assert.equal(Number(learnedSkillsState.consortiaAttack), 1);
    assert.equal(Number(learnedSkillsState.consortiaOffer), 0);
    assert.equal(Number(learnedSkillsState.consortiaBuild), 0);
    assert.equal(Number(learnedSkillsState.guildHighSkillLevels[21]), 1);
    assert.equal(Number(learnedSkillsMember.offer), 0);

    const altarSeedDb = new DatabaseSync(databasePath);
    const altarAccount = JSON.parse(altarSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const altarResetDate = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const altarDayKey = `${altarResetDate.getFullYear()}-${String(altarResetDate.getMonth() + 1).padStart(2, '0')}-${String(altarResetDate.getDate()).padStart(2, '0')}`;
    altarAccount.consortiaOffer = 500;
    altarAccount.consortiaJianse = 500;
    const altarItems = templateId => Array.from({ length: 10 }, (_, index) => ({
      pos: index + 1, templateId,
      count: 1, status: 0,
    }));
    altarAccount.guildAltar = {
      dayKey: altarDayKey,
      normal: { refreshCount: 0, altarCount: 0, items: altarItems(208004) },
      enhanced: { refreshCount: 0, altarCount: 0, items: altarItems(2125059) },
    };
    altarSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(altarAccount), userId);
    altarSeedDb.prepare('UPDATE local_guild_members SET offer = 500 WHERE guild_id = 1 AND user_id = ?')
      .run(userId);
    altarSeedDb.prepare('UPDATE local_guilds SET levels_json = ? WHERE guild_id = 1')
      .run(JSON.stringify({ attackLevel: 1, altarLevel: 4, skill_21: 1 }));
    altarSeedDb.close();

    from = received.length;
    sendGuildAltar({ param1: 1, param2: 1 }, 93);
    responsePacket = await waitForResponse(from, 45, 93, 'bless a normal Guild Altar reward slot');
    const normalAltarResult = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(normalAltarResult.result, true);
    assert.equal(Number(normalAltarResult.blessTempId), 208004);
    assert.equal(Number(normalAltarResult.blessCount), 1);
    from = received.length;
    sendGuildAltar({ param1: 1, param2: 2 }, 94);
    responsePacket = await waitForResponse(from, 45, 94, 'bless an unlocked enhanced Guild Altar slot');
    const enhancedAltarResult = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(enhancedAltarResult.result, true);
    assert.equal(Number(enhancedAltarResult.blessTempId), 2125059);
    assert.equal(Number(enhancedAltarResult.blessCount), 1);
    const openedAltarDb = new DatabaseSync(databasePath, { readOnly: true });
    const openedAltarState = JSON.parse(openedAltarDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const openedAltarMember = openedAltarDb.prepare('SELECT offer FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(userId);
    openedAltarDb.close();
    assert.equal(Number(openedAltarMember.offer), 450);
    assert.equal(Number(openedAltarState.consortiaOffer), 450);
    assert.equal(Number(openedAltarState.consortiaJianse), 450);
    assert.equal(Number(openedAltarState.guildAltar.normal.altarCount), 1);
    assert.equal(openedAltarState.guildAltar.normal.items.filter(item => Number(item.status) === 1).length, 1);
    assert.equal(Number(openedAltarState.guildAltar.enhanced.altarCount), 1);
    assert.equal(openedAltarState.guildAltar.enhanced.items.filter(item => Number(item.status) === 1).length, 1);

    const altarRefreshSeedDb = new DatabaseSync(databasePath);
    openedAltarState.consortiaOffer = 500;
    altarRefreshSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(openedAltarState), userId);
    altarRefreshSeedDb.prepare('UPDATE local_guild_members SET offer = 500 WHERE guild_id = 1 AND user_id = ?')
      .run(userId);
    altarRefreshSeedDb.close();
    from = received.length;
    sendGuildProperty(8216, { param1: 1 }, 97);
    responsePacket = await waitForResponse(from, 4143, 97, 'refresh a normal Guild Altar');
    const altarRefreshResult = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(altarRefreshResult.result, true);
    assert.equal(Number(altarRefreshResult.blessSite), 1);
    const refreshedAltarDb = new DatabaseSync(databasePath, { readOnly: true });
    const refreshedAltarState = JSON.parse(refreshedAltarDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const refreshedAltarMember = refreshedAltarDb.prepare('SELECT offer FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(userId);
    refreshedAltarDb.close();
    assert.equal(Number(refreshedAltarMember.offer), 0);
    assert.equal(Number(refreshedAltarState.consortiaOffer), 0);
    assert.equal(Number(refreshedAltarState.guildAltar.normal.refreshCount), 1);
    assert.equal(refreshedAltarState.guildAltar.normal.items.every(item => Number(item.status) === 0), true);

    from = received.length;
    sendEmptyGuildRequest(8215, 98);
    await waitForResponse(from, 4138, 98, 'refresh Guild and both Altar panels');
    const refreshedPanelTypes = received.slice(from).filter(packet => packet.code === 4142 && packet.clientId === 98)
      .map(packet => Number(gameProto.consortia.ConsortiaAltarInfoMsg.decode(packet.body).type)).sort();
    assert.deepEqual(refreshedPanelTypes, [1, 2]);
    from = received.length;
    sendEmptyGuildRequest(8217, 99);
    responsePacket = await waitForResponse(from, 4144, 99, 'retrieve Guild site info');
    assert.equal(gameProto.consortia.ConsortiaInfoMsg.decode(responsePacket.body).isExist, true);

    const upgradeSeedDb = new DatabaseSync(databasePath);
    upgradeSeedDb.prepare(`UPDATE local_guilds SET wealth = 500,
      upgrade_cooldown_started_at = 0, upgrade_cooldown_seconds = 0 WHERE guild_id = 1`).run();
    upgradeSeedDb.close();
    from = received.length;
    sendGuildSetting(5133, { upgradeType: 6 }, 95);
    await waitForResponse(from, 164, 95, 'Guild skill research level refresh');
    const upgradedGuildDb = new DatabaseSync(databasePath, { readOnly: true });
    const upgradedGuild = upgradedGuildDb.prepare('SELECT wealth, levels_json FROM local_guilds WHERE guild_id = 1').get();
    upgradedGuildDb.close();
    assert.equal(Number(upgradedGuild.wealth), 0);
    assert.equal(Number(JSON.parse(upgradedGuild.levels_json).attackLevel), 2);

    from = received.length;
    sendGuildSetting(5133, { upgradeType: 6 }, 96);
    await waitFor(() => received.slice(from).some(packet => packet.code === 111),
      child, diagnostics, 'Guild upgrade refuses insufficient Guild Wealth');
    const rejectedUpgradeDb = new DatabaseSync(databasePath, { readOnly: true });
    const rejectedUpgrade = rejectedUpgradeDb.prepare('SELECT wealth, levels_json FROM local_guilds WHERE guild_id = 1').get();
    rejectedUpgradeDb.close();
    assert.equal(Number(rejectedUpgrade.wealth), 0);
    assert.equal(Number(JSON.parse(rejectedUpgrade.levels_json).attackLevel), 2,
      'an unaffordable upgrade leaves Guild level unchanged');
    const cooldownSeedDb = new DatabaseSync(databasePath);
    cooldownSeedDb.prepare('UPDATE local_guilds SET upgrade_cooldown_started_at = ?, upgrade_cooldown_seconds = 600 WHERE guild_id = 1')
      .run(Date.now());
    cooldownSeedDb.close();

    const settings = [
      { code: 5139, clientId: 77, request: { placard: 'Local Guild board' }, responseCode: 38 },
      { code: 5140, clientId: 78, request: { description: 'Local Guild description' }, responseCode: 39 },
      { code: 5149, clientId: 79, request: { result: false }, responseCode: 51 },
    ];
    for (const setting of settings) {
      from = received.length;
      sendGuildSetting(setting.code, setting.request, setting.clientId);
      responsePacket = await waitForResponse(from, setting.responseCode, setting.clientId,
        `Guild setting request ${setting.code}`);
      assert.equal(gameProto.consortia.ConsortiaMsg.decode(responsePacket.body).result, true);
    }
    const settingsDb = new DatabaseSync(databasePath, { readOnly: true });
    const savedSettings = settingsDb.prepare('SELECT placard, description, open_app FROM local_guilds WHERE guild_id = 1').get();
    settingsDb.close();
    assert.equal(savedSettings.placard, 'Local Guild board');
    assert.equal(savedSettings.description, 'Local Guild description');
    assert.equal(Number(savedSettings.open_app), 0);

    from = received.length;
    sendGuildSetting(8544, { groupPlacard: 'Local Guild group note' }, 105);
    await waitFor(() => received.slice(from).some(packet => packet.code === 4138),
      child, diagnostics, 'Guild group placard snapshot refresh');
    const savedGroupPlacardDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(savedGroupPlacardDb.prepare('SELECT group_placard FROM local_guilds WHERE guild_id = 1')
      .get().group_placard, 'Local Guild group note');
    savedGroupPlacardDb.close();

    const renameSeedDb = new DatabaseSync(databasePath);
    const renameSeedState = JSON.parse(renameSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    renameSeedState.balens = 2000;
    renameSeedState.point = 2000;
    renameSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(renameSeedState), userId);
    renameSeedDb.close();
    from = received.length;
    sendGuildRename('ProbeGuild', 80);
    responsePacket = await waitForResponse(from, 49, 80, 'release-priced Guild rename');
    assert.equal(gameProto.consortia.ConsortiaRenameRspMsg.decode(responsePacket.body).result, true);
    const renamedDb = new DatabaseSync(databasePath, { readOnly: true });
    const renamedGuild = renamedDb.prepare('SELECT name FROM local_guilds WHERE guild_id = 1').get();
    const afterRenameState = JSON.parse(renamedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    renamedDb.close();
    assert.equal(renamedGuild.name, 'ProbeGuild');
    assert.equal(Number(afterRenameState.balens), 1000,
      'Guild rename charges the release-configured 1,000 Balens');
    const resetCooldownFundsDb = new DatabaseSync(databasePath);
    afterRenameState.balens = 20;
    afterRenameState.point = 20;
    resetCooldownFundsDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(afterRenameState), userId);
    resetCooldownFundsDb.close();

    from = received.length;
    sendQuick(0, 52);
    let guildInfo = await waitForGuildInfo(from, 52, 'bound-first cooldown clear');
    assert.equal(Number(guildInfo.codeNeedDate), 0);
    let state = readAccount(databasePath, userId);
    assert.equal(state.boundBalens, 1, 'payType 0 spends bound Balens first');
    assert.equal(state.giftToken, 1);
    assert.equal(state.balens, 20, 'remaining cost comes from paid Balens only when needed');

    const refresh = new DatabaseSync(databasePath);
    refresh.prepare(`UPDATE local_guilds SET upgrade_cooldown_started_at = ?,
      upgrade_cooldown_seconds = 600 WHERE guild_id = 1`).run(Date.now(),);
    refresh.close();
    from = received.length;
    sendQuick(1, 53);
    guildInfo = await waitForGuildInfo(from, 53, 'paid-Balens cooldown clear');
    assert.equal(Number(guildInfo.codeNeedDate), 0);
    state = readAccount(databasePath, userId);
    assert.equal(state.boundBalens, 1, 'payType 1 does not consume bound Balens');
    assert.equal(state.balens, 18);

    const rejectDb = new DatabaseSync(databasePath);
    state = JSON.parse(rejectDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId).game_state);
    state.boundBalens = 0;
    state.giftToken = 0;
    state.balens = 0;
    state.point = 0;
    rejectDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(JSON.stringify(state), userId);
    rejectDb.prepare(`UPDATE local_guilds SET upgrade_cooldown_started_at = ?,
      upgrade_cooldown_seconds = 600 WHERE guild_id = 1`).run(Date.now());
    rejectDb.close();
    const beforeReject = readAccount(databasePath, userId);
    const rejectStart = received.length;
    sendQuick(0, 54);
    const isInsufficientBalanceNotice = (packet) => packet.code === 111
      && /costs \d+ Balens/.test(String(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg || ''));
    await waitFor(() => received.slice(rejectStart).some(isInsufficientBalanceNotice),
      child, diagnostics, 'insufficient-balance notice');
    const rejectNotice = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet, index) => index >= rejectStart && isInsufficientBalanceNotice(packet)).body,
    );
    assert.match(rejectNotice.encodeMsg, /costs .* Balens/);
    const afterReject = readAccount(databasePath, userId);
    assert.equal(afterReject.boundBalens, beforeReject.boundBalens);
    assert.equal(afterReject.balens, beforeReject.balens);
    const guildDb = new DatabaseSync(databasePath, { readOnly: true });
    const unchangedGuild = guildDb.prepare('SELECT upgrade_cooldown_started_at, upgrade_cooldown_seconds FROM local_guilds WHERE guild_id = 1').get();
    guildDb.close();
    assert.equal(Number(unchangedGuild.upgrade_cooldown_seconds), 600,
      'insufficient balance leaves the Guild cooldown active');

    const mailSeedDb = new DatabaseSync(databasePath);
    const mailSeedState = JSON.parse(mailSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    Object.assign(mailSeedState, { gold: 1000, boundBalens: 30, giftToken: 30, balens: 30 });
    mailSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(mailSeedState), userId);
    mailSeedDb.close();
    const sendMail = (request, clientId) => {
      const body = Buffer.from(gameProto.mail.MailSendReqMsg.encode(request).finish());
      socket.send(encodePacket(8205, clientId, body, txKey));
    };
    const waitForMailNotice = async (from, title, label) => {
      await waitFor(() => received.slice(from).some((packet) => packet.code === 4131
        && gameProto.mail.ReceiveMailMsg.decode(packet.body).mailInfos.some((mail) => mail.title === title)),
      child, diagnostics, label);
      return received.find((packet, index) => index >= from && packet.code === 4131
        && gameProto.mail.ReceiveMailMsg.decode(packet.body).mailInfos.some((mail) => mail.title === title));
    };

    let mailStart = received.length;
    sendMail({
      receiverUserId: [applicantId], title: 'Local personal mail',
      contents: 'Personal composer protocol check', sendType: 1, payType: 0,
    }, 69);
    await waitFor(() => received.slice(mailStart).some((packet) => packet.code === 109
      && packet.clientId === 69), child, diagnostics, 'personal mail currency refresh');
    let mailDb = new DatabaseSync(databasePath, { readOnly: true });
    let senderState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    let applicantState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(applicantId).game_state);
    mailDb.close();
    assert.equal(Number(senderState.gold), 900, 'personal mail charges its 100-Gold fee');
    assert.equal(applicantState.mailbox.some((mail) => mail.title === 'Local personal mail'
      && Number(mail.sendType) === 1), true, 'personal mail persists in the selected recipient inbox');

    const emptyGoldDb = new DatabaseSync(databasePath);
    senderState.gold = 0;
    emptyGoldDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(senderState), userId);
    emptyGoldDb.close();
    mailStart = received.length;
    sendMail({
      receiverUserId: [applicantId], title: 'Personal mail without Gold',
      contents: 'This message must not be delivered', sendType: 1, payType: 0,
    }, 72);
    await waitFor(() => received.slice(mailStart).some((packet) => packet.code === 111
      && /do not have enough Gold/.test(String(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg || ''))),
    child, diagnostics, 'personal mail rejects insufficient Gold');
    mailDb = new DatabaseSync(databasePath, { readOnly: true });
    senderState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    applicantState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(applicantId).game_state);
    mailDb.close();
    assert.equal(Number(senderState.gold), 0);
    assert.equal(applicantState.mailbox.some((mail) => mail.title === 'Personal mail without Gold'), false);

    const guildMailFundsDb = new DatabaseSync(databasePath);
    senderState.boundBalens = 30;
    senderState.giftToken = 30;
    senderState.balens = 30;
    guildMailFundsDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(senderState), userId);
    guildMailFundsDb.close();

    mailStart = received.length;
    sendMail({
      receiverUserId: [userId, mailMemberId], title: 'Guild mail bound first',
      contents: 'Guild composer protocol check', sendType: 2, payType: 0,
    }, 70);
    const boundGuildMailPacket = await waitForMailNotice(mailStart, 'Guild mail bound first',
      'Guild mail delivery to a selected current member');
    const boundGuildMail = gameProto.mail.ReceiveMailMsg.decode(boundGuildMailPacket.body).mailInfos
      .find((mail) => mail.title === 'Guild mail bound first');
    assert.equal(Number(boundGuildMail.sendType), 2);
    mailDb = new DatabaseSync(databasePath, { readOnly: true });
    senderState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const memberAfterBoundMail = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(mailMemberId).game_state);
    mailDb.close();
    assert.equal(Number(senderState.boundBalens), 0);
    assert.equal(Number(senderState.giftToken), 0);
    assert.equal(Number(senderState.balens), 10,
      'payType 0 spends bound Balens first, then paid Balens');
    assert.equal(memberAfterBoundMail.mailbox.some((mail) => mail.title === 'Guild mail bound first'
      && Number(mail.sendType) === 2), true, 'Guild mail is persisted for every selected member');

    const paidMailSeedDb = new DatabaseSync(databasePath);
    senderState.boundBalens = 30;
    senderState.giftToken = 30;
    senderState.balens = 60;
    paidMailSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(senderState), userId);
    paidMailSeedDb.close();
    mailStart = received.length;
    sendMail({
      receiverUserId: [userId, mailMemberId], title: 'Guild mail paid only',
      contents: 'Paid-only composer protocol check', sendType: 2, payType: 1,
    }, 71);
    await waitForMailNotice(mailStart, 'Guild mail paid only', 'paid-only Guild mail delivery');
    mailDb = new DatabaseSync(databasePath, { readOnly: true });
    senderState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const memberAfterPaidMail = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(mailMemberId).game_state);
    mailDb.close();
    assert.equal(Number(senderState.boundBalens), 30, 'payType 1 preserves bound Balens');
    assert.equal(Number(senderState.giftToken), 30);
    assert.equal(Number(senderState.balens), 10);
    assert.equal(memberAfterPaidMail.mailbox.some((mail) => mail.title === 'Guild mail paid only'
      && Number(mail.sendType) === 2), true);

    mailStart = received.length;
    sendMail({
      receiverUserId: [userId, mailMemberId], title: 'Guild mail without Balens',
      contents: 'This group message must not be delivered', sendType: 2, payType: 1,
    }, 73);
    await waitFor(() => received.slice(mailStart).some((packet) => packet.code === 111
      && /Guild mail costs \d+ Balens/.test(String(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg || ''))),
    child, diagnostics, 'Guild mail rejects insufficient paid Balens');
    mailDb = new DatabaseSync(databasePath, { readOnly: true });
    senderState = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const memberAfterRejectedMail = JSON.parse(mailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(mailMemberId).game_state);
    mailDb.close();
    assert.equal(Number(senderState.boundBalens), 30);
    assert.equal(Number(senderState.giftToken), 30);
    assert.equal(Number(senderState.balens), 10);
    assert.equal(memberAfterRejectedMail.mailbox.some((mail) => mail.title === 'Guild mail without Balens'), false);

    const rosterBeforeRemoval = received.length;
    sendGuildSetting(5132, { otherId: mailMemberId }, 87);
    await waitFor(() => received.slice(rosterBeforeRemoval).some((packet) => packet.code === 4133),
      child, diagnostics, 'Guild member removal roster refresh');
    const rosterAfterRemoval = gameProto.simple.SimplePlayerListRspMsg.decode(
      received.find((packet, index) => index >= rosterBeforeRemoval && packet.code === 4133).body,
    );
    assert.equal(Number(rosterAfterRemoval.totalRows), 1);
    assert.deepEqual(rosterAfterRemoval.playerInfo.map((entry) => Number(entry.userId)), [userId]);
    const membershipDb = new DatabaseSync(databasePath, { readOnly: true });
    const removedMember = membershipDb.prepare('SELECT 1 FROM local_guild_members WHERE guild_id = 1 AND user_id = ?')
      .get(mailMemberId);
    membershipDb.close();
    assert.equal(removedMember, undefined, 'removed membership persists as absent');

    const quitStart = received.length;
    sendGuildQuit(0, 88);
    await waitFor(() => received.slice(quitStart).some((packet) => packet.code === 4138
      && packet.clientId === 88), child, diagnostics, 'Guild leader leaves the last-member Guild');
    const afterQuitInfo = gameProto.consortia.ConsortiaInfoMsg.decode(
      received.find((packet, index) => index >= quitStart && packet.code === 4138
        && packet.clientId === 88).body,
    );
    assert.equal(afterQuitInfo.isExist, false);
    const deletedGuildDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.equal(Number(deletedGuildDb.prepare('SELECT COUNT(*) AS count FROM local_guilds WHERE guild_id = 1').get().count), 0);
    assert.equal(Number(deletedGuildDb.prepare('SELECT COUNT(*) AS count FROM local_guild_members WHERE guild_id = 1').get().count), 0);
    deletedGuildDb.close();

    const acceptSeedDb = new DatabaseSync(databasePath);
    const pendingAccept = acceptSeedDb.prepare(`INSERT INTO local_guild_requests (
      guild_id, user_id, created_by, kind, created_at
    ) VALUES (2, ?, ?, 'invite', ?)`).run(userId, applicantId, Date.now());
    acceptSeedDb.close();
    from = received.length;
    sendGuildSetting(5143, {
      consortiaId: 2, applyId: Number(pendingAccept.lastInsertRowid), result: true,
    }, 90);
    responsePacket = await waitForResponse(from, 37, 90, 'player accepts a Guild invitation after leaving');
    const acceptedInvitation = gameProto.consortia.ConsortiaMsg.decode(responsePacket.body);
    assert.equal(Number(acceptedInvitation.applyId), Number(pendingAccept.lastInsertRowid));
    assert.equal(acceptedInvitation.result, true);
    const acceptCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    assert.ok(acceptCheckDb.prepare('SELECT 1 FROM local_guild_members WHERE guild_id = 2 AND user_id = ?')
      .get(userId), 'accepting an invitation persists Guild membership');
    assert.equal(acceptCheckDb.prepare('SELECT 1 FROM local_guild_requests WHERE request_id = ?')
      .get(Number(pendingAccept.lastInsertRowid)), undefined,
    'accepting an invitation removes the pending request');
    acceptCheckDb.close();

    from = received.length;
    sendEmptyGuildRequest(9689, 204);
    responsePacket = await waitForResponse(from, 454, 204, 'Guild Mission info snapshot');
    const initialMissionInfo = gameProto.consortia.AllTaskInfoMsg.decode(responsePacket.body);
    assert.ok(Number(initialMissionInfo.oneTask.taskId) > 0);
    assert.ok(Number(initialMissionInfo.oneTask.starNum) >= 1);
    let taskDb = new DatabaseSync(databasePath, { readOnly: true });
    let missionState = JSON.parse(taskDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state).guildMission;
    taskDb.close();
    assert.equal(Number(missionState.taskId), Number(initialMissionInfo.oneTask.taskId));

    from = received.length;
    const freeRefreshBody = Buffer.from(gameProto.consortia.TaskUpdateReqMsg.encode({ payType: 0 }).finish());
    socket.send(encodePacket(9691, 205, freeRefreshBody, txKey));
    responsePacket = await waitForResponse(from, 454, 205, 'free Guild Mission refresh');
    const refreshedMissionInfo = gameProto.consortia.AllTaskInfoMsg.decode(responsePacket.body);
    taskDb = new DatabaseSync(databasePath, { readOnly: true });
    missionState = JSON.parse(taskDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state).guildMission;
    taskDb.close();
    assert.equal(Number(missionState.refreshNum), 1);
    assert.equal(Number(refreshedMissionInfo.oneTask.refreshNum), 1);

    const starSeedDb = new DatabaseSync(databasePath);
    const starSeedState = JSON.parse(starSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    starSeedState.balens = 100;
    starSeedState.point = 100;
    starSeedState.guildMission = { ...starSeedState.guildMission, starNum: 1, status: 0, finishNum: 0 };
    starSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(starSeedState), userId);
    starSeedDb.close();
    from = received.length;
    const starUpgradeBody = Buffer.from(gameProto.consortia.TaskUpdateReqMsg.encode({ payType: 1 }).finish());
    socket.send(encodePacket(9692, 206, starUpgradeBody, txKey));
    responsePacket = await waitForResponse(from, 454, 206, 'paid Guild Mission star upgrade');
    const upgradedMissionInfo = gameProto.consortia.AllTaskInfoMsg.decode(responsePacket.body);
    taskDb = new DatabaseSync(databasePath, { readOnly: true });
    const upgradedMissionState = JSON.parse(taskDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    taskDb.close();
    assert.equal(Number(upgradedMissionInfo.oneTask.starNum), 2);
    assert.equal(Number(upgradedMissionState.guildMission.starNum), 2);
    assert.equal(Number(upgradedMissionState.balens), 60);

    const weeklyRewardSeedDb = new DatabaseSync(databasePath);
    upgradedMissionState.consortiaBuild = 0;
    upgradedMissionState.guildMission.weeklyScore = 1000;
    upgradedMissionState.guildMission.rewardStatus = 0;
    weeklyRewardSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(upgradedMissionState), userId);
    weeklyRewardSeedDb.close();
    from = received.length;
    const weeklyRewardBody = Buffer.from(gameProto.consortia.TaskRewardReqMsg.encode({ op: 2, index: 1 }).finish());
    socket.send(encodePacket(9690, 207, weeklyRewardBody, txKey));
    responsePacket = await waitForResponse(from, 454, 207, 'claim the first weekly Guild Mission reward');
    const weeklyRewardInfo = gameProto.consortia.AllTaskInfoMsg.decode(responsePacket.body);
    assert.ok(weeklyRewardInfo.rewardStatus.startsWith('1,'));
    taskDb = new DatabaseSync(databasePath, { readOnly: true });
    const claimedWeeklyState = JSON.parse(taskDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    taskDb.close();
    assert.equal(Number(claimedWeeklyState.consortiaBuild), 500);
    assert.equal(Number(claimedWeeklyState.guildMission.rewardStatus) & 1, 1);

    const dailyRewardSeedDb = new DatabaseSync(databasePath);
    const dailySeedState = JSON.parse(dailyRewardSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    dailySeedState.inventory = Array.isArray(dailySeedState.inventory) ? dailySeedState.inventory : [];
    dailySeedState.inventory = dailySeedState.inventory.filter((item) => Number(item.templateId) !== 3101061);
    dailySeedState.inventory.push({ templateId: 3101061, count: 5, pos: 1, bagType: 1, objectId: 0 });
    dailySeedState.guildMission = {
      ...dailySeedState.guildMission,
      taskId: 101,
      starNum: 1,
      status: 0,
      process: 0,
      startValue: 0,
      finishNum: 0,
      fixId: '1,2,101',
      rewardId: '201',
    };
    const dailyGuildMembership = dailyRewardSeedDb.prepare(
      'SELECT guild_id FROM local_guild_members WHERE user_id = ?',
    ).get(userId);
    assert.ok(dailyGuildMembership, 'daily mission claimant remains in a local Guild');
    const dailyGuildId = Number(dailyGuildMembership.guild_id);
    const dailyGuildBefore = dailyRewardSeedDb.prepare(
      'SELECT supply, wealth FROM local_guilds WHERE guild_id = ?',
    ).get(dailyGuildId);
    dailyRewardSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(dailySeedState), userId);
    dailyRewardSeedDb.close();
    from = received.length;
    const dailyRewardBody = Buffer.from(gameProto.consortia.TaskRewardReqMsg.encode({ op: 1 }).finish());
    socket.send(encodePacket(9690, 208, dailyRewardBody, txKey));
    responsePacket = await waitForResponse(from, 454, 208, 'claim a completed daily Guild Mission');
    const dailyRewardInfo = gameProto.consortia.AllTaskInfoMsg.decode(responsePacket.body);
    assert.notEqual(Number(dailyRewardInfo.oneTask.taskId), 101,
      'the completed task advances to the next daily task in the native snapshot');
    taskDb = new DatabaseSync(databasePath, { readOnly: true });
    const claimedDailyState = JSON.parse(taskDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    const guildAfterDaily = taskDb.prepare('SELECT supply, wealth FROM local_guilds WHERE guild_id = ?').get(dailyGuildId);
    taskDb.close();
    assert.equal(Number(claimedDailyState.guildMission.finishNum), 1);
    assert.notEqual(Number(claimedDailyState.guildMission.taskId), 101);
    assert.equal(Number(claimedDailyState.gold), Number(dailySeedState.gold) + 200000);
    assert.equal(Number(claimedDailyState.consortiaBuild), 1000);
    assert.equal(Number(claimedDailyState.guildMission.weeklyScore),
      Number(dailySeedState.guildMission.weeklyScore) + 25);
    assert.equal(Number(guildAfterDaily.supply), Number(dailyGuildBefore.supply) + 500);

    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    if (applicantSocket && applicantSocket.readyState !== WebSocket.CLOSED) applicantSocket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      const exited = await Promise.race([
        new Promise((resolve) => child.once('exit', () => resolve(true))),
        new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
      ]);
      if (!exited && child.exitCode === null) {
        child.kill('SIGKILL');
        await new Promise((resolve) => {
          if (child.exitCode !== null) return resolve();
          child.once('exit', resolve);
        });
      }
    }
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
