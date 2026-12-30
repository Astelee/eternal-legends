// Side-quest chains the server auto-sequences (Dec 30, 2026): the guard
// chain (964/965), the class-advancement chain (966-972), the daily
// cycle quests (186/911) and the Asima circuit quest for the player's
// level band (934-943, 974-975).
//
// Root cause (all four problems): the bulk accept gate (5012) only
// accepts the main quest, and a targeted accept only happens at the end
// of an NPC dialogue — so quests with no NPC dialogue never entered the
// active list. The Guard icon never appeared (the client only shows it
// when 964 is completed), the class-advancement panel stayed empty, the
// level-35 cycle quests showed blank/broken (their titles were empty in
// every data source), and the circuit quests could never complete
// (condition type 96 was unmodeled). ensureSideQuests (server/index.js)
// offers them via sideQuestsToOffer below; the city-tracker cleanup
// keeps them via PROTECTED_SIDE_QUEST_IDS / FIRST_CLASS_ADVANCEMENT_*.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {
  PROTECTED_SIDE_QUEST_IDS,
  GUARD_QUEST_CHAIN_IDS,
  CLASS_ADVANCEMENT_QUEST_IDS,
  DAILY_CYCLE_QUEST_IDS,
  CIRCUIT_QUEST_IDS,
  sideQuestsToOffer,
  objectiveForCondition,
  evaluateQuestObjectives,
  recordQuestActionProgress,
} = require('./quest-system');
const { decryptConfigZip } = require('./config-zip-crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const CONFIG_DIR = path.join(REPO_ROOT, 'res', 'release', 'config');
const OFFICIAL_DIR = path.join(REPO_ROOT, 'artifacts', 'official-4.2-2026-11-24', 'release-config');
const VERSION_ZIP = path.join(REPO_ROOT, 'artifacts', 'official-4.2.1.0-2026-12-06', 'version-decrypted.zip');

function loadTable(dir, name) {
  const file = fs.readdirSync(dir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'))
    || `${name}.json`;
  return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))[name];
}

const questTemplates = new Map(loadTable(CONFIG_DIR, 't_s_questtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const questConditions = loadTable(CONFIG_DIR, 't_s_questcondiction');
const itemTemplates = new Map(loadTable(CONFIG_DIR, 't_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const heroRuneTemplates = new Map(loadTable(CONFIG_DIR, 't_s_runetemplate')
  .map((row) => [Number(row.TemplateId), row]));

// Dex's completed list on 2026-12-30 (mainline through 953, guard
// introduction 963 done, 999 Guard Recruitment Coupons collected).
const DEX_COMPLETED = [3, 6, 10, 20, 30, 40, 45, 50, 51, 52, 70, 80, 81,
  82, 100, 101, 120, 121, 130, 160, 181, 182, 188, 190, 210, 225, 230,
  240, 250, 264, 265, 270, 280, 281, 300, 310, 312, 350, 351, 360, 380,
  391, 400, 410, 412, 420, 430, 440, 441, 460, 461, 470, 471, 472, 480,
  502, 551, 581, 621, 623, 681, 711, 500, 510, 721, 731, 550, 560, 751,
  590, 610, 620, 630, 670, 660, 700, 720, 730, 750, 740, 922, 920, 921,
  786, 800, 777, 801, 778, 802, 779, 803, 804, 805, 780, 781, 806, 807,
  782, 827, 793, 828, 794, 829, 830, 951, 505, 795, 831, 832, 796, 797,
  833, 798, 879, 880, 881, 882, 883, 884, 885, 897, 898, 952, 953, 963,
  764, 769, 944, 945, 946];

function dexProgress(extra = {}) {
  return {
    active: [{ templateId: 786, conditions: [0, 0, 0, 0] }],
    completed: [...DEX_COMPLETED, ...(extra.completed || [])],
    ...(extra.active ? { active: extra.active } : {}),
  };
}

const sorted = (ids) => [...ids].sort((a, b) => a - b);

test('side-quest chain ids are the shipped chains', () => {
  assert.deepEqual(GUARD_QUEST_CHAIN_IDS, [964, 965]);
  assert.deepEqual(CLASS_ADVANCEMENT_QUEST_IDS, [966, 967, 968, 969, 970, 971, 972]);
  assert.deepEqual(DAILY_CYCLE_QUEST_IDS, [186, 911]);
  assert.deepEqual(CIRCUIT_QUEST_IDS,
    [934, 935, 936, 937, 938, 939, 940, 941, 942, 943, 974, 975]);
  for (const id of [964, 965, 186, 911, ...CIRCUIT_QUEST_IDS]) {
    assert.ok(PROTECTED_SIDE_QUEST_IDS.includes(id),
      `quest ${id} must be protected from the city-tracker cleanup`);
  }
});

test('Dex-like progress (grade 160, 963 done) is offered the whole side set at once', () => {
  // Guard 964 (963 done), the full class-advancement chain 966-972
  // (grade 80+; the client groups them and the panel reads 968-972 from
  // the task list), both daily cycle quests, and the grade-160 circuit
  // quest 975.
  assert.deepEqual(
    sorted(sideQuestsToOffer(dexProgress(), 160, questTemplates)),
    [186, 911, 964, 966, 967, 968, 969, 970, 971, 972, 975],
  );
});

test('guard chain advances in order: 964, then 965 once 964 is done', () => {
  assert.deepEqual(
    sorted(sideQuestsToOffer(dexProgress(), 160, questTemplates)).includes(964),
    true,
  );
  const after964 = dexProgress({ completed: [964] });
  assert.deepEqual(sorted(sideQuestsToOffer(after964, 160, questTemplates))
    .filter((id) => [964, 965].includes(id)), [965], '965 offered, 964 not re-offered');
  const with964Active = {
    active: [{ templateId: 964 }],
    completed: [...DEX_COMPLETED],
  };
  assert.equal(sideQuestsToOffer(with964Active, 160, questTemplates).includes(964), false,
    '964 already active is not offered again');
  assert.equal(sideQuestsToOffer(with964Active, 160, questTemplates).includes(965), false,
    '965 waits until 964 is completed');
  const no963 = { active: [], completed: [51, 52] };
  assert.equal(sideQuestsToOffer(no963, 160, questTemplates).includes(964), false,
    '964 waits until 963 "Conhecer os Guardas" is completed');
});

test('class advancement: 966 at grade 80+, 967-972 once 966 is done', () => {
  assert.equal(sideQuestsToOffer(dexProgress(), 79, questTemplates).includes(966), false,
    'grade 79 cannot start class advancement');
  assert.deepEqual(
    sorted(sideQuestsToOffer(dexProgress(), 80, questTemplates)
      .filter((id) => CLASS_ADVANCEMENT_QUEST_IDS.includes(id))),
    [966, 967, 968, 969, 970, 971, 972],
  );
  const after966 = dexProgress({ completed: [966] });
  assert.deepEqual(
    sorted(sideQuestsToOffer(after966, 160, questTemplates)
      .filter((id) => CLASS_ADVANCEMENT_QUEST_IDS.includes(id))),
    [967, 968, 969, 970, 971, 972], '966 not re-offered once completed');
  const with966Active = {
    active: [{ templateId: 966 }],
    completed: [...DEX_COMPLETED],
  };
  assert.deepEqual(
    sideQuestsToOffer(with966Active, 160, questTemplates)
      .filter((id) => CLASS_ADVANCEMENT_QUEST_IDS.includes(id)),
    [], 'nothing re-offered while 966 is still active');
});

test('circuit: exactly one quest — the band matching the grade', () => {
  const at35 = sideQuestsToOffer({ active: [], completed: [] }, 35, questTemplates);
  assert.equal(at35.includes(935), true, 'grade 35 gets 935 "Dando uma Mãozinha II"');
  assert.equal(at35.includes(975), false);
  assert.equal(at35.filter((id) => CIRCUIT_QUEST_IDS.includes(id)).length, 1);
  const at160 = sideQuestsToOffer(dexProgress(), 160, questTemplates);
  assert.equal(at160.includes(975), true, 'grade 160 gets 975 "Unidos XII"');
  assert.equal(at160.includes(935), false);
  assert.equal(at160.filter((id) => CIRCUIT_QUEST_IDS.includes(id)).length, 1);
  const at100 = sideQuestsToOffer({ active: [], completed: [] }, 100, questTemplates);
  assert.deepEqual(at100.filter((id) => CIRCUIT_QUEST_IDS.includes(id)), [974],
    'grade 100 gets 974 (81-120)');
  assert.equal(at100.includes(186), true, 'daily cycle quests are offered at grade 100 too');
  assert.equal(at100.includes(911), true);
});

test('daily cycle quests are offered only inside their 35-170 band', () => {
  const at34 = sideQuestsToOffer({ active: [], completed: [] }, 34, questTemplates);
  assert.equal(at34.includes(186), false, 'grade 34 is below the 35 minimum');
  assert.equal(at34.includes(911), false);
  const missing = sideQuestsToOffer({ active: [], completed: [] }, 160, new Map());
  assert.deepEqual(missing.filter((id) => DAILY_CYCLE_QUEST_IDS.includes(id)), [],
    'a quest with no template is skipped, not offered');
});

test('condition type 96 is supported and records only a helped player in the band', () => {
  // Quest 975 "Unidos XII": type 96, Para2 1, helped-player band [20, 120].
  const condition = questConditions.find((row) => Number(row.TemplateId) === 975);
  assert.equal(Number(condition.CondictionType), 96);
  const account = {
    userId: 23,
    grade: 160,
    gameState: {
      questProgress: { active: [{ templateId: 975 }], completed: [] },
      questCounters: {},
    },
  };
  const objective = objectiveForCondition(account, 975, condition);
  assert.equal(objective.supported, true, 'type 96 is modeled now');
  assert.equal(objective.target, 1);
  assert.equal(objective.complete, false);

  // The server-side predicate (settleRoomBlitzMember): the helped player
  // is ANOTHER party member whose grade is inside [Para3, Para4].
  const helpPredicate = (memberGrade) => (row) => [160, memberGrade]
    .some((g) => g !== 160 && g >= Number(row.Para3) && g <= Number(row.Para4));
  assert.equal(recordQuestActionProgress(account, questConditions, [96],
    { predicate: helpPredicate(50) }), true,
    'clearing with a grade-50 party member counts (20-120 band)');
  assert.equal(account.gameState.questCounters['975:1'], 1);
  assert.equal(evaluateQuestObjectives(account, 975, questConditions).complete, true);

  const solo = {
    userId: 23,
    grade: 160,
    gameState: {
      questProgress: { active: [{ templateId: 975 }], completed: [] },
      questCounters: {},
    },
  };
  assert.equal(recordQuestActionProgress(solo, questConditions, [96],
    { predicate: helpPredicate(160) }), false,
    'the member itself (grade 160) is not a helped player');
  assert.equal(recordQuestActionProgress(solo, questConditions, [96],
    { predicate: helpPredicate(150) }), false,
    'a grade-150 party member is outside the 20-120 band');
  assert.equal(solo.gameState.questCounters['975:1'], undefined);
});

// Minimal ZIP reader (no external deps): central-directory + DEFLATE/STORED.
// Copied from server/config-zip-quest.test.js.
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
  const entry = readZipEntries(buffer).get(memberName);
  assert.ok(entry, `${memberName} not found in archive`);
  return extractZipEntry(buffer, entry);
}

test('quest 186/911 titles are non-empty and identical in all three data sources', () => {
  // Regression for the blank/broken cycle quests: the titles were empty
  // in the loose files, the official 4.2 files AND the config.zip the
  // client reads, so the quests showed up title-less. All three sources
  // must carry the same titles (rule of three sources, quest-100 incident).
  const expected = {
    186: { Title_en: 'Consume 5 Runestones', Title_pt: 'Consumir 5 Pedras Rúnicas' },
    911: { Title_en: 'Cleanse Rune Lv. 3', Title_pt: 'Purificar Runa Nv. 3' },
  };
  const sources = [];
  for (const [label, dir] of [['loose', CONFIG_DIR], ['official-4.2', OFFICIAL_DIR]]) {
    sources.push([label,
      new Map(loadTable(dir, 't_s_questtemplate').map((r) => [Number(r.TemplateId), r])),
      new Map(loadTable(dir, 't_s_questcondiction')
        .map((r) => [`${Number(r.TemplateId)}:${Number(r.CondictionID)}`, r]))]);
  }
  const versionJson = JSON.parse(
    readZipFileFromBuffer(fs.readFileSync(VERSION_ZIP), 'version.json').toString('utf8'));
  const configPath = path.join(REPO_ROOT, versionJson['res/release/config.zip']);
  const zipBytes = decryptConfigZip(fs.readFileSync(configPath));
  sources.push(['config.zip',
    new Map(JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questtemplate.json').toString('utf8'))
      .t_s_questtemplate.map((r) => [Number(r.TemplateId), r])),
    new Map(JSON.parse(readZipFileFromBuffer(zipBytes, 't_s_questcondiction.json').toString('utf8'))
      .t_s_questcondiction.map((r) => [`${Number(r.TemplateId)}:${Number(r.CondictionID)}`, r]))]);

  for (const [label, templates, conditions] of sources) {
    for (const id of [186, 911]) {
      const template = templates.get(id);
      assert.ok(template, `${label}: quest template ${id} exists`);
      assert.strictEqual(template.Title_en, expected[id].Title_en, `${label}: quest ${id} Title_en`);
      assert.strictEqual(template.Title_pt, expected[id].Title_pt, `${label}: quest ${id} Title_pt`);
      const condition = conditions.get(`${id}:1`);
      assert.ok(condition, `${label}: quest condition ${id}:1 exists`);
      assert.strictEqual(condition.CondictionTitle_en, expected[id].Title_en,
        `${label}: quest ${id} condition Title_en`);
      assert.strictEqual(condition.CondictionTitle_pt, expected[id].Title_pt,
        `${label}: quest ${id} condition Title_pt`);
    }
  }
});

test('every side-chain quest has supported, completable objectives', () => {
  // A maxed Dex-like account completes all twelve: guard draws and
  // guard battle recorded (counters), Brad dialogue recorded (counter),
  // the five advancement requirements met (Dragon Soul 3, 4 epic Lv. 80
  // pieces equipped, Elemental Forest / Tara Temple / Dragon Lord
  // cleared), the 967 completion counting the five done requirements,
  // 5 Runestones consumed, a Lv. 3 rune cleansed (GP 150), and one
  // helped MP-dungeon clear.
  const epicLv80 = [...itemTemplates.values()]
    .filter((row) => Number(row.MasterType) === 1 && Number(row.NeedGrades) >= 80
      && Number(row.Profile) >= 6)
    .slice(0, 4);
  assert.equal(epicLv80.length, 4, 'release data contains epic Lv. 80 equipment');
  const account = {
    userId: 23,
    grade: 160,
    gameState: {
      dragonSoulGrade: 3,
      completedCampaignIds: [9213, 5902, 4401],
      heroRunes: [{ runeId: 510, runeType: 5, runeGp: 150 }],
      inventory: epicLv80.map((row, index) => ({
        id: 100 + index, templateId: Number(row.TemplateId), count: 1,
        bagType: 4, objectId: 23,
      })),
      questProgress: {
        active: [964, 965, 966, 967, 968, 969, 970, 971, 972, 186, 911, 975]
          .map((templateId) => ({ templateId, conditions: [0, 0, 0, 0] })),
        completed: [...DEX_COMPLETED, 968, 969, 970, 971, 972],
      },
      questCounters: {
        '964:1': 10, '965:1': 1, '966:1': 1, '186:1': 5, '975:1': 1,
      },
    },
  };
  const options = { itemTemplates, heroRuneTemplates };
  for (const questId of [964, 965, 966, 967, 968, 969, 970, 971, 972, 186, 911, 975]) {
    const result = evaluateQuestObjectives(account, questId, questConditions, options);
    assert.equal(result.supported, true,
      `quest ${questId} has unsupported objective types ${result.unsupportedConditionTypes}`);
    assert.equal(result.complete, true, `quest ${questId} never completes for a maxed account`);
  }
});

// NOTE: ensureSideQuests itself lives in server/index.js, which cannot be
// required by a unit test without booting the whole game server (68k
// lines, binds sockets, loads the live database). It is a thin wrapper
// around sideQuestsToOffer — same shape as ensureWildsCityQuest, which
// the questUpdatePayload wiring (addedQuestIds / announceQuestIds) shares
// — so it is covered here through sideQuestsToOffer plus the wiring
// review, not through a direct call.
