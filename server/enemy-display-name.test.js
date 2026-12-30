'use strict';

// Enemy hero display names (Cylon Twins, Diego's report 2026-12-30):
// each twin's own Portuguese name, carrying its immunity, from the
// official 4.2 template rows — the TemplateName/AddName fields swap
// between maps, so the rule picks whichever names the immunity.

const test = require('node:test');
const assert = require('node:assert/strict');

const { enemyHeroDisplayName } = require('./enemy-display-name');

// Template rows as they appear in the official 4.2 data (only the
// name fields matter here).
const CYLON_NORMAL_PHYS = {
  TemplateId: 3141, TemplateName_pt: 'Água Gêmea', AddName_pt: 'Imunidade Física - Cylon',
  TemplateName_en: 'Twin of Water', AddName_en: 'Physical Immune · Cylon',
};
const CYLON_NORMAL_MAGIC = {
  TemplateId: 3142, TemplateName_pt: 'Água Gêmea', AddName_pt: 'Imune à Magia - Cylon',
  TemplateName_en: 'Twin of Water', AddName_en: 'Magic Immune · Cylon',
};
const CYLON_NIGHTMARE_PHYS = {
  TemplateId: 4131, TemplateName_pt: 'Imunidade Física - Cylon', AddName_pt: 'Água Gêmea',
  TemplateName_en: 'Physical Immune · Cylon', AddName_en: 'Twin of Water',
};
const CYLON_NIGHTMARE_MAGIC = {
  TemplateId: 4132, TemplateName_pt: 'Imune à Magia - Cylon', AddName_pt: 'Água Gêmea',
  TemplateName_en: 'Magic Immune · Cylon', AddName_en: 'Twin of Water',
};
const CYLON_HELL_PHYS = {
  TemplateId: 221321, TemplateName_pt: 'Imunidade Física - Cylon', AddName_pt: '[Água]',
  TemplateName_en: 'Physical Immune · Cylon', AddName_en: '[Water]',
};
const CYLON_HELL_MAGIC = {
  TemplateId: 221322, TemplateName_pt: 'Imune à Magia - Cylon', AddName_pt: '[Água]',
  TemplateName_en: 'Magic Immune · Cylon', AddName_en: '[Water]',
};
const WULFGAR = {
  TemplateId: 1011, TemplateName_pt: 'Wulfgar', AddName_pt: 'Worg Dono de Terras',
  TemplateName_en: 'Wulfgar', AddName_en: 'Worg Laird',
};
const TOLLO = {
  TemplateId: 3153, TemplateName_pt: 'Tollo', AddName_pt: '',
  TemplateName_en: 'Tollo', AddName_en: '',
};
const NODE = { NodeName_pt: '[Simbiose] Espírito do Gelo Cylon', NodeName_en: '[Symbiosis] Ice Spirit Cylon' };

test('normal map: each twin takes the immunity name from AddName_pt', () => {
  assert.equal(enemyHeroDisplayName(CYLON_NORMAL_PHYS, NODE).pt, 'Imunidade Física - Cylon');
  assert.equal(enemyHeroDisplayName(CYLON_NORMAL_MAGIC, NODE).pt, 'Imune à Magia - Cylon');
});

test('nightmare map: each twin takes the immunity name from TemplateName_pt', () => {
  assert.equal(enemyHeroDisplayName(CYLON_NIGHTMARE_PHYS, NODE).pt, 'Imunidade Física - Cylon');
  assert.equal(enemyHeroDisplayName(CYLON_NIGHTMARE_MAGIC, NODE).pt, 'Imune à Magia - Cylon');
});

test('hell map: each twin takes the immunity name from TemplateName_pt', () => {
  assert.equal(enemyHeroDisplayName(CYLON_HELL_PHYS, NODE).pt, 'Imunidade Física - Cylon');
  assert.equal(enemyHeroDisplayName(CYLON_HELL_MAGIC, NODE).pt, 'Imune à Magia - Cylon');
});

test('the two twins never share a display name', () => {
  for (const [phys, magic] of [
    [CYLON_NORMAL_PHYS, CYLON_NORMAL_MAGIC],
    [CYLON_NIGHTMARE_PHYS, CYLON_NIGHTMARE_MAGIC],
    [CYLON_HELL_PHYS, CYLON_HELL_MAGIC],
  ]) {
    assert.notEqual(enemyHeroDisplayName(phys, NODE).pt, enemyHeroDisplayName(magic, NODE).pt);
  }
});

test('English names follow the same rule', () => {
  assert.equal(enemyHeroDisplayName(CYLON_NORMAL_PHYS, NODE).en, 'Physical Immune · Cylon');
  assert.equal(enemyHeroDisplayName(CYLON_NIGHTMARE_MAGIC, NODE).en, 'Magic Immune · Cylon');
});

test('ordinary bosses keep their own Portuguese name, not the node name', () => {
  assert.equal(enemyHeroDisplayName(WULFGAR, NODE).pt, 'Wulfgar');
  assert.equal(enemyHeroDisplayName(TOLLO, NODE).pt, 'Tollo');
  assert.equal(enemyHeroDisplayName(WULFGAR, NODE).en, 'Wulfgar');
});

test('a template with no usable name falls back to the localized node name', () => {
  assert.equal(enemyHeroDisplayName({ TemplateName_pt: '多人', AddName_pt: '' }, NODE).pt,
    '[Simbiose] Espírito do Gelo Cylon');
  assert.equal(enemyHeroDisplayName({}, NODE).pt, '[Simbiose] Espírito do Gelo Cylon');
  assert.equal(enemyHeroDisplayName({}, null).pt, 'Wulfgar');
});
