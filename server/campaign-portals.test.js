'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  RELEASE_CAMPAIGN_PORTAL_EXITS,
  isReleaseCampaignArrivalPortal,
  isReleaseCampaignPortalExit,
  releaseCampaignPortalArrivalPosition,
  releaseCampaignNodesVisibleToClient,
  releaseCampaignPortalDestination,
} = require('./campaign-portals');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');
const configName = fs.readdirSync(configDirectory)
  .find((name) => name.startsWith('t_s_campaigndata-') && name.endsWith('.json'));
const campaignRows = JSON.parse(fs.readFileSync(path.join(configDirectory, configName), 'utf8'))
  .t_s_campaigndata;
const mapConfigName = fs.readdirSync(configDirectory)
  .find((name) => name.startsWith('t_s_map-') && name.endsWith('.json'));
const mapRows = JSON.parse(fs.readFileSync(path.join(configDirectory, mapConfigName), 'utf8'))
  .t_s_map;

test('release campaign portal exits transition one way and leave arrival portals inert', () => {
  assert.equal(RELEASE_CAMPAIGN_PORTAL_EXITS.size, 3);
  const releasePortalIds = campaignRows
    .filter((node) => Number(node.MasterType) === 63)
    .map((node) => Number(node.Id))
    .sort((a, b) => a - b);
  const configuredPortalIds = [
    ...RELEASE_CAMPAIGN_PORTAL_EXITS.keys(),
    ...RELEASE_CAMPAIGN_PORTAL_EXITS.values(),
  ].sort((a, b) => a - b);
  assert.deepEqual(configuredPortalIds, releasePortalIds,
    'every portal in the current release is identified as an exit or an arrival');

  for (const [sourceId, destinationId] of RELEASE_CAMPAIGN_PORTAL_EXITS) {
    const source = campaignRows.find((node) => Number(node.Id) === sourceId);
    const destination = campaignRows.find((node) => Number(node.Id) === destinationId);
    assert.ok(source, `release data contains source portal ${sourceId}`);
    assert.ok(destination, `release data contains arrival portal ${destinationId}`);
    assert.equal(releaseCampaignPortalDestination(source, campaignRows).Id, destinationId);
    assert.equal(releaseCampaignPortalDestination(destination, campaignRows), null,
      `arrival portal ${destinationId} cannot teleport back`);
    assert.deepEqual(destination.MoveToNodeIds.map(Number), [],
      `arrival portal ${destinationId} has no reverse destination`);
    assert.equal(isReleaseCampaignArrivalPortal(destination), true);
    assert.equal(isReleaseCampaignArrivalPortal(source), false);
    assert.equal(isReleaseCampaignPortalExit(source), true);
    assert.equal(isReleaseCampaignPortalExit(destination), false);

    const map = mapRows.find((row) => Number(row.Id) === Number(destination.CampaignId));
    const safePosition = releaseCampaignPortalArrivalPosition(source, destination, campaignRows, {
      minimumDistance: 80,
      width: Number(map && map.Width),
      height: Number(map && map.Height),
    });
    assert.ok(safePosition, `arrival portal ${destinationId} has a safe landing position`);
    assert.ok(Math.hypot(safePosition.x - Number(destination.FixX),
      safePosition.y - Number(destination.FixY)) > 400,
    `arrival portal ${destinationId} has a wide safety gap to avoid cached trigger reactivation`);
    assert.ok(safePosition.x >= 0 && safePosition.x < Number(map.Width)
      && safePosition.y >= 0 && safePosition.y < Number(map.Height),
    `arrival portal ${destinationId} landing is within map bounds`);
  }
});

test('portal transition fails closed when the configured link does not match release data', () => {
  const source = campaignRows.find((node) => Number(node.Id) === 121108);
  assert.equal(releaseCampaignPortalDestination({
    ...source,
    MoveToNodeIds: [121107],
  }, campaignRows), null);
  assert.equal(releaseCampaignPortalDestination({
    ...source,
    MasterType: 42,
  }, campaignRows), null);
});

test('arrival portals are omitted from client-visible campaign node lists', () => {
  const visible = releaseCampaignNodesVisibleToClient(campaignRows);
  const visibleIds = new Set(visible.map((node) => Number(node.Id)));

  for (const arrivalId of RELEASE_CAMPAIGN_PORTAL_EXITS.values()) {
    assert.equal(visibleIds.has(arrivalId), false,
      `arrival portal ${arrivalId} is not sent as an interactive client node`);
  }
  for (const exitId of RELEASE_CAMPAIGN_PORTAL_EXITS.keys()) {
    assert.equal(visibleIds.has(exitId), true,
      `outbound portal ${exitId} remains available to the client`);
  }
  assert.ok(visible.length < campaignRows.length);
});

test('arrival portal packets reject stale clicks without refreshing or routing the scene', () => {
  const serverSource = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const arrivalStart = serverSource.indexOf('if (isReleaseCampaignArrivalPortal(portalNode)) {');
  const exitStart = serverSource.indexOf(
    'if (!isReleaseCampaignPortalExit(portalNode)) return false;', arrivalStart,
  );
  assert.ok(arrivalStart >= 0 && exitStart > arrivalStart,
    'server has a dedicated arrival portal branch');
  const arrivalBranch = serverSource.slice(arrivalStart, exitStart);

  assert.match(arrivalBranch, /session\.localTutorialChasingNodeId = null/);
  assert.match(arrivalBranch,
    /clearReleaseCampaignAutoPathTarget\(session, account, context, clientId\)/,
    'arrival clicks explicitly cancel a stale native-client route');
  assert.match(arrivalBranch, /sendGamePacket\(session, 128, gameProto\.campaign\.CampaignNodeUpdateMsg/,
    'the clicked arrival marker is explicitly made inactive');
  assert.doesNotMatch(arrivalBranch, /sendGamePacket\(session, 127, gameProto\.campaign\.CampaignNodeListMsg/,
    'arrival clicks do not refresh the node list and retrigger cached portal behavior');
  assert.doesNotMatch(arrivalBranch, /sendReleaseCampaignMapScene\(/,
    'rejecting an arrival click must not reload the map and replay movement');
  assert.doesNotMatch(arrivalBranch, /persistTutorialPosition\(/,
    'an arrival click must not overwrite the character position');
  assert.doesNotMatch(arrivalBranch, /sendReleaseCampaignAutoPathTarget\(/,
    'arrival interactions must not issue another target');
});

test('outbound portal arrival moves away from the trigger and refreshes without auto-path', () => {
  const serverSource = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const transitionStart = serverSource.indexOf('function enterReleaseCampaignPairedPortal(');
  const transitionEnd = serverSource.indexOf('\nfunction enterReleaseCampaign(', transitionStart);
  assert.ok(transitionStart >= 0 && transitionEnd > transitionStart,
    'server has a paired-portal transition function');
  const transition = serverSource.slice(transitionStart, transitionEnd);
  assert.match(transition, /destinationPosition = releaseCampaignPortalArrivalPosition\(/,
    'the server computes a safe position away from the paired arrival trigger');
  assert.match(transition, /sendReleaseCampaignMapScene\([\s\S]*?\{ suppressAutoPath: true \}/,
    'the destination scene refresh suppresses the cached native auto-path');
  assert.match(transition, /releaseCampaignNodesForAccount\(account, refreshedContext\)/,
    'the live scene receives the updated node list with the arrival portal removed');
  assert.match(transition, /sendReleaseCampaignConsumedPortalUpdates\(session, refreshedContext/,
    'both endpoints are marked inactive in the live scene');
  assert.match(transition, /clearReleaseCampaignAutoPathTarget\(session, account, refreshedContext, clientId\)/,
    'the old route is cleared before and after refreshing the live node list');
  const sceneStart = serverSource.indexOf('function sendReleaseCampaignMapScene(');
  const sceneEnd = serverSource.indexOf('\nfunction enterReleaseCampaignPairedPortal(', sceneStart);
  const sceneSetup = serverSource.slice(sceneStart, sceneEnd);
  assert.match(sceneSetup, /if \(options\.suppressAutoPath\)[\s\S]*?clearReleaseCampaignAutoPathTarget\(/,
    'landing also sends an explicit stop command to cancel the previous route');
  assert.match(sceneSetup, /sendReleaseCampaignConsumedPortalUpdates\(session, context, \[\.\.\.consumedPortals\], clientId\)/,
    'scene entry marks cached consumed portal endpoints inactive before refreshing visible nodes');
  assert.ok(sceneSetup.indexOf('sendReleaseCampaignConsumedPortalUpdates(session, context, [...consumedPortals], clientId)')
    < sceneSetup.indexOf('gameProto.room.RoomEnterMsg'),
  'consumed portals are disabled before the client resumes the destination scene');
  assert.ok(sceneSetup.indexOf('clearReleaseCampaignAutoPathTarget(session, account, context, clientId)')
    < sceneSetup.indexOf('gameProto.room.RoomEnterMsg'),
  'the old portal route is cancelled before the client resumes the destination scene');
  assert.match(sceneSetup, /releaseCampaignPortalArrivalPosition\(/,
    'recovery from an old saved portal position also uses a safe landing');
  assert.match(transition, /sealReleaseCampaignPortalPair\(/,
    'both outbound and arrival endpoints are sealed for the active run');
  assert.match(transition, /if \(!consumed\.ok\)/,
    'stale clicks on a used outbound portal are rejected');
});

test('portal recovery during scene loading consumes its outbound endpoint once', () => {
  const serverSource = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const sceneStart = serverSource.indexOf('function sendReleaseCampaignMapScene(');
  const roomPlayerStart = serverSource.indexOf('  const roomPlayer = tutorialRoomPlayerPayload', sceneStart);
  assert.ok(sceneStart >= 0 && roomPlayerStart > sceneStart,
    'server has a campaign scene setup function');
  const sceneSetup = serverSource.slice(sceneStart, roomPlayerStart);

  assert.match(sceneSetup, /activeRun && activeRun\.status === 'active'/);
  assert.match(sceneSetup, /sealReleaseCampaignPortalPair\(/,
    'saved-position recovery also seals both paired endpoints');
  assert.match(sceneSetup, /release-campaign-legacy-portal-pair-sealed/,
    'runs created by older handlers are upgraded to one-way portal pairs on entry');
  assert.match(sceneSetup, /release-campaign-arrival-position-recovered-on-entry/,
    'a saved position on an arrival marker is moved to a safe landing point');
  assert.match(sceneSetup, /consumedPortals\.add\(Number\(nearbyPortal\.node\.Id\)\)/);
});
