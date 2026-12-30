'use strict';

// Wilds boss elemental passives: description vs buffers (external audit,
// "Levantamento de sistemas de combate", Dec 2026).
//
// The four Wilds bosses each carry one UseWay-2 passive skill (SkillScript
// on the hero template) with two resistance buffers:
//
//   Borboleta (16360)  skill 23030601  buffers 23030601,23030602
//   Toby      (16361)  skill 23030611  buffers 23030611,23030612
//   Scarlett  (16370)  skill 23030621  buffers 23030621,23030622
//   Chimera   (16371)  skill 23030631  buffers 23030631,23030632
//
// In the release data the DESCRIPTIONS are rotated one boss forward
// relative to the buffers:
//
//   skill 23030601 describes Fire +100% / Water -100% but its buffers
//     apply Water +100% / Electro -100%
//   skill 23030611 describes Water +100% / Electro -100% but its buffers
//     apply Electro +100% / Wind -100%
//   skill 23030621 describes Electro +100% / Wind -100% but its buffers
//     apply Fire +100% / Water -100%
//   skill 23030631 describes Wind +100% / Fire -100% and its buffers
//     apply Wind +100% / Fire -100% (the only aligned one)
//
// Verdict: the BUFFERS are right and the DESCRIPTIONS are wrong.
// Evidence, all from the release data itself:
//   1. Every buffer row is internally consistent — its BufferName, Icon,
//      AttackType and ValuePercent all name the same element and sign.
//   2. Every skill's Icons field agrees with its BUFFERS, not its
//      description (23030601 shows /water_resis_up.png, 23030611
//      /elec_resis_up.png, 23030621 /fire_resis_up.png).
//   3. Each boss resists its OWN element under the buffers — Ice
//      Butterfly -> Water, Thunder Demon -> Electro, Blazing Succubus ->
//      Fire, Wind Beast -> Wind — the classic design; under the
//      descriptions each boss would resist the NEXT boss's element.
//   4. The original-Wartune print Diego sent (30/12) shows Scarlett with
//      the Fire RES up / Water RES down icons — the buffer icons.
//   5. The same rotation is present in both official snapshots (4.2 and
//      4.2.1.0): an original-data copy error in the description text
//      only, not something this repo introduced.
//
// The fix is therefore description-only: each skill's Description_* and
// TemplateName_* take the description of the skill whose buffers they
// describe (a verbatim rotation among the three, preserving each text's
// own per-language quirks). BufferIds, buffers and mechanics are
// untouched — combat already applies the correct (buffer) values, and
// changing them would rebalance the bosses.
//
// This test pins the alignment in EVERY source the game can resolve,
// because the Dec 30 quest-100 incident proved the sources drift apart:
// the loose files in res/release/config/, the official snapshots the
// server loads through release-config-map-*.json (4.2 for asset
// 4.2.0.0/4.2.0.2, 4.2.1.0 for the live 4.2.1.0), and the ENCRYPTED
// config.zip the client actually reads (resolved via version.json).
// If anyone edits a description in one source without the others, this
// test fails.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { decryptConfigZip } = require('./config-zip-crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');
const VERSION_ZIP = path.join(REPO_ROOT, 'artifacts', 'official-4.2.1.0-2026-12-06', 'version-decrypted.zip');

// AttackType -> element for the resistance buffers (server/index.js
// battlePassiveSkillEffects: 44 Fire, 45 Water, 46 Electro, 47 Wind,
// 48 Dark, 49 Light).
const ATTACK_TYPE_ELEMENT = { 44: 'fire', 45: 'water', 46: 'electric', 47: 'wind' };
const ELEMENT_EN = { fire: 'Fire', water: 'Water', electric: 'Electro', wind: 'Wind' };
const ELEMENT_PT = {
  fire: /Fogo/,
  water: /Água/,
  electric: /(Eletro|Eletricidade|Electricidade)/,
  wind: /Vento/,
};
const ELEMENT_ZH = { fire: '火', water: '水', electric: '电', wind: '风' };

// The four Wilds bosses and their passive skills. expectedBuffers pins the
// BufferIds: the fix is description-only, so these must never move.
const BOSS_PASSIVES = [
  { heroTemplateId: 16360, name: 'Magic Ice Butterfly', skillId: 23030601, expectedBuffers: '23030601,23030602' },
  { heroTemplateId: 16361, name: 'Thunder Demon Toby', skillId: 23030611, expectedBuffers: '23030611,23030612' },
  { heroTemplateId: 16370, name: 'Blazing Succubus Scarlett', skillId: 23030621, expectedBuffers: '23030621,23030622' },
  { heroTemplateId: 16371, name: 'Wind Beast Chimera', skillId: 23030631, expectedBuffers: '23030631,23030632' },
];

function loadLooseTable(name) {
  const file = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(file, `no loose ${name} table in res/release/config`);
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8'))[name];
}

function loadJsonTable(filePath, tableName) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))[tableName];
}

// Minimal ZIP reader (no external deps): central-directory + DEFLATE/STORED.
function readZipEntries(buffer) {
  const tail = buffer.subarray(Math.max(0, buffer.length - 65557));
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = buffer.length - tail.length + i; break; }
  }
  assert.notStrictEqual(eocd, -1, 'ZIP end-of-central-directory not found');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    assert.strictEqual(buffer.readUInt32LE(offset), 0x02014b50, 'bad central directory signature');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    entries.set(name, { method, compressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntry(buffer, entry) {
  const local = entry.localOffset;
  assert.strictEqual(buffer.readUInt32LE(local), 0x04034b50, 'bad local file header');
  const nameLen = buffer.readUInt16LE(local + 26);
  const extraLen = buffer.readUInt16LE(local + 28);
  const start = local + 30 + nameLen + extraLen;
  const raw = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return zlib.inflateRawSync(raw);
  throw new Error(`unsupported zip compression method ${entry.method}`);
}

function readZipMember(zipBuffer, memberName) {
  const entry = readZipEntries(zipBuffer).get(memberName);
  assert.ok(entry, `${memberName} not found in archive`);
  return extractZipEntry(zipBuffer, entry);
}

function clientConfigZipBytes() {
  const versionJson = JSON.parse(readZipMember(fs.readFileSync(VERSION_ZIP), 'version.json').toString('utf8'));
  const mapped = versionJson['res/release/config.zip'];
  assert.ok(mapped, 'version.json has no res/release/config.zip mapping');
  const configPath = path.join(REPO_ROOT, mapped);
  assert.ok(fs.existsSync(configPath), `mapped config archive does not exist: ${mapped}`);
  return decryptConfigZip(fs.readFileSync(configPath));
}

// Every source that can serve the skill template, with the buffer table
// that belongs to the same source.
function skillSources() {
  const looseSkills = loadLooseTable('t_s_skilltemplate');
  const looseBuffers = loadLooseTable('t_s_skillbuffertemplate');
  const sources = [
    {
      label: 'loose res/release/config',
      skills: looseSkills,
      buffers: looseBuffers,
    },
  ];
  for (const file of fs.readdirSync(CONFIG_DIR)
    .filter((entry) => entry.startsWith('t_s_skilltemplate-') && entry.endsWith('.json'))) {
    sources.push({
      label: `loose ${file}`,
      skills: JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8')).t_s_skilltemplate,
      buffers: looseBuffers,
    });
  }
  sources.push(
    {
      label: 'official 4.2.1.0 (live server load)',
      skills: loadJsonTable(path.join(REPO_ROOT, 'artifacts', 'official-4.2.1.0-2026-12-06', 'release-config', 't_s_skilltemplate.json'), 't_s_skilltemplate'),
      buffers: loadJsonTable(path.join(REPO_ROOT, 'artifacts', 'official-4.2.1.0-2026-12-06', 'release-config', 't_s_skillbuffertemplate.json'), 't_s_skillbuffertemplate'),
    },
    {
      label: 'official 4.2 (asset 4.2.0.0/4.2.0.2 load)',
      skills: loadJsonTable(path.join(REPO_ROOT, 'artifacts', 'official-4.2-2026-11-24', 'release-config', 't_s_skilltemplate.json'), 't_s_skilltemplate'),
      buffers: loadJsonTable(path.join(REPO_ROOT, 'artifacts', 'official-4.2-2026-11-24', 'release-config', 't_s_skillbuffertemplate.json'), 't_s_skillbuffertemplate'),
    },
  );
  const zipBytes = clientConfigZipBytes();
  sources.push({
    label: 'client config.zip (what the phone reads)',
    skills: JSON.parse(readZipMember(zipBytes, 't_s_skilltemplate.json').toString('utf8')).t_s_skilltemplate,
    buffers: JSON.parse(readZipMember(zipBytes, 't_s_skillbuffertemplate.json').toString('utf8')).t_s_skillbuffertemplate,
  });
  return sources;
}

// The (up, down) elements a skill's buffers apply, from the buffer table.
function bufferElements(skill, buffersById) {
  const ids = String(skill.BufferIds || '').split(/[|,;]/).map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  assert.equal(ids.length, 2, `skill ${skill.TemplateId} must carry exactly 2 buffers`);
  const effects = ids.map((id) => {
    const buffer = buffersById.get(id);
    assert.ok(buffer, `buffer ${id} missing from the buffer table`);
    const element = ATTACK_TYPE_ELEMENT[Number(buffer.AttackType)];
    assert.ok(element, `buffer ${id} has unexpected AttackType ${buffer.AttackType}`);
    return { id, element, valuePercent: Number(buffer.ValuePercent) };
  });
  const up = effects.find((effect) => effect.valuePercent > 0);
  const down = effects.find((effect) => effect.valuePercent < 0);
  assert.ok(up && down, `skill ${skill.TemplateId} must have one +100% and one -100% buffer`);
  assert.equal(up.valuePercent, 100, `skill ${skill.TemplateId} up buffer must be +100%`);
  assert.equal(down.valuePercent, -100, `skill ${skill.TemplateId} down buffer must be -100%`);
  return { up: up.element, down: down.element, upBuffer: buffersById.get(up.id) };
}

function assertSkillAligned(source, boss) {
  const skillsById = new Map(source.skills.map((row) => [Number(row.TemplateId), row]));
  const buffersById = new Map(source.buffers.map((row) => [Number(row.Id), row]));
  const skill = skillsById.get(boss.skillId);
  assert.ok(skill, `${source.label}: skill ${boss.skillId} (${boss.name}) missing`);
  assert.equal(String(skill.BufferIds), boss.expectedBuffers,
    `${source.label}: skill ${boss.skillId} BufferIds must stay ${boss.expectedBuffers} (fix is description-only)`);
  const { up, down, upBuffer } = bufferElements(skill, buffersById);

  // English description: exact canonical phrasing.
  const expectedEn = `【${ELEMENT_EN[up]}】${ELEMENT_EN[up]} Resistance increase 100%, ${ELEMENT_EN[down]} Resistance reduce 100%`;
  assert.equal(skill.Description_en, expectedEn,
    `${source.label}: skill ${boss.skillId} (${boss.name}) describes ${skill.Description_en} but its buffers apply ${ELEMENT_EN[up]} +100% / ${ELEMENT_EN[down]} -100%`);
  assert.equal(skill.TemplateName_en, expectedEn,
    `${source.label}: skill ${boss.skillId} TemplateName_en must match its description`);

  // Portuguese description: must name the up element with +100% and the
  // down element with -100%, and no other element.
  const pt = String(skill.Description_pt || '');
  for (const [element, pattern] of Object.entries(ELEMENT_PT)) {
    if (element === up || element === down) {
      assert.match(pt, pattern, `${source.label}: skill ${boss.skillId} pt description must name ${element}: ${pt}`);
    } else {
      assert.doesNotMatch(pt, pattern, `${source.label}: skill ${boss.skillId} pt description must not name ${element}: ${pt}`);
    }
  }
  assert.match(pt, /\+100%/, `${source.label}: skill ${boss.skillId} pt description must say +100%`);
  assert.match(pt, /-100%/, `${source.label}: skill ${boss.skillId} pt description must say -100%`);

  // Chinese description: 【up】 prefix, up element raised 100%, down
  // element lowered 100% (allows the 抗/炕 spelling variants in the data).
  const zh = String(skill.Description_zhcn || '');
  assert.match(zh, new RegExp(`【${ELEMENT_ZH[up]}】`),
    `${source.label}: skill ${boss.skillId} zh description must open with 【${ELEMENT_ZH[up]}】: ${zh}`);
  assert.match(zh, new RegExp(`${ELEMENT_ZH[up]}[^，]{0,2}提升100%`),
    `${source.label}: skill ${boss.skillId} zh description must raise ${ELEMENT_ZH[up]} by 100%: ${zh}`);
  assert.match(zh, new RegExp(`${ELEMENT_ZH[down]}[^，]{0,2}降低100%`),
    `${source.label}: skill ${boss.skillId} zh description must lower ${ELEMENT_ZH[down]} by 100%: ${zh}`);

  // Icon: the skill icon is the up-buffer's icon (what the HP bar shows).
  assert.equal(skill.Icons, upBuffer.Icon,
    `${source.label}: skill ${boss.skillId} icon ${skill.Icons} must be the up-buffer icon ${upBuffer.Icon}`);
}

test('Wilds boss passives: every skill description matches its buffers in every config source', () => {
  for (const source of skillSources()) {
    for (const boss of BOSS_PASSIVES) assertSkillAligned(source, boss);
  }
});

test('the hero templates still point at the same passive skills (no boss lost its aura)', () => {
  const heroes = loadLooseTable('t_s_herotemplate');
  const byId = new Map(heroes.map((row) => [Number(row.TemplateId), row]));
  for (const boss of BOSS_PASSIVES) {
    const hero = byId.get(boss.heroTemplateId);
    assert.ok(hero, `hero template ${boss.heroTemplateId} missing`);
    assert.deepEqual(
      (hero.SkillScript || []).map(Number),
      [boss.skillId],
      `hero ${boss.heroTemplateId} (${boss.name}) must keep SkillScript [${boss.skillId}]`,
    );
  }
});
