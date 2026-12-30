'use strict';

// Admin (mount refinement) operations.
//
// The in-game Refine flow (refineMount, server/mounts.js, packet 8802)
// raises one mount one star at a time: each attempt adds Blessing points
// toward a per-grade threshold (2/4/8/16/32, t_s_upgradetemplate
// Types=37) and costs either a duplicate mount card or Mount Essence, so
// bringing ~480 mounts to 5 stars would take thousands of attempts and
// thousands of cards/essence the player does not have. These helpers are
// the server-side counterpart: they use the mount system's own data
// (t_s_mounttemplate: StarItem / StarPower / StarSoulScore) and write the
// owned mount entries directly — starLevel 5, blessing 0 — exactly like a
// refinement that succeeded on every attempt. The HTTP route in index.js
// owns authentication, persistence (saveAccount) and pushing the snapshot
// to a live session.
//
// Refinement here is the star level (MOUNT_MAX_STAR_LEVEL = 5 in
// server/mounts.js). A mount's star bonus is StarPower * starLevel on
// every base attribute plus StarSoulScore * starLevel on the soul score,
// so 5 stars is the most the system can give a mount. Mount training
// (mountTraining GP, the whips) and the Mount King progress are separate
// systems and are deliberately untouched.
//
// Out of scope, deliberately untouched:
// - Mounts the player does not own (no mountAvatars entry with
//   isExist !== false). Locked mounts shown by the client come from the
//   template table, not from the account — refining one would invent a
//   mount the player does not have.
// - Mounts whose template has StarItem <= 0: the refine handler rejects
//   them ('mount-cannot-be-refined'). That is the 8 Normal mounts
//   (1000, 1006, 2001, 3001, 4001, 5001, 6001, 7001 — the starter and
//   the grade-unlock mounts, StarPower 0) and the 4 Mount King mounts
//   (9001-9004, trained with whips through mountKingProgress, not stars).
// - Expired temporary mounts (a real expairDate in the past): the game
//   treats them as not owned, so they are reported and skipped, not refined.
// - Mounts whose template is not in the bundled mount table (older
//   entries the table no longer lists, e.g. 8273/8310/8667-8669 on a
//   long-lived account): there is no StarItem/StarPower to apply, so
//   they are reported and skipped instead of failing the whole call.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { mountTemplates }

const MOUNT_MAX_STAR_LEVEL = 5;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function positive(value, fallback = 0) {
  return Math.max(0, integer(value, fallback));
}

function asMap(source) {
  if (source instanceof Map) return source;
  if (!Array.isArray(source)) return new Map();
  return new Map(source.map((row) => [integer(row && row.TemplateId), row])
    .filter(([id]) => id > 0));
}

function mountTemplates(options = {}) {
  return asMap(options.mountTemplates || options.mountTemplateRows);
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_en || template.TemplateName_pt
    || template.TemplateName || '');
}

function utcTimestamp(value) {
  const normalized = String(value || '').trim();
  if (!normalized) return NaN;
  const withTimezone = normalized.includes('T')
    ? normalized : normalized.replace(' ', 'T');
  return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(withTimezone)
    ? withTimezone : `${withTimezone}Z`);
}

// Same rule as mountEntryIsExpired in server/mounts.js: the '2000-01-01'
// sentinel never expires; a real past date is expired; a malformed date
// stays owned instead of accidentally consuming a card.
function mountEntryIsExpired(entry, nowMs = Date.now()) {
  if (!entry || entry.isExist === false) return true;
  const expiresAt = String(entry.expairDate || '2000-01-01 00:00:00');
  if (expiresAt.startsWith('2000-')) return false;
  const expiresMs = utcTimestamp(expiresAt);
  return Number.isFinite(expiresMs) && expiresMs <= Number(nowMs);
}

function mountAvatarEntries(gameState = {}) {
  return (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .filter((entry) => entry && integer(entry.mountTempId) > 0);
}

function ownedMountEntries(gameState = {}) {
  return mountAvatarEntries(gameState)
    .filter((entry) => entry.isExist !== false);
}

function isRefinable(template) {
  return integer(template && template.StarItem) > 0;
}

function isMaxedEntry(entry) {
  return Math.min(MOUNT_MAX_STAR_LEVEL, positive(entry && entry.starLevel))
    === MOUNT_MAX_STAR_LEVEL;
}

// Same formula as mountSoulScore in server/mounts.js, over the owned
// entries: base SoulScore plus starLevel * StarSoulScore per mount.
function mountSoulScoreFor(gameState = {}, options = {}) {
  const templates = mountTemplates(options);
  return ownedMountEntries(gameState).reduce((total, entry) => {
    const template = templates.get(integer(entry.mountTempId));
    if (!template) return total;
    return total + Math.max(0, Number(template.SoulScore) || 0)
      + Math.min(MOUNT_MAX_STAR_LEVEL, positive(entry.starLevel))
      * Math.max(0, Number(template.StarSoulScore) || 0);
  }, 0);
}

function describeMount(entry, options = {}) {
  const template = mountTemplates(options).get(integer(entry && entry.mountTempId)) || null;
  const starLevel = Math.min(MOUNT_MAX_STAR_LEVEL, positive(entry && entry.starLevel));
  const starPower = template ? Math.max(0, Number(template.StarPower) || 0) : 0;
  return {
    templateId: integer(entry && entry.mountTempId),
    name: templateName(template),
    templateKnown: Boolean(template),
    mountType: template ? integer(template.MountType) : 0,
    starLevel,
    starLevelMax: MOUNT_MAX_STAR_LEVEL,
    blessing: positive(entry && entry.blessing),
    refinable: isRefinable(template),
    expired: mountEntryIsExpired(entry),
    starPower,
    starPowerAtMax: starPower * MOUNT_MAX_STAR_LEVEL,
    starSoulScore: template ? Math.max(0, Number(template.StarSoulScore) || 0) : 0,
    isMaxed: isRefinable(template) && isMaxedEntry(entry),
  };
}

function adminMountSummary(account, options = {}) {
  const state = (account && account.gameState) || {};
  const owned = ownedMountEntries(state);
  const mounts = owned.map((entry) => describeMount(entry, options));
  const inactive = mountAvatarEntries(state)
    .filter((entry) => entry.isExist === false)
    .map((entry) => integer(entry.mountTempId));
  return {
    mounts,
    totalOwned: mounts.length,
    maxedCount: mounts.filter((mount) => mount.isMaxed).length,
    refinableCount: mounts.filter((mount) => mount.refinable).length,
    cannotRefineCount: mounts.filter((mount) => !mount.refinable).length,
    expiredCount: mounts.filter((mount) => mount.expired).length,
    unknownTemplateCount: mounts.filter((mount) => !mount.templateKnown).length,
    unknownTemplateIds: mounts.filter((mount) => !mount.templateKnown)
      .map((mount) => mount.templateId),
    inactiveTemplateIds: inactive,
    mountSoulScore: mountSoulScoreFor(state, options),
  };
}

// Bring every owned, non-expired, refinable mount to star level 5
// (blessing 0). Mounts already there are reported separately; mounts
// whose template is unknown, mounts that cannot be refined and expired
// mounts are reported and skipped; a second call changes nothing.
// Nothing is consumed.
function adminMaxRefineAllMounts(account, options = {}) {
  const state = (account && account.gameState) || {};
  const templates = mountTemplates(options);
  const owned = ownedMountEntries(state);
  const soulScoreBefore = mountSoulScoreFor(state, options);
  const nextMountAvatars = (Array.isArray(state.mountAvatars) ? state.mountAvatars : [])
    .map((entry) => ({ ...entry }));
  const byTemplateId = new Map(nextMountAvatars
    .map((entry, index) => [integer(entry && entry.mountTempId), index])
    .filter(([id]) => id > 0));
  const maxed = [];
  const alreadyMax = [];
  const cannotRefine = [];
  const expired = [];
  const unknownTemplate = [];
  for (const entry of owned) {
    const templateId = integer(entry.mountTempId);
    const template = templates.get(templateId);
    const before = describeMount(entry, options);
    if (!template) {
      unknownTemplate.push(before);
      continue;
    }
    if (mountEntryIsExpired(entry)) {
      expired.push(before);
      continue;
    }
    if (!isRefinable(template)) {
      cannotRefine.push(before);
      continue;
    }
    if (isMaxedEntry(entry)) {
      alreadyMax.push(before);
      continue;
    }
    const nextEntry = nextMountAvatars[byTemplateId.get(templateId)];
    nextEntry.starLevel = MOUNT_MAX_STAR_LEVEL;
    nextEntry.blessing = 0;
    maxed.push({
      ...describeMount(nextEntry, options),
      starLevelBefore: before.starLevel,
      blessingBefore: before.blessing,
    });
  }
  const nextState = { ...state, mountAvatars: nextMountAvatars };
  nextState.mountSoulScore = mountSoulScoreFor(nextState, options);
  account.gameState = nextState;
  return {
    ok: true,
    maxed,
    alreadyMax,
    cannotRefine,
    expired,
    unknownTemplate,
    mounts: adminMountSummary(account, options).mounts,
    mountSoulScoreBefore: soulScoreBefore,
    mountSoulScoreAfter: nextState.mountSoulScore,
  };
}

module.exports = {
  MOUNT_MAX_STAR_LEVEL,
  adminMountSummary,
  adminMaxRefineAllMounts,
  mountEntryIsExpired,
  mountSoulScoreFor,
  ownedMountEntries,
};
