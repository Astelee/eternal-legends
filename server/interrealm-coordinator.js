'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createMithrilMineService } = require('./mithril-mine');
const { createSeasonPvpTeamService } = require('./season-pvp-teams');
const { createCrossRoomService } = require('./cross-room-service');
const { createInterRealmWorldChatService } = require('./interrealm-world-chat-service');

const CONFIG_FILE = path.resolve(process.env.WARTUNE_REALM_CONFIG_FILE || path.join(__dirname, 'realms.local.json'));
const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
const configuredCoordinator = config.coordinator || {};
const HOST = process.env.WARTUNE_COORDINATOR_HOST || configuredCoordinator.host || '127.0.0.1';
const configuredPort = Number(process.env.WARTUNE_COORDINATOR_PORT ?? configuredCoordinator.port);
const PORT = Number.isInteger(configuredPort) && configuredPort >= 0 && configuredPort <= 65535 ? configuredPort : 8900;
const REALM_TIMEOUT_MS = Math.max(2000, Number(configuredCoordinator.realmTimeoutMs) || 16000);
const HOST_ACK_TIMEOUT_MS = Math.max(1000, Number(configuredCoordinator.hostAckTimeoutMs) || 8000);
const HOST_START_TIMEOUT_MS = Math.max(HOST_ACK_TIMEOUT_MS, Number(configuredCoordinator.hostStartTimeoutMs) || 10000);
const QUEUE_TIMEOUT_MS = Math.max(HOST_START_TIMEOUT_MS, Number(configuredCoordinator.queueTimeoutMs) || 30000);
const SHUTDOWN_TOKEN = String(process.env.WARTUNE_COORDINATOR_SHUTDOWN_TOKEN || '');
const MAX_BODY_BYTES = 128 * 1024;
const MAX_RESULT_BYTES = 32 * 1024;
const MAX_GUILD_BATTLE_LANE_PLAYERS = 15;
const realms = Array.isArray(config.realms) ? config.realms : [];
const realmById = new Map(realms.map((realm) => [String(realm.id).toLowerCase(), realm]));
const groups = Array.isArray(config.groups) ? config.groups : [];

function parseTokenMap() {
  if (process.env.WARTUNE_COORDINATOR_REALM_TOKENS) {
    const parsed = JSON.parse(process.env.WARTUNE_COORDINATOR_REALM_TOKENS);
    return new Map(Object.entries(parsed).map(([id, token]) => [String(id).toLowerCase(), String(token || '')]));
  }
  const sharedToken = String(process.env.WARTUNE_INTERREALM_SECRET || '');
  return new Map(realms.map((realm) => [String(realm.id).toLowerCase(), sharedToken]));
}

const realmTokens = parseTokenMap();
if (!realms.length || realms.some((realm) => !realm.id || !realm.baseUrl || !Number.isFinite(Number(realm.priority)))) {
  throw new Error(`Invalid realm registry in ${CONFIG_FILE}`);
}
if (realms.some((realm) => (realmTokens.get(String(realm.id).toLowerCase()) || '').length < 24)) {
  throw new Error('Set a unique inter-realm token (24+ characters) for every configured realm.');
}

const DATA_FILE = path.resolve(process.env.WARTUNE_COORDINATOR_DATA_FILE || path.join(__dirname, 'data', 'interrealm.sqlite'));
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
const db = new DatabaseSync(DATA_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS realm_heartbeats (
    realm_id TEXT PRIMARY KEY,
    last_seen INTEGER NOT NULL,
    active_matches INTEGER NOT NULL DEFAULT 0,
    protocol_version INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS interrealm_matches (
    match_id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('regional','global')),
    group_id TEXT NOT NULL DEFAULT '',
    event_id TEXT NOT NULL DEFAULT '',
    source_realm_id TEXT NOT NULL,
    participant_realm_ids_json TEXT NOT NULL,
    candidate_realm_ids_json TEXT NOT NULL,
    failed_realm_ids_json TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL CHECK(state IN ('queued','assigned','accepted','running','completed','interrupted','cancelled')),
    assigned_realm_id TEXT NOT NULL DEFAULT '',
    lease_token TEXT NOT NULL DEFAULT '',
    lease_expires_at INTEGER NOT NULL DEFAULT 0,
    queue_expires_at INTEGER NOT NULL,
    result_json TEXT NOT NULL DEFAULT '',
    failure_reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER NOT NULL DEFAULT 0,
    completed_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE(source_realm_id, idempotency_key)
  );
  CREATE TABLE IF NOT EXISTS interrealm_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    realm_id TEXT NOT NULL DEFAULT '',
    event_name TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS interrealm_matches_state_expiry
    ON interrealm_matches(state, lease_expires_at, queue_expires_at);
  CREATE INDEX IF NOT EXISTS interrealm_events_match_time
    ON interrealm_events(match_id, event_id);
  CREATE TABLE IF NOT EXISTS interrealm_event_registrations (
    event_id TEXT NOT NULL,
    realm_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    registration_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, realm_id, entity_id)
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_registrations_event
    ON interrealm_event_registrations(event_id, updated_at);
  CREATE TABLE IF NOT EXISTS interrealm_event_battles (
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('active','completed')),
    red_realm_id TEXT NOT NULL,
    red_entity_id TEXT NOT NULL,
    blue_realm_id TEXT NOT NULL,
    blue_entity_id TEXT NOT NULL,
    start_time INTEGER NOT NULL,
    end_time INTEGER NOT NULL,
    red_score INTEGER NOT NULL DEFAULT 0,
    blue_score INTEGER NOT NULL DEFAULT 0,
    winner_camp INTEGER NOT NULL DEFAULT -1,
    completed_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_players (
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    realm_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    road INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, group_id, realm_id, player_id)
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_battle_players_battle
    ON interrealm_event_battle_players(event_id, group_id, realm_id, road);
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_presence (
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    realm_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    camp INTEGER NOT NULL DEFAULT 0,
    road INTEGER NOT NULL DEFAULT 0,
    pos_x INTEGER NOT NULL DEFAULT 0,
    pos_y INTEGER NOT NULL DEFAULT 0,
    player_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, group_id, realm_id, player_id)
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_battle_presence_fresh
    ON interrealm_event_battle_presence(event_id, group_id, updated_at);
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_towers (
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    road INTEGER NOT NULL,
    tower_id INTEGER NOT NULL,
    owner_camp INTEGER NOT NULL DEFAULT -1,
    owner_realm_id TEXT NOT NULL DEFAULT '',
    owner_player_id TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, group_id, road, tower_id)
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_battle_towers_owner
    ON interrealm_event_battle_towers(event_id, group_id, owner_camp);
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_score_clock (
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    last_score_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_contributions (
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    realm_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    points INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, group_id, realm_id, player_id, source_id)
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_battle_contributions_player
    ON interrealm_event_battle_contributions(event_id, group_id, realm_id, player_id);
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_attacks (
    attack_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    road INTEGER NOT NULL,
    attacker_realm_id TEXT NOT NULL,
    attacker_entity_id TEXT NOT NULL,
    attacker_player_id TEXT NOT NULL,
    attacker_camp INTEGER NOT NULL,
    attacker_json TEXT NOT NULL,
    target_realm_id TEXT NOT NULL,
    target_entity_id TEXT NOT NULL,
    target_player_id TEXT NOT NULL,
    target_camp INTEGER NOT NULL,
    target_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    delivered_at INTEGER NOT NULL DEFAULT 0,
    attacker_result INTEGER NOT NULL DEFAULT 0,
    completed_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_battle_attacks_pending
    ON interrealm_event_battle_attacks(event_id, group_id, target_realm_id, status, created_at);
  CREATE TABLE IF NOT EXISTS interrealm_event_battle_actions (
    action_id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    attack_id TEXT NOT NULL,
    action_index INTEGER NOT NULL,
    actor_player_id TEXT NOT NULL,
    packet_json TEXT NOT NULL,
    state_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    UNIQUE(attack_id, action_index)
  );
  CREATE INDEX IF NOT EXISTS interrealm_event_battle_actions_attack
    ON interrealm_event_battle_actions(event_id, group_id, attack_id, action_index);
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS interrealm_ranking_snapshots (
    realm_id TEXT PRIMARY KEY,
    updated_at INTEGER NOT NULL,
    snapshot_json TEXT NOT NULL
  );
`);

const mithrilMineService = createMithrilMineService({ db, realms, groups, configDir: path.join(__dirname, '..', 'res', 'release', 'config') });
const seasonPvpTeamService = createSeasonPvpTeamService({ db });
const crossRoomService = createCrossRoomService({ db });
const interRealmWorldChatService = createInterRealmWorldChatService({ db });

const eventBattleColumns = new Set(db.prepare('PRAGMA table_info(interrealm_event_battles)').all()
  .map((column) => String(column.name)));
if (!eventBattleColumns.has('winner_camp')) {
  db.exec('ALTER TABLE interrealm_event_battles ADD COLUMN winner_camp INTEGER NOT NULL DEFAULT -1');
}
if (!eventBattleColumns.has('completed_at')) {
  db.exec('ALTER TABLE interrealm_event_battles ADD COLUMN completed_at INTEGER NOT NULL DEFAULT 0');
}

const battleAttackColumns = new Set(db.prepare('PRAGMA table_info(interrealm_event_battle_attacks)').all()
  .map((column) => String(column.name)));
if (!battleAttackColumns.has('attacker_result')) {
  db.exec('ALTER TABLE interrealm_event_battle_attacks ADD COLUMN attacker_result INTEGER NOT NULL DEFAULT 0');
}
if (!battleAttackColumns.has('completed_at')) {
  db.exec('ALTER TABLE interrealm_event_battle_attacks ADD COLUMN completed_at INTEGER NOT NULL DEFAULT 0');
}

function recordGuildBattleContribution(eventId, groupId, realmId, playerId, sourceId, reason, points, now = Date.now()) {
  const score = Math.max(0, Math.min(1000000000, Math.floor(Number(points) || 0)));
  const source = String(sourceId || '').trim().slice(0, 120);
  const contributionReason = String(reason || '').trim().slice(0, 40);
  if (!eventId || !groupId || !realmId || !playerId || !source || !contributionReason || score < 1) return false;
  const result = db.prepare(`INSERT OR IGNORE INTO interrealm_event_battle_contributions
    (event_id,group_id,realm_id,player_id,source_id,reason,points,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(eventId, groupId, realmId, playerId, source, contributionReason, score, now);
  return Number(result.changes) > 0;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Expected a JSON request body.'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

function safeEqual(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ''));
  const right = Buffer.from(String(rightValue || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function authenticatedRealm(req) {
  const realmId = String(req.headers['x-wartune-realm'] || '').trim().toLowerCase();
  if (!realmById.has(realmId)) return null;
  const authorization = String(req.headers.authorization || '');
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  return safeEqual(token, realmTokens.get(realmId)) ? realmById.get(realmId) : null;
}

function recordEvent(matchId, realmId, eventName, details = {}) {
  db.prepare(`INSERT INTO interrealm_events (match_id, at, realm_id, event_name, details_json)
    VALUES (?, ?, ?, ?, ?)`).run(matchId, Date.now(), realmId || '', eventName, JSON.stringify(details));
}

function parseArray(raw) {
  try {
    const value = JSON.parse(raw || '[]');
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

function matchRow(matchId) {
  return db.prepare('SELECT * FROM interrealm_matches WHERE match_id = ?').get(matchId);
}

function realmOnline(realmId, now = Date.now()) {
  const row = db.prepare('SELECT last_seen FROM realm_heartbeats WHERE realm_id = ?').get(realmId);
  return Boolean(row && now - Number(row.last_seen) <= REALM_TIMEOUT_MS);
}

function hostCandidates(match) {
  const failed = new Set(parseArray(match.failed_realm_ids_json));
  return parseArray(match.candidate_realm_ids_json)
    .filter((id) => !failed.has(id) && realmOnline(id))
    .map((id) => realmById.get(id))
    .filter(Boolean)
    .sort((left, right) => Number(right.priority) - Number(left.priority)
      || Number(left.siteId) - Number(right.siteId)
      || String(left.id).localeCompare(String(right.id)));
}

function publicMatch(match, requesterRealmId, includeLease = false) {
  const host = realmById.get(String(match.assigned_realm_id || '').toLowerCase());
  const isParticipant = parseArray(match.participant_realm_ids_json).includes(requesterRealmId);
  const isSource = String(match.source_realm_id) === requesterRealmId;
  const isHost = String(match.assigned_realm_id) === requesterRealmId;
  const payload = {
    matchId: match.match_id,
    scope: match.scope,
    groupId: match.group_id || '',
    eventId: match.event_id || '',
    sourceRealmId: match.source_realm_id,
    participantRealmIds: parseArray(match.participant_realm_ids_json),
    state: match.state,
    hostRealmId: host ? host.id : '',
    hostName: host ? host.name : '',
    hostUrl: host ? host.baseUrl : '',
    priority: host ? Number(host.priority) : null,
    leaseExpiresAt: Number(match.lease_expires_at) || 0,
    queueExpiresAt: Number(match.queue_expires_at) || 0,
    createdAt: Number(match.created_at),
    updatedAt: Number(match.updated_at),
    startedAt: Number(match.started_at) || 0,
    completedAt: Number(match.completed_at) || 0,
    failureReason: match.failure_reason || '',
    result: match.result_json ? JSON.parse(match.result_json) : null,
  };
  if (includeLease && (isSource || isHost) && ['assigned', 'accepted'].includes(match.state)) {
    payload.leaseToken = match.lease_token;
  }
  if (!isParticipant && !isSource && !isHost) delete payload.participantRealmIds;
  return payload;
}

function tryAssignHost(matchId, now = Date.now()) {
  let match = matchRow(matchId);
  if (!match || match.state !== 'queued') return match;
  const host = hostCandidates(match)[0];
  if (!host) return match;
  const leaseToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now + HOST_ACK_TIMEOUT_MS;
  db.prepare(`UPDATE interrealm_matches SET state='assigned', assigned_realm_id=?, lease_token=?,
    lease_expires_at=?, failure_reason='', updated_at=? WHERE match_id=? AND state='queued'`)
    .run(host.id, leaseToken, expiresAt, now, matchId);
  match = matchRow(matchId);
  recordEvent(matchId, host.id, 'host-assigned', { priority: Number(host.priority), expiresAt });
  return match;
}

function markHostUnavailable(match, reason, now = Date.now()) {
  const failed = new Set(parseArray(match.failed_realm_ids_json));
  if (match.assigned_realm_id) failed.add(match.assigned_realm_id);
  db.prepare(`UPDATE interrealm_matches SET state='queued', assigned_realm_id='', lease_token='',
    lease_expires_at=0, failed_realm_ids_json=?, failure_reason=?, updated_at=? WHERE match_id=?`)
    .run(JSON.stringify([...failed]), String(reason || 'host-unavailable').slice(0, 80), now, match.match_id);
  recordEvent(match.match_id, match.assigned_realm_id, 'host-failed-over', { reason: String(reason || 'host-unavailable').slice(0, 80) });
  return tryAssignHost(match.match_id, now);
}

function validateParticipants(realm, body) {
  const scope = String(body.scope || '').toLowerCase();
  if (!['regional', 'global'].includes(scope)) return { error: 'scope must be regional or global.' };
  const participantRealmIds = [...new Set((Array.isArray(body.participantRealmIds) ? body.participantRealmIds : [])
    .map((id) => String(id || '').trim().toLowerCase()).filter(Boolean))];
  if (!participantRealmIds.length || participantRealmIds.length > 32) {
    return { error: 'Provide between 1 and 32 participant realm IDs.' };
  }
  if (!participantRealmIds.includes(String(realm.id).toLowerCase())) {
    return { error: 'The requesting realm must be a participant.' };
  }
  if (participantRealmIds.some((id) => !realmById.has(id))) return { error: 'A participant realm is not registered.' };
  const groupId = String(body.groupId || '').trim().toLowerCase();
  if (scope === 'regional') {
    const group = groups.find((entry) => String(entry.id).toLowerCase() === groupId
      && String(entry.scope || '').toLowerCase() === 'regional');
    if (!group) return { error: 'A configured regional group is required.' };
    const members = new Set((group.realmIds || []).map((id) => String(id).toLowerCase()));
    if (participantRealmIds.some((id) => !members.has(id))) return { error: 'Every participant must belong to the selected regional group.' };
  }
  return {
    scope,
    groupId: scope === 'regional' ? groupId : '',
    participantRealmIds,
    eventId: String(body.eventId || '').trim().slice(0, 100),
  };
}

function matchConflict(res, message, status = 409) {
  return sendJson(res, status, { ok: false, error: message });
}

function handleHeartbeat(req, res, url, realm) {
  const realmId = decodeURIComponent(url.pathname.slice('/v1/realms/'.length, -'/heartbeat'.length)).toLowerCase();
  if (realmId !== String(realm.id).toLowerCase()) return matchConflict(res, 'A realm can only heartbeat as its authenticated identity.', 403);
  const now = Date.now();
  db.prepare(`INSERT INTO realm_heartbeats (realm_id, last_seen, active_matches, protocol_version)
    VALUES (?, ?, 0, 1) ON CONFLICT(realm_id) DO UPDATE SET last_seen=excluded.last_seen`)
    .run(realmId, now);
  processQueuedMatches(now);
  return sendJson(res, 200, { ok: true, realmId, at: now, realmTimeoutMs: REALM_TIMEOUT_MS });
}

async function handleMatchRoute(req, res, url, realm) {
  const segments = url.pathname.split('/').filter(Boolean);
  const matchId = segments[2] || '';
  const action = segments[3] || '';
  if (!matchId) return matchConflict(res, 'A match ID is required.', 400);

  if (req.method === 'GET' && !action) {
    const match = matchRow(matchId);
    if (!match) return matchConflict(res, 'Match not found.', 404);
    const participantIds = parseArray(match.participant_realm_ids_json);
    if (realm.id !== match.source_realm_id && realm.id !== match.assigned_realm_id && !participantIds.includes(realm.id)) {
      return matchConflict(res, 'This realm is not part of the match.', 403);
    }
    return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id, true) });
  }

  if (req.method !== 'POST') return matchConflict(res, 'Unsupported match operation.', 405);
  const body = await readJson(req);
  let match = matchRow(matchId);
  if (!match) return matchConflict(res, 'Match not found.', 404);

  if (action === 'claim') {
    if (realm.id !== match.assigned_realm_id) return matchConflict(res, 'This realm is not the selected host.', 403);
    if (!safeEqual(body.leaseToken, match.lease_token)) return matchConflict(res, 'The host lease token is invalid.', 403);
    if (match.state === 'accepted') return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id, true), duplicate: true });
    if (match.state !== 'assigned') return matchConflict(res, `A ${match.state} match cannot be claimed.`);
    if (Number(match.lease_expires_at) <= Date.now()) {
      match = markHostUnavailable(match, 'host-ack-timeout');
      return sendJson(res, 409, { ok: false, error: 'The host lease expired.', match: publicMatch(match, realm.id, true) });
    }
    const now = Date.now();
    db.prepare(`UPDATE interrealm_matches SET state='accepted', lease_expires_at=?, updated_at=?
      WHERE match_id=? AND state='assigned'`).run(now + HOST_START_TIMEOUT_MS, now, matchId);
    match = matchRow(matchId);
    recordEvent(matchId, realm.id, 'host-accepted', { expiresAt: Number(match.lease_expires_at) });
    return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id, true) });
  }

  if (action === 'start') {
    if (realm.id !== match.assigned_realm_id) return matchConflict(res, 'Only the selected host may start the fight.', 403);
    if (!safeEqual(body.leaseToken, match.lease_token)) return matchConflict(res, 'The host lease token is invalid.', 403);
    if (match.state === 'running') return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id), duplicate: true });
    if (match.state !== 'accepted') return matchConflict(res, `A ${match.state} match cannot start.`);
    if (Number(match.lease_expires_at) <= Date.now()) {
      match = markHostUnavailable(match, 'host-start-timeout');
      return sendJson(res, 409, { ok: false, error: 'The host did not start the fight in time.', match: publicMatch(match, realm.id, true) });
    }
    const now = Date.now();
    db.prepare(`UPDATE interrealm_matches SET state='running', lease_expires_at=0, started_at=?, updated_at=?
      WHERE match_id=? AND state='accepted'`).run(now, now, matchId);
    match = matchRow(matchId);
    recordEvent(matchId, realm.id, 'fight-started');
    return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id) });
  }

  if (action === 'fail') {
    if (realm.id !== match.assigned_realm_id) return matchConflict(res, 'Only the assigned host may report a host failure.', 403);
    if (!safeEqual(body.leaseToken, match.lease_token)) return matchConflict(res, 'The host lease token is invalid.', 403);
    const reason = String(body.reason || 'host-failed').trim().slice(0, 80) || 'host-failed';
    if (['assigned', 'accepted'].includes(match.state)) {
      match = markHostUnavailable(match, reason);
      return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id, true) });
    }
    if (match.state === 'running') {
      const now = Date.now();
      db.prepare(`UPDATE interrealm_matches SET state='interrupted', failure_reason=?, updated_at=? WHERE match_id=? AND state='running'`)
        .run(reason, now, matchId);
      match = matchRow(matchId);
      recordEvent(matchId, realm.id, 'fight-interrupted', { reason });
      return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id) });
    }
    if (match.state === 'interrupted') return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id), duplicate: true });
    return matchConflict(res, `A ${match.state} match cannot fail over.`);
  }

  if (action === 'complete') {
    if (realm.id !== match.assigned_realm_id) return matchConflict(res, 'Only the selected host may report the result.', 403);
    if (!safeEqual(body.leaseToken, match.lease_token)) return matchConflict(res, 'The host lease token is invalid.', 403);
    if (match.state === 'completed') return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id), duplicate: true });
    if (match.state !== 'running') return matchConflict(res, `A ${match.state} match cannot be completed.`);
    const resultJson = JSON.stringify(body.result === undefined ? {} : body.result);
    if (Buffer.byteLength(resultJson) > MAX_RESULT_BYTES) return matchConflict(res, 'The result summary is too large.', 413);
    const now = Date.now();
    db.prepare(`UPDATE interrealm_matches SET state='completed', result_json=?, completed_at=?, updated_at=?
      WHERE match_id=? AND state='running'`).run(resultJson, now, now, matchId);
    match = matchRow(matchId);
    recordEvent(matchId, realm.id, 'fight-completed', { resultBytes: Buffer.byteLength(resultJson) });
    return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id) });
  }

  if (action === 'cancel') {
    if (realm.id !== match.source_realm_id) return matchConflict(res, 'Only the requesting realm may cancel before the fight starts.', 403);
    if (!['queued', 'assigned', 'accepted'].includes(match.state)) return matchConflict(res, `A ${match.state} match cannot be cancelled.`);
    const now = Date.now();
    const reason = String(body.reason || 'cancelled-by-source').trim().slice(0, 80);
    db.prepare(`UPDATE interrealm_matches SET state='cancelled', lease_token='', lease_expires_at=0,
      failure_reason=?, updated_at=? WHERE match_id=?`).run(reason, now, matchId);
    match = matchRow(matchId);
    recordEvent(matchId, realm.id, 'match-cancelled', { reason });
    return sendJson(res, 200, { ok: true, match: publicMatch(match, realm.id) });
  }

  return matchConflict(res, 'Unknown match operation.', 404);
}

async function handleEventRegistrationRoute(req, res, url, realm) {
  const segments = url.pathname.split('/').filter(Boolean);
  const eventId = String(segments[2] || '').trim().slice(0, 100);
  const entityId = String(segments[4] || '').trim().slice(0, 100);
  const requestedGroupId = String(url.searchParams.get('groupId') || '').trim().toLowerCase();
  const pairMatch = requestedGroupId.match(/^(.+?)(?::pair-(\d+))?$/);
  const groupId = pairMatch ? pairMatch[1] : '';
  const battlePairNumber = pairMatch && pairMatch[2] ? Math.floor(Number(pairMatch[2])) : 1;
  const battleGroupId = battlePairNumber > 1 ? `${groupId}:pair-${battlePairNumber}` : groupId;
  const group = groups.find((entry) => String(entry.id).toLowerCase() === groupId
    && String(entry.scope || '').toLowerCase() === 'regional');
  if (!eventId || !group || !Number.isInteger(battlePairNumber)
    || battlePairNumber < 1 || battlePairNumber > 32) {
    return matchConflict(res, 'A valid event ID, regional group, and Guild Battle pair are required.', 400);
  }
  const groupRealmIds = [...new Set((group.realmIds || []).map((id) => String(id).toLowerCase()))];
  if (!groupRealmIds.includes(String(realm.id).toLowerCase())) {
    return matchConflict(res, 'This realm is not part of the event group.', 403);
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'start' && req.method === 'POST') {
    const now = Date.now();
    let battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (battle) {
      battle = finalizeGuildBattleIfDue(eventId, battleGroupId, now) || battle;
      if (battle.state === 'completed') {
        return sendJson(res, 200, { ok: true, battle: publicEventBattle(battle), completed: true });
      }
    }
    if (battle && battle.state === 'active' && Number(battle.end_time) > now) {
      return sendJson(res, 200, { ok: true, battle: publicEventBattle(battle) });
    }
    const placeholders = groupRealmIds.map(() => '?').join(',');
    const registrations = db.prepare(`SELECT event_id,realm_id,entity_id,display_name,registration_json,created_at
      FROM interrealm_event_registrations WHERE event_id=? AND realm_id IN (${placeholders})
      ORDER BY created_at,realm_id,entity_id`).all(eventId, ...groupRealmIds);
    const pairOffset = (battlePairNumber - 1) * 2;
    const [red, blue] = registrations.slice(pairOffset, pairOffset + 2);
    if (!red || !blue) return matchConflict(res, 'This Guild Battle pair is waiting for both registered guilds.', 409);
    const configuredEntryLead = Number(config.guildBattleEntryLeadMs);
    const entryLead = Number.isFinite(configuredEntryLead)
      ? Math.max(0, configuredEntryLead) : 5 * 60 * 1000;
    const configuredDuration = Number(config.guildBattleDurationMs);
    const duration = Math.max(60000, Number.isFinite(configuredDuration) && configuredDuration > 0
      ? configuredDuration : 20 * 60 * 1000);
    const baseBattle = battlePairNumber > 1
      ? db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
        .get(eventId, groupId)
      : null;
    const inheritActiveWindow = !battle && baseBattle && baseBattle.state === 'active'
      && Number(baseBattle.end_time) > now;
    const startTime = inheritActiveWindow ? Number(baseBattle.start_time) : now + entryLead;
    const endTime = inheritActiveWindow ? Number(baseBattle.end_time) : startTime + duration;
    db.exec('BEGIN IMMEDIATE');
    try {
      const latest = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
        .get(eventId, battleGroupId);
      if (latest && (latest.state === 'completed' || Number(latest.end_time) <= Date.now())) {
        db.exec('COMMIT');
        battle = finalizeGuildBattleIfDue(eventId, battleGroupId) || latest;
        return sendJson(res, 200, { ok: true, battle: publicEventBattle(battle), completed: true });
      }
      if (latest && latest.state === 'active' && Number(latest.end_time) > Date.now()) {
        db.exec('COMMIT');
        return sendJson(res, 200, { ok: true, battle: publicEventBattle(latest) });
      }
      if (latest) {
        db.prepare(`UPDATE interrealm_event_battles SET state='active',start_time=?,end_time=?,
          red_realm_id=?,red_entity_id=?,blue_realm_id=?,blue_entity_id=?,
          red_score=0,blue_score=0,updated_at=? WHERE event_id=? AND group_id=?`)
          .run(startTime, endTime, red.realm_id, red.entity_id, blue.realm_id, blue.entity_id, now, eventId, battleGroupId);
      } else {
        db.prepare(`INSERT INTO interrealm_event_battles
          (event_id,group_id,state,red_realm_id,red_entity_id,blue_realm_id,blue_entity_id,
           start_time,end_time,red_score,blue_score,created_at,updated_at)
          VALUES (?,?,'active',?,?,?,?,?,?,?,?,?,?)`)
          .run(eventId, battleGroupId, red.realm_id, red.entity_id, blue.realm_id, blue.entity_id,
            startTime, endTime, 0, 0, now, now);
      }
      // A new phase keeps registrations and historical join rows, but starts
      // with no live lane occupants so the five-minute prep window is clean.
      db.prepare(`DELETE FROM interrealm_event_battle_presence WHERE event_id=? AND group_id=?`)
        .run(eventId, battleGroupId);
      db.prepare(`DELETE FROM interrealm_event_battle_towers WHERE event_id=? AND group_id=?`)
        .run(eventId, battleGroupId);
      db.prepare(`DELETE FROM interrealm_event_battle_actions WHERE event_id=? AND group_id=?`)
        .run(eventId, battleGroupId);
      db.prepare(`DELETE FROM interrealm_event_battle_attacks WHERE event_id=? AND group_id=?`)
        .run(eventId, battleGroupId);
      db.prepare(`DELETE FROM interrealm_event_battle_contributions WHERE event_id=? AND group_id=?`)
        .run(eventId, battleGroupId);
      db.prepare(`INSERT INTO interrealm_event_battle_score_clock (event_id,group_id,last_score_at)
        VALUES (?,?,?) ON CONFLICT(event_id,group_id) DO UPDATE SET last_score_at=excluded.last_score_at`)
        .run(eventId, battleGroupId, startTime);
      if (battlePairNumber > 1 && !battle && inheritActiveWindow) {
        db.prepare(`INSERT OR IGNORE INTO interrealm_event_battle_players
          (event_id,group_id,realm_id,entity_id,player_id,player_name,road,joined_at,updated_at)
          SELECT event_id,?,realm_id,entity_id,player_id,player_name,road,joined_at,updated_at
          FROM interrealm_event_battle_players WHERE event_id=? AND group_id=? AND entity_id IN (?,?)`)
          .run(battleGroupId, eventId, groupId, red.entity_id, blue.entity_id);
        db.prepare(`INSERT OR IGNORE INTO interrealm_event_battle_presence
          (event_id,group_id,realm_id,entity_id,player_id,player_name,camp,road,pos_x,pos_y,player_json,updated_at)
          SELECT event_id,?,realm_id,entity_id,player_id,player_name,
            CASE WHEN entity_id=? THEN 0 ELSE 1 END,road,pos_x,pos_y,player_json,updated_at
          FROM interrealm_event_battle_presence WHERE event_id=? AND group_id=? AND entity_id IN (?,?)`)
          .run(battleGroupId, red.entity_id, eventId, groupId, red.entity_id, blue.entity_id);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    return sendJson(res, 200, { ok: true, battle: publicEventBattle(battle), restarted: true });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'state' && req.method === 'GET') {
    const battle = finalizeGuildBattleIfDue(eventId, battleGroupId);
    return sendJson(res, 200, { ok: true, battle: battle ? publicEventBattle(battle) : null });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'players' && req.method === 'GET') {
    const battle = db.prepare(`SELECT red_entity_id AS redEntityId,blue_entity_id AS blueEntityId
      FROM interrealm_event_battles WHERE event_id=? AND group_id=?`).get(eventId, battleGroupId);
    if (!battle) return sendJson(res, 200, { ok: true, players: [] });
    const players = db.prepare(`SELECT player.realm_id AS realmId,player.entity_id AS entityId,
      player.player_id AS playerId,player.player_name AS playerName,player.road,player.joined_at AS joinedAt,
      COALESCE((SELECT SUM(contribution.points) FROM interrealm_event_battle_contributions contribution
        WHERE contribution.event_id=player.event_id AND contribution.group_id=player.group_id
          AND contribution.realm_id=player.realm_id AND contribution.player_id=player.player_id),0) AS score
      FROM interrealm_event_battle_players player
      WHERE player.event_id=? AND player.group_id=? AND player.entity_id IN (?,?)
      ORDER BY player.joined_at,player.realm_id,player.player_id`)
      .all(eventId, battleGroupId, battle.redEntityId, battle.blueEntityId);
    return sendJson(res, 200, { ok: true, players: players.map((player) => ({
      ...player,
      road: Number(player.road) || 0,
      joinedAt: Number(player.joinedAt) || 0,
      score: Number(player.score) || 0,
    })) });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'towers' && req.method === 'GET') {
    tickGuildBattleScoring(eventId, battleGroupId);
    const road = Math.floor(Number(url.searchParams.get('road')));
    if (!Number.isInteger(road) || road < 0 || road > 2) {
      return matchConflict(res, 'Choose Top, Mid, or Bot Lane.', 400);
    }
    const towerIds = [...new Set(String(url.searchParams.get('towerIds') || '')
      .split(',').map((value) => Math.floor(Number(value))).filter((id) => id > 0))].slice(0, 20);
    const battle = db.prepare('SELECT state,end_time FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (!battle || battle.state !== 'active' || Number(battle.end_time) <= Date.now()) {
      return sendJson(res, 200, { ok: true, towers: [] });
    }
    const seedTower = db.prepare(`INSERT OR IGNORE INTO interrealm_event_battle_towers
      (event_id,group_id,road,tower_id,owner_camp,updated_at) VALUES (?,?,?,?, -1,?)`);
    for (const towerId of towerIds) seedTower.run(eventId, battleGroupId, road, towerId, Date.now());
    const towers = db.prepare(`SELECT road,tower_id AS towerId,owner_camp AS ownerCamp,
      owner_realm_id AS ownerRealmId,owner_player_id AS ownerPlayerId,updated_at AS updatedAt
      FROM interrealm_event_battle_towers WHERE event_id=? AND group_id=? AND road=? ORDER BY tower_id`)
      .all(eventId, battleGroupId, road).map((row) => ({
        ...row,
        road: Number(row.road),
        towerId: Number(row.towerId),
        ownerCamp: Number(row.ownerCamp),
        updatedAt: Number(row.updatedAt),
      }));
    return sendJson(res, 200, { ok: true, towers });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'towers' && req.method === 'POST') {
    const body = await readJson(req);
    const now = Date.now();
    const road = Math.floor(Number(body.road));
    const towerId = Math.floor(Number(body.towerId));
    const entityId = String(body.entityId || '').trim().slice(0, 100);
    const playerId = String(body.playerId || '').trim().slice(0, 100);
    const towerX = Math.floor(Number(body.towerX));
    const towerY = Math.floor(Number(body.towerY));
    const battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (!battle || battle.state !== 'active' || Number(battle.end_time) <= now
      || Number(battle.start_time) > now) return matchConflict(res, 'Guild Battle combat is not active.', 409);
    if (!Number.isInteger(road) || road < 0 || road > 2 || !(towerId > 0)
      || !entityId || !playerId || !Number.isInteger(towerX) || !Number.isInteger(towerY)) {
      return matchConflict(res, 'The tower capture request is invalid.', 400);
    }
    const joined = db.prepare(`SELECT 1 AS found FROM interrealm_event_battle_players
      WHERE event_id=? AND group_id=? AND realm_id=? AND entity_id=? AND player_id=?`)
      .get(eventId, battleGroupId, realm.id, entityId, playerId);
    if (![battle.red_entity_id, battle.blue_entity_id].includes(entityId)) {
      return matchConflict(res, 'This character belongs to another Guild Battle pair.', 403);
    }
    if (!joined) return matchConflict(res, 'Only joined Guild Battle players can occupy a tower.', 403);
    const presence = db.prepare(`SELECT camp,pos_x AS x,pos_y AS y FROM interrealm_event_battle_presence
      WHERE event_id=? AND group_id=? AND realm_id=? AND entity_id=? AND player_id=? AND road=? AND updated_at>=?`)
      .get(eventId, battleGroupId, realm.id, entityId, playerId, road, now - 5000);
    if (!presence || Math.hypot(Number(presence.x) - towerX, Number(presence.y) - towerY) > 300) {
      return matchConflict(res, 'Move beside the tower to occupy it.', 409);
    }
    const newOwnerCamp = Number(presence.camp) === 1 ? 1 : 0;
    const previousTower = db.prepare(`SELECT owner_camp AS ownerCamp,owner_player_id AS ownerPlayerId
      FROM interrealm_event_battle_towers WHERE event_id=? AND group_id=? AND road=? AND tower_id=?`)
      .get(eventId, battleGroupId, road, towerId);
    db.prepare(`INSERT INTO interrealm_event_battle_towers
      (event_id,group_id,road,tower_id,owner_camp,owner_realm_id,owner_player_id,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(event_id,group_id,road,tower_id) DO UPDATE SET
      owner_camp=excluded.owner_camp,owner_realm_id=excluded.owner_realm_id,
      owner_player_id=excluded.owner_player_id,updated_at=excluded.updated_at`)
      .run(eventId, battleGroupId, road, towerId, newOwnerCamp, realm.id, playerId, now);
    const capturedFromOtherCamp = !previousTower || Number(previousTower.ownerCamp) !== newOwnerCamp;
    if (capturedFromOtherCamp) recordGuildBattleContribution(
      eventId, battleGroupId, realm.id, playerId, `tower:${road}:${towerId}:${now}`, 'tower-capture', 1, now,
    );
    const towers = db.prepare(`SELECT road,tower_id AS towerId,owner_camp AS ownerCamp,
      owner_realm_id AS ownerRealmId,owner_player_id AS ownerPlayerId,updated_at AS updatedAt
      FROM interrealm_event_battle_towers WHERE event_id=? AND group_id=? AND road=? ORDER BY tower_id`)
      .all(eventId, battleGroupId, road).map((row) => ({
        ...row,
        road: Number(row.road),
        towerId: Number(row.towerId),
        ownerCamp: Number(row.ownerCamp),
        updatedAt: Number(row.updatedAt),
      }));
    return sendJson(res, 200, { ok: true, towers, battle: publicEventBattle(battle) });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'attacks' && req.method === 'POST') {
    const body = await readJson(req);
    const now = Date.now();
    const targetPlayerId = String(body.targetPlayerId || '').trim().slice(0, 100);
    const targetServerName = String(body.targetServerName || '').trim().toLowerCase();
    const battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (!battle || battle.state !== 'active' || Number(battle.end_time) <= now
      || Number(battle.start_time) > now) return matchConflict(res, 'Guild Battle combat is not active.', 409);
    if (!targetPlayerId || !targetServerName) return matchConflict(res, 'Choose an opposing player to attack.', 400);
    const attackerRows = db.prepare(`SELECT * FROM interrealm_event_battle_presence
      WHERE event_id=? AND group_id=? AND realm_id=? AND updated_at>=? ORDER BY updated_at DESC`)
      .all(eventId, battleGroupId, realm.id, now - 5000);
    const attackerRow = attackerRows.find((row) =>
      String(row.player_id) === String(body.attackerPlayerId || ''));
    if (!attackerRow) return matchConflict(res, 'Join the battlefield before attacking.', 403);
    let attackerPlayer;
    try { attackerPlayer = JSON.parse(attackerRow.player_json || '{}'); } catch { attackerPlayer = null; }
    const targetRows = db.prepare(`SELECT * FROM interrealm_event_battle_presence
      WHERE event_id=? AND group_id=? AND updated_at>=? ORDER BY updated_at DESC`)
      .all(eventId, battleGroupId, now - 5000);
    const targetRow = targetRows.find((row) => {
      if (Number(row.road) !== Number(attackerRow.road)) return false;
      try {
        const player = JSON.parse(row.player_json || '{}');
        const playerId = String(player.playerId || player.armyId || '');
        return playerId === targetPlayerId
          && (String(player.serverName || row.realm_id).toLowerCase() === targetServerName
            || String(row.realm_id).toLowerCase() === targetServerName);
      } catch { return false; }
    });
    if (!attackerPlayer || !targetRow || Number(targetRow.camp) === Number(attackerRow.camp)) {
      return matchConflict(res, 'That player is not an opposing Guild Battle participant in this lane.', 403);
    }
    const previousAttack = db.prepare(`SELECT created_at FROM interrealm_event_battle_attacks
      WHERE event_id=? AND group_id=? AND attacker_realm_id=? AND attacker_player_id=?
      ORDER BY created_at DESC LIMIT 1`).get(eventId, battleGroupId, realm.id, attackerRow.player_id);
    if (previousAttack && now - Number(previousAttack.created_at) < 3000) {
      return matchConflict(res, 'Wait briefly before attacking again.', 429);
    }
    let targetPlayer;
    try { targetPlayer = JSON.parse(targetRow.player_json || '{}'); } catch { targetPlayer = null; }
    if (!targetPlayer) return matchConflict(res, 'The opposing character profile is unavailable.', 409);
    const attackId = crypto.randomUUID();
    db.prepare(`INSERT INTO interrealm_event_battle_attacks
      (attack_id,event_id,group_id,road,attacker_realm_id,attacker_entity_id,attacker_player_id,
       attacker_camp,attacker_json,target_realm_id,target_entity_id,target_player_id,target_camp,target_json,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)`)
      .run(attackId, eventId, battleGroupId, Number(attackerRow.road), realm.id, attackerRow.entity_id,
        attackerRow.player_id, Number(attackerRow.camp), JSON.stringify(attackerPlayer), targetRow.realm_id,
        targetRow.entity_id, targetRow.player_id, Number(targetRow.camp), JSON.stringify(targetPlayer), now);
    return sendJson(res, 200, {
      ok: true,
      attack: {
        attackId,
        road: Number(attackerRow.road),
        attackerRealmId: realm.id,
        attackerEntityId: attackerRow.entity_id,
        attackerPlayerId: attackerRow.player_id,
        attackerCamp: Number(attackerRow.camp),
        attacker: attackerPlayer,
        targetRealmId: targetRow.realm_id,
        targetEntityId: targetRow.entity_id,
        targetPlayerId: targetRow.player_id,
        targetCamp: Number(targetRow.camp),
        target: targetPlayer,
      },
    });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'attacks' && req.method === 'GET') {
    const now = Date.now();
    const pending = db.prepare(`SELECT * FROM interrealm_event_battle_attacks
      WHERE event_id=? AND group_id=? AND target_realm_id=? AND status='pending' AND created_at>=?
      ORDER BY created_at LIMIT 20`).all(eventId, battleGroupId, realm.id, now - 10000);
    if (pending.length) {
      const deliveredAt = Date.now();
      db.prepare(`UPDATE interrealm_event_battle_attacks SET status='delivered',delivered_at=?
        WHERE attack_id IN (${pending.map(() => '?').join(',')})`).run(deliveredAt, ...pending.map((row) => row.attack_id));
    }
    return sendJson(res, 200, { ok: true, attacks: pending.map((row) => ({
      attackId: row.attack_id,
      road: Number(row.road),
      attackerRealmId: row.attacker_realm_id,
      attackerEntityId: row.attacker_entity_id,
      attackerPlayerId: row.attacker_player_id,
      attackerCamp: Number(row.attacker_camp),
      attacker: JSON.parse(row.attacker_json || '{}'),
      targetRealmId: row.target_realm_id,
      targetEntityId: row.target_entity_id,
      targetPlayerId: row.target_player_id,
      targetCamp: Number(row.target_camp),
      target: JSON.parse(row.target_json || '{}'),
      attackerResult: Number(row.attacker_result) || 0,
      completedAt: Number(row.completed_at) || 0,
    })) });
  }
  if (segments.length === 7 && segments[3] === 'battle' && segments[4] === 'attacks'
    && segments[6] === 'actions' && req.method === 'GET') {
    const attackId = String(segments[5] || '').trim().slice(0, 80);
    const attack = db.prepare(`SELECT attacker_realm_id,target_realm_id FROM interrealm_event_battle_attacks
      WHERE attack_id=? AND event_id=? AND group_id=?`).get(attackId, eventId, battleGroupId);
    if (!attack) return matchConflict(res, 'The Guild Battle attack no longer exists.', 404);
    if (![attack.attacker_realm_id, attack.target_realm_id].includes(realm.id)) {
      return matchConflict(res, 'This realm is not part of that fight.', 403);
    }
    const afterIndex = Math.floor(Number(url.searchParams.get('afterIndex')));
    if (!Number.isInteger(afterIndex) || afterIndex < -1) {
      return matchConflict(res, 'The Guild Battle action cursor is invalid.', 400);
    }
    const actions = db.prepare(`SELECT action_id AS actionId,action_index AS actionIndex,
      actor_player_id AS actorPlayerId,packet_json AS packetJson,state_json AS stateJson,created_at AS createdAt
      FROM interrealm_event_battle_actions WHERE event_id=? AND group_id=? AND attack_id=?
        AND action_index>? ORDER BY action_index LIMIT 20`)
      .all(eventId, battleGroupId, attackId, afterIndex).map((row) => ({
        actionId: Number(row.actionId),
        actionIndex: Number(row.actionIndex),
        actorPlayerId: String(row.actorPlayerId),
        packet: JSON.parse(row.packetJson || '{}'),
        state: JSON.parse(row.stateJson || '{}'),
        createdAt: Number(row.createdAt),
      }));
    return sendJson(res, 200, { ok: true, attackId, actions });
  }
  if (segments.length === 7 && segments[3] === 'battle' && segments[4] === 'attacks'
    && segments[6] === 'actions' && req.method === 'POST') {
    const attackId = String(segments[5] || '').trim().slice(0, 80);
    const body = await readJson(req);
    const playerId = String(body.playerId || '').trim().slice(0, 100);
    const actionIndex = Math.floor(Number(body.actionIndex));
    const packet = body.packet && typeof body.packet === 'object' && !Array.isArray(body.packet)
      ? body.packet : null;
    const state = body.state && typeof body.state === 'object' && !Array.isArray(body.state)
      ? body.state : {};
    if (!attackId || !playerId || !Number.isInteger(actionIndex) || actionIndex < 0 || !packet) {
      return matchConflict(res, 'The Guild Battle action is invalid.', 400);
    }
    const packetJson = JSON.stringify(packet);
    const stateJson = JSON.stringify(state);
    if (Buffer.byteLength(packetJson) > 16 * 1024 || Buffer.byteLength(stateJson) > 16 * 1024) {
      return matchConflict(res, 'The Guild Battle action exceeds the size limit.', 413);
    }
    const attack = db.prepare(`SELECT * FROM interrealm_event_battle_attacks
      WHERE attack_id=? AND event_id=? AND group_id=?`).get(attackId, eventId, battleGroupId);
    if (!attack) return matchConflict(res, 'The Guild Battle attack no longer exists.', 404);
    const isAttacker = realm.id === attack.attacker_realm_id && playerId === attack.attacker_player_id;
    const isTarget = realm.id === attack.target_realm_id && playerId === attack.target_player_id;
    if (!isAttacker && !isTarget) return matchConflict(res, 'This character is not part of that fight.', 403);
    if (Number(attack.attacker_result) !== 0) return matchConflict(res, 'That Guild Battle fight has ended.', 409);
    const existing = db.prepare(`SELECT action_id AS actionId,actor_player_id AS actorPlayerId
      FROM interrealm_event_battle_actions WHERE attack_id=? AND action_index=?`)
      .get(attackId, actionIndex);
    if (existing) {
      if (String(existing.actorPlayerId) !== playerId) {
        return matchConflict(res, 'Another character already submitted this Guild Battle turn.', 409);
      }
      return sendJson(res, 200, { ok: true, attackId, actionId: Number(existing.actionId), actionIndex, duplicate: true });
    }
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      const latest = db.prepare(`SELECT action_index AS actionIndex,actor_player_id AS actorPlayerId,
          packet_json AS packetJson
        FROM interrealm_event_battle_actions WHERE attack_id=? ORDER BY action_index DESC LIMIT 1`)
        .get(attackId);
      const expectedIndex = latest ? Number(latest.actionIndex) + 1 : 0;
      let expectedPlayerId = attack.attacker_player_id;
      if (latest) {
        let previousPacket = {};
        try { previousPacket = JSON.parse(String(latest.packetJson || '{}')); } catch {}
        const hasGuardFollowup = Boolean(previousPacket.guardFollowup && !previousPacket.guardAction);
        expectedPlayerId = hasGuardFollowup
          ? String(latest.actorPlayerId || '')
          : String(latest.actorPlayerId || '') === String(attack.attacker_player_id)
            ? attack.target_player_id : attack.attacker_player_id;
      }
      if (actionIndex !== expectedIndex || playerId !== expectedPlayerId) {
        db.exec('ROLLBACK');
        return matchConflict(res, 'It is not this character’s turn in the shared Guild Battle fight.', 409);
      }
      const inserted = db.prepare(`INSERT INTO interrealm_event_battle_actions
        (event_id,group_id,attack_id,action_index,actor_player_id,packet_json,state_json,created_at)
        VALUES (?,?,?,?,?,?,?,?)`)
        .run(eventId, battleGroupId, attackId, actionIndex, playerId, packetJson, stateJson, now);
      const damagePoints = Math.min(1000000000, (Array.isArray(packet.damages) ? packet.damages : [])
        .reduce((total, damage) => {
          if (!damage || damage.isHarmful === false) return total;
          const value = Math.max(0, Math.floor(Number(damage.damageValue) || 0));
          return Math.min(1000000000, total + value);
        }, 0));
      if (damagePoints > 0) recordGuildBattleContribution(eventId, battleGroupId, realm.id, playerId,
        `pvp-damage:${attackId}:${actionIndex}`, 'pvp-damage', damagePoints, now);
      db.exec('COMMIT');
      return sendJson(res, 200, { ok: true, attackId, actionId: Number(inserted.lastInsertRowid), actionIndex });
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }
  if (segments.length === 7 && segments[3] === 'battle' && segments[4] === 'attacks'
    && segments[6] === 'result' && req.method === 'POST') {
    const attackId = String(segments[5] || '').trim().slice(0, 80);
    const body = await readJson(req);
    const localPlayerId = String(body.playerId || '').trim().slice(0, 100);
    const localResult = Math.floor(Number(body.result));
    if (!attackId || !localPlayerId || ![1, 2].includes(localResult)) {
      return matchConflict(res, 'The Guild Battle result is invalid.', 400);
    }
    const attack = db.prepare(`SELECT * FROM interrealm_event_battle_attacks
      WHERE attack_id=? AND event_id=? AND group_id=?`).get(attackId, eventId, battleGroupId);
    if (!attack) return matchConflict(res, 'The Guild Battle attack no longer exists.', 404);
    const isAttacker = realm.id === attack.attacker_realm_id
      && localPlayerId === attack.attacker_player_id;
    const isTarget = realm.id === attack.target_realm_id
      && localPlayerId === attack.target_player_id;
    if (!isAttacker && !isTarget) return matchConflict(res, 'This character is not part of that fight.', 403);
    const attackerResult = isAttacker ? localResult : (localResult === 1 ? 2 : 1);
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare(`SELECT attacker_result FROM interrealm_event_battle_attacks WHERE attack_id=?`)
        .get(attackId);
      if (current && Number(current.attacker_result) === 0) {
        db.prepare(`UPDATE interrealm_event_battle_attacks SET attacker_result=?,completed_at=?
          WHERE attack_id=? AND attacker_result=0`).run(attackerResult, now, attackId);
        const winnerRealmId = attackerResult === 1 ? attack.attacker_realm_id : attack.target_realm_id;
        const winnerPlayerId = attackerResult === 1 ? attack.attacker_player_id : attack.target_player_id;
        recordGuildBattleContribution(eventId, battleGroupId, winnerRealmId, winnerPlayerId,
          `pvp-win:${attackId}`, 'pvp-win', 1, now);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    const settled = db.prepare(`SELECT attacker_result AS attackerResult,completed_at AS completedAt
      FROM interrealm_event_battle_attacks WHERE attack_id=?`).get(attackId);
    return sendJson(res, 200, { ok: true, attackId,
      attackerResult: Number(settled && settled.attackerResult) || 0,
      localResult: Number(settled && settled.attackerResult) === (isAttacker ? 1 : 2) ? 1 : 2,
      completedAt: Number(settled && settled.completedAt) || 0 });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'presence' && req.method === 'POST') {
    const body = await readJson(req);
    const now = Date.now();
    const battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (!battle || battle.state !== 'active' || Number(battle.end_time) <= now) {
      return matchConflict(res, 'Guild Battle is not active yet.', 409);
    }
    if (!Array.isArray(body.players) || body.players.length > 60) {
      return matchConflict(res, 'Guild Battle presence must contain at most 60 players.', 400);
    }
    const prepared = [];
    const seen = new Set();
    for (const entry of body.players) {
      const entityId = String(entry && entry.entityId || '').trim().slice(0, 100);
      const playerId = String(entry && entry.playerId || '').trim().slice(0, 100);
      const playerName = String(entry && entry.playerName || '').trim().slice(0, 32);
      const camp = Math.floor(Number(entry && entry.camp));
      const road = Math.floor(Number(entry && entry.road));
      const posX = Math.floor(Number(entry && entry.x));
      const posY = Math.floor(Number(entry && entry.y));
      const player = entry && entry.player && typeof entry.player === 'object' && !Array.isArray(entry.player)
        ? entry.player : null;
      const identity = `${realm.id}:${playerId}`;
      if (!entityId || !playerId || !playerName || seen.has(identity)
        || ![0, 1].includes(camp) || !Number.isInteger(road) || road < 0 || road > 2
        || !Number.isInteger(posX) || posX < 0 || posX > 100000
        || !Number.isInteger(posY) || posY < 0 || posY > 100000 || !player) {
        return matchConflict(res, 'Guild Battle presence contains invalid player data.', 400);
      }
      const joined = db.prepare(`SELECT 1 AS found FROM interrealm_event_battle_players
        WHERE event_id=? AND group_id=? AND realm_id=? AND entity_id=? AND player_id=?`)
        .get(eventId, battleGroupId, realm.id, entityId, playerId);
      if (![battle.red_entity_id, battle.blue_entity_id].includes(entityId)) {
        return matchConflict(res, 'This character belongs to another Guild Battle pair.', 403);
      }
      if (!joined) return matchConflict(res, 'Only joined Guild Battle players can publish presence.', 403);
      const playerJson = JSON.stringify(player);
      if (Buffer.byteLength(playerJson) > 8 * 1024) {
        return matchConflict(res, 'A Guild Battle character profile exceeds the presence limit.', 413);
      }
      seen.add(identity);
      prepared.push({ entityId, playerId, playerName, camp, road, posX, posY, playerJson });
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`DELETE FROM interrealm_event_battle_presence
        WHERE event_id=? AND group_id=? AND realm_id=?`).run(eventId, battleGroupId, realm.id);
      const savePresence = db.prepare(`INSERT INTO interrealm_event_battle_presence
        (event_id,group_id,realm_id,entity_id,player_id,player_name,camp,road,pos_x,pos_y,player_json,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const entry of prepared) {
        savePresence.run(eventId, battleGroupId, realm.id, entry.entityId, entry.playerId,
          entry.playerName, entry.camp, entry.road, entry.posX, entry.posY, entry.playerJson, now);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    return sendJson(res, 200, { ok: true, players: prepared.length, updatedAt: now });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'presence' && req.method === 'GET') {
    const now = Date.now();
    const battle = db.prepare('SELECT state,end_time FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (!battle || battle.state !== 'active' || Number(battle.end_time) <= now) {
      return sendJson(res, 200, { ok: true, players: [] });
    }
    const players = db.prepare(`SELECT realm_id AS realmId,entity_id AS entityId,player_id AS playerId,
      player_name AS playerName,camp,road,pos_x AS x,pos_y AS y,player_json AS playerJson,updated_at AS updatedAt
      FROM interrealm_event_battle_presence
      WHERE event_id=? AND group_id=? AND updated_at>=? ORDER BY updated_at,realm_id,player_id`)
      .all(eventId, battleGroupId, now - 5000).map((row) => ({
        ...row,
        camp: Number(row.camp) || 0,
        road: Number(row.road) || 0,
        x: Number(row.x) || 0,
        y: Number(row.y) || 0,
        updatedAt: Number(row.updatedAt) || 0,
        player: JSON.parse(row.playerJson || '{}'),
      }));
    return sendJson(res, 200, { ok: true, players });
  }
  if (segments.length === 5 && segments[3] === 'battle' && segments[4] === 'join' && req.method === 'POST') {
    const body = await readJson(req);
    const now = Date.now();
    const battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, battleGroupId);
    if (!battle || battle.state !== 'active' || Number(battle.end_time) <= now) {
      return matchConflict(res, 'Guild Battle is not active yet.', 409);
    }
    const entityId = String(body.entityId || '').trim().slice(0, 100);
    const playerId = String(body.playerId || '').trim().slice(0, 100);
    const playerName = String(body.playerName || '').trim().slice(0, 32);
    const road = Math.floor(Number(body.road));
    if (!Number.isInteger(road) || road < 0 || road > 2) {
      return matchConflict(res, 'Choose Top, Mid, or Bot Lane.', 400);
    }
    const registration = db.prepare(`SELECT registration_json FROM interrealm_event_registrations
      WHERE event_id=? AND realm_id=? AND entity_id=?`).get(eventId, realm.id, entityId);
    if (!registration || !playerId || !playerName) return matchConflict(res, 'This player is not part of a registered guild roster.', 403);
    if (![battle.red_entity_id, battle.blue_entity_id].includes(entityId)) {
      return matchConflict(res, 'This character belongs to another Guild Battle pair.', 403);
    }
    let roster = [];
    try { roster = JSON.parse(registration && registration.registration_json || '{}').roster || []; } catch {}
    if (!roster.some((member) => String(member.id) === playerId)) {
      return matchConflict(res, 'This character is not in the registered battle roster.', 403);
    }
    const registeredGuilds = db.prepare(`SELECT realm_id,entity_id FROM interrealm_event_registrations
      WHERE event_id=? ORDER BY created_at,realm_id,entity_id`).all(eventId);
    const guildIndex = registeredGuilds.findIndex((entry) => entry.realm_id === realm.id && entry.entity_id === entityId);
    if (guildIndex < 0) return matchConflict(res, 'This Guild has no Guild Battle pairing.', 403);
    const pairStart = Math.floor(guildIndex / 2) * 2;
    const pair = registeredGuilds.slice(pairStart, pairStart + 2);
    if (pair.length !== 2) return matchConflict(res, 'This Guild is waiting for its Guild Battle opponent.', 409);
    // A saved join records the chosen lane for event history, but it does not
    // mean that character is currently occupying a battlefield slot. Enforce
    // the 15-player limit against fresh presence so disconnected characters
    // don't keep a lane full after they leave.
    const activeLanePlayers = db.prepare(`SELECT COUNT(*) AS count FROM interrealm_event_battle_presence
      WHERE event_id=? AND group_id=? AND entity_id=? AND road=? AND updated_at>=?
      AND NOT (realm_id=? AND player_id=?)`)
      .get(eventId, battleGroupId, entityId, road, now - 5000, realm.id, playerId);
    if (Number(activeLanePlayers.count) >= MAX_GUILD_BATTLE_LANE_PLAYERS) {
      return matchConflict(res, 'This lane already has 15 players. Choose another lane.', 409);
    }
    db.prepare(`INSERT INTO interrealm_event_battle_players
      (event_id,group_id,realm_id,entity_id,player_id,player_name,road,joined_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(event_id,group_id,realm_id,player_id) DO UPDATE SET
      entity_id=excluded.entity_id,player_name=excluded.player_name,
      road=excluded.road,updated_at=excluded.updated_at`)
      .run(eventId, battleGroupId, realm.id, entityId, playerId, playerName, road, now, now);
    const players = db.prepare(`SELECT realm_id AS realmId,entity_id AS entityId,player_id AS playerId,
      player_name AS playerName,road,joined_at AS joinedAt FROM interrealm_event_battle_players
      WHERE event_id=? AND group_id=? ORDER BY joined_at,realm_id,player_id`).all(eventId, battleGroupId);
    return sendJson(res, 200, { ok: true, battle: publicEventBattle(battle), players });
  }
  if (req.method === 'GET' && segments.length === 4 && segments[3] === 'registrations') {
    const placeholders = groupRealmIds.map(() => '?').join(',');
    const registrations = db.prepare(`SELECT event_id AS eventId, realm_id AS realmId,
      entity_id AS entityId, display_name AS displayName, registration_json AS registration,
      created_at AS createdAt, updated_at AS updatedAt
      FROM interrealm_event_registrations WHERE event_id=? AND realm_id IN (${placeholders})
      ORDER BY display_name COLLATE NOCASE, realm_id, entity_id`)
      .all(eventId, ...groupRealmIds).map((row) => ({ ...row,
        registration: JSON.parse(row.registration || '{}') }));
    return sendJson(res, 200, { ok: true, eventId, groupId, registrations });
  }
  if (req.method === 'POST' && segments.length === 4 && segments[3] === 'registrations') {
    const body = await readJson(req);
    const id = String(body.entityId || '').trim().slice(0, 100);
    const displayName = String(body.displayName || '').trim().slice(0, 80);
    const registration = body.registration && typeof body.registration === 'object'
      && !Array.isArray(body.registration) ? body.registration : {};
    if (!id || !displayName || Buffer.byteLength(JSON.stringify(registration)) > 16 * 1024) {
      return matchConflict(res, 'A registration needs an entity ID, display name, and at most 16 KB of event data.', 400);
    }
    const now = Date.now();
    const existing = db.prepare(`SELECT 1 AS found FROM interrealm_event_registrations
      WHERE event_id=? AND realm_id=? AND entity_id=?`).get(eventId, realm.id, id);
    db.prepare(`INSERT INTO interrealm_event_registrations
      (event_id,realm_id,entity_id,display_name,registration_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(event_id,realm_id,entity_id) DO UPDATE SET
      display_name=excluded.display_name,registration_json=excluded.registration_json,updated_at=excluded.updated_at`)
      .run(eventId, realm.id, id, displayName, JSON.stringify(registration), now, now);
    return sendJson(res, existing ? 200 : 201, { ok: true, eventId, realmId: realm.id,
      entityId: id, duplicate: Boolean(existing), createdAt: now });
  }
  if (req.method === 'DELETE' && segments.length === 5 && segments[3] === 'registrations' && entityId) {
    const result = db.prepare(`DELETE FROM interrealm_event_registrations
      WHERE event_id=? AND realm_id=? AND entity_id=?`).run(eventId, realm.id, entityId);
    return sendJson(res, 200, { ok: true, removed: Number(result.changes) > 0 });
  }
  return matchConflict(res, 'Unsupported event registration operation.', 405);
}

function publicEventBattle(battle) {
  const configuredEntryLead = Number(config.guildBattleEntryLeadMs);
  const entryLead = Number.isFinite(configuredEntryLead)
    ? Math.max(0, configuredEntryLead) : 5 * 60 * 1000;
  const ended = battle.state === 'completed' || Number(battle.end_time) <= Date.now();
  const redScore = Number(battle.red_score) || 0;
  const blueScore = Number(battle.blue_score) || 0;
  let winnerCamp = Number(battle.winner_camp);
  if (!Number.isInteger(winnerCamp) || winnerCamp < -1 || winnerCamp > 1) winnerCamp = -1;
  if (ended && winnerCamp < 0 && redScore !== blueScore) winnerCamp = redScore > blueScore ? 0 : 1;
  return {
    eventId: battle.event_id,
    groupId: battle.group_id,
    state: ended ? 'completed' : battle.state,
    startTime: Number(battle.start_time),
    entryOpenTime: Number(battle.start_time) - entryLead,
    endTime: Number(battle.end_time),
    redRealmId: battle.red_realm_id,
    redEntityId: battle.red_entity_id,
    blueRealmId: battle.blue_realm_id,
    blueEntityId: battle.blue_entity_id,
    redScore,
    blueScore,
    winnerCamp: ended ? winnerCamp : -1,
    winnerEntityId: ended && winnerCamp === 0 ? battle.red_entity_id
      : ended && winnerCamp === 1 ? battle.blue_entity_id : '',
    completedAt: ended ? Number(battle.completed_at) || Number(battle.end_time) : 0,
  };
}

function eventBattleGuildLevel(eventId, realmId, entityId) {
  const row = db.prepare(`SELECT registration_json FROM interrealm_event_registrations
    WHERE event_id=? AND realm_id=? AND entity_id=?`).get(eventId, realmId, entityId);
  if (!row) return 1;
  try {
    const registration = JSON.parse(String(row.registration_json || '{}'));
    return Math.max(1, Number(registration.guildLevel) || 1);
  } catch {
    return 1;
  }
}

function finalizeGuildBattleIfDue(eventId, groupId, now = Date.now()) {
  let battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
    .get(eventId, groupId);
  if (!battle) return null;
  if (battle.state === 'active' && Number(battle.end_time) <= Number(now)) {
    // Score the final partial interval up to the configured match end before
    // freezing the result, so a delayed poll cannot lose the last tower tick.
    tickGuildBattleScoring(eventId, groupId, now);
    battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
      .get(eventId, groupId);
    if (battle && battle.state === 'active' && Number(battle.end_time) <= Number(now)) {
      const redScore = Number(battle.red_score) || 0;
      const blueScore = Number(battle.blue_score) || 0;
      let winnerCamp = redScore === blueScore ? -1 : redScore > blueScore ? 0 : 1;
      if (winnerCamp < 0) {
        const redLevel = eventBattleGuildLevel(eventId, battle.red_realm_id, battle.red_entity_id);
        const blueLevel = eventBattleGuildLevel(eventId, battle.blue_realm_id, battle.blue_entity_id);
        if (redLevel !== blueLevel) winnerCamp = redLevel > blueLevel ? 0 : 1;
      }
      db.prepare(`UPDATE interrealm_event_battles SET state='completed',winner_camp=?,completed_at=?,updated_at=?
        WHERE event_id=? AND group_id=? AND state='active' AND end_time<=?`)
        .run(winnerCamp, Number(battle.end_time), Number(now), eventId, groupId, Number(now));
      battle = db.prepare('SELECT * FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
        .get(eventId, groupId);
    }
  }
  return battle;
}

function tickGuildBattleScoring(eventId, groupId, now = Date.now()) {
  const scoreIntervalMs = 40 * 1000;
  const pointsByTowerCount = [0, 17, 35, 57, 75];
  const battle = db.prepare('SELECT state,start_time,end_time FROM interrealm_event_battles WHERE event_id=? AND group_id=?')
    .get(eventId, groupId);
  if (!battle || battle.state !== 'active' || Number(battle.end_time) <= Number(battle.start_time)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    let clock = db.prepare(`SELECT last_score_at FROM interrealm_event_battle_score_clock
      WHERE event_id=? AND group_id=?`).get(eventId, groupId);
    if (!clock) {
      db.prepare(`INSERT INTO interrealm_event_battle_score_clock (event_id,group_id,last_score_at)
        VALUES (?,?,?)`).run(eventId, groupId, Number(battle.start_time));
      clock = { last_score_at: Number(battle.start_time) };
    }
    let lastScoredAt = Math.max(Number(battle.start_time), Number(clock.last_score_at) || 0);
    const tickThrough = Math.min(Number(now), Number(battle.end_time));
    while (lastScoredAt + scoreIntervalMs <= tickThrough) {
      const counts = db.prepare(`SELECT owner_camp AS camp,COUNT(*) AS count FROM interrealm_event_battle_towers
        WHERE event_id=? AND group_id=? AND owner_camp IN (0,1) GROUP BY owner_camp`).all(eventId, groupId);
      const byCamp = new Map(counts.map((row) => [Number(row.camp), Number(row.count) || 0]));
      const points = (camp) => pointsByTowerCount[Math.min(4, Math.max(0, byCamp.get(camp) || 0))] || 0;
      db.prepare(`UPDATE interrealm_event_battles SET red_score=red_score+?,blue_score=blue_score+?,updated_at=?
        WHERE event_id=? AND group_id=?`).run(points(0), points(1), lastScoredAt + scoreIntervalMs, eventId, groupId);
      lastScoredAt += scoreIntervalMs;
    }
    db.prepare(`UPDATE interrealm_event_battle_score_clock SET last_score_at=? WHERE event_id=? AND group_id=?`)
      .run(lastScoredAt, eventId, groupId);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function processQueuedMatches(now = Date.now()) {
  const queued = db.prepare(`SELECT * FROM interrealm_matches WHERE state='queued' ORDER BY created_at, match_id`).all();
  for (let match of queued) {
    if (Number(match.queue_expires_at) <= now) {
      db.prepare(`UPDATE interrealm_matches SET state='cancelled', failure_reason='no-host-available', updated_at=?
        WHERE match_id=? AND state='queued'`).run(now, match.match_id);
      recordEvent(match.match_id, '', 'match-cancelled', { reason: 'no-host-available' });
      continue;
    }
    match = tryAssignHost(match.match_id, now);
  }
}

function sweep(now = Date.now()) {
  const expired = db.prepare(`SELECT * FROM interrealm_matches
    WHERE state IN ('assigned','accepted') AND lease_expires_at > 0 AND lease_expires_at <= ?`).all(now);
  for (const match of expired) markHostUnavailable(match, match.state === 'assigned' ? 'host-ack-timeout' : 'host-start-timeout', now);
  const running = db.prepare("SELECT * FROM interrealm_matches WHERE state='running'").all();
  for (const match of running) {
    if (!match.assigned_realm_id || realmOnline(match.assigned_realm_id, now)) continue;
    const reason = 'host-lost-after-start';
    db.prepare(`UPDATE interrealm_matches SET state='interrupted', failure_reason=?, updated_at=?
      WHERE match_id=? AND state='running'`).run(reason, now, match.match_id);
    recordEvent(match.match_id, match.assigned_realm_id, 'fight-interrupted', { reason });
  }
  processQueuedMatches(now);
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, `http://${HOST}:${PORT}`); }
  catch { return sendJson(res, 400, { error: 'Invalid request URL.' }); }
  if (req.method === 'GET' && url.pathname === '/health') {
    const now = Date.now();
    const online = realms.filter((realm) => realmOnline(String(realm.id).toLowerCase(), now)).length;
    return sendJson(res, 200, { ok: true, service: 'interrealm-coordinator', time: new Date(now).toISOString(), onlineRealms: online, configuredRealms: realms.length });
  }
  if (req.method === 'POST' && url.pathname === '/internal/shutdown') {
    const remoteAddress = String(req.socket.remoteAddress || '');
    const loopback = remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
    const authorization = String(req.headers.authorization || '');
    const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!loopback || SHUTDOWN_TOKEN.length < 24 || !safeEqual(supplied, SHUTDOWN_TOKEN)) {
      return sendJson(res, 403, { ok: false, error: 'Supervisor shutdown credentials are required.' });
    }
    sendJson(res, 202, { ok: true, shuttingDown: true });
    setTimeout(shutdown, 25).unref();
    return;
  }
  const realm = authenticatedRealm(req);
  if (!realm) return sendJson(res, 401, { ok: false, error: 'Authenticated realm credentials are required.' });

  if (req.method === 'POST' && url.pathname === '/v1/mithril-mine') {
    const body = await readJson(req);
    return sendJson(res, 200, mithrilMineService.run(body, realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/mithril-mine/ack') {
    const body = await readJson(req);
    return sendJson(res, 200, mithrilMineService.acknowledge(body, realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/season-pvp/teams') {
    const body = await readJson(req);
    return sendJson(res, 200, seasonPvpTeamService.run(body, realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/cross-rooms') {
    const body = await readJson(req);
    return sendJson(res, 200, crossRoomService.run(body, realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/cross-rooms/presence') {
    const body = await readJson(req);
    return sendJson(res, 200, crossRoomService.publishPresence(body, realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/cross-rooms/presence/lookup') {
    const body = await readJson(req);
    return sendJson(res, 200, crossRoomService.lookupPresence(body, realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/cross-rooms/invites/poll') {
    return sendJson(res, 200, crossRoomService.pollInvites(realm));
  }
  if (req.method === 'POST' && url.pathname === '/v1/world-chat') {
    const body = await readJson(req);
    const result = interRealmWorldChatService.publish(realm, body);
    return sendJson(res, result.ok ? 200 : 400, result);
  }
  if (req.method === 'POST' && url.pathname === '/v1/world-chat/latest') {
    return sendJson(res, 200, interRealmWorldChatService.latestSequence());
  }
  if (req.method === 'POST' && url.pathname === '/v1/world-chat/poll') {
    const body = await readJson(req);
    return sendJson(res, 200, interRealmWorldChatService.poll(realm, body));
  }
  if (req.method === 'POST' && url.pathname === '/v1/rankings/snapshot') {
    const body = await readJson(req, 2 * 1024 * 1024);
    if (!Array.isArray(body.players) || !Array.isArray(body.guilds)) {
      return matchConflict(res, 'A ranking snapshot must include player and guild arrays.', 400);
    }
    const snapshot = {
      realmId: String(realm.id),
      realmName: String(realm.name || realm.id).slice(0, 40),
      siteId: Math.max(0, Math.floor(Number(realm.siteId) || 0)),
      updatedAt: Date.now(),
      players: body.players.slice(0, 5000),
      guilds: body.guilds.slice(0, 1000),
    };
    const json = JSON.stringify(snapshot);
    if (Buffer.byteLength(json) > 2 * 1024 * 1024) {
      return matchConflict(res, 'The ranking snapshot exceeds the 2 MB limit.', 413);
    }
    db.prepare(`INSERT INTO interrealm_ranking_snapshots (realm_id,updated_at,snapshot_json)
      VALUES (?,?,?) ON CONFLICT(realm_id) DO UPDATE SET
      updated_at=excluded.updated_at,snapshot_json=excluded.snapshot_json`)
      .run(realm.id, snapshot.updatedAt, json);
    return sendJson(res, 200, { ok: true, realmId: realm.id, updatedAt: snapshot.updatedAt });
  }
  if (req.method === 'GET' && url.pathname === '/v1/rankings/snapshots') {
    const now = Date.now();
    const snapshots = db.prepare(`SELECT snapshot_json FROM interrealm_ranking_snapshots
      ORDER BY realm_id`).all().map((row) => {
      try { return JSON.parse(row.snapshot_json); } catch { return null; }
    }).filter((snapshot) => snapshot && now - Number(snapshot.updatedAt || 0) <= REALM_TIMEOUT_MS
      && realmOnline(String(snapshot.realmId || '').toLowerCase(), now));
    return sendJson(res, 200, { ok: true, snapshots });
  }

  if (req.method === 'POST' && url.pathname.startsWith('/v1/realms/') && url.pathname.endsWith('/heartbeat')) {
    return handleHeartbeat(req, res, url, realm);
  }
  if (req.method === 'GET' && url.pathname === '/v1/realms') {
    const now = Date.now();
    const result = realms.map((entry) => {
      const id = String(entry.id).toLowerCase();
      const heartbeat = db.prepare('SELECT last_seen, active_matches, protocol_version FROM realm_heartbeats WHERE realm_id=?').get(id);
      return {
        id,
        name: entry.name,
        siteId: Number(entry.siteId),
        priority: Number(entry.priority),
        groups: Array.isArray(entry.groups) ? entry.groups : [],
        baseUrl: entry.baseUrl,
        online: realmOnline(id, now),
        lastSeenAt: heartbeat ? Number(heartbeat.last_seen) : 0,
      };
    });
    return sendJson(res, 200, { ok: true, realms: result, realmTimeoutMs: REALM_TIMEOUT_MS });
  }
  if (req.method === 'POST' && url.pathname === '/v1/matches') {
    const body = await readJson(req);
    const validated = validateParticipants(realm, body);
    if (validated.error) return matchConflict(res, validated.error, 400);
    const idempotencyKey = String(body.idempotencyKey || crypto.randomUUID()).trim().slice(0, 120);
    if (!idempotencyKey) return matchConflict(res, 'An idempotency key is required.', 400);
    const existing = db.prepare(`SELECT * FROM interrealm_matches
      WHERE source_realm_id=? AND idempotency_key=?`).get(realm.id, idempotencyKey);
    if (existing) return sendJson(res, 200, { ok: true, match: publicMatch(existing, realm.id, true), duplicate: true });
    const now = Date.now();
    const matchId = crypto.randomUUID();
    db.prepare(`INSERT INTO interrealm_matches
      (match_id,idempotency_key,scope,group_id,event_id,source_realm_id,participant_realm_ids_json,
       candidate_realm_ids_json,state,queue_expires_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?, 'queued',?,?,?)`).run(
      matchId,
      idempotencyKey,
      validated.scope,
      validated.groupId,
      validated.eventId,
      realm.id,
      JSON.stringify(validated.participantRealmIds),
      JSON.stringify(validated.participantRealmIds),
      now + QUEUE_TIMEOUT_MS,
      now,
      now,
    );
    let match = tryAssignHost(matchId, now);
    recordEvent(matchId, realm.id, 'match-created', {
      scope: validated.scope,
      groupId: validated.groupId,
      participantRealmIds: validated.participantRealmIds,
      eventId: validated.eventId,
    });
    match = matchRow(matchId);
    return sendJson(res, 201, { ok: true, match: publicMatch(match, realm.id, true) });
  }
  if (url.pathname.startsWith('/v1/events/')) return handleEventRegistrationRoute(req, res, url, realm);
  if (url.pathname.startsWith('/v1/matches/')) return handleMatchRoute(req, res, url, realm);
  return sendJson(res, 404, { error: 'Coordinator route not found.' });
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch((error) => {
    console.error('Coordinator request failed:', error.message);
    if (!res.headersSent) sendJson(res, Number(error.statusCode) || 500, { error: error.message || 'Coordinator request failed.' });
    else res.destroy();
  });
});

const sweeper = setInterval(sweep, 1000);
sweeper.unref();
server.listen(PORT, HOST, () => {
  console.log(`Inter-realm coordinator: http://${HOST}:${PORT}`);
  console.log(`Configured realms: ${realms.map((realm) => `${realm.id} (${realm.priority})`).join(', ')}`);
  console.log(`Coordinator database: ${DATA_FILE}`);
});

function shutdown() {
  clearInterval(sweeper);
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => { db.close(); process.exit(1); }, 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
