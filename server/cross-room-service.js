'use strict';

const crypto = require('node:crypto');

function createCrossRoomService({ db, capacity = 4 } = {}) {
  if (!db) throw new Error('Cross-room service requires the coordinator database.');
  db.exec(`
    CREATE TABLE IF NOT EXISTS cross_rooms (
      room_id TEXT PRIMARY KEY,
      room_type INTEGER NOT NULL,
      leader_key TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting',
      room_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cross_rooms_state_type ON cross_rooms(state, room_type, updated_at);
    CREATE TABLE IF NOT EXISTS cross_room_presence (
      realm_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      army_key TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      room_id TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(realm_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS cross_room_presence_fresh ON cross_room_presence(updated_at,army_key);
    CREATE TABLE IF NOT EXISTS cross_room_invites (
      invite_id TEXT PRIMARY KEY,
      target_realm_id TEXT NOT NULL,
      target_user_id INTEGER NOT NULL,
      inviter_realm_id TEXT NOT NULL,
      inviter_user_id INTEGER NOT NULL,
      room_id TEXT NOT NULL,
      room_type INTEGER NOT NULL,
      inviter_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      delivered_at INTEGER NOT NULL DEFAULT 0,
      accepted_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE(target_realm_id,target_user_id,room_id)
    );
    CREATE INDEX IF NOT EXISTS cross_room_invites_target ON cross_room_invites(target_realm_id,target_user_id,expires_at,accepted_at);
  `);
  const selectRoom = db.prepare('SELECT * FROM cross_rooms WHERE room_id=?');
  const saveRoom = db.prepare('UPDATE cross_rooms SET state=?,room_json=?,updated_at=? WHERE room_id=?');
  const listRooms = db.prepare("SELECT * FROM cross_rooms WHERE state='waiting' ORDER BY created_at");
  const freshPresence = db.prepare('SELECT * FROM cross_room_presence WHERE updated_at>? ORDER BY updated_at DESC');
  const characterPresence = db.prepare(`SELECT profile_json FROM cross_room_presence
    WHERE realm_id=? AND user_id=? AND updated_at>?`);

  function parseArmyKey(value) {
    const match = /^([a-z0-9_-]+):(\d+)$/i.exec(String(value || ''));
    if (!match) return null;
    const userId = Number(match[2]);
    return Number.isSafeInteger(userId) && userId > 0 ? { realmId: match[1].toLowerCase(), userId } : null;
  }

  function publishPresence(input, realm) {
    const players = Array.isArray(input && input.players) ? input.players.slice(0, 5000) : [];
    const now = Date.now();
    const insert = db.prepare(`INSERT INTO cross_room_presence(realm_id,user_id,army_key,profile_json,room_id,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(realm_id,user_id) DO UPDATE SET army_key=excluded.army_key,
      profile_json=excluded.profile_json,room_id=excluded.room_id,updated_at=excluded.updated_at`);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM cross_room_presence WHERE realm_id=?').run(String(realm.id).toLowerCase());
      for (const entry of players) {
        const userId = Number(entry && entry.userId);
        if (!Number.isSafeInteger(userId) || userId <= 0) continue;
        const armyKey = `${String(realm.id).toLowerCase()}:${userId}`;
        const profile = { ...(entry.profile && typeof entry.profile === 'object' ? entry.profile : {}), userId, armyKey };
        insert.run(String(realm.id).toLowerCase(), userId, armyKey, JSON.stringify(profile),
          String(entry.roomId || '').slice(0, 64), now);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    db.prepare('DELETE FROM cross_room_presence WHERE updated_at<?').run(now - 30_000);
    db.prepare('DELETE FROM cross_room_invites WHERE expires_at<? OR accepted_at>0').run(now - 86_400_000);
    return { ok: true, count: players.length };
  }

  function lookupPresence(input, realm) {
    const realmId = String(input && input.realmId || '').trim().toLowerCase();
    const userId = Number(input && input.userId);
    if (!/^[a-z0-9_-]{1,40}$/.test(realmId)
      || realmId === String(realm && realm.id || '').toLowerCase()
      || !Number.isSafeInteger(userId) || userId <= 0) {
      return { ok: true, found: false };
    }
    const row = characterPresence.get(realmId, userId, Date.now() - 30_000);
    if (!row) return { ok: true, found: false };
    let profile;
    try { profile = JSON.parse(String(row.profile_json || '{}')); } catch { return { ok: true, found: false }; }
    const numeric = (name, fallback = 0) => {
      const value = Number(profile && profile[name]);
      return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
    };
    return {
      ok: true,
      found: true,
      profile: {
        userId,
        nickName: String(profile && profile.nickName || '').slice(0, 40),
        grades: Math.max(1, numeric('grades', 1)),
        sex: Number(profile && profile.sex) === 0 ? 0 : 1,
        fightingCapacity: numeric('fightingCapacity'),
        headId: Math.max(1, numeric('headId', 1)),
        job: Math.max(1, numeric('job', 1)),
        frameId: numeric('frameId'),
        chatState: Math.min(7, numeric('chatState', 7)),
        consortiaId: numeric('consortiaId'),
        consortiaName: String(profile && profile.consortiaName || '').slice(0, 40),
        serverName: String(profile && profile.serverName || realmId).slice(0, 40),
      },
    };
  }

  function pollInvites(realm) {
    const now = Date.now();
    const pending = db.prepare(`SELECT i.*,p.updated_at AS target_seen FROM cross_room_invites i
      JOIN cross_room_presence p ON p.realm_id=i.target_realm_id AND p.user_id=i.target_user_id
      WHERE i.target_realm_id=? AND i.delivered_at=0 AND i.accepted_at=0 AND i.expires_at>? AND p.updated_at>?
      ORDER BY i.created_at LIMIT 500`).all(String(realm.id).toLowerCase(), now, now - 30_000);
    if (pending.length) {
      const mark = db.prepare('UPDATE cross_room_invites SET delivered_at=? WHERE invite_id=? AND delivered_at=0');
      for (const invite of pending) mark.run(now, invite.invite_id);
    }
    return { ok: true, invites: pending.map((invite) => ({
      targetUserId: Number(invite.target_user_id),
      roomId: String(invite.room_id),
      roomType: Number(invite.room_type),
      inviter: (() => { try { return JSON.parse(String(invite.inviter_json || '{}')); } catch { return {}; } })(),
    })) };
  }

  function read(row) {
    if (!row) return null;
    try { return { ...JSON.parse(String(row.room_json || '{}')), roomId: row.room_id, roomType: Number(row.room_type), state: row.state }; }
    catch { return null; }
  }
  function memberKey(realm, actor) { return `${String(realm.id).toLowerCase()}:${Number(actor.userId) || 0}`; }
  function locate(key) {
    for (const row of listRooms.all()) {
      const room = read(row);
      if (room && room.players.some((player) => player.memberKey === key)) return { row, room };
    }
    return null;
  }
  function error(message) { return { ok: true, success: false, error: String(message) }; }
  function run(input, realm) {
    const op = Number(input && input.op) || 0;
    const type = Number(input && input.roomType) || 0;
    const actor = input && input.actor;
    const userId = Number(actor && actor.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) return error('A valid authenticated player is required.');
    if (type !== 1) return error('This local cross-room service supports the Happy Landmines room type only.');
    const key = memberKey(realm, actor);
    const current = locate(key);
    const now = Date.now();

    if (op === 1) {
      if (current) return error('Exit your current cross room before creating another.');
      const roomId = crypto.randomUUID();
      const room = { roomId, roomType: type, leaderKey: key, players: [{ ...actor, memberKey: key, realmId: String(realm.id).toLowerCase(), pos: 0, readyState: 1 }], checkReward: false };
      db.prepare(`INSERT INTO cross_rooms(room_id,room_type,leader_key,state,room_json,created_at,updated_at)
        VALUES(?,?,?,'waiting',?,?,?)`).run(roomId, type, key, JSON.stringify(room), now, now);
      return { ok: true, success: true, op, room, changed: true };
    }
    if (op === 0) {
      const room = read(selectRoom.get(String(input.roomId || '')));
      if (!room || room.state !== 'waiting' || room.roomType !== type) return { ok: true, success: false, removed: true, error: 'The cross room is no longer active.' };
      if (!room.players.some((entry) => entry.memberKey === key)) return { ok: true, success: false, removed: true, error: 'You are no longer a member of this cross room.' };
      const pendingRemoteInvites = Number(db.prepare(`SELECT COUNT(*) AS count FROM cross_room_invites
        WHERE inviter_realm_id=? AND inviter_user_id=? AND room_id=? AND accepted_at=0 AND expires_at>?`)
        .get(String(realm.id).toLowerCase(), userId, room.roomId, now).count) || 0;
      return { ok: true, success: true, op, room, pendingRemoteInvites, changed: false };
    }
    if (op === 8) {
      if (current) return error('You are already in a cross room.');
      const row = selectRoom.get(String(input.roomId || ''));
      const room = read(row);
      if (!room || room.state !== 'waiting' || room.roomType !== type) return error('That cross room is no longer available.');
      const acceptedInvite = db.prepare(`SELECT invite_id FROM cross_room_invites
        WHERE target_realm_id=? AND target_user_id=? AND room_id=? AND room_type=? AND accepted_at=0 AND expires_at>?
        ORDER BY created_at DESC LIMIT 1`).get(String(realm.id).toLowerCase(), userId,
        room.roomId, type, now);
      if (!acceptedInvite) return error('Accept a current Happy Landmines room invitation first.');
      if (room.players.length >= capacity) return error('That cross room is full.');
      actor.memberKey = key;
      room.players.push({ ...actor, realmId: String(realm.id).toLowerCase(), pos: room.players.length, readyState: 0 });
      room.checkReward = false;
      saveRoom.run(room.state, JSON.stringify(room), now, room.roomId);
      db.prepare('UPDATE cross_room_invites SET accepted_at=? WHERE invite_id=?').run(now, acceptedInvite.invite_id);
      return { ok: true, success: true, op, room, changed: true };
    }
    if (op === 9) {
      // The client opens its Hall invite picker after this request. It expects
      // the online players that can be invited, not invitations already sent
      // to the current player. Incoming invitations use the separate 841 push.
      const invitees = freshPresence.all(now - 30_000)
        .filter((entry) => !entry.room_id && !(entry.realm_id === String(realm.id).toLowerCase() && Number(entry.user_id) === userId))
        .slice(0, 500)
        .map((entry) => {
          try { return JSON.parse(String(entry.profile_json || '{}')); } catch { return null; }
        })
        .filter(Boolean);
      return { ok: true, success: true, op, invitees };
    }
    if (!current) return error('Join a Happy Landmines room first.');
    const room = current.room;
    if (Number(input.roomType) !== room.roomType || (input.roomId && String(input.roomId) !== room.roomId)) return error('The requested room does not match your current room.');
    const player = room.players.find((entry) => entry.memberKey === key);
    if (op === 7) {
      room.players = room.players.filter((entry) => entry.memberKey !== key);
      if (!room.players.length) db.prepare('DELETE FROM cross_rooms WHERE room_id=?').run(room.roomId);
      else {
        if (room.leaderKey === key) { room.leaderKey = room.players[0].memberKey; room.players[0].readyState = 1; }
        room.players.forEach((entry, index) => { entry.pos = index; entry.readyState = entry.memberKey === room.leaderKey ? 1 : entry.readyState; });
        room.checkReward = false;
        saveRoom.run('waiting', JSON.stringify(room), now, room.roomId);
      }
      return { ok: true, success: true, op, room: room.players.length ? room : null, changed: true };
    }
    if (op === 3) {
      if (room.leaderKey !== key) return error('Only the room leader can remove a player.');
      const targetKey = String(input.armyKey || '');
      if (!targetKey || targetKey === room.leaderKey || !room.players.some((entry) => entry.memberKey === targetKey)) {
        return error('Select a current guest in this room to remove.');
      }
      room.players = room.players.filter((entry) => entry.memberKey !== targetKey);
      room.players.forEach((entry, index) => { entry.pos = index; entry.readyState = entry.memberKey === room.leaderKey ? 1 : 0; });
    } else if (op === 4 || op === 5) {
      player.readyState = op === 4 ? 1 : 0;
    } else if (op === 11 || op === 12) {
      room.checkReward = op === 11;
    } else if (op === 6) {
      if (room.leaderKey !== key) return error('Only the room leader can start the game.');
      if (room.players.length < 2 || room.players.some((entry) => entry.memberKey !== room.leaderKey && !entry.readyState)) return error('At least two players must join and every guest must be ready.');
      // The room lobby is available, but the client release has no verified
      // Happy Landmines reward catalog or activity window; do not start an
      // apparently successful round that cannot be settled correctly.
      return error('Happy Landmines round settlement is not configured for this realm yet.');
    } else if (op === 2) {
      if (room.leaderKey !== key) return error('Only the room leader can invite players.');
      const target = parseArmyKey(input.armyKey);
      if (!target || (target.realmId === String(realm.id).toLowerCase() && target.userId === userId)) return error('Select an online player to invite.');
      const presence = db.prepare(`SELECT profile_json,room_id FROM cross_room_presence
        WHERE realm_id=? AND user_id=? AND updated_at>?`).get(target.realmId,target.userId,now-30_000);
      if (!presence || presence.room_id) return error('That player is offline or already in a cross room.');
      if (room.players.some((entry) => entry.memberKey === String(input.armyKey || ''))) return error('That player is already in this room.');
      const inviter = room.players.find((entry) => entry.memberKey === key) || actor;
      const inviteId = crypto.randomUUID();
      db.prepare(`INSERT INTO cross_room_invites(invite_id,target_realm_id,target_user_id,inviter_realm_id,
        inviter_user_id,room_id,room_type,inviter_json,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(target_realm_id,target_user_id,room_id) DO UPDATE SET
        inviter_realm_id=excluded.inviter_realm_id,inviter_user_id=excluded.inviter_user_id,
        inviter_json=excluded.inviter_json,created_at=excluded.created_at,expires_at=excluded.expires_at,
        delivered_at=0,accepted_at=0`).run(inviteId,target.realmId,target.userId,String(realm.id).toLowerCase(),
        userId,room.roomId,type,JSON.stringify(inviter),now,now+10*60_000);
      return { ok: true, success: true, op, room, inviteCreated: true, changed: false };
    } else if (op === 10) {
      return error('Room-wide invitation messages are not supported by the current client room contract.');
    } else return error('Unsupported cross-room operation.');
    if (op === 3) room.checkReward = false;
    saveRoom.run(room.state, JSON.stringify(room), now, room.roomId);
    return { ok: true, success: true, op, room, changed: true };
  }
  return { run, publishPresence, lookupPresence, pollInvites };
}

module.exports = { createCrossRoomService };
