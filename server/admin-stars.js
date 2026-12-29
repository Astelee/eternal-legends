'use strict';

// Admin (Cosmos / Astral) operations.
//
// The admin grants API only knows the bundled item table, so it cannot
// deliver star-table items (Astral Energy, Energine) and it cannot touch
// star grades at all: stars live in `gameState.starItems` and no admin
// endpoint read or wrote that field before this module. These helpers are
// the server-side counterpart: they use the star system's own data and
// rules (star-system.js) and mutate `account.gameState` in place, exactly
// like the in-game star operations do. The HTTP route in index.js owns
// authentication, persistence (saveAccount) and pushing the snapshot to a
// live session.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { templateFor, upgradeRowsForType, starBagBonus }

const {
  STAR_BAG,
  starItemsForAccount,
  starBagCapacity,
  starTotalExp,
  starUpgradeRows,
} = require('./star-system');

// Same ceiling the star shop enforces for a star-point balance.
const STAR_ADMIN_MAX_POINTS = 0x7fffffff;

// Star-table rows with MasterType 100 are materials (Misfortune, Energine,
// Astral Energy), not Cosmos. They have no combat identity and must never
// be "maxed" like a real star.
const STAR_MATERIAL_MASTER_TYPE = 100;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function accountStars(account) {
  const state = account && account.gameState;
  return Array.isArray(state && state.starItems) ? state.starItems : [];
}

function starPointBalance(account) {
  const state = (account && account.gameState) || {};
  const points = integer(state.starpoint ?? state.starPoint, -1);
  return points >= 0 ? points : 0;
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_en || template.TemplateName_pt
    || template.TemplateName || '');
}

// Highest grade the upgrade rows allow for a template's profile, or null
// when the profile has no upgrade data (Profile 1 stars cannot upgrade).
function starMaxGrade(template, options = {}) {
  if (!template) return null;
  const rows = starUpgradeRows(Number(template.Profile), options);
  if (!rows.length) return null;
  return rows.reduce((max, row) => Math.max(max, Number(row.Grades)), 0);
}

function isMaterialStar(template) {
  return Boolean(template) && Number(template.MasterType) === STAR_MATERIAL_MASTER_TYPE;
}

function summarizeStar(star, options = {}) {
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const template = templateFor(Number(star.templateId));
  return {
    id: star.id,
    templateId: star.templateId,
    name: templateName(template),
    profile: template ? Number(template.Profile) : null,
    masterType: template ? Number(template.MasterType) : null,
    isMaterial: isMaterialStar(template),
    bagType: star.bagType,
    pos: star.pos,
    grade: star.grade,
    maxGrade: starMaxGrade(template, options),
    gp: star.gp,
    expValue: template ? starTotalExp(star, template, options) : null,
    isLock: Boolean(star.isLock),
  };
}

function adminStarSummary(account, options = {}) {
  const stars = starItemsForAccount(account);
  return {
    starpoint: starPointBalance(account),
    capacities: {
      temp: starBagCapacity(STAR_BAG.TEMP, options),
      player: starBagCapacity(STAR_BAG.PLAYER, options),
      thane: starBagCapacity(STAR_BAG.THANE, options),
    },
    freePlayerSlots: Math.max(0, starBagCapacity(STAR_BAG.PLAYER, options)
      - stars.filter((star) => star.bagType === STAR_BAG.PLAYER).length),
    stars: stars.map((star) => summarizeStar(star, options)),
  };
}

function fail(reason, summary) {
  return { ok: false, reason, ...summary };
}

// Credit Star Points (the currency the star shop spends). The balance must
// stay a non-negative safe integer inside the INT32 ceiling the client
// and the star shop enforce.
function adminGrantStarPoints(account, request = {}) {
  const points = integer(request.points, 0);
  if (!Number.isSafeInteger(points) || points < 1) {
    return fail('invalid-star-point-quantity', { starpoint: starPointBalance(account) });
  }
  const before = starPointBalance(account);
  if (!Number.isSafeInteger(before + points) || before + points > STAR_ADMIN_MAX_POINTS) {
    return fail('star-point-limit', { starpoint: before });
  }
  account.gameState = { ...(account.gameState || {}), starpoint: before + points };
  return { ok: true, added: points, starpoint: before + points };
}

// Create star-table records (Astral Energy, Energine, real stars) in the
// free slots of the player's star bag, grade 1 / gp 0, exactly like the
// star shop purchase does. Star records never stack: one record per slot,
// so `count` is bounded by the free slots.
function adminGrantStarItems(account, request = {}, options = {}) {
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const templateId = integer(request.templateId, 0);
  const count = integer(request.count, 0);
  const template = templateId > 0 ? templateFor(templateId) : null;
  if (!template || Number(template.TemplateId) !== templateId) {
    return fail('unknown-star-template', { starpoint: starPointBalance(account) });
  }
  if (!Number.isSafeInteger(count) || count < 1) {
    return fail('invalid-star-quantity', { starpoint: starPointBalance(account) });
  }
  const summary = adminStarSummary(account, options);
  if (count > summary.freePlayerSlots) {
    return fail('star-bag-full', {
      starpoint: summary.starpoint,
      freePlayerSlots: summary.freePlayerSlots,
    });
  }
  const rawStars = accountStars(account);
  const existingIds = new Set(rawStars
    .map((star) => integer(star && star.id, 0))
    .filter((id) => id > 0));
  let nextId = rawStars.reduce((maximum, star) => Math.max(maximum,
    Math.min(STAR_ADMIN_MAX_POINTS, integer(star && star.id, 0))), 0) + 1;
  const userId = integer(account && account.userId, 0);
  const occupied = new Set(summary.stars
    .filter((star) => star.bagType === STAR_BAG.PLAYER)
    .map((star) => star.pos));
  const granted = [];
  for (let pos = 0; pos < summary.capacities.player && granted.length < count; pos += 1) {
    if (occupied.has(pos)) continue;
    while (existingIds.has(nextId)) {
      nextId = nextId >= STAR_ADMIN_MAX_POINTS ? 1 : nextId + 1;
    }
    if (!Number.isSafeInteger(nextId) || nextId <= 0 || nextId > STAR_ADMIN_MAX_POINTS) {
      return fail('star-id-overflow', { starpoint: summary.starpoint });
    }
    const star = {
      id: nextId,
      templateId,
      userId,
      objectId: 0,
      pos,
      exist: true,
      bagType: STAR_BAG.PLAYER,
      grade: 1,
      gp: 0,
      isLock: false,
    };
    existingIds.add(nextId);
    nextId = nextId >= STAR_ADMIN_MAX_POINTS ? 1 : nextId + 1;
    granted.push(star);
  }
  if (granted.length !== count) {
    return fail('star-bag-full', {
      starpoint: summary.starpoint,
      freePlayerSlots: summary.freePlayerSlots,
    });
  }
  const nextStars = rawStars.filter((item) => item && typeof item === 'object')
    .map((item) => ({ ...item }));
  nextStars.push(...granted);
  account.gameState = { ...(account.gameState || {}), starItems: nextStars };
  return {
    ok: true,
    granted: granted.map((star) => summarizeStar(star, options)),
    stars: starItemsForAccount(account).map((star) => summarizeStar(star, options)),
    starpoint: starPointBalance(account),
  };
}

// Set one real Cosmos to a grade (gp reset to 0, which is always a valid
// state: below max grade it means "no progress into the next grade", at
// max grade the server requires gp === 0). Materials and Profile 1 stars
// have no upgrade path and are rejected, never silently rewritten.
function adminSetStarGrade(account, request = {}, options = {}) {
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const starId = integer(request.starId, 0);
  const grade = integer(request.grade, 0);
  const stars = starItemsForAccount(account);
  const star = stars.find((entry) => entry.id === starId);
  if (!star) return fail('star-not-found', { starpoint: starPointBalance(account) });
  const template = templateFor(Number(star.templateId));
  if (!template || Number(template.TemplateId) !== Number(star.templateId)) {
    return fail('unknown-star-template', { starpoint: starPointBalance(account) });
  }
  if (isMaterialStar(template)) {
    return fail('star-material', { starpoint: starPointBalance(account) });
  }
  const maxGrade = starMaxGrade(template, options);
  if (!maxGrade) {
    return fail('star-not-upgradeable', { starpoint: starPointBalance(account) });
  }
  if (!Number.isSafeInteger(grade) || grade < 1 || grade > maxGrade) {
    return fail('invalid-star-grade', { starpoint: starPointBalance(account), maxGrade });
  }
  const gradeBefore = star.grade;
  const nextRaw = accountStars(account).map((item) => (
    integer(item && item.id, 0) === starId ? { ...item, grade, gp: 0 } : item
  ));
  account.gameState = { ...(account.gameState || {}), starItems: nextRaw };
  return {
    ok: true,
    star: summarizeStar({ ...star, grade, gp: 0 }, options),
    gradeBefore,
    starpoint: starPointBalance(account),
  };
}

// Bring every real Cosmos on the account to its max grade (P2-P5: 10,
// P6: 20). Materials are skipped (they are feedstock, not Cosmos) and
// Profile 1 stars are skipped (they have no upgrade path). Already-maxed
// stars are reported separately so the caller can tell what changed.
function adminMaxAllStars(account, options = {}) {
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const stars = starItemsForAccount(account);
  const maxed = [];
  const alreadyMax = [];
  const skipped = [];
  const updates = new Map();
  for (const star of stars) {
    const template = templateFor(Number(star.templateId));
    if (!template || Number(template.TemplateId) !== Number(star.templateId)) {
      skipped.push({ ...summarizeStar(star, options), reason: 'unknown-star-template' });
      continue;
    }
    if (isMaterialStar(template)) {
      skipped.push({ ...summarizeStar(star, options), reason: 'star-material' });
      continue;
    }
    const maxGrade = starMaxGrade(template, options);
    if (!maxGrade) {
      skipped.push({ ...summarizeStar(star, options), reason: 'star-not-upgradeable' });
      continue;
    }
    if (star.grade >= maxGrade) {
      if (star.gp !== 0) updates.set(star.id, { grade: maxGrade, gp: 0 });
      alreadyMax.push({ ...summarizeStar(star, options), maxGrade });
      continue;
    }
    updates.set(star.id, { grade: maxGrade, gp: 0 });
    maxed.push({
      ...summarizeStar(star, options),
      gradeBefore: star.grade,
      gradeAfter: maxGrade,
    });
  }
  if (updates.size) {
    const nextRaw = accountStars(account).map((item) => {
      const update = updates.get(integer(item && item.id, 0));
      return update ? { ...item, ...update } : item;
    });
    account.gameState = { ...(account.gameState || {}), starItems: nextRaw };
  }
  return {
    ok: true,
    maxed,
    alreadyMax,
    skipped,
    stars: starItemsForAccount(account).map((entry) => summarizeStar(entry, options)),
    starpoint: starPointBalance(account),
  };
}

module.exports = {
  STAR_ADMIN_MAX_POINTS,
  STAR_MATERIAL_MASTER_TYPE,
  adminGrantStarItems,
  adminGrantStarPoints,
  adminMaxAllStars,
  adminSetStarGrade,
  adminStarSummary,
  starMaxGrade,
  starPointBalance,
};
