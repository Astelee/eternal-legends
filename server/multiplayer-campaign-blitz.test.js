'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ROOM_CAMPAIGN_BLITZ_CODE,
  MULTIPLAYER_BLITZ_READY_STATE,
  roomBlitzMembers,
  canBlitzRoom,
  multiplayerBlitzClearedNodeIds,
  rollMultiplayerBlitzDrops,
} = require('./multiplayer-campaign-blitz');

test('room Blitz uses a free packet code and ready means state 1', () => {
  assert.equal(ROOM_CAMPAIGN_BLITZ_CODE, 8600);
  assert.equal(MULTIPLAYER_BLITZ_READY_STATE, 1);
});

test('Blitz gate: solo room is always allowed without Pronto', () => {
  const room = {
    roomId: 1,
    campaignId: 9000,
    ownerUserId: 23,
    roomPlayer: [{ playerId: 23, playerState: 2, isNoGet: false }],
  };
  assert.deepEqual(canBlitzRoom(room, 23), {
    ok: true,
    members: [{ userId: 23, readyState: 2, isNoGet: false }],
  });
});

test('Blitz gate: owner is a member even when the roster payload dropped them', () => {
  const room = {
    roomId: 1,
    campaignId: 9000,
    ownerUserId: 23,
    rewardAttemptSelected: true,
    roomPlayer: [],
  };
  assert.equal(canBlitzRoom(room, 23).ok, true);
  assert.deepEqual(roomBlitzMembers(room), [
    { userId: 23, readyState: 2, isNoGet: false },
  ]);
});

test('Blitz gate: duo room is blocked until the other player clicks Pronto', () => {
  const room = {
    roomId: 1,
    campaignId: 9000,
    ownerUserId: 23,
    roomPlayer: [
      { playerId: 23, playerState: 2, isNoGet: false },
      { playerId: 24, playerState: 2, isNoGet: false },
    ],
  };
  const blocked = canBlitzRoom(room, 23);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'member-not-ready');
  assert.deepEqual(blocked.blockingUserIds, [24]);

  room.roomPlayer[1].playerState = 0;
  assert.equal(canBlitzRoom(room, 23).ok, false);

  room.roomPlayer[1].playerState = 1;
  const allowed = canBlitzRoom(room, 23);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.members.length, 2);
});

test('Blitz gate: the requester never needs to be ready, and strangers cannot blitz', () => {
  const room = {
    roomId: 1,
    campaignId: 9000,
    ownerUserId: 23,
    roomPlayer: [
      { playerId: 23, playerState: 2, isNoGet: false },
      { playerId: 24, playerState: 1, isNoGet: true },
    ],
  };
  assert.equal(canBlitzRoom(room, 23).ok, true);
  assert.equal(canBlitzRoom(room, 99).ok, false);
  assert.equal(canBlitzRoom(room, 99).reason, 'not-a-member');
  assert.equal(canBlitzRoom(null, 23).reason, 'no-room');
});

test('Blitz respects the existing no-gains choice (isNoGet) per member', () => {
  const room = {
    roomId: 1,
    campaignId: 9000,
    ownerUserId: 23,
    roomPlayer: [
      { playerId: 23, playerState: 1, isNoGet: false },
      { playerId: 24, playerState: 1, isNoGet: true },
    ],
  };
  const members = roomBlitzMembers(room);
  assert.equal(members.find((m) => m.userId === 23).isNoGet, false);
  assert.equal(members.find((m) => m.userId === 24).isNoGet, true);
});

// Map 2091 is Floresta do Submundo (Hall 9000): three MasterType 42 combat
// nodes, one entry, one exit and two chests. A full clear fights only the
// three combat nodes.
const HALL_2091_NODES = [
  { Id: 209101, CampaignId: 2091, MasterType: 40, NodeState: 1, Soldiers: '', Heros: '' },
  { Id: 209102, CampaignId: 2091, MasterType: 42, NodeState: 1, Soldiers: '10101', Heros: '' },
  { Id: 209103, CampaignId: 2091, MasterType: 42, NodeState: 1, Soldiers: '10101', Heros: '' },
  { Id: 209104, CampaignId: 2091, MasterType: 42, NodeState: 1, Soldiers: '10101', Heros: '20101' },
  { Id: 209105, CampaignId: 2091, MasterType: 62, NodeState: 16, Soldiers: '', Heros: '' },
  { Id: 209106, CampaignId: 2091, MasterType: 61, NodeState: 1, Soldiers: '', Heros: '' },
  { Id: 209109, CampaignId: 2091, MasterType: 61, NodeState: 1, Soldiers: '', Heros: '' },
];

test('Blitz clear covers every combat node of Floresta do Submundo and nothing else', () => {
  const cleared = multiplayerBlitzClearedNodeIds({
    campaignId: 9000,
    nodes: HALL_2091_NODES,
    mapId: 2091,
  });
  assert.deepEqual(cleared, [209102, 209103, 209104]);
});

test('Blitz drops roll the same per-node battle drops as a fought clear, plus completion drops', () => {
  const dropConditions = [
    { CondictionType: 4, Para2: '209102', DropId: 7001 },
    { CondictionType: 4, Para2: '209103', DropId: 7001 },
    { CondictionType: 4, Para2: '209104', DropId: 7001 },
    { CondictionType: 3, Para2: '9000', DropId: 7002 },
  ];
  const dropItems = [
    { DropId: 7001, ItemId: 2129001, Data: 2, Random: 1000, AppearType: 1, IsBind: 1 },
    { DropId: 7002, ItemId: 208012, Data: 5, Random: 1000, AppearType: 1, IsBind: 1 },
  ];
  const itemTemplates = new Map([
    [2129001, { Icon: 'icon_a' }],
    [208012, { Icon: 'icon_b' }],
  ]);
  const drops = rollMultiplayerBlitzDrops({
    campaignId: 9000,
    nodes: HALL_2091_NODES,
    clearedNodeIds: [209102, 209103, 209104],
    dropConditions,
    dropItems,
    itemTemplates,
    random: () => 0.5,
  });
  // One guaranteed battle drop per combat node (3 x 2) plus the completion
  // drop (1 x 5).
  assert.deepEqual(drops.items, [
    { templateId: 2129001, count: 6, isBind: true },
    { templateId: 208012, count: 5, isBind: true },
  ]);
  assert.equal(drops.gold, 0);
});

test('Blitz drops split gold out of the item list (completion drop)', () => {
  const dropConditions = [
    { CondictionType: 4, Para2: '209102', DropId: 7001 },
    { CondictionType: 3, Para2: '9000', DropId: 7002 },
  ];
  const dropItems = [
    { DropId: 7001, ItemId: 2129001, Data: 1, Random: 1000, AppearType: 1, IsBind: 1 },
    // Gold only survives in the completion drop: the per-battle Hall helper
    // keeps visible items only, exactly like the live battle flow.
    { DropId: 7002, ItemId: -100, Data: 500, Random: 1000, AppearType: 1, IsBind: 0 },
  ];
  const itemTemplates = new Map([[2129001, { Icon: 'icon_a' }]]);
  const drops = rollMultiplayerBlitzDrops({
    campaignId: 9000,
    nodes: HALL_2091_NODES,
    clearedNodeIds: [209102],
    dropConditions,
    dropItems,
    itemTemplates,
    random: () => 0.5,
  });
  assert.deepEqual(drops.items, [{ templateId: 2129001, count: 1, isBind: true }]);
  assert.equal(drops.gold, 500);
});
