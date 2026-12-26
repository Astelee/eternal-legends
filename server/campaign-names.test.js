'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const languagePath = path.resolve(__dirname, '..', 'res', 'release', 'config', 'language-0e4b922319.json');
const languages = JSON.parse(fs.readFileSync(languagePath, 'utf8'));

test('campaign chapter labels preserve Enrandel and the local Deadly Sands spelling', () => {
  const expected = [
    'Autaric Plains',
    'Murken Forest',
    'Fetid Swamp',
    'Deadly Sands',
    'Enrandel',
    'The Demon Void',
    'Immortal Pass',
  ];
  for (const [index, name] of expected.entries()) {
    const key = `selectcampaign.data.CampaignChapterInfo.chapterName${String(index + 1).padStart(2, '0')}`;
    assert.equal(languages[key] && languages[key].en, name, `${key} should display ${name}`);
  }
});
