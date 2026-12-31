// Regression test for the Dec 30 2026 quest-100 config.zip incident.
//
// Root cause: the client reads ALL config tables from the ENCRYPTED
// config.zip (resolved via version.json inside version.zip), NOT from the
// loose JSON files in res/release/config/. Commit fb45f3a changed quest
// 100 to "Ocupe uma Mina de Ouro" only in the loose files, so the client
// kept showing "Pilhar uma Cidade Hostil" and occupying a gold mine did
// not complete it — even after the player cleared the cache.
//
// This test proves the archive the client actually downloads (via the
// version.json mapping) carries the same quest 100/411 data as the loose
// files the server evaluates. If anyone edits a quest in the loose files
// without rebuilding the config.zip, this test fails.
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const { decryptConfigZip, encryptConfigZip } = require('./config-zip-crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const VERSION_ZIP = path.join(REPO_ROOT, 'artifacts', 'official-4.2.1.0-2026-12-06', 'version-decrypted.zip');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');

// Minimal ZIP reader (no external deps): central-directory + DEFLATE/STORED.
function readZipEntries(buffer) {
  // Find End of Central Directory (last 64 KiB + 22 bytes).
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

function readZipFile(zipPath, memberName) {
  const buffer = fs.readFileSync(zipPath);
  const entries = readZipEntries(buffer);
  const entry = entries.get(memberName);
  assert.ok(entry, `${memberName} not found in ${path.basename(zipPath)}`);
  return extractZipEntry(buffer, entry);
}

test('version.json maps res/release/config.zip to a config archive that exists', () => {
  const versionJson = JSON.parse(readZipFile(VERSION_ZIP, 'version.json').toString('utf8'));
  const mapped = versionJson['res/release/config.zip'];
  assert.ok(mapped, 'version.json has no res/release/config.zip mapping');
  const configPath = path.join(REPO_ROOT, mapped);
  assert.ok(fs.existsSync(configPath), `mapped config archive does not exist: ${mapped}`);
});

test('the config archive the client downloads has the new quest 100/411 (gold mine)', () => {
  const versionJson = JSON.parse(readZipFile(VERSION_ZIP, 'version.json').toString('utf8'));
  const mapped = versionJson['res/release/config.zip'];
  const configPath = path.join(REPO_ROOT, mapped);
  const zipBytes = decryptConfigZip(fs.readFileSync(configPath));
  const template = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questtemplate.json').toString('utf8')).t_s_questtemplate;
  const condiction = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questcondiction.json').toString('utf8')).t_s_questcondiction;
  const byId = new Map(template.map((r) => [r.TemplateId, r]));
  assert.strictEqual(byId.get(100).Title_pt, 'Ocupe uma Mina de Ouro');
  assert.strictEqual(byId.get(411).Title_pt, 'Ocupe Minas de Ouro II');
  const condById = new Map(condiction.map((r) => [`${r.TemplateId}:${r.CondictionID}`, r]));
  const c100 = condById.get('100:1');
  const c411 = condById.get('411:1');
  assert.strictEqual(c100.CondictionType, 7);
  assert.strictEqual(String(c100.Para1), '2006');
  assert.strictEqual(c100.Para2, 1);
  assert.strictEqual(c411.CondictionType, 7);
  assert.strictEqual(String(c411.Para1), '2006');
  assert.strictEqual(c411.Para2, 2);
});

// Templo de Marte (Diego's decision, 2026-12-30): the same incident as
// quest 100, one day later. Commit 8b31228 renamed "Templo de Tara" /
// "Templo de Terra" to "Templo de Marte" in the loose files only, so the
// client kept showing "Tara" (scroll, MP room) and "Terra" (Class Change
// requirement 971) — the config.zip was never rebuilt. This test proves
// the archive the client actually downloads carries the renamed names:
// campaign 5902, maps 2351-2353, scroll 208062, quest 971. If anyone
// renames a config row in the loose files without rebuilding the
// config.zip (server/rebuild-config-zip.js), this test fails.
test('the config archive the client downloads has the renamed Templo de Marte', () => {
  const versionJson = JSON.parse(readZipFile(VERSION_ZIP, 'version.json').toString('utf8'));
  const mapped = versionJson['res/release/config.zip'];
  const configPath = path.join(REPO_ROOT, mapped);
  const zipBytes = decryptConfigZip(fs.readFileSync(configPath));
  const campaign = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_campaign.json').toString('utf8')).t_s_campaign;
  const map = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_map.json').toString('utf8')).t_s_map;
  const items = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_itemtemplate.json').toString('utf8')).t_s_itemtemplate;
  const condiction = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questcondiction.json').toString('utf8')).t_s_questcondiction;
  const template = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questtemplate.json').toString('utf8')).t_s_questtemplate;
  const campaignById = new Map(campaign.map((r) => [Number(r.CampaignId), r]));
  const mapById = new Map(map.map((r) => [Number(r.Id), r]));
  const itemById = new Map(items.map((r) => [Number(r.TemplateId), r]));
  const condById = new Map(condiction.map((r) => [`${r.TemplateId}:${r.CondictionID}`, r]));
  const templateById = new Map(template.map((r) => [Number(r.TemplateId), r]));
  // Campaign 5902 (MP room) and its maps.
  assert.strictEqual(campaignById.get(5902).CampaignName_pt, 'Templo de Marte');
  assert.strictEqual(campaignById.get(5902).CampaignName_en, 'Mars Temple');
  for (const mapId of [2351, 2352, 2353]) {
    assert.strictEqual(mapById.get(mapId).MapName_pt, 'Templo de Marte');
  }
  // Crusade scroll 208062 (inventory).
  assert.strictEqual(itemById.get(208062).TemplateName_pt, 'Cruzada do Templo de Marte');
  assert.strictEqual(itemById.get(208062).Description_pt,
    'Item para aumentar as tentativas de recompensa do Templo de Marte em 1');
  // Class Change requirement 971.
  assert.strictEqual(condById.get('971:1').CondictionTitle_pt, 'Complete o Templo de Marte');
  assert.strictEqual(templateById.get(971).Title_pt, 'Templo de Marte');
  assert.strictEqual(templateById.get(971).Detail_pt, 'Complete o Templo de Marte uma vez');
});

// Same reader but over an in-memory zip buffer (the decrypted config archive).
function readZipFileFromBuffer(buffer, memberName) {
  const entries = readZipEntries(buffer);
  const entry = entries.get(memberName);
  assert.ok(entry, `${memberName} not found in decrypted config archive`);
  return extractZipEntry(buffer, entry);
}

test('the config archive quest 100/411 matches the loose files the server evaluates', () => {
  const versionJson = JSON.parse(readZipFile(VERSION_ZIP, 'version.json').toString('utf8'));
  const configPath = path.join(REPO_ROOT, versionJson['res/release/config.zip']);
  const zipBytes = decryptConfigZip(fs.readFileSync(configPath));
  const zipTemplate = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questtemplate.json').toString('utf8')).t_s_questtemplate;
  const zipCond = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questcondiction.json').toString('utf8')).t_s_questcondiction;
  const looseTemplate = JSON.parse(
    fs.readFileSync(fs.readdirSync(CONFIG_DIR).filter((f) => f.startsWith('t_s_questtemplate-')).map((f) => path.join(CONFIG_DIR, f))[0], 'utf8'),
  ).t_s_questtemplate;
  const looseCond = JSON.parse(
    fs.readFileSync(fs.readdirSync(CONFIG_DIR).filter((f) => f.startsWith('t_s_questcondiction-')).map((f) => path.join(CONFIG_DIR, f))[0], 'utf8'),
  ).t_s_questcondiction;
  const zipById = new Map(zipTemplate.map((r) => [r.TemplateId, r]));
  const looseById = new Map(looseTemplate.map((r) => [r.TemplateId, r]));
  for (const id of [100, 411]) {
    assert.deepStrictEqual(zipById.get(id), looseById.get(id), `quest template ${id} differs between config.zip and loose files`);
  }
  const zipCondById = new Map(zipCond.map((r) => [`${r.TemplateId}:${r.CondictionID}`, r]));
  const looseCondById = new Map(looseCond.map((r) => [`${r.TemplateId}:${r.CondictionID}`, r]));
  for (const key of ['100:1', '411:1']) {
    assert.deepStrictEqual(zipCondById.get(key), looseCondById.get(key), `quest condition ${key} differs between config.zip and loose files`);
  }
});

test('ENCZ encrypt/decrypt round-trips the live config archive byte-identically', () => {
  const versionJson = JSON.parse(readZipFile(VERSION_ZIP, 'version.json').toString('utf8'));
  const configPath = path.join(REPO_ROOT, versionJson['res/release/config.zip']);
  const original = fs.readFileSync(configPath);
  const plain = decryptConfigZip(original);
  assert.strictEqual(encryptConfigZip(plain).equals(original), true);
});
