'use strict';

// The 4.1.12 client presents Multiplayer Domain as Coming Soon and the bundled
// release config has no multiplayer-domain reward table. Do not route it
// through solo Domain, Guild Maze, or another activity's loot.
const DATA_STATUS = 'coming-soon-no-release-reward-table';

function selectMultiplayerDomainDrops() {
  return [];
}

module.exports = { DATA_STATUS, selectMultiplayerDomainDrops };
