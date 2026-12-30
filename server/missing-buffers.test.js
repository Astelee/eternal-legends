'use strict';

// Missing buffers (audit, 2026-12-30, case 3): skills whose BufferIds
// point at buffers that do not exist in t_s_skillbuffertemplate. The two
// live ones — Acas 60515 -> 705422 and Bonecrusher 60165 -> 60165 — were
// fixed by clearing the dangling reference (the buffer row is absent from
// every official capture in the repo, and the AttackType 63-68 semantics
// the row would have carried are unimplemented server-side, so recreating
// it would invent a mechanic). The remaining dangling ids are pinned here
// as a known set so a new one fails loudly instead of silently dropping
// an effect in battlePassiveSkillEffects.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { decryptConfigZip } = require('./config-zip-crypto');

function loadLooseConfig(prefix) {
  const dir = path.join(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(dir).find((entry) => entry.startsWith(prefix));
  assert.ok(file, `loose config ${prefix} exists`);
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}

function loadOfficialConfig(capture, file) {
  const parsed = JSON.parse(fs.readFileSync(path.join(
    __dirname, '..', 'artifacts', capture, 'release-config', file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}

function bufferIdsOf(skill) {
  return String(skill.BufferIds || '').split(/[|,;]/)
    .map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

// Dormant dangling references (swept 2026-12-30, official 4.2.1.0 and
// loose res tables agree after the two live fixes): none of these skills
// is any pawn's DefaultSkill or any hero template's DefaultSkill /
// SkillScript, so no monster or boss fight ever references them.
//  - 95xxx: PvP passives (skills 4000-4015, "DMG Dealt to players +X% /
//    DMG taken from players -Y%") and 71311/71312 (skills 4016/4017,
//    "Initial Rage (PvP) +12/+15"; sibling buffer 71310 "+10" exists).
//  - 50123 (skill 50123, self-buffer), 67632 (skill 67635), 67203 (skill
//    67645, "67637,67203,67642").
//  - 801xxx: Sylph (pet) skills 801004 (10621), 801005 (20023), 801016
//    (21242), 801055 (724101), 801059 (20332) — the pet workstream's area.
//  - 299 (skill 600735) — official 4.2/4.2.1.0 only; the skill does not
//    exist in the loose (4.1.12) tables, so the loose sweep below does not
//    see it and the official assertion adds it.
const KNOWN_DORMANT_MISSING_BUFFERS = [
  10621, 20023, 20332, 21242, 50123, 67203, 67632, 71311, 71312,
  724101, 95002, 95003, 95004, 95005, 95006, 95007, 95008, 95009,
  95011, 95012, 95013, 95014,
  95100, 95101, 95102, 95103, 95104, 95105, 95106, 95107, 95108, 95109,
].sort((a, b) => a - b);

function missingBufferIds(skills, buffers) {
  const missing = new Set();
  for (const skill of skills) {
    for (const id of bufferIdsOf(skill)) {
      if (!buffers.has(id)) missing.add(id);
    }
  }
  return [...missing].sort((a, b) => a - b);
}

test('Acas 60515 and Bonecrusher 60165 no longer reference a missing buffer', () => {
  const sources = [
    ['loose', loadLooseConfig('t_s_skilltemplate-')],
    ['official 4.2', loadOfficialConfig('official-4.2-2026-11-24', 't_s_skilltemplate.json')],
    ['official 4.2.1.0', loadOfficialConfig('official-4.2.1.0-2026-12-06', 't_s_skilltemplate.json')],
  ];
  for (const [name, rows] of sources) {
    const byId = new Map(rows.map((row) => [Number(row.TemplateId), row]));
    const acas = byId.get(60515);
    const bonecrusher = byId.get(60165);
    assert.ok(acas, `${name}: skill 60515 exists`);
    assert.ok(bonecrusher, `${name}: skill 60165 exists`);
    // The 400% damage and the 100% basic attack are untouched; only the
    // dangling BufferIds is cleared.
    assert.equal(Number(acas.Parameter1), 400, `${name}: Acas still 400%`);
    assert.equal(Number(acas.ActionId), 40234, `${name}: Acas ActionId unchanged`);
    assert.equal(acas.BufferIds, '', `${name}: Acas 60515 BufferIds cleared`);
    assert.equal(Number(bonecrusher.Parameter1), 100, `${name}: 60165 still 100%`);
    assert.equal(Number(bonecrusher.ActionId), 50151, `${name}: 60165 ActionId unchanged`);
    assert.equal(bonecrusher.BufferIds, '', `${name}: 60165 BufferIds cleared`);
  }
});

test('the shipped config zip carries the cleared skill template', () => {
  const dir = path.join(__dirname, '..', 'res', 'release', 'config');
  void dir;
  // The version.json mapping lives inside version-decrypted.zip (a plain
  // 1-entry zip); the config zip it points to is the one the client reads.
  const zipPath = path.join(__dirname, '..', 'artifacts',
    'official-4.2.1.0-2026-12-06', 'version-decrypted.zip');
  const zipBytes = fs.readFileSync(zipPath);
  const eocd = zipBytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const cdOffset = zipBytes.readUInt32LE(eocd + 16);
  const localOffset = zipBytes.readUInt32LE(cdOffset + 42);
  const compSize = zipBytes.readUInt32LE(cdOffset + 20);
  const lnl = zipBytes.readUInt16LE(localOffset + 26);
  const lel = zipBytes.readUInt16LE(localOffset + 28);
  const raw = zipBytes.subarray(localOffset + 30 + lnl + lel, localOffset + 30 + lnl + lel + compSize);
  const versionJson = JSON.parse(zlib.inflateRawSync(raw).toString('utf8'));
  const mapped = versionJson['res/release/config.zip'];
  assert.match(mapped, /^res\/release\/config-[0-9a-f]{10}\.zip$/, 'version.json maps config.zip');
  const configZip = fs.readFileSync(path.join(__dirname, '..', mapped));
  const plain = decryptConfigZip(configZip);
  // Read the t_s_skilltemplate.json member out of the plaintext zip.
  const member = Buffer.from('t_s_skilltemplate.json', 'utf8');
  const localSig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  let offset = plain.indexOf(localSig);
  let memberBytes = null;
  while (offset >= 0) {
    const nl = plain.readUInt16LE(offset + 26);
    const el = plain.readUInt16LE(offset + 28);
    const name = plain.subarray(offset + 30, offset + 30 + nl);
    const cs = plain.readUInt32LE(offset + 18);
    const method = plain.readUInt16LE(offset + 8);
    const data = plain.subarray(offset + 30 + nl + el, offset + 30 + nl + el + cs);
    if (name.equals(member)) {
      memberBytes = method === 8 ? zlib.inflateRawSync(data) : data;
      break;
    }
    offset = plain.indexOf(localSig, offset + 4);
  }
  assert.ok(memberBytes, 'config zip contains t_s_skilltemplate.json');
  const rows = JSON.parse(memberBytes.toString('utf8')).t_s_skilltemplate;
  const byId = new Map(rows.map((row) => [Number(row.TemplateId), row]));
  assert.equal(byId.get(60515).BufferIds, '', 'zip: Acas 60515 BufferIds cleared');
  assert.equal(byId.get(60165).BufferIds, '', 'zip: 60165 BufferIds cleared');
  assert.equal(Number(byId.get(60515).Parameter1), 400, 'zip: Acas still 400%');
});

test('no skill used by a monster or boss references a missing buffer', () => {
  const skills = loadLooseConfig('t_s_skilltemplate-');
  const buffers = new Set(loadLooseConfig('t_s_skillbuffertemplate-')
    .map((row) => Number(row.Id)));
  const pawns = loadLooseConfig('t_s_pawntemplate-');
  const heroes = loadLooseConfig('t_s_herotemplate-');
  const used = new Set();
  for (const pawn of pawns) {
    if (Number(pawn.DefaultSkill) > 0) used.add(Number(pawn.DefaultSkill));
  }
  for (const hero of heroes) {
    if (Number(hero.DefaultSkill) > 0) used.add(Number(hero.DefaultSkill));
    for (const skillId of (hero.SkillScript || [])) {
      if (Number(skillId) > 0) used.add(Number(skillId));
    }
  }
  const byId = new Map(skills.map((row) => [Number(row.TemplateId), row]));
  const bad = [];
  for (const skillId of [...used].sort((a, b) => a - b)) {
    const skill = byId.get(skillId);
    if (!skill) continue;
    for (const id of bufferIdsOf(skill)) {
      if (!buffers.has(id)) bad.push(`${skillId} -> ${id}`);
    }
  }
  assert.deepEqual(bad, [], 'every buffer referenced by a used skill exists');
});

test('the remaining dangling buffer references are exactly the pinned dormant set', () => {
  const skills = loadLooseConfig('t_s_skilltemplate-');
  const buffers = new Set(loadLooseConfig('t_s_skillbuffertemplate-')
    .map((row) => Number(row.Id)));
  assert.deepEqual(missingBufferIds(skills, buffers), KNOWN_DORMANT_MISSING_BUFFERS);
  // Official 4.2.1.0 agrees, plus skill 600735 -> 299 (the skill does
  // not exist in the loose tables).
  const officialSkills = loadOfficialConfig('official-4.2.1.0-2026-12-06', 't_s_skilltemplate.json');
  const officialBuffers = new Set(loadOfficialConfig(
    'official-4.2.1.0-2026-12-06', 't_s_skillbuffertemplate.json')
    .map((row) => Number(row.Id)));
  assert.deepEqual(missingBufferIds(officialSkills, officialBuffers),
    [...KNOWN_DORMANT_MISSING_BUFFERS, 299].sort((a, b) => a - b));
});
