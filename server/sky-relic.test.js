'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SKY_RELIC_FASHION_DISPLAY_NAME,
  SKY_RELIC_MOUNT_DISPLAY_NAME,
  SKY_RELIC_TYPES,
  activeTemplates,
} = require('./sky-relic');

// The Sky Relic window (packet 551 SkyTreasureActiveTempInfoRes) renders the
// server-sent desc as the tab title and param5 as the featured relic name, so
// both must already be pt-BR when they leave the server (Diego, 2 Jan 2027).
function fakeEvent() {
  return {
    event_id: 1,
    starts_at: Date.UTC(2027, 0, 2, 5, 0, 0),
    ends_at: Date.UTC(2027, 0, 9, 5, 0, 0),
  };
}

test('sky relic templates are in pt-BR (Diego, 2 Jan 2027)', () => {
  const templates = activeTemplates(fakeEvent());
  const byType = new Map(templates.map((template) => [template.type, template]));

  assert.equal(byType.get(SKY_RELIC_TYPES.FASHION).desc, 'Relíquia de Moda');
  assert.equal(byType.get(SKY_RELIC_TYPES.FASHION).param5, 'O Herdeiro do Gigante de Gelo');
  assert.equal(byType.get(SKY_RELIC_TYPES.MOUNT).desc, 'Relíquia de Montaria');
  assert.equal(byType.get(SKY_RELIC_TYPES.MOUNT).param5, 'Monte de Neve Gigante');
  assert.equal(byType.get(SKY_RELIC_TYPES.EXCHANGE).desc, 'Troca de Relíquia');
  assert.equal(byType.get(SKY_RELIC_TYPES.TOTAL_RANK).desc, 'Ranking de Pontuação Total');

  const rounds = templates.filter((template) => template.type === SKY_RELIC_TYPES.ROUND_RANK);
  assert.equal(rounds.length, 3);
  assert.deepEqual(rounds.map((template) => template.desc), [
    'Ranking da 1ª rodada',
    'Ranking da 2ª rodada',
    'Ranking da 3ª rodada',
  ]);

  // No English display string may leak to the client.
  for (const template of templates) {
    assert.doesNotMatch(String(template.desc), /Fashion Relic|Mount Relic|Relic Exchange|Total Score Ranking|round ranking/);
    assert.doesNotMatch(String(template.param5), /Frost Giant|Snow Mound/);
  }
});

test('sky relic display names match the official 4.2.1.0 pt-BR names', () => {
  // Mount 8667 TemplateName_pt; Frost Giant Heir set pieces
  // (1098321/1108321/1118321/1128321) are "…do Herdeiro do Gigante de Gelo".
  assert.equal(SKY_RELIC_FASHION_DISPLAY_NAME, 'O Herdeiro do Gigante de Gelo');
  assert.equal(SKY_RELIC_MOUNT_DISPLAY_NAME, 'Monte de Neve Gigante');
});
