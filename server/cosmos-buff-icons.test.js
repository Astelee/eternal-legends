// Regression test for the Dec 30 2026 Cosmos buff-icon fix.
//
// Root cause: the 21 Cosmos (Astral) DefaultSkill buffers (80201/80202,
// 80501/80502, 80601-80603, 80701/80702, 80901/80902, 81101/81102,
// 81201-81203, 81301/81302, 81401/81402) had Icon '' in
// t_s_skillbuffertemplate. The client only lists a buff on the buff bar
// (and in the role-detail panel) when the template has an Icon, so these
// passives were applied server-side but never rendered — the player saw
// no icon for Crueldade, Vantagem, or any other Cosmos passive, and
// neither did the PvP opponent.
//
// The icons are data, not code, so they must be set in EVERY config
// source the server or the client reads: the loose files, the official
// 4.2 and 4.2.1.0 tables, and the encrypted config.zip the client
// downloads (resolved via version.json). If anyone rebuilds a config
// source from the upstream data without the icons, this test fails.
//
// The three EXP DefaultSkills (80000-80002) intentionally keep Icon ''
// — they have no combat effect and get no client buffer at all.
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const { decryptConfigZip } = require('./config-zip-crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const VERSION_ZIP = path.join(REPO_ROOT, 'artifacts', 'official-4.2.1.0-2026-12-06', 'version-decrypted.zip');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');

// Cosmos DefaultSkill buffer id -> the icon the client must render.
const EXPECTED_ICONS = new Map([
  [80201, '/buff_atk.png'], [80202, '/buff_atk.png'], // DMG +
  [80501, '/buff_atk.png'], [80502, '/buff_atk.png'], // DMG + (crit disabled)
  [80601, '/buff_heal.png'], [80602, '/buff_heal.png'], [80603, '/buff_heal.png'], // heal on attack
  [80701, '/buff_crit.png'], [80702, '/buff_crit.png'], // Crit Rate
  [80901, '/buff_parry.png'], [80902, '/buff_parry.png'], // Block Rate
  [81001, '/debuff_crit_def.png'], [81002, '/debuff_crit_def.png'], // receive-crit (already had it)
  [81101, '/buff_def.png'], [81102, '/buff_def.png'], // DMG Taken -
  [81201, '/buff_heal.png'], [81202, '/buff_heal.png'], [81203, '/buff_heal.png'], // heal on block
  [81301, '/debuff_crit_def.png'], [81302, '/debuff_crit_def.png'], // Chance of Taking Crit -
  [81401, '/buff_crit_damage.png'], [81402, '/buff_crit_damage.png'], // Crit Base DMG +
]);

function assertIcons(rows, source) {
  const byId = new Map(rows.map((row) => [Number(row.Id), row]));
  for (const [id, icon] of EXPECTED_ICONS) {
    const row = byId.get(id);
    assert.ok(row, `buffer ${id} missing in ${source}`);
    assert.strictEqual(row.Icon, icon,
      `buffer ${id} in ${source} must have Icon ${icon} (got ${JSON.stringify(row.Icon)})`);
  }
  for (const id of [80000, 80001, 80002]) {
    const row = byId.get(id);
    assert.ok(row, `buffer ${id} missing in ${source}`);
    assert.strictEqual(row.Icon, '', `EXP buffer ${id} in ${source} must keep Icon '' (got ${JSON.stringify(row.Icon)})`);
  }
}

function readLooseSkillBuffers() {
  const files = fs.readdirSync(CONFIG_DIR).filter((f) => f.startsWith('t_s_skillbuffertemplate-'));
  assert.ok(files.length > 0, 'no loose t_s_skillbuffertemplate file found');
  return files.map((f) => path.join(CONFIG_DIR, f));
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

function readZipFileFromBuffer(buffer, memberName) {
  const entries = readZipEntries(buffer);
  const entry = entries.get(memberName);
  assert.ok(entry, `${memberName} not found in archive`);
  return extractZipEntry(buffer, entry);
}

test('Cosmos DefaultSkill buffers have icons in every loose file', () => {
  for (const file of readLooseSkillBuffers()) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assertIcons(data.t_s_skillbuffertemplate, path.basename(file));
  }
});

test('Cosmos DefaultSkill buffers have icons in the official 4.2 and 4.2.1.0 tables', () => {
  for (const dir of ['official-4.2-2026-11-24', 'official-4.2.1.0-2026-12-06']) {
    const file = path.join(REPO_ROOT, 'artifacts', dir, 'release-config', 't_s_skillbuffertemplate.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assertIcons(data.t_s_skillbuffertemplate, `${dir}/t_s_skillbuffertemplate.json`);
  }
});

test('Cosmos DefaultSkill buffers have icons in the config.zip the client downloads', () => {
  const versionZip = fs.readFileSync(VERSION_ZIP);
  const versionJson = JSON.parse(readZipFileFromBuffer(versionZip, 'version.json').toString('utf8'));
  const mapped = versionJson['res/release/config.zip'];
  assert.ok(mapped, 'version.json has no res/release/config.zip mapping');
  const configPath = path.join(REPO_ROOT, mapped);
  assert.ok(fs.existsSync(configPath), `mapped config archive does not exist: ${mapped}`);
  const zipBytes = decryptConfigZip(fs.readFileSync(configPath));
  const data = JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_skillbuffertemplate.json').toString('utf8'));
  assertIcons(data.t_s_skillbuffertemplate, `config.zip (${mapped})`);
});
