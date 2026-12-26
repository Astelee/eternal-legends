'use strict';

function soloArenaRankRewardGold(rank) {
  const parsed = Number(rank);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  const value = Math.floor(parsed);
  if (value === 1) return 800_000;
  if (value === 2) return 600_000;
  if (value >= 3 && value <= 4) return 600_000 - ((value - 2) * 100_000);
  if (value >= 5 && value <= 11) return 400_000 - ((value - 4) * 10_000);
  if (value >= 12 && value <= 51) return 330_000 - ((value - 11) * 5_000);
  if (value > 51) return Math.max(1_000, 130_000 - (100 * (value - 51)));
  return 0;
}

module.exports = { soloArenaRankRewardGold };
