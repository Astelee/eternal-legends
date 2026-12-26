'use strict';

const DATA_STATUS = 'mapped-remotepet-stage-drop-and-first-clear-tables';

function parseSylphExpeditionReward(value) {
  return String(value || '').split(',').map((entry) => {
    const [rawItemId, rawCount] = entry.split('|');
    const itemId = Number(rawItemId);
    const count = Math.floor(Number(rawCount));
    if (!Number.isSafeInteger(itemId) || !Number.isSafeInteger(count) || count <= 0) return null;
    return { itemId, count, isBind: true };
  }).filter(Boolean);
}

function findSylphExpeditionStage(index, stageRows) {
  const normalizedIndex = Math.floor(Number(index) || 0);
  if (normalizedIndex <= 0) return null;
  return (Array.isArray(stageRows) ? stageRows : []).find((row) =>
    Number(row.IndexID) === normalizedIndex && Number(row.Count) === normalizedIndex) || null;
}

function selectSylphExpeditionDrops(stage, { firstClear = false } = {}) {
  if (!stage || !Number.isSafeInteger(Number(stage.IndexID))) return null;
  const drops = parseSylphExpeditionReward(stage.DropItems);
  if (firstClear) drops.push(...parseSylphExpeditionReward(stage.FirstDropItems));
  return drops.length ? drops : null;
}

module.exports = {
  DATA_STATUS,
  parseSylphExpeditionReward,
  findSylphExpeditionStage,
  selectSylphExpeditionDrops,
};
