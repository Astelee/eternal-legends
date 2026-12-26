'use strict';

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

// t_s_guardexpedition and t_s_guardexpedition_addrewards encode rewards as
// `itemId,count|itemId,count`. Keep that format owned by this activity.
function parseGuardExpeditionRewards(value) {
  const drops = [];
  for (const part of String(value || '').split('|')) {
    if (!part) continue;
    const [rawId, rawCount, ...extra] = part.split(',');
    const itemId = int(rawId, NaN);
    const count = int(rawCount, NaN);
    if (extra.length || !Number.isInteger(itemId) || !Number.isInteger(count) || count <= 0) continue;
    drops.push({ itemId, count, isBind: true });
  }
  return drops;
}

module.exports = { parseGuardExpeditionRewards };
