'use strict';

// The release client lists each portal pair in both directions, but the
// campaign route is one-way: one portal is the transition and the paired
// portal is only the arrival marker. Keep the direction explicit so a player
// spawned at an arrival portal cannot immediately bounce back.
const RELEASE_CAMPAIGN_PORTAL_EXITS = new Map([
  [109104, 109105],
  [121108, 121109],
  [123204, 123205],
]);

function releaseCampaignPortalDestination(portalNode, nodes) {
  if (!portalNode || Number(portalNode.MasterType) !== 63) return null;
  const targetId = RELEASE_CAMPAIGN_PORTAL_EXITS.get(Number(portalNode.Id));
  if (!targetId) return null;
  const targetIds = Array.isArray(portalNode.MoveToNodeIds)
    ? portalNode.MoveToNodeIds.map(Number)
    : String(portalNode.MoveToNodeIds || '').split(/[|,;]/).map(Number);
  if (!targetIds.includes(targetId)) return null;
  return (Array.isArray(nodes) ? nodes : []).find((node) => (
    Number(node.Id) === targetId
    && Number(node.CampaignId) === Number(portalNode.CampaignId)
    && Number(node.MasterType) === 63
    && Number.isFinite(Number(node.FixX))
    && Number.isFinite(Number(node.FixY))
  )) || null;
}

function releaseCampaignPortalArrivalPosition(exitNode, arrivalNode, nodes, options = {}) {
  if (!exitNode || !arrivalNode) return null;
  const origin = { x: Number(arrivalNode.FixX), y: Number(arrivalNode.FixY) };
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null;

  const radius = Math.max(0, Number(options.minimumDistance) || 0);
  // The client may retain the static portal trigger while the server refreshes
  // its node list. Leave a generous gap so the arrival scene cannot immediately
  // activate that cached trigger and appear to bounce back through the pair.
  const offset = Math.max(radius + 40, Number(options.offset) || 500);
  const candidates = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(arrivalNode.CampaignId)
      && [41, 42].includes(Number(node.MasterType))
      && Number(node.Id) !== Number(arrivalNode.Id)
      && Number.isFinite(Number(node.FixX))
      && Number.isFinite(Number(node.FixY)))
    .sort((left, right) => (
      Math.hypot(Number(left.FixX) - origin.x, Number(left.FixY) - origin.y)
      - Math.hypot(Number(right.FixX) - origin.x, Number(right.FixY) - origin.y)
    ));

  // Spawn toward the next nearby encounter, away from the arrival portal.
  // This prevents clients that auto-trigger a portal under the player on
  // scene load from immediately entering it again.
  let target = candidates[0] || null;
  let dx = target ? Number(target.FixX) - origin.x : origin.x - Number(exitNode.FixX);
  let dy = target ? Number(target.FixY) - origin.y : origin.y - Number(exitNode.FixY);
  let length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 1) {
    dx = 1;
    dy = 0;
    length = 1;
  }

  const mapWidth = Number(options.width);
  const mapHeight = Number(options.height);
  const clamp = (value, bound) => (Number.isFinite(bound) && bound > 0
    ? Math.max(0, Math.min(bound - 1, value)) : value);
  const positionForDirection = (direction) => ({
    x: clamp(origin.x + direction.x * offset, mapWidth),
    y: clamp(origin.y + direction.y * offset, mapHeight),
  });
  let position = positionForDirection({ x: dx / length, y: dy / length });
  if (Math.hypot(position.x - origin.x, position.y - origin.y) <= radius) {
    position = positionForDirection({ x: -dx / length, y: -dy / length });
  }
  if (Math.hypot(position.x - origin.x, position.y - origin.y) <= radius) return null;
  return { mapId: Number(arrivalNode.CampaignId), ...position };
}

function isReleaseCampaignArrivalPortal(portalNode) {
  if (!portalNode || Number(portalNode.MasterType) !== 63) return false;
  return [...RELEASE_CAMPAIGN_PORTAL_EXITS.values()].includes(Number(portalNode.Id));
}

function isReleaseCampaignPortalExit(portalNode) {
  if (!portalNode || Number(portalNode.MasterType) !== 63) return false;
  return RELEASE_CAMPAIGN_PORTAL_EXITS.has(Number(portalNode.Id));
}

function releaseCampaignNodesVisibleToClient(nodes) {
  return (Array.isArray(nodes) ? nodes : []).filter((node) => (
    !isReleaseCampaignArrivalPortal(node)
  ));
}

module.exports = {
  RELEASE_CAMPAIGN_PORTAL_EXITS,
  isReleaseCampaignArrivalPortal,
  isReleaseCampaignPortalExit,
  releaseCampaignPortalArrivalPosition,
  releaseCampaignNodesVisibleToClient,
  releaseCampaignPortalDestination,
};
