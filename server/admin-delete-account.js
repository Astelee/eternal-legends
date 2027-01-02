'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Account deletion for the Eternal Legends admin panel (Diego, 2027-01-02:
// "delete every account except Dex"). There is no GM role and no delete in
// the game client, so this is the only deletion path. It removes the realm
// account row (whose whole character lives in its game_state JSON) and the
// linked cross-server global account row; without the global row the login
// flow (ensureRealmAccount) would silently recreate the realm account.
//
// Safety rules, all enforced here, not by the caller:
// - Account 23 (Dex / Wisadex) can never be deleted. The id is hard-coded:
//   a typo in a request body must not be able to wipe the only account
//   that matters.
// - The caller must pass the realm `db` and the cross-server `crossDb`.
// - A JSON backup of both rows is written to DATA_DIR/account-deletion-
//   backups/ BEFORE any row is deleted; a failed backup aborts the delete.
// - Deleting a guild creator/leader dissolves the guild (ON DELETE CASCADE
//   on local_guilds.creator_id / leader_id). If the guild has other members
//   besides the deleted account, the delete is refused so no other player
//   loses their guild.
const PROTECTED_ACCOUNT_IDS = new Set([23]);

function runTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function tableExists(db, name) {
  try {
    return db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type = ? AND name = ?')
      .get('table', name).n > 0;
  } catch {
    return false;
  }
}

function countWhere(db, table, where, params) {
  if (!tableExists(db, table)) return 0;
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params).n) || 0;
}

function deleteWhere(db, table, where, params) {
  if (!tableExists(db, table)) return 0;
  return Number(db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...params).changes) || 0;
}

// Deletes one realm account and its linked global account. Returns a report
// describing everything removed. Throws an Error with `code` on refusal:
// 'invalid-account-id' | 'account-not-found' | 'account-protected' |
// 'guild-has-other-members' | 'backup-failed'.
function deleteRealmAccount({ db, crossDb, userId, dataDir, closeSession } = {}) {
  const targetId = Number(userId);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    const error = new Error('Choose an account to delete.');
    error.code = 'invalid-account-id';
    throw error;
  }
  if (PROTECTED_ACCOUNT_IDS.has(targetId)) {
    const error = new Error('That account is protected and cannot be deleted.');
    error.code = 'account-protected';
    throw error;
  }
  if (!db || !crossDb) throw new Error('deleteRealmAccount requires db and crossDb.');

  const row = db.prepare('SELECT * FROM accounts WHERE user_id = ?').get(targetId);
  if (!row) {
    const error = new Error(`Account ${targetId} does not exist.`);
    error.code = 'account-not-found';
    throw error;
  }
  const globalAccountId = Number(row.global_account_id) || null;
  const globalRow = globalAccountId
    ? crossDb.prepare('SELECT * FROM global_accounts WHERE global_account_id = ?').get(globalAccountId)
    : crossDb.prepare('SELECT * FROM global_accounts WHERE username = ? COLLATE NOCASE')
      .get(String(row.username || ''));
  const resolvedGlobalId = Number((globalRow && globalRow.global_account_id) || globalAccountId) || null;

  // Guild guard: deleting a creator/leader dissolves the guild. Refuse when
  // other members would lose their guild; a solo guild may dissolve.
  const membership = db.prepare(`SELECT m.guild_id, m.role, g.name AS guild_name, g.creator_id, g.leader_id
    FROM local_guild_members m JOIN local_guilds g ON g.guild_id = m.guild_id
    WHERE m.user_id = ?`).get(targetId);
  let guild = null;
  if (membership) {
    const otherMembers = countWhere(db, 'local_guild_members', 'guild_id = ? AND user_id <> ?', [membership.guild_id, targetId]);
    const isLeader = Number(membership.creator_id) === targetId || Number(membership.leader_id) === targetId;
    guild = {
      guildId: Number(membership.guild_id),
      guildName: String(membership.guild_name || ''),
      role: Number(membership.role) || 0,
      isLeader,
      otherMembers,
    };
    if (isLeader && otherMembers > 0) {
      const error = new Error(`Account ${targetId} leads guild "${guild.guildName}" with ${otherMembers} other member(s). Transfer leadership first.`);
      error.code = 'guild-has-other-members';
      error.guild = guild;
      throw error;
    }
  }

  // Backup first: both rows, in full, so a restore is a plain re-INSERT.
  // A failed backup aborts the delete — never delete without a backup.
  const backup = {
    deletedAt: Date.now(),
    realmAccount: row,
    globalAccount: globalRow || null,
  };
  let backupPath = null;
  if (dataDir) {
    const backupDir = path.join(String(dataDir), 'account-deletion-backups');
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      const safeName = String(row.username || targetId).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 48) || String(targetId);
      backupPath = path.join(backupDir, `${targetId}-${safeName}-${backup.deletedAt}.json`);
      fs.writeFileSync(backupPath, `${JSON.stringify(backup, null, 2)}\n`, 'utf8');
    } catch (error) {
      const failure = new Error(`Could not write the account backup: ${error.message}`);
      failure.code = 'backup-failed';
      throw failure;
    }
  }

  const removed = {
    sessions: 0,
    guildMemberships: 0,
    guildsDissolved: [],
    rankingBaselines: 0,
    adminCoinLedger: 0,
    redeemClaims: 0,
    arcaneFeastExchanges: 0,
    mithrilMembers: 0,
    mithrilAttempts: 0,
    mithrilClaims: 0,
    mithrilRecords: 0,
    mithrilSitesReleased: 0,
    globalSessions: 0,
  };

  runTransaction(db, () => {
    // Transient Mithril Mine rows carry the user id with no foreign key, so
    // they need explicit cleanup. A mine site owned by the deleted account
    // is released (shared room resource) instead of deleted.
    removed.mithrilMembers = deleteWhere(db, 'mithril_mine_members', 'user_id = ?', [targetId]);
    removed.mithrilAttempts = deleteWhere(db, 'mithril_mine_attempts', 'user_id = ?', [targetId]);
    removed.mithrilClaims = deleteWhere(db, 'mithril_mine_claims', 'user_id = ?', [targetId]);
    removed.mithrilRecords = deleteWhere(db, 'mithril_mine_records', 'user_id = ?', [targetId]);
    if (tableExists(db, 'mithril_mine_sites')) {
      removed.mithrilSitesReleased = Number(db.prepare(`UPDATE mithril_mine_sites
        SET owner_realm_id = '', owner_user_id = 0, owner_json = '{}', occupied_at = 0, end_at = 0
        WHERE owner_user_id = ?`).run(targetId).changes) || 0;
    }
    // Count what the cascade is about to remove, for the report.
    removed.sessions = countWhere(db, 'sessions', 'user_id = ?', [targetId]);
    removed.guildMemberships = countWhere(db, 'local_guild_members', 'user_id = ?', [targetId]);
    removed.rankingBaselines = countWhere(db, 'ranking_period_baselines', 'user_id = ?', [targetId]);
    removed.adminCoinLedger = countWhere(db, 'admin_coin_ledger', 'user_id = ?', [targetId]);
    removed.redeemClaims = countWhere(db, 'admin_redeem_claims', 'user_id = ?', [targetId]);
    removed.arcaneFeastExchanges = countWhere(db, 'arcane_feast_exchanges', 'shipper_id = ?', [targetId]);
    if (guild && guild.isLeader && guild.otherMembers === 0) {
      removed.guildsDissolved.push({ guildId: guild.guildId, guildName: guild.guildName });
    }
    // The ON DELETE CASCADE foreign keys on sessions, guild tables, ranking
    // baselines, the admin coin ledger and redeem claims do the rest.
    db.prepare('DELETE FROM accounts WHERE user_id = ?').run(targetId);
  });

  if (resolvedGlobalId) {
    removed.globalSessions = Number(
      crossDb.prepare('DELETE FROM global_sessions WHERE global_account_id = ?').run(resolvedGlobalId).changes,
    ) || 0;
    crossDb.prepare('DELETE FROM global_accounts WHERE global_account_id = ?').run(resolvedGlobalId);
  }

  let sessionClosed = false;
  if (typeof closeSession === 'function') {
    try { sessionClosed = Boolean(closeSession(targetId)); } catch {}
  }

  return {
    ok: true,
    deletedUserId: targetId,
    username: String(row.username || ''),
    nickName: String(row.nick_name || ''),
    grade: Number(row.grade) || 0,
    hadCharacter: Number(row.has_character) !== 0,
    globalAccountId: resolvedGlobalId,
    guild,
    removed,
    sessionClosed,
    backupPath,
  };
}

// Lists every realm account, including ones without a character (the
// accounts/search endpoint only returns has_character = 1, which hides the
// login-only test accounts). For the admin panel and for verifying a
// deletion actually removed the row.
function listRealmAccounts(db) {
  return db.prepare(`SELECT user_id, global_account_id, username, nick_name, grade,
      has_character, admin_coins, created_at, last_login_at
    FROM accounts ORDER BY user_id`).all().map((row) => ({
    userId: Number(row.user_id),
    globalAccountId: Number(row.global_account_id) || null,
    username: String(row.username || ''),
    nickName: String(row.nick_name || ''),
    grade: Number(row.grade) || 0,
    hasCharacter: Number(row.has_character) !== 0,
    adminCoins: Math.max(0, Number(row.admin_coins) || 0),
    createdAt: Number(row.created_at) || 0,
    lastLoginAt: Number(row.last_login_at) || 0,
    protected: PROTECTED_ACCOUNT_IDS.has(Number(row.user_id)),
  }));
}

module.exports = { PROTECTED_ACCOUNT_IDS, deleteRealmAccount, listRealmAccounts };
