'use strict';

// World Boss (Chefão Mundial / CG) — the scheduled boss: Bloodfang
// (campaign 5001, 11:30–12:35) and the evening Bloodfang (5003, 21:00–22:05).
// Those times are BRASÍLIA (America/Sao_Paulo, UTC-3). Diego, 2026-12-31:
// the boss schedule (11:30 / 21:00) is Brasília time, not UTC. The server
// runs in UTC (Railway EU West), so 11:30 Brasília == 14:30 UTC and
// 21:00 Brasília == 00:00 UTC next day. The window, the 5-minute wait,
// the 15/10/5-minute warnings and the 65-minute length are unchanged —
// only the timezone moved, so the boss now opens 3 hours later in
// absolute (UTC) terms than before.
//
// Diego's correction (2026-12-30 ~23:01 -03) — the window is 65 minutes,
// NOT 60: the "Restante" timer starts at 1:05:00, counts down to 1:00:00
// during the 5-minute wait (boss invincible), the attack is released when
// 1:00:00 remains, and the boss is then attackable for 1 hour (1:00:00 →
// 0:00:00). If someone kills the boss, it ends at once and everyone is
// ejected. So the window closes 65 minutes after the opening (open + 5
// min wait + 60 min of fighting), not at the config StopTime (12:30 /
// 22:00, which is the old 60-minute end). The config OpenTime still sets
// the opening (11:30 / 21:00) and the 15/10/5-minute warnings still fire
// before it — only the total window duration changed.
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

const { brasiliaDayKey, brasiliaTimeTodayMs } = require('./game-time');

const WORLD_BOSS_CAMPAIGN_IDS = [5001, 5003];
// Total window length in minutes (Diego's correction, 2026-12-30 ~23:01
// -03): 65 — the 5-minute attack wait plus 60 minutes of fighting. The
// "Restante" timer starts at 1:05:00 and the attack is released when
// 1:00:00 remains. The scheduled window therefore closes 65 minutes after
// the opening (11:30 → 12:35, 21:00 → 22:05), NOT at the config StopTime
// (12:30 / 22:00, the old 60-minute end) — see worldBossStopAtMs. A
// manual opening defaults to the same 65 minutes.
const WORLD_BOSS_WINDOW_MINUTES = 65;
// Gold per StandardDamage (10,000) of damage dealt — see the header.
const WORLD_BOSS_GOLD_PER_STANDARD_DAMAGE = 100;
// Fallback when the config value is missing; the live config sets
// WorldBoss_WarmRewardLimit = 5,000,000 (Diego's last-hit reward).
const WORLD_BOSS_LAST_HIT_GOLD_FALLBACK = 5000000;
const WORLD_BOSS_ANNOUNCE_MINUTES = [15, 10, 5];
// Manual (admin) openings: how long one may last, in minutes. The default
// matches the scheduled window (65 minutes).
const WORLD_BOSS_MANUAL_MIN_DURATION_MINUTES = 5;
const WORLD_BOSS_MANUAL_MAX_DURATION_MINUTES = 240;
const WORLD_BOSS_MANUAL_DEFAULT_DURATION_MINUTES = 65;
// Sender id of the World Boss announcements on the open chat (channel 10,
// sender "Sistema"). It MUST be non-zero (Diego's report, 2026-12-31
// ~01:33 -03: an empty grey "shadow" bubble in the Mundo tab). Root cause,
// proven in the 4.2.1.0 bundle: the chat-window list item (QCt.set
// chatData) returns early when the message uid is 0, leaving the bubble
// background visible with no text, name or avatar — the empty bubble.
// The handler (__channelChatHandler) sets uid = otherId for channel 10,
// so an announcement sent with otherId 0 renders as that empty bubble
// (the closed-chat mini chat shows it fine — it uses a different
// renderer that does not check uid). This is a reserved sentinel, not a
// real account: account ids are small and grow from the low 20s, so it
// can never be a player and never equals the viewing player's id — the
// message renders on the left as a normal "other" message from "Sistema".
// Clicking the name is a no-op for a sender with no player record,
// exactly like the client's own uid<1 click guard.
const WORLD_BOSS_SYSTEM_SENDER_ID = 2000000000;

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

// Today's opening instant for a campaign row, in Brasília time
// (America/Sao_Paulo, UTC-3). The config OpenTime ("11:30" / "21:00") is
// a Brasília wall-clock; the server runs in UTC, so the instant is
// 11:30 Brasília == 14:30 UTC and 21:00 Brasília == 00:00 UTC next day.
function worldBossOpenAtMs(campaign, now = new Date()) {
  const openMinutes = parseWorldBossTime(campaign && campaign.OpenTime);
  if (openMinutes === null) return null;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  return brasiliaTimeTodayMs(Math.floor(openMinutes / 60), openMinutes % 60, nowMs);
}

// The instant the window closes (local server time) for a campaign row:
// the opening plus the total window (WORLD_BOSS_WINDOW_MINUTES, 65 min —
// Diego's correction, 2026-12-30 ~23:01 -03). The config StopTime
// (12:30 / 22:00) is the OLD 60-minute end and is deliberately NOT used:
// the window is open + 65 min, so the "Restante" timer starts at 1:05:00
// and the attack releases at 1:00:00 remaining. A manual opening closes
// at its own stopAtMs (see worldBossManualOpeningFor) — this helper is
// for the schedule only.
function worldBossStopAtMs(campaign, now = new Date()) {
  const openAt = worldBossOpenAtMs(campaign, now);
  if (openAt === null) return null;
  return openAt + WORLD_BOSS_WINDOW_MINUTES * 60000;
}

// 'before' | 'open' | 'after' — on the Brasília clock (the schedule is
// Brasília time, Diego 2026-12-31). A manual opening counts as 'open'
// for its whole window, whatever the schedule says.
function worldBossScheduleState(campaign, now = new Date(), manual = null) {
  if (manual) return 'open';
  const openAt = worldBossOpenAtMs(campaign, now);
  const stopAt = worldBossStopAtMs(campaign, now);
  if (openAt === null || stopAt === null) return 'after';
  const at = now.getTime();
  if (at < openAt) return 'before';
  if (at <= stopAt) return 'open';
  return 'after';
}

// Whole minutes until the opening (negative once open). Null when the
// campaign has no schedule. A manual opening is already open: 0.
function worldBossMinutesToOpen(campaign, now = new Date(), manual = null) {
  if (manual) return 0;
  const openAt = worldBossOpenAtMs(campaign, now);
  if (openAt === null) return null;
  return Math.floor((openAt - now.getTime()) / 60000);
}

// The instant the attack is released for this opening: opening time plus
// the configured wait (WorldBossTimeCondition, 300 s = 5 minutes). For a
// manual opening the countdown starts at the admin call, not at the
// scheduled OpenTime.
function worldBossAttackUnlockAtMs(campaign, now = new Date(), waitSeconds = 300, manual = null) {
  if (manual) {
    return manual.openAtMs + Math.max(0, Math.floor(Number(waitSeconds) || 0)) * 1000;
  }
  const openAt = worldBossOpenAtMs(campaign, now);
  if (openAt === null) return null;
  return openAt + Math.max(0, Math.floor(Number(waitSeconds) || 0)) * 1000;
}

// Whole seconds until the attack is released (0 once released).
function worldBossSecondsToAttackUnlock(campaign, now = new Date(), waitSeconds = 300, manual = null) {
  const unlockAt = worldBossAttackUnlockAtMs(campaign, now, waitSeconds, manual);
  if (unlockAt === null) return 0;
  return Math.max(0, Math.ceil((unlockAt - now.getTime()) / 1000));
}

// The opening this instant belongs to, for pool/announcement keys:
// today's date when the opening is today or still to come, tomorrow's
// when today's window already ended. A manual opening gets its own key
// (campaign + the instant it was opened), so its shared HP pool and its
// announcement milestones start fresh and never leak into — or from —
// a scheduled opening.
function worldBossOpeningKey(campaign, now = new Date(), manual = null) {
  if (manual) return worldBossManualOpeningKey(Number(campaign && campaign.CampaignId), manual.openAtMs);
  const openAt = worldBossOpenAtMs(campaign, now);
  const stopAt = worldBossStopAtMs(campaign, now);
  // The opening's Brasília date (the pool key must not flip at midnight
  // UTC — the 21:00 Brasília opening is 00:00 UTC next day). When
  // today's window already ended, the next opening is tomorrow (Brasília).
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  let dayKey = brasiliaDayKey(nowMs);
  if (openAt !== null && stopAt !== null && nowMs > stopAt) {
    dayKey = brasiliaDayKey(nowMs + 86_400_000);
  }
  return `${Number(campaign && campaign.CampaignId) || 0}:${dayKey}`;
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
// A manual opening announces like a scheduled one — 'opened' when it
// starts, 'attack-released' 5 minutes later — under its own opening key,
// so a second manual opening announces again. The 15/10/5-minute warnings
// never fire for a manual opening: it is already open.
function worldBossDueAnnouncements(campaigns, now = new Date(), waitSeconds = 300,
  milestones = createWorldBossAnnouncements(), manualOpenings = null) {
  const due = [];
  const rows = Array.isArray(campaigns) ? campaigns : [];
  for (const campaign of rows) {
    const campaignId = Number(campaign && campaign.CampaignId) || 0;
    if (!WORLD_BOSS_CAMPAIGN_IDS.includes(campaignId)) continue;
    const manual = manualOpenings
      ? worldBossManualOpeningFor(manualOpenings, campaignId, now) : null;
    const key = worldBossOpeningKey(campaign, now, manual);
    if (!milestones.has(key)) milestones.set(key, new Set());
    const fired = milestones.get(key);
    const state = worldBossScheduleState(campaign, now, manual);
    const minutesToOpen = worldBossMinutesToOpen(campaign, now, manual);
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
      const secondsToUnlock = worldBossSecondsToAttackUnlock(campaign, now, waitSeconds, manual);
      if (secondsToUnlock === 0 && !fired.has('attack-released')) {
        fired.add('attack-released');
        due.push({ campaignId, kind: 'attack-released', text: worldBossAnnouncementText('attack-released', campaign) });
      }
    }
  }
  return due;
}

// --- Manual openings (admin on-demand) -----------------------------------
// A manual opening behaves exactly like a scheduled one — same waiting
// place, same 5-minute server-wide attack countdown, same shared HP pool,
// same gold per damage and last-hit title — except its window is set by
// the admin call instead of the campaign's OpenTime/StopTime. The schedule
// is never touched: the scheduled helpers above ignore a manual opening
// unless it is passed in, and once the manual window ends the next
// scheduled opening runs exactly as configured. State lives in memory
// only, like the pools and milestones: a restart ends a manual opening.

function createWorldBossManualOpenings() {
  return new Map();
}

function worldBossManualOpeningKey(campaignId, openAtMs) {
  return `${Number(campaignId) || 0}:manual:${Math.floor(Number(openAtMs) || 0)}`;
}

// Open (or replace) a manual opening for a campaign, starting right now.
// Returns { ok: true, opening } or { ok: false, reason } when the campaign
// is not a World Boss campaign. The duration is clamped to 5–240 minutes.
function worldBossOpenManual(openings, campaignId, { now = new Date(), durationMinutes = WORLD_BOSS_MANUAL_DEFAULT_DURATION_MINUTES } = {}) {
  const id = Number(campaignId) || 0;
  if (!WORLD_BOSS_CAMPAIGN_IDS.includes(id)) {
    return { ok: false, reason: 'not-a-world-boss-campaign' };
  }
  const duration = Math.min(WORLD_BOSS_MANUAL_MAX_DURATION_MINUTES,
    Math.max(WORLD_BOSS_MANUAL_MIN_DURATION_MINUTES,
      Math.floor(Number(durationMinutes) || WORLD_BOSS_MANUAL_DEFAULT_DURATION_MINUTES)));
  const openAtMs = (now instanceof Date ? now : new Date(now)).getTime();
  const opening = {
    campaignId: id,
    source: 'manual',
    openAtMs,
    stopAtMs: openAtMs + duration * 60000,
    createdAtMs: openAtMs,
    durationMinutes: duration,
  };
  openings.set(id, opening);
  return { ok: true, opening };
}

// End a manual opening early. Returns whether one was active.
function worldBossCloseManual(openings, campaignId) {
  return Boolean(openings.delete(Number(campaignId) || 0));
}

// The active manual opening for a campaign right now, or null. Expired
// openings are pruned so the schedule takes over again on its own.
function worldBossManualOpeningFor(openings, campaignId, now = new Date()) {
  const opening = openings.get(Number(campaignId) || 0);
  if (!opening) return null;
  const at = (now instanceof Date ? now : new Date(now)).getTime();
  if (at >= opening.stopAtMs || at < opening.openAtMs) {
    if (at >= opening.stopAtMs) openings.delete(Number(campaignId) || 0);
    return null;
  }
  return opening;
}

// The admin status view of a manual opening, or null when none is active.
function worldBossManualOpeningStatus(openings, campaign, now = new Date(), waitSeconds = 300) {
  const manual = worldBossManualOpeningFor(openings,
    Number(campaign && campaign.CampaignId), now);
  if (!manual) return null;
  return {
    campaignId: manual.campaignId,
    source: 'manual',
    openAtMs: manual.openAtMs,
    stopAtMs: manual.stopAtMs,
    durationMinutes: manual.durationMinutes,
    attackUnlockAtMs: worldBossAttackUnlockAtMs(campaign, now, waitSeconds, manual),
    secondsToAttackUnlock: worldBossSecondsToAttackUnlock(campaign, now, waitSeconds, manual),
    secondsToClose: Math.max(0, Math.ceil((manual.stopAtMs - now.getTime()) / 1000)),
  };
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

// Panel state for the World Boss list (4182, the 8271 response): 1 before
// the window, 0 open AND still in the 5-minute attack wait, 3 open with the
// attack released AND the boss still alive, 2 after the window OR when the
// boss is dead for this opening (pool.killed). Diego's rule (2026-12-30
// ~20:19 -03, reconciled with the earlier "button only in the last 5
// minutes" rule): the entry button appears when the 5-minute wait starts
// (at the opening) and STAYS open for the whole 65-minute window while the
// boss lives — a late player can still enter after the release. When the
// boss dies everyone inside is ejected (see ejectWorldBossMapPlayers in
// server/index.js) and the button disappears (state 2, "Terminou"). Entry
// itself (8258) is unchanged and still accepted for the whole window
// while the boss lives; only the button is gated. The client patch in
// world-boss-client-patch.js renders state 3 with the entry button, like
// state 0.
function worldBossPanelState(campaign, now = new Date(), waitSeconds = 300, manual = null, pool = null) {
  const state = worldBossScheduleState(campaign, now, manual);
  if (state !== 'open') return state === 'before' ? 1 : 2;
  if (pool && pool.killed) return 2;
  return worldBossSecondsToAttackUnlock(campaign, now, waitSeconds, manual) > 0 ? 0 : 3;
}

module.exports = {
  WORLD_BOSS_CAMPAIGN_IDS,
  WORLD_BOSS_WINDOW_MINUTES,
  WORLD_BOSS_GOLD_PER_STANDARD_DAMAGE,
  WORLD_BOSS_LAST_HIT_GOLD_FALLBACK,
  WORLD_BOSS_ANNOUNCE_MINUTES,
  WORLD_BOSS_MANUAL_MIN_DURATION_MINUTES,
  WORLD_BOSS_MANUAL_MAX_DURATION_MINUTES,
  WORLD_BOSS_MANUAL_DEFAULT_DURATION_MINUTES,
  WORLD_BOSS_SYSTEM_SENDER_ID,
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
  createWorldBossManualOpenings,
  worldBossManualOpeningKey,
  worldBossOpenManual,
  worldBossCloseManual,
  worldBossManualOpeningFor,
  worldBossManualOpeningStatus,
  createWorldBossPoolStore,
  worldBossPoolFor,
  worldBossApplyDamage,
  worldBossDamageByUser,
  worldBossRankForUser,
  worldBossGoldForDamage,
  worldBossLastHitTitleId,
  worldBossLastHitTitleRow,
  worldBossPanelState,
};
