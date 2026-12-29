'use strict';

const { WORG_MAP_ID } = require('./worg-campaign');
const { BAYLON_FIRST_MAP_ID, BAYLON_SECOND_MAP_ID } = require('./baylon-campaign');
const { TEMPLE_FIRST_MAP_ID, TEMPLE_SECOND_MAP_ID } = require('./temple-campaign');
const { INNER_TEMPLE_MAP_ID } = require('./inner-temple-campaign');
const { ORC_PLAINS_MAP_IDS } = require('./orc-plains-campaign');
const { MAZE_VARIANTS } = require('./maze-info');

const RESUMABLE_MAZE_CAMPAIGN_IDS = new Set([...MAZE_VARIANTS.values()]
  .map((variant) => Number(variant.campaignId)));

const CAMPAIGN_RUN_KEYS = Object.freeze([
  'worgLair',
  'baylonPlains',
  'templeIbalizeOuter',
  'templeIbalizeInner',
  'orcPlains',
]);

const DUNGEON_MAP_IDS = Object.freeze([
  WORG_MAP_ID,
  BAYLON_FIRST_MAP_ID,
  BAYLON_SECOND_MAP_ID,
  TEMPLE_FIRST_MAP_ID,
  TEMPLE_SECOND_MAP_ID,
  INNER_TEMPLE_MAP_ID,
  ...ORC_PLAINS_MAP_IDS,
]);

/**
 * Dungeon runs are attempts, not resumable checkpoints. Clear a saved dungeon
 * scene at gateway login and abandon any unfinished attempt so a stale client
 * scene cannot strand the character there. A Worg boss report is the one
 * exception: the client must be allowed back in to claim its pending result.
 *
 * `preserveReleaseCampaignIds` lists release campaigns whose active run must
 * survive the login: a multiplayer room run (Hall of Heroes) is a shared
 * party activity, not a solo attempt — abandoning it on relog throws the
 * player out of the multiplayer they were in, with the progress they had
 * already won. Preserved runs keep their cleared nodes and saved map
 * positions so re-entering the dungeon resumes them.
 */
function recoverInterruptedCampaignSession(gameState = {}, options = {}) {
  const original = gameState && typeof gameState === 'object' ? gameState : {};
  const preservedReleaseCampaignIds = new Set(
    (Array.isArray(options.preserveReleaseCampaignIds)
      ? options.preserveReleaseCampaignIds
      : options.preserveReleaseCampaignIds instanceof Set
        ? [...options.preserveReleaseCampaignIds] : [])
      .map(Number).filter((id) => Number.isInteger(id) && id > 0),
  );
  const next = { ...original };
  const positions = { ...(original.campaignPositions || {}) };
  const worgRun = original.worgLair && original.worgLair.activeRun;
  const pendingWorgReward = Boolean(worgRun && worgRun.status === 'boss-defeated');
  const abandonedCampaigns = [];
  const removedMapIds = [];
  let changed = false;

  for (const key of CAMPAIGN_RUN_KEYS) {
    const campaign = next[key];
    const run = campaign && campaign.activeRun;
    if (!run || !['active', 'first-clear'].includes(String(run.status || 'active'))) continue;
    next[key] = { ...campaign, activeRun: { ...run, status: 'abandoned' } };
    abandonedCampaigns.push(key);
    changed = true;
  }

  const releaseCampaignRuns = { ...(original.releaseCampaignRuns || {}) };
  for (const [campaignId, campaign] of Object.entries(releaseCampaignRuns)) {
    if (RESUMABLE_MAZE_CAMPAIGN_IDS.has(Number(campaignId))) continue;
    // A run preserved for a live multiplayer room survives the relog.
    if (preservedReleaseCampaignIds.has(Number(campaignId))) continue;
    const run = campaign && campaign.activeRun;
    if (!run || String(run.status || 'active') !== 'active') continue;
    releaseCampaignRuns[campaignId] = {
      ...campaign,
      activeRun: { ...run, status: 'abandoned' },
    };
    const runMapIds = [...new Set((Array.isArray(run.mapIds) ? run.mapIds : [run.mapId])
      .map(Number).filter((mapId) => Number.isInteger(mapId) && mapId > 0))];
    for (const mapId of runMapIds) {
      const key = String(mapId);
      if (!Object.hasOwn(positions, key)) continue;
      delete positions[key];
      removedMapIds.push(mapId);
    }
    abandonedCampaigns.push(`release:${campaignId}`);
    changed = true;
  }
  if (changed && Object.keys(original.releaseCampaignRuns || {}).length) {
    next.releaseCampaignRuns = releaseCampaignRuns;
  }

  for (const mapId of DUNGEON_MAP_IDS) {
    if (pendingWorgReward && Number(mapId) === WORG_MAP_ID) continue;
    const key = String(mapId);
    if (!Object.hasOwn(positions, key)) continue;
    delete positions[key];
    removedMapIds.push(Number(mapId));
    changed = true;
  }

  if (removedMapIds.length) {
    if (Object.keys(positions).length) next.campaignPositions = positions;
    else delete next.campaignPositions;
  }

  return {
    changed,
    gameState: changed ? next : original,
    abandonedCampaigns,
    removedMapIds,
    pendingWorgReward,
  };
}

module.exports = {
  CAMPAIGN_RUN_KEYS,
  DUNGEON_MAP_IDS,
  recoverInterruptedCampaignSession,
};
