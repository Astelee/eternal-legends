'use strict';

function campaignEntryPosition(mapId, mapRows = [], nodeRows = []) {
  const normalizedMapId = Number(mapId);
  const map = mapRows.find((row) => Number(row.Id) === normalizedMapId);
  const mapWidth = Number(map && map.Width);
  const mapHeight = Number(map && map.Height);
  const rows = nodeRows.filter((row) => Number(row.CampaignId) === normalizedMapId);
  const isWithinBounds = (node) => {
    if (!node || !Number.isFinite(mapWidth) || mapWidth <= 0
      || !Number.isFinite(mapHeight) || mapHeight <= 0) return false;
    const x = Math.floor(Number(node.FixX) / 20);
    const y = Math.floor(Number(node.FixY) / 20);
    return Number.isFinite(x) && Number.isFinite(y)
      && x >= 0 && x < mapWidth / 20 && y >= 0 && y < mapHeight / 20;
  };
  // Prefer the explicit entry node, but release data includes a few maps with
  // an invalid MasterType 40 coordinate. Fall back to any playable node.
  const start = rows.find((row) => Number(row.MasterType) === 40 && isWithinBounds(row))
    || rows.find(isWithinBounds);
  return {
    mapId: Number.isFinite(normalizedMapId) ? normalizedMapId : 0,
    x: Number(start && start.FixX) || 0,
    y: Number(start && start.FixY) || 0,
  };
}

module.exports = { campaignEntryPosition };
