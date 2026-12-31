'use strict';

// Enemy AI profiles (audit Fase 5, §7): t_s_heroai was never read by any
// code — every hero- and pawn-template enemy fought with its
// DefaultSkill only. These tests pin the AI layer in
// server/enemy-skill-pick.js against the real release data (loose
// res tables, the same source the server loads in tests, plus the two
// official snapshots for the missing-reference pins).
//
// Run: node --test server/enemy-ai-pick.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  aiSkillSequence,
  enemyAiSkillSequence,
  pickEnemyAiSkill,
} = require('./enemy-skill-pick');

const REPO_ROOT = path.resolve(__dirname, '..');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');

function loadLooseConfig(prefix) {
  const file = fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(prefix));
  assert.ok(file, `loose config ${prefix} exists`);
  const parsed = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}

function loadSnapshot(version, name) {
  const filePath = path.join(REPO_ROOT, 'artifacts', version, 'release-config', `${name}.json`);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return parsed[name];
}

// Primary tables: the official snapshots the server actually loads at
// runtime (4.2.1.0 protocol: skill tables from 4.2.1.0, heroai / hero /
// pawn / consortia / maze tables from 4.2 — see
// server/data/release-config-map-4.2.1.0.json). The loose res tables
// are only the fallback when a map entry is missing, and they differ
// in small ways (871 vs 882 heroai rows; pawn AI 10811 repeats
// [40081, 40082, 40081] instead of [40081, 40082]); one test below
// cross-checks the key sequences in the loose source too.
const skillTemplates = new Map(loadSnapshot('official-4.2.1.0-2026-12-06', 't_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));
const heroTemplates = loadSnapshot('official-4.2-2026-11-24', 't_s_herotemplate');
const pawnTemplates = loadSnapshot('official-4.2-2026-11-24', 't_s_pawntemplate');
const heroAiProfiles = new Map(loadSnapshot('official-4.2-2026-11-24', 't_s_heroai')
  .map((row) => [Number(row.Id), row]));
const consortiaPve = loadSnapshot('official-4.2-2026-11-24', 't_s_consortiapve');
const guildMazeBattle = loadSnapshot('official-4.2-2026-11-24', 't_s_guildmazebattle');

const heroTemplatesById = new Map(heroTemplates.map((row) => [Number(row.TemplateId), row]));
const pawnTemplatesById = new Map(pawnTemplates.map((row) => [Number(row.TemplateId), row]));

function aiSequenceFor(templateId, kind, options) {
  const template = kind === 'hero'
    ? heroTemplatesById.get(templateId) : pawnTemplatesById.get(templateId);
  assert.ok(template, `${kind} template ${templateId} exists`);
  return enemyAiSkillSequence(template, heroAiProfiles, skillTemplates, options);
}

// --- The central bug: the Skills list is the rotation ---------------------

test('Bloodfang AI 20041: the rotation is five 50041 basics then 50042', () => {
  const { sequence, bottomSkillId } = aiSequenceFor(2002, 'hero', { hpFraction: 1, round: 0 });
  assert.deepEqual(sequence, [50041, 50041, 50041, 50041, 50041, 50042]);
  assert.equal(bottomSkillId, 0, 'Bloodfang has no BottomHp gate');
  // The pick walks the sequence in exact data order: five basics, then
  // the 200% + 500%-max-HP strike, then back to the top.
  for (let cursor = 0; cursor < 5; cursor += 1) {
    assert.equal(pickEnemyAiSkill({
      sequence, defaultSkillId: 50041, skillTemplates, rotationCursor: cursor,
    }), 50041, `cursor ${cursor} must be the basic attack`);
  }
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 50041, skillTemplates, rotationCursor: 5,
  }), 50042, 'cursor 5 must be the 50042 strike');
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 50041, skillTemplates, rotationCursor: 6,
  }), 50041, 'cursor 6 wraps back to the basic attack');
});

test('Baroque (consortia 3860512) shares Bloodfang\'s rotation, plus a turn-6 CrazySkill', () => {
  const main = aiSequenceFor(3860512, 'hero', { hpFraction: 1, round: 0 });
  assert.deepEqual(main.sequence, [50041, 50041, 50041, 50041, 50041, 50042]);
  assert.equal(main.bottomSkillId, 0);
  const crazy = aiSequenceFor(3860512, 'hero', { hpFraction: 1, round: 6 });
  assert.deepEqual(crazy.sequence, [3860000],
    'round 6 must be the instant-kill 3860000 (200% + buffer 10, 500% max HP)');
  const before = aiSequenceFor(3860512, 'hero', { hpFraction: 1, round: 5 });
  assert.deepEqual(before.sequence, [50041, 50041, 50041, 50041, 50041, 50042]);
});

test('pawn AI: the basic attack is a UseWay-3 rotation entry, kept in order', () => {
  // Pawn 2001: DefaultSkill 40081, AI 10811 Skills [40081, 40082, 40081] —
  // the basic (UseWay 3) and the special (UseWay 1) alternate, with the
  // basic repeated — repeats are cadence, not duplicates to remove.
  const { sequence } = aiSequenceFor(2001, 'pawn', { hpFraction: 1, round: 0 });
  assert.deepEqual(sequence, [40081, 40082, 40081]);
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 40081, skillTemplates, rotationCursor: 0,
  }), 40081);
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 40081, skillTemplates, rotationCursor: 1,
  }), 40082);
  // Pawn AI 100 (SkillMode 1): [10, 10, 10, 11] — repeats are cadence,
  // not duplicates to remove: three basics, then Enhanced Attack.
  const mode1 = enemyAiSkillSequence({ AI: 100 }, heroAiProfiles, skillTemplates,
    { hpFraction: 1, round: 0 });
  assert.deepEqual(mode1.sequence, [10, 10, 10, 11]);
});

test('1,400 of 1,420 pawn templates register AI skills beyond DefaultSkill', () => {
  let withAi = 0;
  let beyondDefault = 0;
  for (const pawn of pawnTemplates) {
    const profile = heroAiProfiles.get(Number(pawn.AI) || 0);
    if (!profile) continue;
    withAi += 1;
    const sequence = aiSkillSequence(profile.Skills, skillTemplates);
    if (sequence.some((id) => id !== Number(pawn.DefaultSkill))) beyondDefault += 1;
  }
  assert.ok(withAi >= 1400, `pawns with an AI profile: ${withAi}`);
  assert.ok(beyondDefault >= 1400,
    `pawns whose AI rotation uses a skill other than DefaultSkill: ${beyondDefault}`);
});

// --- HP gates ---------------------------------------------------------------

test('Cylon twins: below 50% HP the BottomSkills rotation takes over', () => {
  const full = aiSequenceFor(3141, 'hero', { hpFraction: 1, round: 0 });
  assert.deepEqual(full.sequence, [67614, 67616, 67615]);
  assert.equal(full.bottomSkillId, 0, 'Cylon\'s BottomSkill 67615 already rotates');
  const half = aiSequenceFor(3141, 'hero', { hpFraction: 0.5, round: 0 });
  assert.deepEqual(half.sequence, [67617, 67618, 67615]);
  const above = aiSequenceFor(3141, 'hero', { hpFraction: 0.51, round: 0 });
  assert.deepEqual(above.sequence, [67614, 67616, 67615],
    '51% HP is above the 50% threshold: the main rotation still applies');
  const twin = aiSequenceFor(3142, 'hero', { hpFraction: 0.5, round: 0 });
  assert.deepEqual(twin.sequence, [67614, 67616, 67615],
    'the second twin mirrors the first (its BottomSkills are the first twin\'s Skills)');
});

test('singular BottomSkill: a one-time threshold cast, distinct from the rotation', () => {
  // Karjaya (AI 1241): BottomHp 35, BottomSkill 60176 (damage +100%,
  // 50 turns), BottomSkills [60173, 60173, 60174, 60175] — the singular
  // skill is in neither rotation.
  const below = aiSequenceFor(520103, 'hero', { hpFraction: 0.35, round: 0 });
  assert.equal(below.bottomSkillId, 60176);
  assert.deepEqual(below.sequence, [60173, 60173, 60174, 60175]);
  const used = aiSequenceFor(520103, 'hero', { hpFraction: 0.35, round: 0, bottomSkillUsed: true });
  assert.equal(used.bottomSkillId, 0, 'once fired, the threshold cast never repeats');
  assert.deepEqual(used.sequence, [60173, 60173, 60174, 60175]);
  const above = aiSequenceFor(520103, 'hero', { hpFraction: 0.36, round: 0 });
  assert.equal(above.bottomSkillId, 0, 'above the threshold there is no threshold cast');
  assert.deepEqual(above.sequence, [60173, 60174, 60175]);
});

// --- Round gates --------------------------------------------------------------

test('Ultimate Mecha: DeadlySkills fire on the listed rounds, beating Crazy on round 15', () => {
  for (const round of [3, 7, 11, 15, 19, 23]) {
    const { sequence } = aiSequenceFor(47004, 'hero', { hpFraction: 1, round });
    assert.deepEqual(sequence, [650184, 650185],
      `round ${round} must use the DeadlySkills rotation`);
  }
  const off = aiSequenceFor(47004, 'hero', { hpFraction: 1, round: 4 });
  assert.deepEqual(off.sequence, [650181, 650182, 650183]);
  // Round 15 is both a Deadly round and the Crazy turn (60997): the
  // explicit turn list wins, so Fury Burst never pre-empts it.
  const fifteen = aiSequenceFor(47004, 'hero', { hpFraction: 1, round: 15 });
  assert.deepEqual(fifteen.sequence, [650184, 650185]);
});

test('Wilds bosses: Fury Burst 60997 is selected on round 15 (its AT 60997 effect has no executor yet)', () => {
  const crazy = aiSequenceFor(16371, 'hero', { hpFraction: 1, round: 15 });
  assert.deepEqual(crazy.sequence, [60997],
    'the config selects Fury Burst on turn 15; the cast resolves as a no-op until AT 60997 is implemented (Fase 1 scope)');
  const before = aiSequenceFor(16371, 'hero', { hpFraction: 1, round: 14 });
  assert.deepEqual(before.sequence, [23030401, 23030401, 23030402, 23030401, 23030402, 23030403]);
});

test('LessHp: Dinah heals below 40% HP', () => {
  const low = enemyAiSkillSequence({ AI: 11811 }, heroAiProfiles, skillTemplates,
    { hpFraction: 0.4, round: 0 });
  assert.deepEqual(low.sequence, [40182]);
  const high = enemyAiSkillSequence({ AI: 11811 }, heroAiProfiles, skillTemplates,
    { hpFraction: 0.41, round: 0 });
  assert.notDeepEqual(high.sequence, [40182]);
});

// --- Pick guards: cooldown, rage, amnesia, fallback ---------------------------

test('pick skips a cooling-down entry and wraps to the next usable one', () => {
  const sequence = [50041, 50041, 50041, 50041, 50041, 50042];
  const now = 1_000_000;
  // 50042 has no cooldown in the data; force one via the cooldown map.
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 50041, skillTemplates, now, actorId: 7,
    cooldowns: { '7:50042': now + 5000 }, rotationCursor: 5,
  }), 50041, 'a cooling-down 50042 falls through to the basic attack');
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 50041, skillTemplates, now, actorId: 7,
    cooldowns: {}, rotationCursor: 5,
  }), 50042, 'without the cooldown the same cursor picks 50042');
});

test('pick never selects a rage-consuming skill the enemy cannot afford', () => {
  const templates = new Map([
    [90001, { TemplateId: 90001, UseWay: 1, Parameter1: 100, BufferIds: '', Cost: 0, CoolDown: 0 }],
    [90002, { TemplateId: 90002, UseWay: 1, Parameter1: 300, BufferIds: '', Cost: -50, CoolDown: 0 }],
  ]);
  const sequence = [90001, 90002];
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 90001, skillTemplates: templates,
    currentRage: 0, rotationCursor: 1,
  }), 90001, '0 rage cannot pay the -50 cost: the basic fires instead');
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 90001, skillTemplates: templates,
    currentRage: 60, rotationCursor: 1,
  }), 90002, '60 rage affords the skill');
});

test('pick skips amnesia-disabled actives; the default attack is never disabled', () => {
  const sequence = [50041, 50041, 50041, 50041, 50041, 50042];
  assert.equal(pickEnemyAiSkill({
    sequence, defaultSkillId: 50041, skillTemplates,
    disabledSkillIds: [50042], rotationCursor: 5,
  }), 50041, 'a disabled 50042 falls through to the basic attack');
  assert.equal(pickEnemyAiSkill({
    sequence: [], defaultSkillId: 50041, skillTemplates, rotationCursor: 0,
  }), 50041, 'an empty sequence still resolves the turn with the default attack');
});

test('fallback: no AI id, unknown AI id, or an all-missing list keeps the old behaviour', () => {
  // King Tower class templates have AI 0 — their SkillScript actives
  // are untouched by the AI layer.
  assert.deepEqual(enemyAiSkillSequence({ AI: 0 }, heroAiProfiles, skillTemplates,
    { hpFraction: 1, round: 0 }), { sequence: [], bottomSkillId: 0 });
  assert.deepEqual(enemyAiSkillSequence({ AI: 999999 }, heroAiProfiles, skillTemplates,
    { hpFraction: 1, round: 0 }), { sequence: [], bottomSkillId: 0 });
  // AI 617141 / 617171: every Skill (617401/617403/617404,
  // 617701/617702/617703) is missing from the skill table — the
  // sequence filters empty and the boss keeps its DefaultSkill.
  for (const aiId of [617141, 617171]) {
    assert.deepEqual(enemyAiSkillSequence({ AI: aiId }, heroAiProfiles, skillTemplates,
      { hpFraction: 1, round: 0 }), { sequence: [], bottomSkillId: 0 });
  }
  // Animation-only entries (Parameter1 0, no BufferIds) never enter a
  // rotation: AwakenSkill 60164 sits in AI 61611's Skills list but
  // would waste the turn.
  const remus = enemyAiSkillSequence({ AI: 61611 }, heroAiProfiles, skillTemplates,
    { hpFraction: 1, round: 0 });
  assert.ok(!remus.sequence.includes(60164), '60164 must not be in the rotation');
  assert.deepEqual(remus.sequence, [60161, 60161, 60162, 60161, 60161, 60162]);
});

// --- Missing references (audit §7 item 2) ---------------------------------------

test('missing references: 67646 / 67203 / 67632 / 60165 in both official snapshots', () => {
  for (const version of ['official-4.2-2026-11-24', 'official-4.2.1.0-2026-12-06']) {
    const skills = new Map(loadSnapshot(version, 't_s_skilltemplate')
      .map((row) => [Number(row.TemplateId), row]));
    const buffers = new Map(loadSnapshot(version, 't_s_skillbuffertemplate')
      .map((row) => [Number(row.Id), row]));
    assert.equal(skills.has(67646), false, `${version}: skill 67646 absent`);
    assert.equal(buffers.has(67646), false, `${version}: buffer 67646 absent`);
    assert.equal(skills.has(67203), false, `${version}: skill 67203 absent`);
    assert.equal(buffers.has(67203), false, `${version}: buffer 67203 absent`);
    assert.equal(skills.has(67632), true, `${version}: skill 67632 exists`);
    assert.equal(buffers.has(67632), false, `${version}: buffer 67632 absent`);
    assert.equal(skills.has(60165), true, `${version}: skill 60165 exists`);
    assert.equal(buffers.has(60165), false, `${version}: buffer 60165 absent`);
  }
  // Buffer 6501872 (the Deadly shared debuff, "Increase DMG taken by
  // 300%") EXISTS in both snapshots — but with a STRING Id ("6501872"),
  // one of 8 string-Id buffer rows. A lookup keyed by the raw Id would
  // miss it; the server normalizes with Number() (index.js,
  // sylphSkillBufferRowsById), so it resolves at runtime.
  for (const version of ['official-4.2-2026-11-24', 'official-4.2.1.0-2026-12-06']) {
    const rows = loadSnapshot(version, 't_s_skillbuffertemplate');
    const row = rows.find((entry) => Number(entry.Id) === 6501872);
    assert.ok(row, `${version}: buffer 6501872 exists`);
    assert.equal(Number(row.AttackType), 15);
    assert.equal(Number(row.ValuePercent), 300);
    assert.equal(Number(row.ValidCount), 2);
  }
});

test('missing buffers referenced by AI skills: exactly these 9 pairs, in both snapshots', () => {
  // (skill -> missing buffer). The engine skips a missing buffer row
  // on cast (index.js, `if (!template) continue`), so each skill still
  // deals its Parameter1 damage — only the buffer effect is lost.
  const expected = [
    [50123, 50123], [67635, 67632], [67645, 67203], [600735, 299],
    [801004, 10621], [801005, 20023], [801016, 21242], [801055, 724101],
    [801059, 20332],
  ];
  for (const version of ['official-4.2-2026-11-24', 'official-4.2.1.0-2026-12-06']) {
    const skills = new Map(loadSnapshot(version, 't_s_skilltemplate')
      .map((row) => [Number(row.TemplateId), row]));
    const buffers = new Map(loadSnapshot(version, 't_s_skillbuffertemplate')
      .map((row) => [Number(row.Id), row]));
    const profiles = loadSnapshot('official-4.2-2026-11-24', 't_s_heroai');
    const missing = new Set();
    for (const profile of profiles) {
      const ids = [...(profile.Skills || []), ...(profile.BottomSkills || [])];
      for (const field of ['CrazySkill', 'AwakenSkill', 'BottomSkill', 'LessHpSkill',
        'ControlSkill', 'DeadSkill', 'AngrySkill', 'DevourSkill']) {
        if (profile[field]) ids.push(profile[field]);
      }
      for (const id of ids) {
        const skill = skills.get(Number(id));
        if (!skill) continue;
        for (const bufferId of String(skill.BufferIds || '').split(',')) {
          const buffer = Number(bufferId.trim());
          if (buffer > 0 && !buffers.has(buffer)) missing.add(`${id}->${buffer}`);
        }
      }
    }
    assert.deepEqual([...missing].sort(),
      expected.map(([skill, buffer]) => `${skill}->${buffer}`).sort(),
      `${version}: missing-buffer pairs`);
  }
});

test('missing skill 67646 is skipped, never invented, in the Barao rotations', () => {
  for (const aiId of [4135, 3860303]) {
    const { sequence } = enemyAiSkillSequence({ AI: aiId }, heroAiProfiles, skillTemplates,
      { hpFraction: 1, round: 0 });
    assert.ok(!sequence.includes(67646), `AI ${aiId} must skip the missing 67646`);
    assert.deepEqual(sequence, [67645, 67642, 67643, 67644, 67645, 67645]);
  }
  // The two missing buffers only strip an effect from an existing
  // skill — the skill itself still casts on its Parameter1 damage:
  // 67635 (480%) loses buffer 67632; 67645 (375%) loses buffer 67203
  // (its other buffers 67637/67642 still resolve).
  const wind = enemyAiSkillSequence({ AI: 3144 }, heroAiProfiles, skillTemplates,
    { hpFraction: 1, round: 0 });
  assert.ok(wind.sequence.includes(67632), 'skill 67632 itself is a valid rotation entry');
});

test('the full missing-skill set across all AI lists is exactly these 20 ids', () => {
  const missing = new Set();
  for (const profile of heroAiProfiles.values()) {
    for (const id of [...(profile.Skills || []), ...(profile.BottomSkills || [])]) {
      if (id && !skillTemplates.has(Number(id))) missing.add(Number(id));
    }
  }
  assert.deepEqual([...missing].sort((a, b) => a - b), [
    73, 6044, 30101, 30301, 30401, 31001, 31401, 67456, 67646, 617401,
    617403, 617404, 617701, 617702, 617703, 650062, 2650133, 2801294,
    2801306, 40502306,
  ]);
});

// --- Boss data: consortia, Bloodfang, Wilds, maze -------------------------------

test('all 84 consortia bosses have an AI profile; only Baroque carries SkillScript 1000', () => {
  const heroes = heroTemplatesById;
  assert.equal(consortiaPve.length, 84, 't_s_consortiapve has 84 bosses');
  for (const row of consortiaPve) {
    const templateId = Number(String(row.Boss).split(',')[0]);
    const template = heroes.get(templateId);
    assert.ok(template, `consortia boss template ${templateId} exists`);
    assert.ok(heroAiProfiles.has(Number(template.AI)),
      `consortia boss ${templateId} (${template.TemplateName_en}) AI ${template.AI} must have a profile`);
  }
  const withScript = consortiaPve
    .map((row) => Number(String(row.Boss).split(',')[0]))
    .filter((id) => (heroes.get(id).SkillScript || []).length > 0);
  assert.deepEqual(withScript, [3860512],
    'only [Lavaland King] Baroque carries a SkillScript passive among the 84');
  assert.deepEqual(heroes.get(3860512).SkillScript, [1000]);
});

test('Bloodfang 2002 matches the audit: 3M HP, 2k ATK, DefaultSkill 50041, AI 20041', () => {
  const bloodfang = heroTemplatesById.get(2002);
  assert.equal(Number(bloodfang.Live), 3_000_000);
  assert.equal(Number(bloodfang.Attack), 2000);
  assert.equal(Number(bloodfang.MagicAttack), 2000);
  assert.equal(Number(bloodfang.DefaultSkill), 50041);
  assert.deepEqual(bloodfang.SkillScript, [1000]);
  assert.equal(Number(bloodfang.AI), 20041);
  const profile = heroAiProfiles.get(20041);
  assert.ok(profile, 'AI 20041 exists');
  // Skill 50042: 200% damage plus buffer 10 (Type 33, -500% max HP).
  const skill50042 = skillTemplates.get(50042);
  assert.equal(Number(skill50042.Parameter1), 200);
  assert.equal(String(skill50042.BufferIds), '10');
});

test('Baroque passive 1000: Type 15, flat -200 damage taken', () => {
  const skill1000 = skillTemplates.get(1000);
  assert.equal(Number(skill1000.UseWay), 2, '1000 is a passive');
  assert.equal(String(skill1000.BufferIds), '1000');
  const buffers = new Map(loadLooseConfig('t_s_skillbuffertemplate-')
    .map((row) => [Number(row.Id), row]));
  const buffer1000 = buffers.get(1000);
  assert.equal(Number(buffer1000.AttackType), 15);
  assert.equal(Number(buffer1000.AttackValue), -200);
  assert.equal(Number(buffer1000.ValuePercent), 0);
});

test('Wilds bosses: AI rotations use the 23030x0x skills, not DefaultSkill 60091', () => {
  const expected = {
    16360: [23030101, 23030101, 23030102, 23030101, 23030102, 23030103],
    16361: [23030201, 23030201, 23030202, 23030201, 23030202, 23030203],
    16370: [23030301, 23030301, 23030302, 23030301, 23030302, 23030303],
    16371: [23030401, 23030401, 23030402, 23030401, 23030402, 23030403],
  };
  for (const [templateId, rotation] of Object.entries(expected)) {
    const { sequence } = aiSequenceFor(Number(templateId), 'hero', { hpFraction: 1, round: 0 });
    assert.deepEqual(sequence, rotation, `Wilds boss ${templateId} rotation`);
    assert.ok(!sequence.includes(60091), 'DefaultSkill 60091 is not in the AI rotation');
  }
  // Chimera damage steps: 175% / 155% / 235% — distinguishable in battle.
  assert.equal(Number(skillTemplates.get(23030401).Parameter1), 175);
  assert.equal(Number(skillTemplates.get(23030402).Parameter1), 155);
  assert.equal(Number(skillTemplates.get(23030403).Parameter1), 235);
});

test('guild maze: 120 rows, 10 floors x 12, templates resolve, AI covers all but the AI-0 commons', () => {
  assert.equal(guildMazeBattle.length, 120);
  const floors = new Map();
  for (const row of guildMazeBattle) {
    const list = floors.get(Number(row.FloorId)) || [];
    list.push(row);
    floors.set(Number(row.FloorId), list);
  }
  assert.equal(floors.size, 10, '10 floors (101-110)');
  for (const [floorId, rows] of floors) {
    assert.equal(rows.length, 12, `floor ${floorId} has 12 slots`);
    const kinds = rows.map((row) => String(row.Notes || ''));
    assert.equal(kinds.filter((note) => /Boss/.test(note)).length, 1, `floor ${floorId}: 1 boss`);
    assert.equal(kinds.filter((note) => /精英/.test(note)).length, 3, `floor ${floorId}: 3 elites`);
    assert.equal(kinds.filter((note) => /普通/.test(note)).length, 8, `floor ${floorId}: 8 commons`);
  }
  const withoutAi = [];
  let gradeSix = [];
  for (const row of guildMazeBattle) {
    const [templateId, grade] = String(row.Property).split(',').map(Number);
    const template = heroTemplatesById.get(templateId);
    assert.ok(template, `maze template ${templateId} exists`);
    assert.ok(grade === 5 || grade === 6, `maze ${templateId} grade is 5 or 6 (got ${grade})`);
    if (grade === 6) gradeSix.push(templateId);
    assert.ok(String(row.Reward1 || '').length > 0, `maze ${templateId} has a reward`);
    if (!heroAiProfiles.has(Number(template.AI) || 0)) withoutAi.push(templateId);
  }
  assert.deepEqual([...new Set(withoutAi)].sort((a, b) => a - b), [510201, 510301],
    'only the two AI-0 commons have no AI profile (they keep DefaultSkill)');
  assert.deepEqual(gradeSix, [530101],
    'only the floor-101 boss is grade 6; the other nine bosses are grade 5');
});

test('loose fallback tables agree on the key sequences (Bloodfang, Cylon, Chimera)', () => {
  const looseSkills = new Map(loadLooseConfig('t_s_skilltemplate-')
    .map((row) => [Number(row.TemplateId), row]));
  const looseAi = new Map(loadLooseConfig('t_s_heroai-')
    .map((row) => [Number(row.Id), row]));
  const looseHeroes = new Map(loadLooseConfig('t_s_herotemplate-')
    .map((row) => [Number(row.TemplateId), row]));
  const seq = (templateId, options) => enemyAiSkillSequence(
    looseHeroes.get(templateId), looseAi, looseSkills, options).sequence;
  assert.deepEqual(seq(2002, { hpFraction: 1, round: 0 }),
    [50041, 50041, 50041, 50041, 50041, 50042]);
  assert.deepEqual(seq(3141, { hpFraction: 0.5, round: 0 }), [67617, 67618, 67615]);
  assert.deepEqual(seq(16371, { hpFraction: 1, round: 0 }),
    [23030401, 23030401, 23030402, 23030401, 23030402, 23030403]);
});
