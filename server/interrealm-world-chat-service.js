'use strict';

const MAX_MESSAGE_BYTES = 16 * 1024;
const MESSAGE_TTL_MS = 5 * 60_000;
const MAX_POLL_ROWS = 100;

function createInterRealmWorldChatService({ db } = {}) {
  if (!db) throw new Error('Inter-realm world chat requires the coordinator database.');
  db.exec(`
    CREATE TABLE IF NOT EXISTS interrealm_world_chat (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      realm_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      message_type TEXT NOT NULL DEFAULT 'world',
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(realm_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS interrealm_world_chat_created
      ON interrealm_world_chat(created_at);
  `);

  const insert = db.prepare(`INSERT OR IGNORE INTO interrealm_world_chat
    (realm_id,message_id,message_type,payload_json,created_at) VALUES(?,?,?,?,?)`);
  const find = db.prepare(`SELECT sequence FROM interrealm_world_chat WHERE realm_id=? AND message_id=?`);
  const latest = db.prepare('SELECT COALESCE(MAX(sequence),0) AS sequence FROM interrealm_world_chat');
  const pollRows = db.prepare(`SELECT sequence,realm_id AS originRealm,message_id AS messageId,
    message_type AS kind,payload_json AS payloadJson,created_at AS createdAt FROM interrealm_world_chat
    WHERE sequence>? AND created_at>=? ORDER BY sequence LIMIT ?`);
  const prune = db.prepare('DELETE FROM interrealm_world_chat WHERE created_at<?');

  function publish(realm, input, now = Date.now()) {
    const realmId = String(realm && realm.id || '').trim().toLowerCase();
    const messageId = String(input && input.messageId || '').trim();
    const payload = input && input.payload;
    const kind = String(input && input.kind || 'world');
    if (!realmId || !/^[a-z0-9_-]{1,64}$/.test(realmId)) return { ok: false, error: 'Invalid source realm.' };
    if (!messageId || messageId.length > 120) return { ok: false, error: 'Invalid world chat message ID.' };
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'Invalid world chat payload.' };
    let safePayload;
    if (kind === 'world') {
      safePayload = {
        channel: Number(payload.channel) === 10 ? 10 : Number(payload.channel) === 1 ? 1 : 0,
        type: 0,
        encodeMsg: String(payload.encodeMsg || ''),
        // Preserve the sender's id (never zero it): the 4.2.1.0 client's
        // chat-window list item skips rendering a message whose uid is 0,
        // leaving an empty bubble in the Mundo tab — the same root cause
        // as the World Boss announcements (Diego's report, 2026-12-31
        // ~01:33 -03). A relayed player message keeps its author's id;
        // a relayed system announcement keeps its reserved sender id.
        otherId: Math.max(0, Math.floor(Number(payload.otherId) || 0)),
        name: String(payload.name || '').slice(0, 64),
        userType: Math.max(0, Math.min(10, Math.floor(Number(payload.userType) || 0))),
        vipGrade: Math.max(0, Math.min(100, Math.floor(Number(payload.vipGrade) || 0))),
        bigBugleType: Number(payload.bigBugleType) === 1 ? 1 : 0,
        items: [], stars: [], powcards: [],
        isImportant: false,
        job: Math.max(0, Math.min(100, Math.floor(Number(payload.job) || 0))),
        headid: Math.max(0, Math.floor(Number(payload.headid) || 0)),
        level: Math.max(1, Math.floor(Number(payload.level) || 1)),
        serverName: String(payload.serverName || realmId).slice(0, 64),
        curTime: Math.max(0, Math.floor(Number(payload.curTime) || now)),
      };
      if (![1, 10].includes(safePayload.channel) || !safePayload.name.trim() || !safePayload.encodeMsg.trim()) {
        return { ok: false, error: 'World chat requires a named sender, message, and public channel.' };
      }
    } else if (kind === 'crossBugle') {
      safePayload = {
        content: String(payload.content || ''),
        userId: Math.max(0, Math.floor(Number(payload.userId) || 0)),
        serverName: String(payload.serverName || realmId).slice(0, 64),
        nickName: String(payload.nickName || '').slice(0, 64),
        isLookInfo: Boolean(payload.isLookInfo),
        headId: Math.max(0, Math.floor(Number(payload.headId) || 0)),
      };
      if (!safePayload.userId || !safePayload.nickName.trim() || !safePayload.content.trim()) {
        return { ok: false, error: 'Cross-server bugle requires a named sender and message.' };
      }
    } else return { ok: false, error: 'Unsupported interrealm chat message type.' };
    if (Buffer.byteLength(JSON.stringify(safePayload), 'utf8') > MAX_MESSAGE_BYTES) {
      return { ok: false, error: 'Chat payload is too large.' };
    }
    const encoded = JSON.stringify(safePayload);
    prune.run(now - MESSAGE_TTL_MS);
    insert.run(realmId, messageId, kind, encoded, now);
    return { ok: true, sequence: Number(find.get(realmId, messageId).sequence) };
  }

  function poll(realm, input, now = Date.now()) {
    const realmId = String(realm && realm.id || '').trim().toLowerCase();
    if (!realmId) return { ok: false, error: 'Invalid destination realm.' };
    const afterSequence = Math.max(0, Math.floor(Number(input && input.afterSequence) || 0));
    const messages = pollRows.all(afterSequence, now - MESSAGE_TTL_MS, MAX_POLL_ROWS).map((row) => ({
      sequence: Number(row.sequence),
      originRealm: row.originRealm,
      messageId: row.messageId,
      kind: row.kind,
      payload: JSON.parse(row.payloadJson),
      createdAt: Number(row.createdAt),
    }));
    return { ok: true, latestSequence: Number(latest.get().sequence), messages };
  }

  function latestSequence() {
    return { ok: true, latestSequence: Number(latest.get().sequence) };
  }

  return { publish, poll, latestSequence };
}

module.exports = { createInterRealmWorldChatService, MAX_MESSAGE_BYTES, MESSAGE_TTL_MS, MAX_POLL_ROWS };
