'use strict';

// World Boss (Chefão Mundial / CG) — the scheduled boss: Bloodfang
// (campaign 5001, 11:30–12:30) and the evening Bloodfang (5003, 21:00–22:00).
//
// Diego's report (2026-12-30 ~09:22 -03): entering the World Boss threw him
// into a multiplayer-like room instead of straight into the waiting place
// before the fight; the boss has a fixed schedule with warnings at 15, 10
// and 5 minutes before it opens, then an "opened" warning in the open chat;
// and after it opens a 5-minute countdown releases the attack whether the
// player is already inside or not. Follow-up (2026-12-30 ~09:23 -03): every
// attack shows the damage dealt and the gold received; whoever lands the
// last hit wins the boss title, activated directly on the account, plus
// 5,000,000 gold.
//
// How it works now:
// * ONE shared HP pool per opening (campaignId + opening date). The pool
//   total is the boss instance's total HP (sum of enemyMaxHp of the first
//   fight of the opening); every finished fight — victory or defeat — deals
//   its damage to the pool. The fight that brings the pool to 0 lands the
//   last hit.
// * Gold per damage: 1 gold per 100 damage (floor(damage / StandardDamage)
//   x 100). No formula exists in the release data, so this is a documented
//   local rate, not an official one. The last hit adds the config's
//   WorldBoss_WarmRewardLimit (5,000,000 in the live config).
// * Last-hit title: the t_s_appell row with CondtionType 11 whose Para
//   includes the campaignId, preferring the most specific Para (fewest
//   entries): 32 "Caçador de Lobos" for 5001, 43 "Assassino do Chefão
//   Mundial" for 5003 (43 covers 5001–5008, 1002 "Salvador do Caos" covers
//   Ragnoch 5002/5004, phase 2 — not in scope).
// * The attack countdown is server-wide: it starts at the opening time and
//   runs whether anyone is inside. Entering late (after the 5 minutes)
//   only means the attack is already released — the player still attacks
//   when HE chooses (clicking the boss node, enter-battle, or walking up
//   to it). The server never starts the fight by itself: no auto-path,
//   no immediate battle, no wait timer (Diego's report, 2026-12-30
//   ~18:49 -03 — the old "entering late starts the fight at once" design
//   was wrong).
// * Announcements go to the open/global chat (channel 10) — the same
//   channel as the world messages via horn.
//
// This module owns no sockets and no accounts: server/index.js wires the
// packets, the broadcasts and the gold/title grants. The in-memory pool and
// the announcement milestones live here and are keyed per opening, so a
// restart simply starts a fresh pool/milestones for the current opening.

const WORLD_BOSS_CAMPAIGN_IDS = [5001, 5003];
// Gold per StandardDamage (10,000) of damage dealt — see the header.
const WORLD_BOSS_GOLD_PER_STANDARD_DAMAGE = 100;
// Fallback when the config value is missing; the live config sets
// WorldBoss_WarmRewardLimit = 5,000,000 (Diego's last-hit reward).
const WORLD_BOSS_LAST_HIT_GOLD_FALLBACK = 5000000;
const WORLD_BOSS_ANNOUNCE_MINUTES = [15, 10, 5];

function nonNegativeInt(value) {
  const parsed = Math.floor(Number(value) || 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseWorldBossTime(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// Today's opening instant (local server time) for a campaign row.
function worldBossOpenAtMs(campaign, now = new Date()) {
  const openMinutes = parseWorldBossTime(campaign && campaign.OpenTime);
  if (openMinutes === null) return null;
  const at = new Date(now);
  at.setHours(Math.floor(openMinutes / 60), openMinutes % 60, 0, 0);
  return at.getTime();
}

function worldBossStopAtMs(campaign, now = new Date()) {
  const stopMinutes = parseWorldBossTime(campaign && campaign.StopTime);
  if (stopMinutes === null) return null;
  const at = new Date(now);
  at.setHours(Math.floor(stopMinutes / 60), stopMinutes % 60, 0, 0);
  return at.getTime();
}

// 'before' | 'open' | 'after' — same clock the live server already uses
// for the entry check (server local time).
function worldBossScheduleState(campaign, now = new Date()) {
  const openAt = worldBossOpenAtMs(campaign, now);
  const stopAt = worldBossStopAtMs(campaign, now);
  if (openAt === null || stopAt === null) return 'after';
  const at = now.getTime();
  if (at < openAt) return 'before';
  if (at <= stopAt) return 'open';
  return 'after';
}

// Whole minutes until the opening (negative once open). Null when the
// campaign has no schedule.
function worldBossMinutesToOpen(campaign, now = new Date()) {
  const openAt = worldBossOpenAtMs(campaign, now);
  if (openAt === null) return null;
  return Math.floor((openAt - now.getTime()) / 60000);
}

// The instant the attack is released for this opening: opening time plus
// the configured wait (WorldBossTimeCondition, 300 s = 5 minutes).
function worldBossAttackUnlockAtMs(campaign, now = new Date(), waitSeconds = 300) {
  const openAt = worldBossOpenAtMs(campaign, now);
  if (openAt === null) return null;
  return openAt + Math.max(0, Math.floor(Number(waitSeconds) || 0)) * 1000;
}

// Whole seconds until the attack is released (0 once released).
function worldBossSecondsToAttackUnlock(campaign, now = new Date(), waitSeconds = 300) {
  const unlockAt = worldBossAttackUnlockAtMs(campaign, now, waitSeconds);
  if (unlockAt === null) return 0;
  return Math.max(0, Math.ceil((unlockAt - now.getTime()) / 1000));
}

// The opening this instant belongs to, for pool/announcement keys:
// today's date when the opening is today or still to come, tomorrow's
// when today's window already ended.
function worldBossOpeningKey(campaign, now = new Date()) {
  const openAt = worldBossOpenAtMs(campaign, now);
  const stopAt = worldBossStopAtMs(campaign, now);
  const day = new Date(now);
  if (openAt !== null && stopAt !== null && now.getTime() > stopAt) {
    day.setDate(day.getDate() + 1);
  }
  const pad = (value) => String(value).padStart(2, '0');
  return `${Number(campaign && campaign.CampaignId) || 0}:`
    + `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

function worldBossCampaignName(campaign) {
  return String((campaign && (campaign.CampaignName_pt || campaign.CampaignName_en
    || campaign.CampaignName)) || 'Chefão Mundial');
}

function formatWorldBossMinutes(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes <= 0) return `${rest} segundos`;
  return rest > 0 ? `${minutes} minutos e ${rest} segundos` : `${minutes} minutos`;
}

function worldBossAnnouncementText(kind, campaign, details = {}) {
  const name = worldBossCampaignName(campaign);
  const openTime = String((campaign && campaign.OpenTime) || '');
  switch (kind) {
    case 'opens-in-15':
    case 'opens-in-10':
    case 'opens-in-5': {
      const minutes = kind === 'opens-in-15' ? 15 : kind === 'opens-in-10' ? 10 : 5;
      return `O Chefão Mundial ${name} abre em ${minutes} minutos!`
        + (openTime ? ` Prepare-se — abre às ${openTime} (horário do servidor).` : '');
    }
    case 'opened':
      return `O Chefão Mundial ${name} abriu! Entrem na sala de espera — o ataque é liberado em 5 minutos.`;
    case 'attack-released':
      return `O ataque ao ${name} foi liberado! Entrem no Chefão Mundial e lutem!`;
    case 'killed': {
      const killer = String(details.killerName || '');
      const title = String(details.titleName || '');
      return killer
        ? `${killer} deu o golpe fatal no ${name}!`
          + (title ? ` Título "${title}" ativado na conta.` : '')
        : `O ${name} foi derrotado!`;
    }
    default:
      return '';
  }
}

// --- Announcement milestones (one set per opening) -----------------------

function createWorldBossAnnouncements() {
  return new Map();
}

// Which announcements are due right now for the given campaigns. Each
// milestone fires once per opening; the caller broadcasts the returned
// texts on the global chat. Pure except for the milestone memory passed in.
function worldBossDueAnnouncements(campaigns, now = new Date(), waitSeconds = 300,
  milestones = createWorldBossAnnouncements()) {
  const due = [];
  const rows = Array.isArray(campaigns) ? campaigns : [];
  for (const campaign of rows) {
    const campaignId = Number(campaign && campaign.CampaignId) || 0;
    if (!WORLD_BOSS_CAMPAIGN_IDS.includes(campaignId)) continue;
    const key = worldBossOpeningKey(campaign, now);
    if (!milestones.has(key)) milestones.set(key, new Set());
    const fired = milestones.get(key);
    const state = worldBossScheduleState(campaign, now);
    const minutesToOpen = worldBossMinutesToOpen(campaign, now);
    if (state === 'before' && minutesToOpen !== null) {
      for (const minutes of WORLD_BOSS_ANNOUNCE_MINUTES) {
        const kind = `opens-in-${minutes}`;
        // Fire inside the last minute before the milestone so a 30 s
        // ticker always lands in the window.
        if (!fired.has(kind) && minutesToOpen <= minutes && minutesToOpen > minutes - 1) {
          fired.add(kind);
          due.push({ campaignId, kind, text: worldBossAnnouncementText(kind, campaign) });
        }
      }
    }
    if (state === 'open') {
      if (!fired.has('opened')) {
        fired.add('opened');
        due.push({ campaignId, kind: 'opened', text: worldBossAnnouncementText('opened', campaign) });
      }
      const secondsToUnlock = worldBossSecondsToAttackUnlock(campaign, now, waitSeconds);
      if (secondsToUnlock === 0 && !fired.has('attack-released')) {
        fired.add('attack-released');
        due.push({ campaignId, kind: 'attack-released', text: worldBossAnnouncementText('attack-released', campaign) });
      }
    }
  }
  return due;
}

// --- Shared boss HP pool (one per opening) --------------------------------

function createWorldBossPoolStore() {
  return new Map();
}

function worldBossPoolFor(store, campaignId, openKey, totalHp) {
  const key = String(openKey || '');
  if (!store.has(key)) {
    store.set(key, {
      campaignId: Number(campaignId) || 0,
      openKey: String(openKey || ''),
      totalHp: Math.max(1, Math.floor(Number(totalHp) || 0)),
      curHp: Math.max(1, Math.floor(Number(totalHp) || 0)),
      damageByUserId: {},
      killed: false,
      killerUserId: 0,
    });
  }
  return store.get(key);
}

// Apply one finished fight's damage to the shared pool. Returns whether
// this fight landed the last hit (brought the pool to 0 first).
function worldBossApplyDamage(pool, userId, damage) {
  const dealt = Math.max(0, Math.floor(Number(damage) || 0));
  const id = Number(userId) || 0;
  if (dealt > 0 && id > 0) {
    pool.damageByUserId[String(id)] = (pool.damageByUserId[String(id)] || 0) + dealt;
  }
  if (pool.killed) return { damage: dealt, poolHp: 0, killed: true, isLastHit: false };
  pool.curHp = Math.max(0, (pool.curHp || 0) - dealt);
  if (pool.curHp === 0 && dealt > 0) {
    pool.killed = true;
    pool.killerUserId = id;
    return { damage: dealt, poolHp: 0, killed: true, isLastHit: true };
  }
  return { damage: dealt, poolHp: pool.curHp, killed: false, isLastHit: false };
}

function worldBossDamageByUser(pool, userId) {
  return nonNegativeInt(pool && pool.damageByUserId
    && pool.damageByUserId[String(Number(userId) || 0)]);
}

// 1-based rank by total damage in this opening (0 when the player dealt
// nothing — the client report then uses the unranked text).
function worldBossRankForUser(pool, userId) {
  if (!pool || !pool.damageByUserId) return 0;
  const mine = worldBossDamageByUser(pool, userId);
  if (mine <= 0) return 0;
  const totals = Object.values(pool.damageByUserId)
    .map((value) => nonNegativeInt(value)).sort((a, b) => b - a);
  return totals.indexOf(mine) + 1;
}

// Gold earned for the damage of one attack. 1 gold per 100 damage.
function worldBossGoldForDamage(damage, standardDamage = 10000) {
  const dealt = Math.max(0, Math.floor(Number(damage) || 0));
  const unit = Math.max(1, Math.floor(Number(standardDamage) || 10000));
  return Math.floor(dealt / unit) * WORLD_BOSS_GOLD_PER_STANDARD_DAMAGE;
}

// The title the last hit wins: the t_s_appell row with CondtionType 11
// whose Para includes the campaignId, preferring the most specific Para
// (fewest entries). 5001 -> 32 "Caçador de Lobos"; 5003 -> 43 "Assassino
// do Chefão Mundial"; 5002/5004 -> 1002 "Salvador do Caos" (Ragnoch,
// phase 2 — not in scope for the entry fix).
function worldBossLastHitTitleId(campaignId, appellRows) {
  const rows = (Array.isArray(appellRows) ? appellRows : [])
    .filter((row) => Number(row && row.CondtionType) === 11
      && Array.isArray(row.Para)
      && row.Para.map((value) => Number(value)).includes(Number(campaignId)));
  rows.sort((a, b) => ((a.Para.length - b.Para.length)
    || (Number(a.TemplateId) - Number(b.TemplateId))));
  return rows.length ? Number(rows[0].TemplateId) : null;
}

function worldBossLastHitTitleRow(campaignId, appellRows) {
  const titleId = worldBossLastHitTitleId(campaignId, appellRows);
  if (!titleId) return null;
  const rows = Array.isArray(appellRows) ? appellRows : [];
  return rows.find((row) => Number(row && row.TemplateId) === titleId) || null;
}

module.exports = {
  WORLD_BOSS_CAMPAIGN_IDS,
  WORLD_BOSS_GOLD_PER_STANDARD_DAMAGE,
  WORLD_BOSS_LAST_HIT_GOLD_FALLBACK,
  WORLD_BOSS_ANNOUNCE_MINUTES,
  parseWorldBossTime,
  worldBossOpenAtMs,
  worldBossStopAtMs,
  worldBossScheduleState,
  worldBossMinutesToOpen,
  worldBossAttackUnlockAtMs,
  worldBossSecondsToAttackUnlock,
  worldBossOpeningKey,
  worldBossCampaignName,
  formatWorldBossMinutes,
  worldBossAnnouncementText,
  createWorldBossAnnouncements,
  worldBossDueAnnouncements,
  createWorldBossPoolStore,
  worldBossPoolFor,
  worldBossApplyDamage,
  worldBossDamageByUser,
  worldBossRankForUser,
  worldBossGoldForDamage,
  worldBossLastHitTitleId,
  worldBossLastHitTitleRow,
};
