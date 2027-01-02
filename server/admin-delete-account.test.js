'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const {
  PROTECTED_ACCOUNT_IDS,
  deleteRealmAccount,
  listRealmAccounts,
} = require('./admin-delete-account');

const REALM_SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE accounts (
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    global_account_id INTEGER,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT,
    nick_name TEXT NOT NULL,
    site TEXT NOT NULL DEFAULT 'Local',
    grade INTEGER NOT NULL DEFAULT 1,
    sex INTEGER NOT NULL DEFAULT 1,
    job INTEGER NOT NULL DEFAULT 1,
    head_id INTEGER NOT NULL DEFAULT 1,
    camp INTEGER NOT NULL DEFAULT 1,
    admin_coins INTEGER NOT NULL DEFAULT 0,
    has_character INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER,
    game_state TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE arcane_feast_exchanges (
    exchange_id TEXT PRIMARY KEY,
    shipper_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    shipper_name TEXT NOT NULL DEFAULT '',
    item_a_id INTEGER NOT NULL,
    item_b_id INTEGER NOT NULL,
    state INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE local_guilds (
    guild_id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    creator_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    leader_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    level INTEGER NOT NULL DEFAULT 1,
    wealth INTEGER NOT NULL DEFAULT 0,
    supply INTEGER NOT NULL DEFAULT 0,
    levels_json TEXT NOT NULL DEFAULT '{}',
    upgrade_cooldown_started_at INTEGER NOT NULL DEFAULT 0,
    upgrade_cooldown_seconds INTEGER NOT NULL DEFAULT 0,
    max_members INTEGER NOT NULL DEFAULT 32,
    open_app INTEGER NOT NULL DEFAULT 1,
    placard TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    group_placard TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE local_guild_members (
    guild_id INTEGER NOT NULL REFERENCES local_guilds(guild_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL UNIQUE REFERENCES accounts(user_id) ON DELETE CASCADE,
    role INTEGER NOT NULL DEFAULT 1,
    offer INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE local_guild_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id INTEGER NOT NULL REFERENCES local_guilds(guild_id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES accounts(user_id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE local_guild_contributions (
    contribution_id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id INTEGER NOT NULL REFERENCES local_guilds(guild_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    currency TEXT NOT NULL,
    amount INTEGER NOT NULL,
    contribution INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE local_guild_dungeon_players (
    guild_id INTEGER NOT NULL REFERENCES local_guilds(guild_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    day_key TEXT NOT NULL DEFAULT '',
    day_times INTEGER NOT NULL DEFAULT 0,
    week_key TEXT NOT NULL DEFAULT '',
    week_extra_times INTEGER NOT NULL DEFAULT 0,
    total_damage INTEGER NOT NULL DEFAULT 0,
    attack_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE local_guild_dungeon_damage (
    guild_id INTEGER NOT NULL REFERENCES local_guilds(guild_id) ON DELETE CASCADE,
    node_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    total_damage INTEGER NOT NULL DEFAULT 0,
    attack_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, node_id, user_id)
  );
  CREATE TABLE ranking_period_baselines (
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    metric TEXT NOT NULL,
    period_key TEXT NOT NULL,
    value INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, metric, period_key)
  );
  CREATE TABLE admin_coin_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    delta INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    reference_id TEXT UNIQUE,
    product_id TEXT NOT NULL DEFAULT '',
    usd_cents INTEGER NOT NULL DEFAULT 0,
    balens_delta INTEGER NOT NULL DEFAULT 0,
    vip_exp_delta INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE admin_redeem_codes (
    code_id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    rewards_json TEXT NOT NULL,
    max_claims INTEGER NOT NULL,
    expires_at INTEGER,
    note TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE admin_redeem_claims (
    code_id INTEGER NOT NULL REFERENCES admin_redeem_codes(code_id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
    claimed_at INTEGER NOT NULL,
    PRIMARY KEY(code_id, user_id)
  );
  CREATE TABLE mithril_mine_members (
    group_id TEXT NOT NULL, week_key TEXT NOT NULL, room_id INTEGER NOT NULL,
    realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, member_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(group_id, week_key, realm_id, user_id)
  );
  CREATE TABLE mithril_mine_sites (
    group_id TEXT NOT NULL, week_key TEXT NOT NULL, room_id INTEGER NOT NULL, mine_id INTEGER NOT NULL,
    config_id INTEGER NOT NULL, owner_realm_id TEXT NOT NULL DEFAULT '', owner_user_id INTEGER NOT NULL DEFAULT 0,
    owner_json TEXT NOT NULL DEFAULT '{}', occupied_at INTEGER NOT NULL DEFAULT 0,
    end_at INTEGER NOT NULL DEFAULT 0, plunder_count INTEGER NOT NULL DEFAULT 0,
    loss_count_json TEXT NOT NULL DEFAULT '{}', plundered_json TEXT NOT NULL DEFAULT '{}',
    start_protect_at INTEGER NOT NULL DEFAULT 0, protect_seconds INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(group_id, week_key, room_id, mine_id)
  );
  CREATE TABLE mithril_mine_attempts (
    group_id TEXT NOT NULL, day_key TEXT NOT NULL, realm_id TEXT NOT NULL, user_id INTEGER NOT NULL,
    plunder_used INTEGER NOT NULL DEFAULT 0, plunder_bought INTEGER NOT NULL DEFAULT 0,
    occupy_used INTEGER NOT NULL DEFAULT 0, occupy_bought INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(group_id, day_key, realm_id, user_id)
  );
  CREATE TABLE mithril_mine_claims (
    claim_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, week_key TEXT NOT NULL,
    realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, source_key TEXT NOT NULL,
    rewards_json TEXT NOT NULL, created_at INTEGER NOT NULL, acknowledged_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE(group_id, week_key, realm_id, user_id, source_key)
  );
  CREATE TABLE mithril_mine_records (
    record_id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, week_key TEXT NOT NULL,
    realm_id TEXT NOT NULL, user_id INTEGER NOT NULL, at INTEGER NOT NULL, content TEXT NOT NULL
  );
`;

const CROSS_SCHEMA = `
  CREATE TABLE global_accounts (
    global_account_id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER,
    last_realm_id TEXT,
    last_character_login_at INTEGER
  );
  CREATE TABLE global_sessions (
    token TEXT PRIMARY KEY,
    global_account_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
`;

function makeDbs() {
  const db = new DatabaseSync(':memory:');
  db.exec(REALM_SCHEMA);
  const crossDb = new DatabaseSync(':memory:');
  crossDb.exec(CROSS_SCHEMA);
  return { db, crossDb };
}

function insertAccount(db, crossDb, { userId, username, globalId = null, hasCharacter = 1, grade = 1 }) {
  let globalAccountId = globalId;
  if (globalAccountId === null) {
    globalAccountId = Number(crossDb.prepare(
      'INSERT INTO global_accounts (username, password_hash, created_at) VALUES (?, ?, ?) RETURNING global_account_id',
    ).get(username, 'hash', Date.now()).global_account_id);
  }
  const row = db.prepare(`INSERT INTO accounts
    (user_id, global_account_id, username, nick_name, grade, has_character, created_at, game_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING user_id`).get(
    userId, globalAccountId, username, username, grade, hasCharacter, Date.now(), '{}');
  return { userId: Number(row.user_id), globalAccountId };
}

function seedDex(db, crossDb) {
  return insertAccount(db, crossDb, { userId: 23, username: 'Wisadex', grade: 160 });
}

test('deletes an account with character, sessions, ledger, ranking and global rows', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-delete-backup-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  seedDex(db, crossDb);
  const victim = insertAccount(db, crossDb, { userId: 24, username: 'Seraphina', grade: 3 });
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run('tok-24', 24, Date.now(), Date.now() + 3600000);
  db.prepare(`INSERT INTO admin_coin_ledger (user_id, kind, delta, balance_after, created_at)
    VALUES (?, 'grant', 7, 7, ?)`).run(24, Date.now());
  db.prepare(`INSERT INTO ranking_period_baselines (user_id, metric, period_key, value, updated_at)
    VALUES (?, 'power', 'day-1', 1271, ?)`).run(24, Date.now());
  crossDb.prepare('INSERT INTO global_sessions (token, global_account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run('gtok-24', victim.globalAccountId, Date.now(), Date.now() + 3600000);

  let closed = [];
  const report = deleteRealmAccount({
    db, crossDb, userId: 24, dataDir, closeSession: (id) => { closed.push(id); return true; },
  });

  assert.equal(report.deletedUserId, 24);
  assert.equal(report.username, 'Seraphina');
  assert.equal(report.globalAccountId, victim.globalAccountId);
  assert.equal(report.removed.sessions, 1);
  assert.equal(report.removed.adminCoinLedger, 1);
  assert.equal(report.removed.rankingBaselines, 1);
  assert.equal(report.removed.globalSessions, 1);
  assert.deepEqual(closed, [24]);
  assert.equal(report.sessionClosed, true);
  assert.ok(report.backupPath && fs.existsSync(report.backupPath));
  const backup = JSON.parse(fs.readFileSync(report.backupPath, 'utf8'));
  assert.equal(backup.realmAccount.username, 'Seraphina');
  assert.equal(backup.globalAccount.username, 'Seraphina');
  // Dex and his rows are untouched.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
  assert.equal(db.prepare('SELECT username FROM accounts WHERE user_id = 23').get().username, 'Wisadex');
  assert.equal(crossDb.prepare('SELECT COUNT(*) AS n FROM global_accounts').get().n, 1);
  assert.equal(listRealmAccounts(db).length, 1);
});

test('deletes a login-only account with no character and no global link', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  seedDex(db, crossDb);
  db.prepare(`INSERT INTO accounts (user_id, username, nick_name, has_character, created_at, game_state)
    VALUES (34, 'teste-login-muse', 'teste-login-muse', 0, ?, '{}')`).run(Date.now());
  const report = deleteRealmAccount({ db, crossDb, userId: 34 });
  assert.equal(report.deletedUserId, 34);
  assert.equal(report.hadCharacter, false);
  assert.equal(report.globalAccountId, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
});

test('refuses to delete account 23 (Dex)', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  assert.ok(PROTECTED_ACCOUNT_IDS.has(23));
  seedDex(db, crossDb);
  assert.throws(
    () => deleteRealmAccount({ db, crossDb, userId: 23 }),
    (error) => error.code === 'account-protected',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
});

test('refuses unknown accounts and invalid ids', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  seedDex(db, crossDb);
  assert.throws(
    () => deleteRealmAccount({ db, crossDb, userId: 999 }),
    (error) => error.code === 'account-not-found',
  );
  for (const bad of [0, -1, NaN, 'x', null, undefined]) {
    assert.throws(
      () => deleteRealmAccount({ db, crossDb, userId: bad }),
      (error) => error.code === 'invalid-account-id',
    );
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
});

test('refuses to delete a guild leader whose guild has other members', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  seedDex(db, crossDb);
  insertAccount(db, crossDb, { userId: 31, username: 'ivoneide', grade: 100 });
  const guild = db.prepare(`INSERT INTO local_guilds
    (name, creator_id, leader_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
    RETURNING guild_id`).get('Guilda Teste', 31, 31, Date.now(), Date.now());
  db.prepare('INSERT INTO local_guild_members (guild_id, user_id, joined_at) VALUES (?, ?, ?)')
    .run(guild.guild_id, 31, Date.now());
  db.prepare('INSERT INTO local_guild_members (guild_id, user_id, joined_at) VALUES (?, ?, ?)')
    .run(guild.guild_id, 23, Date.now());
  assert.throws(
    () => deleteRealmAccount({ db, crossDb, userId: 31 }),
    (error) => error.code === 'guild-has-other-members',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM local_guilds').get().n, 1);
});

test('deletes a solo guild leader and dissolves the empty guild', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  seedDex(db, crossDb);
  insertAccount(db, crossDb, { userId: 32, username: 'neide', grade: 37 });
  const guild = db.prepare(`INSERT INTO local_guilds
    (name, creator_id, leader_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
    RETURNING guild_id`).get('Guilda Solo', 32, 32, Date.now(), Date.now());
  db.prepare('INSERT INTO local_guild_members (guild_id, user_id, joined_at) VALUES (?, ?, ?)')
    .run(guild.guild_id, 32, Date.now());
  const report = deleteRealmAccount({ db, crossDb, userId: 32 });
  assert.equal(report.removed.guildsDissolved.length, 1);
  assert.equal(report.removed.guildsDissolved[0].guildName, 'Guilda Solo');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM local_guilds').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
});

test('cleans mithril rows and releases a mine site owned by the deleted account', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  seedDex(db, crossDb);
  insertAccount(db, crossDb, { userId: 25, username: 'teste', grade: 2 });
  db.prepare(`INSERT INTO mithril_mine_members
    (group_id, week_key, room_id, realm_id, user_id, member_json, updated_at)
    VALUES ('local', '2027-01-02', 1, 'ragezone', 25, '{}', ?)`)
    .run(Date.now());
  db.prepare(`INSERT INTO mithril_mine_attempts
    (group_id, day_key, realm_id, user_id, updated_at) VALUES ('local', '2027-01-02', 'ragezone', 25, ?)`)
    .run(Date.now());
  db.prepare(`INSERT INTO mithril_mine_sites
    (group_id, week_key, room_id, mine_id, config_id, owner_realm_id, owner_user_id, occupied_at, end_at, updated_at)
    VALUES ('local', '2027-01-02', 1, 1, 1, 'ragezone', 25, 1000, 2000, ?)`)
    .run(Date.now());
  const report = deleteRealmAccount({ db, crossDb, userId: 25 });
  assert.equal(report.removed.mithrilMembers, 1);
  assert.equal(report.removed.mithrilAttempts, 1);
  assert.equal(report.removed.mithrilSitesReleased, 1);
  const site = db.prepare('SELECT owner_user_id, occupied_at FROM mithril_mine_sites').get();
  assert.equal(site.owner_user_id, 0);
  assert.equal(site.occupied_at, 0);
});

test('listRealmAccounts returns every account including login-only ones', (t) => {
  const { db, crossDb } = makeDbs();
  t.after(() => { db.close(); crossDb.close(); });
  seedDex(db, crossDb);
  insertAccount(db, crossDb, { userId: 24, username: 'Seraphina', grade: 3 });
  db.prepare(`INSERT INTO accounts (user_id, username, nick_name, has_character, created_at, game_state)
    VALUES (34, 'teste-login-muse', 'teste-login-muse', 0, ?, '{}')`).run(Date.now());
  const list = listRealmAccounts(db);
  assert.deepEqual(list.map((entry) => entry.userId), [23, 24, 34]);
  assert.equal(list.find((entry) => entry.userId === 23).protected, true);
  assert.equal(list.find((entry) => entry.userId === 34).hasCharacter, false);
});
