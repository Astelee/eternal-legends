'use strict';

// One ownership entry per panel shown in the Embattle screenshots. Status is
// intentionally explicit: unsupported panels do not borrow another mode's
// release table or synthesize rewards when their own mapping is absent.
const EMBATTLE_DROP_MODULES = Object.freeze({
  campaign: { file: './campaign-drops', status: 'runtime-wired-release-campaign-tables' },
  hallOfHeroes: { file: './hall-of-heroes-drops', status: 'runtime-wired-hoh-campaign-tables' },
  labyrinth: { file: './labyrinth-drops', status: 'runtime-wired-maze-campaigns' },
  sylphAtoll: { file: './sylph-atoll-drops', status: 'runtime-wired-sylph-atoll-tables' },
  sylphExpedition: {
    file: './sylph-expedition-drops',
    status: 'runtime-wired-remotepet-state-battle-reward-and-sweep',
  },
  sylphCampaign: {
    file: './sylph-campaign-drops',
    status: 'runtime-wired-uiplay-battle-first-clear-and-sweep-rewards',
  },
  guardExpedition: { file: './guard-expedition-drops', status: 'runtime-wired-state-actions-and-release-rewards' },
  guardPatrol: { file: './guard-patrol-drops', status: 'runtime-wired-dispatch-claim-and-release-rewards' },
  domain: {
    file: './domain-drops',
    status: 'runtime-wired-release-secret-events-options-battles-rewards-and-domain-blitz',
  },
  lostTower: {
    file: './lost-tower-drops',
    status: 'runtime-wired-lucidity-battles-normal-and-first-clear-rewards',
  },
  multiplayerDomain: {
    file: './multiplayer-domain-drops',
    status: 'coming-soon-no-release-reward-table',
  },
});

module.exports = { EMBATTLE_DROP_MODULES };
