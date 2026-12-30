'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MITHRIL_ITEM_ID = 208101;
const ADAMANTITE_ITEM_ID = 208102;
const PROTECTION_ITEM_ID = 208201;
const ROOM_CAPACITY = 60;
const RESET_HOUR = 5;

function loadTable(configDir, name) {
  const file = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  if (!file) throw new Error(`Missing bundled release config table: ${name}`);
  const payload = JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'));
  const rows = payload[name];
  if (!Array.isArray(rows)) throw new Error(`Invalid bundled release config table: ${name}`);
  return rows;
}

function configValue(rows, name, fallback) {
  const row = rows.find((entry) => String(entry.ConfigName) === name);
  return row ? row.ConfigValue : fallback;
}

function parsePurchases(value) {
  return String(value || '').split('|').map((part) => {
    const [countText, priceText] = part.split(',');
    const count = Number(countText);
    const price = Number(priceText);
    return Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(price) && price >= 0
      ? { count, price } : null;
  }).filter(Boolean).sort((left, right) => left.count - right.count);
}

function resetKeys(now) {
  const shifted = new Date(now - RESET_HOUR * 60 * 60 * 1000);
  const dayKey = [shifted.getFullYear(), String(shifted.getMonth() + 1).padStart(2, '0'),
    String(shifted.getDate()).padStart(2, '0')].join('-');
  const monday = new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekKey = [monday.getFullYear(), String(monday.getMonth() + 1).padStart(2, '0'),
    String(monday.getDate()).padStart(2, '0')].join('-');
  return { dayKey, weekKey };
}

function asInt(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function jsonObject(value, fallback = {}) {
  try {
    const parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch { return fallback; }
}

function normalizeRewards(rewards) {
  const summed = new Map();
  for (const item of Array.isArray(rewards) ? rewards : []) {
    const itemId = asInt(item && item.itemId);
    const count = asInt(item && item.count);
    if (itemId <= 0 || count <= 0) continue;
    summed.set(itemId, (summed.get(itemId) || 0) + count);
  }
  return [...summed].map(([itemId, count]) => ({ itemId, count }));
}

function createMithrilMineService({ db, realms, groups, configDir }) {
  const publicMines = loadTable(configDir, 't_s_publicmine')
    .filter((row) => Number(row.Id) > 0 && Number(row.TimeLimit) > 0)
    .map((row) => ({
      id: Number(row.Id),
      quality: Math.max(1, Number(row.Type) || 1),
      mineLimit: Math.max(1, Number(row.MineLimit) || 1),
      production: String(row.Production || ''),
      protectSeconds: Math.max(0, Number(row.ProtectTime) || 0),
      durationSeconds: Math.max(1, Number(row.TimeLimit) || 28800),
    }));
  const configRows = loadTable(configDir, 't_s_config');
  const itemRows = loadTable(configDir, 't_s_itemtemplate');
  const mineById = new Map(publicMines.map((mine) => [mine.id, mine]));
  const limits = {
    roomCapacity: Math.max(1, Math.min(ROOM_CAPACITY, asInt(configValue(configRows, 'PublicDragonCrystal_LimitNumber', ROOM_CAPACITY), ROOM_CAPACITY))),
    freePlunder: Math.max(0, asInt(configValue(configRows, 'PublicDragonCrystal_LootingOpportunities', 2), 2)),
    freeOccupy: Math.max(0, asInt(configValue(configRows, 'PublicDragonCrystal_OccupyOpportunities', 2), 2)),
    maxPlundersPerMine: Math.max(1, asInt(configValue(configRows, 'PublicDragonCrystal_LootingLimit', 3), 3)),
    plunderPercent: Math.max(1, Math.min(100, asInt(configValue(configRows, 'PublicDragonCrystal_LootingNumber', 20), 20))),
    plunderPrices: parsePurchases(configValue(configRows, 'PublicDragonCrystal_LootingPurchasing', '')),
    occupyPrices: parsePurchases(configValue(configRows, 'PublicDragonCrystal_OccupyPurchasing', '')),
    protectionSeconds: Math.max(0, asInt(itemRows.find((row) => Number(row.TemplateId) === PROTECTION_ITEM_ID)?.Property1, 3600)),
  };

  db.exec(`
    CREATE TABLE IF NOT EXISTS mithril_mine_members (
      group_id TEXT NOT NULL, week_key TEXT NOT NULL, room_id INTEGER NOT NULL,
      realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, member_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(group_id, week_key, realm_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS mithril_mine_members_room
      ON mithril_mine_members(group_id, week_key, room_id);
    CREATE TABLE IF NOT EXISTS mithril_mine_sites (
      group_id TEXT NOT NULL, week_key TEXT NOT NULL, room_id INTEGER NOT NULL, mine_id INTEGER NOT NULL,
      config_id INTEGER NOT NULL, owner_realm_id TEXT NOT NULL DEFAULT '', owner_user_id INTEGER NOT NULL DEFAULT 0,
      owner_json TEXT NOT NULL DEFAULT '{}', occupied_at INTEGER NOT NULL DEFAULT 0,
      end_at INTEGER NOT NULL DEFAULT 0, plunder_count INTEGER NOT NULL DEFAULT 0,
      loss_count_json TEXT NOT NULL DEFAULT '{}', plundered_json TEXT NOT NULL DEFAULT '{}',
      start_protect_at INTEGER NOT NULL DEFAULT 0, protect_seconds INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(group_id, week_key, room_id, mine_id)
    );
    CREATE INDEX IF NOT EXISTS mithril_mine_sites_owner
      ON mithril_mine_sites(group_id, week_key, owner_realm_id, owner_user_id);
    CREATE TABLE IF NOT EXISTS mithril_mine_attempts (
      group_id TEXT NOT NULL, day_key TEXT NOT NULL, realm_id TEXT NOT NULL, user_id INTEGER NOT NULL,
      plunder_used INTEGER NOT NULL DEFAULT 0, plunder_bought INTEGER NOT NULL DEFAULT 0,
      occupy_used INTEGER NOT NULL DEFAULT 0, occupy_bought INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(group_id, day_key, realm_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS mithril_mine_claims (
      claim_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, week_key TEXT NOT NULL,
      realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, source_key TEXT NOT NULL,
      rewards_json TEXT NOT NULL, created_at INTEGER NOT NULL, acknowledged_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE(group_id, week_key, realm_id, user_id, source_key)
    );
    CREATE INDEX IF NOT EXISTS mithril_mine_claims_pending
      ON mithril_mine_claims(realm_id, user_id, acknowledged_at, created_at);
    CREATE TABLE IF NOT EXISTS mithril_mine_records (
      record_id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, week_key TEXT NOT NULL,
      realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, at INTEGER NOT NULL, content TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mithril_mine_records_player
      ON mithril_mine_records(group_id, week_key, realm_id, user_id, record_id DESC);
    CREATE TABLE IF NOT EXISTS mithril_mine_requests (
      realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, request_key TEXT NOT NULL,
      response_json TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(realm_id, user_id, request_key)
    );
  `);

  function findGroup(realm, groupId) {
    const id = String(groupId || '').trim().toLowerCase();
    if (!id) return null;
    const group = groups.find((entry) => String(entry.id).toLowerCase() === id);
    const members = new Set((group && group.realmIds || []).map((entry) => String(entry).toLowerCase()));
    if (!group || !members.has(String(realm.id).toLowerCase())) return null;
    return group;
  }

  function siteConfigAt(mineId) {
    // A balanced release composition gives large, medium, and small mines
    // a 1:2:3 ratio across the six visible mine cards per page.
    const pattern = [1, 2, 2, 3, 3, 3];
    return pattern[(mineId - 1) % pattern.length] || publicMines[0]?.id || 1;
  }

  function ensureRoom(groupId, weekKey, roomId, now) {
    const existing = db.prepare(`SELECT COUNT(*) AS count FROM mithril_mine_sites
      WHERE group_id=? AND week_key=? AND room_id=?`).get(groupId, weekKey, roomId);
    if (Number(existing && existing.count) >= limits.roomCapacity) return;
    const insert = db.prepare(`INSERT OR IGNORE INTO mithril_mine_sites
      (group_id,week_key,room_id,mine_id,config_id,updated_at) VALUES (?,?,?,?,?,?)`);
    for (let mineId = 1; mineId <= limits.roomCapacity; mineId += 1) {
      insert.run(groupId, weekKey, roomId, mineId, siteConfigAt(mineId), now);
    }
  }

  function assignRoom(groupId, weekKey, realmId, userId, member, now) {
    const prior = db.prepare(`SELECT room_id FROM mithril_mine_members
      WHERE group_id=? AND week_key=? AND realm_id=? AND user_id=?`).get(groupId, weekKey, realmId, userId);
    if (prior) {
      db.prepare(`UPDATE mithril_mine_members SET member_json=?,updated_at=?
        WHERE group_id=? AND week_key=? AND realm_id=? AND user_id=?`)
        .run(JSON.stringify(member), now, groupId, weekKey, realmId, userId);
      ensureRoom(groupId, weekKey, Number(prior.room_id), now);
      return Number(prior.room_id);
    }
    const rooms = db.prepare(`SELECT room_id,COUNT(*) AS count FROM mithril_mine_members
      WHERE group_id=? AND week_key=? GROUP BY room_id ORDER BY room_id`).all(groupId, weekKey);
    let roomId = 1;
    for (const room of rooms) {
      if (Number(room.count) < limits.roomCapacity) { roomId = Number(room.room_id); break; }
      roomId = Math.max(roomId, Number(room.room_id) + 1);
    }
    ensureRoom(groupId, weekKey, roomId, now);
    db.prepare(`INSERT INTO mithril_mine_members
      (group_id,week_key,room_id,realm_id,user_id,member_json,updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run(groupId, weekKey, roomId, realmId, userId, JSON.stringify(member), now);
    return roomId;
  }

  function accrued(site, now) {
    const mine = mineById.get(Number(site.config_id));
    if (!mine) return [];
    const elapsed = Math.max(0, Math.min(Number(site.end_at), now) - Number(site.occupied_at));
    const duration = Math.max(1, Number(site.end_at) - Number(site.occupied_at));
    return String(mine.production || '').split('|').map((part) => {
      const [itemText, totalText] = part.split(',');
      const itemId = asInt(itemText);
      const total = asInt(totalText);
      return { itemId, count: itemId > 0 ? Math.floor(total * elapsed / duration) : 0 };
    }).filter((entry) => entry.itemId > 0 && entry.count > 0);
  }

  function addClaim(groupId, weekKey, site, now, sourceKey, overrides = null) {
    if (!Number(site.owner_user_id)) return null;
    const produced = overrides || accrued(site, now);
    const losses = jsonObject(site.loss_count_json);
    const rewards = normalizeRewards(produced.map((entry) => ({
      itemId: entry.itemId,
      count: Math.max(0, Number(entry.count) - (Number(losses[entry.itemId]) || 0)),
    })));
    if (!rewards.length) return null;
    const claimId = crypto.randomUUID();
    db.prepare(`INSERT OR IGNORE INTO mithril_mine_claims
      (claim_id,group_id,week_key,realm_id,user_id,source_key,rewards_json,created_at)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run(claimId, groupId, weekKey, site.owner_realm_id, Number(site.owner_user_id), sourceKey,
        JSON.stringify(rewards), now);
    return claimId;
  }

  function releaseSite(groupId, weekKey, site, now, sourceKey) {
    addClaim(groupId, weekKey, site, now, sourceKey);
    db.prepare(`UPDATE mithril_mine_sites SET owner_realm_id='',owner_user_id=0,owner_json='{}',
      occupied_at=0,end_at=0,plunder_count=0,loss_count_json='{}',plundered_json='{}',
      start_protect_at=0,protect_seconds=0,updated_at=?
      WHERE group_id=? AND week_key=? AND room_id=? AND mine_id=?`)
      .run(now, groupId, weekKey, Number(site.room_id), Number(site.mine_id));
  }

  function settleExpired(groupId, weekKey, now) {
    const sites = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND owner_user_id>0 AND end_at<=?`).all(groupId, weekKey, now);
    for (const site of sites) releaseSite(groupId, weekKey, site, now, `expired:${site.mine_id}:${site.end_at}`);
    const older = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key<>?
      AND owner_user_id>0`).all(groupId, weekKey);
    for (const site of older) releaseSite(groupId, site.week_key, site, now, `weekly:${site.mine_id}:${site.end_at}`);
  }

  function ensureAttempts(groupId, dayKey, realmId, userId, now) {
    db.prepare(`INSERT OR IGNORE INTO mithril_mine_attempts
      (group_id,day_key,realm_id,user_id,updated_at) VALUES (?,?,?,?,?)`)
      .run(groupId, dayKey, realmId, userId, now);
    return db.prepare(`SELECT * FROM mithril_mine_attempts
      WHERE group_id=? AND day_key=? AND realm_id=? AND user_id=?`)
      .get(groupId, dayKey, realmId, userId);
  }

  function record(groupId, weekKey, realmId, userId, now, text) {
    const content = String(text || '').trim().slice(0, 240);
    if (!content) return;
    db.prepare(`INSERT INTO mithril_mine_records (group_id,week_key,realm_id,user_id,at,content)
      VALUES (?,?,?,?,?,?)`).run(groupId, weekKey, realmId, userId, now, content);
  }

  function memberRoom(groupId, weekKey, realmId, userId) {
    const row = db.prepare(`SELECT room_id FROM mithril_mine_members
      WHERE group_id=? AND week_key=? AND realm_id=? AND user_id=?`).get(groupId, weekKey, realmId, userId);
    return row ? Number(row.room_id) : 0;
  }

  function getSnapshot(groupId, weekKey, dayKey, roomId, realmId, userId, now) {
    const roomRows = db.prepare(`SELECT * FROM mithril_mine_sites
      WHERE group_id=? AND week_key=? AND room_id=? ORDER BY mine_id`)
      .all(groupId, weekKey, roomId);
    const memberMine = roomRows.find((site) => site.owner_realm_id === realmId
      && Number(site.owner_user_id) === userId);
    const attempt = ensureAttempts(groupId, dayKey, realmId, userId, now);
    const pending = db.prepare(`SELECT claim_id AS claimId,rewards_json AS rewardsJson
      FROM mithril_mine_claims WHERE realm_id=? AND user_id=? AND acknowledged_at=0
      ORDER BY created_at,claim_id LIMIT 100`).all(realmId, userId)
      .map((claim) => ({ claimId: claim.claimId, rewards: JSON.parse(claim.rewardsJson || '[]') }));
    return {
      roomId,
      mineList: roomRows.map((site) => {
        const owner = Number(site.owner_user_id) > 0 ? jsonObject(site.owner_json) : null;
        const mine = mineById.get(Number(site.config_id));
        const losses = jsonObject(site.loss_count_json);
        return {
          mineId: Number(site.mine_id),
          quality: mine ? mine.quality : 1,
          occupiedTime: Number(site.occupied_at) || 0,
          endTime: Number(site.end_at) || 0,
          ...(owner ? { occupied: {
            site: String(owner.site || ''), username: String(owner.username || ''),
            nickName: String(owner.nickName || ''), userKeys: String(owner.userKeys || ''),
            job: Number(owner.job) || 0, sexJob: Number(owner.sexJob) || 0,
            grades: Number(owner.grades) || 1, fashionArm: String(owner.fashionArm || ''),
            fashionWing: String(owner.fashionWing || ''), fashionCloth: String(owner.fashionCloth || ''),
            fashionHat: String(owner.fashionHat || ''), arm: String(owner.arm || ''),
            cloth: String(owner.cloth || ''), fightPower: Number(owner.fightPower) || 0,
            headId: Number(owner.headId) || 0, guildName: String(owner.guildName || ''),
            frame_Id: Number(owner.frame_Id) || 0,
          } } : {}),
          configId: mine ? mine.id : Number(site.config_id),
          plunderCount: Number(site.plunder_count) || 0,
          lossCount: Object.fromEntries(Object.entries(losses).map(([key, value]) => [key, asInt(value)])),
          state: 0,
          startProtectTime: Number(site.start_protect_at) || 0,
          protectSecond: Number(site.protect_seconds) || 0,
        };
      }),
      ...(memberMine ? { selfData: {
        roomId,
        mineId: Number(memberMine.mine_id),
        occupiedTime: Number(memberMine.occupied_at) || 0,
        endTime: Number(memberMine.end_at) || 0,
        configId: Number(memberMine.config_id),
        plunderCount: Number(memberMine.plunder_count) || 0,
        lossCount: Object.fromEntries(Object.entries(jsonObject(memberMine.loss_count_json))
          .map(([key, value]) => [key, asInt(value)])),
      } } : {}),
      todayPreyTimes: Number(attempt.plunder_used) || 0,
      todayBuyTimes: Number(attempt.plunder_bought) || 0,
      todayOccupyTimes: Number(attempt.occupy_used) || 0,
      buyOccupyTimes: Number(attempt.occupy_bought) || 0,
      claims: pending,
      records: db.prepare(`SELECT at,content FROM mithril_mine_records
        WHERE group_id=? AND week_key=? AND realm_id=? AND user_id=? ORDER BY record_id DESC LIMIT 50`)
        .all(groupId, weekKey, realmId, userId),
    };
  }

  function attemptAvailable(attempt, kind) {
    const free = kind === 'plunder' ? limits.freePlunder : limits.freeOccupy;
    const used = Number(kind === 'plunder' ? attempt.plunder_used : attempt.occupy_used) || 0;
    const bought = Number(kind === 'plunder' ? attempt.plunder_bought : attempt.occupy_bought) || 0;
    return used < free + bought;
  }

  function writeAttempt(groupId, dayKey, realmId, userId, kind, delta, now) {
    const col = kind === 'plunder' ? 'plunder_used' : 'occupy_used';
    db.prepare(`UPDATE mithril_mine_attempts SET ${col}=${col}+?,updated_at=?
      WHERE group_id=? AND day_key=? AND realm_id=? AND user_id=?`)
      .run(delta, now, groupId, dayKey, realmId, userId);
  }

  function buyAttempts(groupId, dayKey, realmId, userId, kind, flag, wallet, now) {
    const attempt = ensureAttempts(groupId, dayKey, realmId, userId, now);
    const boughtColumn = kind === 'plunder' ? 'plunder_bought' : 'occupy_bought';
    const prices = kind === 'plunder' ? limits.plunderPrices : limits.occupyPrices;
    const purchaseNumber = Number(attempt[boughtColumn]) + 1;
    const priceRow = prices.find((row) => row.count === purchaseNumber) || prices.at(-1);
    if (!priceRow) throw Object.assign(new Error('No more attempts can be purchased today.'), { statusCode: 409 });
    const price = Math.max(0, Number(priceRow.price) || 0);
    let bound = Math.max(0, asInt(wallet && wallet.boundBalens));
    let unbound = Math.max(0, asInt(wallet && wallet.balens));
    const useBoundFirst = Number(flag) !== 1;
    const fromBound = useBoundFirst ? Math.min(bound, price) : 0;
    const fromBalens = price - fromBound;
    if (fromBalens > unbound) throw Object.assign(new Error('Not enough Balens to buy a Mithril Mine attempt.'), { statusCode: 409 });
    bound -= fromBound;
    unbound -= fromBalens;
    db.prepare(`UPDATE mithril_mine_attempts SET ${boughtColumn}=?,updated_at=?
      WHERE group_id=? AND day_key=? AND realm_id=? AND user_id=?`)
      .run(purchaseNumber, now, groupId, dayKey, realmId, userId);
    return { price, fromBound, fromBalens, boundBalens: bound, balens: unbound };
  }

  function tryPlunder(groupId, weekKey, dayKey, realmId, userId, roomId, mineId, now) {
    const attempt = ensureAttempts(groupId, dayKey, realmId, userId, now);
    if (!attemptAvailable(attempt, 'plunder')) throw Object.assign(new Error('No Mithril Mine plunder attempts remain today.'), { statusCode: 409 });
    const target = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND room_id=? AND mine_id=?`).get(groupId, weekKey, roomId, mineId);
    if (!target || !Number(target.owner_user_id) || (target.owner_realm_id === realmId && Number(target.owner_user_id) === userId)) {
      throw Object.assign(new Error('That mine cannot be plundered.'), { statusCode: 409 });
    }
    if (Number(target.end_at) <= now) throw Object.assign(new Error('That mine has expired.'), { statusCode: 409 });
    if (Number(target.plunder_count) >= limits.maxPlundersPerMine) throw Object.assign(new Error('That mine has reached its plunder limit.'), { statusCode: 409 });
    const protectionEnd = Number(target.start_protect_at) + Number(target.protect_seconds) * 1000;
    if (protectionEnd > now) throw Object.assign(new Error('That mine is protected.'), { statusCode: 409 });
    const earned = accrued(target, now);
    const alreadyLost = jsonObject(target.loss_count_json);
    const alreadyPlundered = jsonObject(target.plundered_json);
    const taken = normalizeRewards(earned.map((item) => {
      const remaining = Math.max(0, item.count - (Number(alreadyLost[item.itemId]) || 0));
      return { itemId: item.itemId, count: Math.floor(remaining * limits.plunderPercent / 100) };
    }));
    if (!taken.length) throw Object.assign(new Error('This mine has not produced loot yet.'), { statusCode: 409 });
    writeAttempt(groupId, dayKey, realmId, userId, 'plunder', 1, now);
    const nextPlundered = { ...alreadyPlundered };
    for (const reward of taken) nextPlundered[reward.itemId] = (Number(nextPlundered[reward.itemId]) || 0) + reward.count;
    db.prepare(`UPDATE mithril_mine_sites SET plunder_count=plunder_count+1,plundered_json=?,updated_at=?
      WHERE group_id=? AND week_key=? AND room_id=? AND mine_id=?`)
      .run(JSON.stringify(nextPlundered), now, groupId, weekKey, roomId, mineId);
    db.prepare(`INSERT INTO mithril_mine_claims
      (claim_id,group_id,week_key,realm_id,user_id,source_key,rewards_json,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), groupId, weekKey, realmId, userId,
      `plunder:${mineId}:${now}`, JSON.stringify(taken), now);
    const nextLosses = { ...alreadyLost };
    for (const reward of taken) nextLosses[reward.itemId] = (Number(nextLosses[reward.itemId]) || 0) + reward.count;
    db.prepare(`UPDATE mithril_mine_sites SET loss_count_json=?,updated_at=?
      WHERE group_id=? AND week_key=? AND room_id=? AND mine_id=?`)
      .run(JSON.stringify(nextLosses), now, groupId, weekKey, roomId, mineId);
    const ownerName = String(jsonObject(target.owner_json).nickName || 'A player');
    record(groupId, weekKey, realmId, userId, now, `Você saqueou a Mina de Mithril de ${ownerName} e levou ${taken.map((item) => `${item.count} ${item.itemId === MITHRIL_ITEM_ID ? 'Mithril' : 'Adamantita'}`).join(', ')}.`);
    record(groupId, weekKey, target.owner_realm_id, Number(target.owner_user_id), now,
      `Sua Mina de Mithril foi saqueada por um jogador de ${realmId}.`);
  }

  function tryOccupy(groupId, weekKey, dayKey, realmId, userId, roomId, mineId, member, now) {
    const attempt = ensureAttempts(groupId, dayKey, realmId, userId, now);
    if (!attemptAvailable(attempt, 'occupy')) throw Object.assign(new Error('No Mithril Mine occupation attempts remain today.'), { statusCode: 409 });
    const target = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND room_id=? AND mine_id=?`).get(groupId, weekKey, roomId, mineId);
    if (!target) throw Object.assign(new Error('That mine no longer exists.'), { statusCode: 404 });
    if (Number(target.owner_user_id) && target.owner_realm_id === realmId && Number(target.owner_user_id) === userId) {
      throw Object.assign(new Error('You already occupy that mine.'), { statusCode: 409 });
    }
    if (Number(target.owner_user_id) && Number(target.end_at) <= now) {
      releaseSite(groupId, weekKey, target, now, `expired:${target.mine_id}:${target.end_at}`);
    }
    const current = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND room_id=? AND mine_id=?`).get(groupId, weekKey, roomId, mineId);
    const mine = mineById.get(Number(current.config_id));
    const ownedOfType = db.prepare(`SELECT COUNT(*) AS count FROM mithril_mine_sites
      WHERE group_id=? AND week_key=? AND owner_realm_id=? AND owner_user_id=? AND config_id=? AND end_at>?`)
      .get(groupId, weekKey, realmId, userId, Number(current.config_id), now);
    if (Number(ownedOfType && ownedOfType.count) >= Number(mine && mine.mineLimit || 1)) {
      throw Object.assign(new Error('You already occupy the maximum number of mines of this size.'), { statusCode: 409 });
    }
    if (Number(current.owner_user_id)) {
      const protectionEnd = Number(current.start_protect_at) + Number(current.protect_seconds) * 1000;
      if (protectionEnd > now) throw Object.assign(new Error('That mine is protected.'), { statusCode: 409 });
      const defender = jsonObject(current.owner_json);
      if (Number(member.fightPower) < Number(defender.fightPower || 0)) {
        writeAttempt(groupId, dayKey, realmId, userId, 'occupy', 1, now);
        record(groupId, weekKey, realmId, userId, now, `Seu desafio por uma Mina de Mithril foi repelido por ${defender.nickName || 'o dono'}.`);
        record(groupId, weekKey, current.owner_realm_id, Number(current.owner_user_id), now,
          `Sua Mina de Mithril se defendeu de um desafio de ocupação.`);
        return { won: false };
      }
    }
    const fresh = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND room_id=? AND mine_id=?`).get(groupId, weekKey, roomId, mineId);
    if (Number(fresh.owner_user_id)) releaseSite(groupId, weekKey, fresh, now, `captured:${fresh.mine_id}:${now}`);
    const cleared = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND room_id=? AND mine_id=?`).get(groupId, weekKey, roomId, mineId);
    const occupiedMine = mineById.get(Number(cleared.config_id)) || publicMines[0];
    const endAt = now + Math.max(1, Number(occupiedMine && occupiedMine.durationSeconds) || 28800) * 1000;
    db.prepare(`UPDATE mithril_mine_sites SET owner_realm_id=?,owner_user_id=?,owner_json=?,occupied_at=?,end_at=?,
      plunder_count=0,loss_count_json='{}',plundered_json='{}',start_protect_at=0,protect_seconds=0,updated_at=?
      WHERE group_id=? AND week_key=? AND room_id=? AND mine_id=?`)
      .run(realmId, userId, JSON.stringify(member), now, endAt, now, groupId, weekKey, roomId, mineId);
    writeAttempt(groupId, dayKey, realmId, userId, 'occupy', 1, now);
    record(groupId, weekKey, realmId, userId, now, `Você ocupou uma Mina de Mithril de nível ${Number(occupiedMine && occupiedMine.quality) || 1}.`);
    return { won: true };
  }

  function protectMine(groupId, weekKey, realmId, userId, roomId, mineId, count, now) {
    const amount = Math.max(1, Math.min(999, asInt(count, 1)));
    const target = db.prepare(`SELECT * FROM mithril_mine_sites WHERE group_id=? AND week_key=?
      AND room_id=? AND mine_id=? AND owner_realm_id=? AND owner_user_id=?`)
      .get(groupId, weekKey, roomId, mineId, realmId, userId);
    if (!target || Number(target.end_at) <= now) throw Object.assign(new Error('Your Mithril Mine is no longer active.'), { statusCode: 409 });
    const oldProtectionEnd = Number(target.start_protect_at) + Number(target.protect_seconds) * 1000;
    const currentEnd = Math.min(Number(target.end_at), Math.max(now, oldProtectionEnd));
    const nextEnd = Math.min(Number(target.end_at), currentEnd + amount * limits.protectionSeconds * 1000);
    if (nextEnd <= oldProtectionEnd) throw Object.assign(new Error('This mine is already protected until it expires.'), { statusCode: 409 });
    const start = oldProtectionEnd > now ? Number(target.start_protect_at) : now;
    db.prepare(`UPDATE mithril_mine_sites SET start_protect_at=?,protect_seconds=?,updated_at=?
      WHERE group_id=? AND week_key=? AND room_id=? AND mine_id=?`)
      .run(start, Math.ceil((nextEnd - start) / 1000), now, groupId, weekKey, roomId, mineId);
  }

  function acknowledgeClaims(realmId, userId, claimIds, now) {
    const ids = [...new Set((Array.isArray(claimIds) ? claimIds : []).map((id) => String(id || '').trim())
      .filter((id) => /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 100);
    const update = db.prepare(`UPDATE mithril_mine_claims SET acknowledged_at=?
      WHERE claim_id=? AND realm_id=? AND user_id=? AND acknowledged_at=0`);
    for (const id of ids) update.run(now, id, realmId, userId);
  }

  function run(body, realm) {
    const now = Math.max(1, asInt(body.now, Date.now()));
    const userId = asInt(body.userId);
    const realmId = String(realm.id).toLowerCase();
    const group = findGroup(realm, body.groupId);
    if (!group) throw Object.assign(new Error('This realm is not assigned to the requested Mithril Mine group.'), { statusCode: 403 });
    if (userId <= 0) throw Object.assign(new Error('A valid character is required.'), { statusCode: 400 });
    const { dayKey, weekKey } = resetKeys(now);
    const member = body.member && typeof body.member === 'object' ? body.member : {};
    const op = asInt(body.op, -1);
    if (![0, 1, 2, 3, 4, 5, 6, 7, 8].includes(op)) {
      throw Object.assign(new Error('Unknown Mithril Mine operation.'), { statusCode: 400 });
    }
    const requestKey = String(body.requestKey || '').trim().slice(0, 120);

    db.exec('BEGIN IMMEDIATE');
    try {
      if (requestKey) {
        const previous = db.prepare(`SELECT response_json FROM mithril_mine_requests
          WHERE realm_id=? AND user_id=? AND request_key=?`).get(realmId, userId, requestKey);
        if (previous) {
          db.exec('COMMIT');
          return JSON.parse(previous.response_json);
        }
      }
      db.prepare('DELETE FROM mithril_mine_requests WHERE created_at<?').run(now - 24 * 60 * 60 * 1000);
      settleExpired(group.id, weekKey, now);
      const roomId = assignRoom(group.id, weekKey, realmId, userId, member, now);
      let purchase = null;
      let outcome = null;
      if (op === 3 || op === 7) {
        purchase = buyAttempts(group.id, dayKey, realmId, userId,
          op === 3 ? 'plunder' : 'occupy', body.flag, body.wallet || {}, now);
      } else if (op === 1) {
        outcome = tryPlunder(group.id, weekKey, dayKey, realmId, userId, roomId, asInt(body.mineId), now);
      } else if (op === 2) {
        outcome = tryOccupy(group.id, weekKey, dayKey, realmId, userId, roomId,
          asInt(body.mineId), member, now);
      } else if (op === 8) {
        if (asInt(body.itemId) !== PROTECTION_ITEM_ID) {
          throw Object.assign(new Error('That item cannot protect a Mithril Mine.'), { statusCode: 400 });
        }
        protectMine(group.id, weekKey, realmId, userId, roomId, asInt(body.mineId), body.itemCount, now);
      }

      const snapshot = getSnapshot(group.id, weekKey, dayKey, roomId, realmId, userId, now);
      const response = {
        ok: true,
        groupId: group.id,
        room: {
          roomId: snapshot.roomId,
          mineList: snapshot.mineList,
          selfData: snapshot.selfData || null,
          todayPreyTimes: snapshot.todayPreyTimes,
          todayBuyTimes: snapshot.todayBuyTimes,
          todayOccupyTimes: snapshot.todayOccupyTimes,
          buyOccupyTimes: snapshot.buyOccupyTimes,
        },
        claims: snapshot.claims,
        records: snapshot.records,
        purchase,
        outcome,
      };
      if (requestKey) {
        db.prepare(`INSERT INTO mithril_mine_requests (realm_id,user_id,request_key,response_json,created_at)
          VALUES (?,?,?,?,?)`).run(realmId, userId, requestKey, JSON.stringify(response), now);
      }
      db.exec('COMMIT');
      return response;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function acknowledge(body, realm) {
    const userId = asInt(body.userId);
    if (userId <= 0) throw Object.assign(new Error('A valid character is required.'), { statusCode: 400 });
    db.exec('BEGIN IMMEDIATE');
    try {
      acknowledgeClaims(String(realm.id).toLowerCase(), userId, body.claimIds, Date.now());
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    return { ok: true };
  }

  function info() {
    return { limits, publicMines: publicMines.map(({ id, quality, durationSeconds, mineLimit }) => ({
      id, quality, durationSeconds, mineLimit,
    })) };
  }

  return { run, acknowledge, info, constants: { MITHRIL_ITEM_ID, ADAMANTITE_ITEM_ID, PROTECTION_ITEM_ID } };
}

module.exports = { createMithrilMineService, resetKeys };
