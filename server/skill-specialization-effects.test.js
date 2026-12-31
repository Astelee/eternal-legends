'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  activeSkillTalentEffectRows,
  adjustedSkillCooldown,
  adjustedSkillDamage,
  adjustedSkillRageCost,
  boostCritValue,
  buffDamageBonusPercent,
  skillBoostTalentEffectRow,
  skillTalentEffectTotals,
  specialBuffDamageBonusPercent,
} = require('./skill-specialization-effects');
const { applyEnemyRage } = require('./enemy-skill-pick');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  const data = JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'));
  return data[tableName];
}

const skillRows = releaseRows('t_s_skilltemplate');
const skillTemplates = new Map(skillRows.map((row) => [Number(row.TemplateId), row]));
const effectRows = releaseRows('t_s_talenteffecttemplate');
const effectMap = new Map(effectRows.map((row) => [Number(row.TemplateId), row]));
const bufferRows = releaseRows('t_s_skillbuffertemplate');
const bufferMap = new Map(bufferRows.map((row) => [Number(row.Id), row]));

test('specialization and Realm boosts are selected for the matching active skill', () => {
  const effects = activeSkillTalentEffectRows(
    [916301, 916310, 93091, 93092, 93095], 309, skillTemplates, effectMap,
  );
  assert.equal(effects.length, 2,
    'only the top rank in each same-skill passive family is active');
  const totals = skillTalentEffectTotals(effects);
  assert.equal(totals.EffDamPercent, 5,
    'the top normal Realm skill boost contributes its configured damage percent');
  assert.deepEqual(totals.EffBufferIds, [916360],
    'the learned specialization contributes its Rage proc buffer');

  assert.equal(activeSkillTalentEffectRows(
    [916310, 93095], 307, skillTemplates, effectMap,
  ).length, 0, 'effects for Thunderer do not leak onto Lightning Bolt');
});

test('specialization direct skill bonuses retain their shipped release values', () => {
  const effects = activeSkillTalentEffectRows([915310], 307, skillTemplates, effectMap);
  const totals = skillTalentEffectTotals(effects);
  assert.equal(totals.EffDamPercent, 20);
  assert.equal(totals.EffSpValue, 10);
  assert.equal(adjustedSkillDamage(100, totals), 120);
  assert.equal(adjustedSkillRageCost(20, totals), 30);
});

test('specialization rage discounts reduce the existing rage cost', () => {
  assert.equal(adjustedSkillRageCost(-50, { EffSpPercent: 20, EffSpValue: 10 }), -50);
  assert.equal(adjustedSkillRageCost(-50, { EffSpValue: 50 }), 0);
});

test('specialization cooldown effects apply configured millisecond reductions', () => {
  // Advanced Mars' Will modifies the Warlord Will combat skill (SonType 117),
  // not its own passive talent's SonType 4.
  const effects = activeSkillTalentEffectRows([3010405], 117, skillTemplates, effectMap);
  const totals = skillTalentEffectTotals(effects);
  assert.equal(totals.EffCdValue, -20000,
    'rank 5 Advanced Mars\' Will carries the release 20-second reduction');
  assert.equal(adjustedSkillCooldown(30000, totals), 10000);
  assert.equal(adjustedSkillCooldown(10000, totals), 0,
    'cooldown cannot become negative');
  assert.equal(adjustedSkillCooldown(30000, { EffCdPercent: -25, EffCdValue: -20000 }), 2500);
});

// Audit Fase 2, §13: the totals dropped EffCriValue, EffBuffPercent and
// EffCtPercent. EffBuffPercent is per buffer type (519 detonation vs 501
// poison are different effects) and must never be summed across types.
test('talent effect totals sum crit, buff-type and proc-chance fields', () => {
  const totals = skillTalentEffectTotals([
    { EffCriValue: 25 },
    { EffBuffPercent: 20, EffBufferType: 519 },
    { EffBuffPercent: 20, EffBufferType: 501 },
    { EffCtPercent: -65, EffBufferIds: [10060301] },
  ]);
  assert.equal(totals.EffCriValue, 25);
  assert.equal(totals.EffCtPercent, -65);
  assert.equal(buffDamageBonusPercent(totals, 519), 20);
  assert.equal(buffDamageBonusPercent(totals, 501), 20);
  assert.equal(buffDamageBonusPercent(totals, 999), 0,
    'an unrelated buffer type gets no bonus');
  const stacked = skillTalentEffectTotals([
    { EffBuffPercent: 20, EffBufferType: 501 },
    { EffBuffPercent: 20, EffBufferType: 501 },
  ]);
  assert.equal(buffDamageBonusPercent(stacked, 501), 40,
    'two rows for the same buffer type add up');
  assert.equal(buffDamageBonusPercent(stacked, 519), 0,
    'stacking one type must not leak into another');
});

// Audit Fase 2, §13: the class-skill Boost passives (Deep Freeze Boost
// 92121-92125, Poison Arrow Boost 92131-92135, MasterType 0) are never
// learned — no server path stores them — so activeSkillTalentEffectRows
// can never see their EffCriValue. The Boost grade is the cast skill's
// own rank, so the row resolves from the cast skill (SonType + Grades).
test('class-skill Boost crit bonus resolves from the cast skill rank', () => {
  const deepFreeze5 = skillBoostTalentEffectRow(
    skillTemplates.get(21251), skillTemplates, effectMap);
  assert.ok(deepFreeze5, 'Deep Freeze rank 5 has a Boost row');
  assert.equal(Number(deepFreeze5.TemplateId), 92125);
  assert.equal(Number(deepFreeze5.EffCriValue), 25,
    "Deep Freeze's Crit Rate +25% at rank 5");
  assert.equal(Number(skillBoostTalentEffectRow(
    skillTemplates.get(21211), skillTemplates, effectMap).EffCriValue), 5);
  assert.equal(Number(skillBoostTalentEffectRow(
    skillTemplates.get(21351), skillTemplates, effectMap).EffCriValue), 25,
    "Poison Arrow's Crit Rate +25% at rank 5");
  assert.equal(Number(skillBoostTalentEffectRow(
    skillTemplates.get(21311), skillTemplates, effectMap).EffCriValue), 5);
  // Bloodthirsty Strike's Boost carries a cooldown reduction, not crit.
  assert.equal(Number(skillBoostTalentEffectRow(
    skillTemplates.get(20351), skillTemplates, effectMap).EffCriValue || 0), 0);
  // Arrow Strike has no Boost row at all in the release data.
  assert.equal(skillBoostTalentEffectRow(
    skillTemplates.get(20711), skillTemplates, effectMap), null);
  assert.equal(skillBoostTalentEffectRow(null, skillTemplates, effectMap), null);
});

// Audit Fase 2, §13: poison specializations with EffSkillType -2 never
// match the normal SonType filter. Their bonus is per buffer type
// (EffBufferType 501 = [Poisoned] damage), resolved from the owner's
// learned passives — by skill id directly (10160400/10160600) or via the
// passive's buffers' TalentEffIds (guard linkage).
test('poison specialization bonus resolves from EffSkillType -2 rows', () => {
  // Windwhisper Ranger Mastery 4 (10160400): [Poisoned] damage +20%.
  assert.equal(specialBuffDamageBonusPercent(
    [10160400], skillTemplates, bufferMap, effectMap, 501), 20);
  assert.equal(specialBuffDamageBonusPercent(
    [10160400], skillTemplates, bufferMap, effectMap, 519), 0,
    'the poison bonus does not apply to the detonation type');
  assert.equal(specialBuffDamageBonusPercent(
    [], skillTemplates, bufferMap, effectMap, 501), 0);
  // Wind Mark (10060801) is NOT a poison-tick bonus, and it is not a -2
  // row either: its linked row (10060802, EffSkillType 100606) resolves
  // through the normal cast-SonType path (guardSkillTalentEffectRows)
  // when Hurricane Shot is cast, so the detonation bonus rides the
  // totals there — not this special-match helper.
  assert.equal(specialBuffDamageBonusPercent(
    [10060801], skillTemplates, bufferMap, effectMap, 501), 0);
  assert.equal(specialBuffDamageBonusPercent(
    [10060801], skillTemplates, bufferMap, effectMap, 519), 0);
});

// Audit Fase 2, §13 + rage verification: the hero cast path (index.js
// ~29598) applies the talent discount FIRST via adjustedSkillRageCost
// and then feeds the adjusted Cost to applyEnemyRage, which stacks only
// the live AT11 (one-shot) / AT22 (permanent) status discounts on it.
// The talent discount must be applied exactly once — never again inside
// the enemy economy — and the cooldown flows through
// adjustedSkillCooldown with the hero's own totals (the guard uses
// guardTalentEffectTotals, index.js ~31823).
test('rage economy: talent discount applies once, then AT11/AT22 stack on the adjusted cost', () => {
  const livingId = 7;
  const status = (attackType, fields) => ({
    templateId: 1, sourceId: livingId, targetId: livingId, attackType,
    expiresRound: Number.MAX_SAFE_INTEGER, permanent: true, ...fields,
  });
  const ultimate = skillTemplates.get(10811); // Cost -10.
  assert.equal(Number(ultimate.Cost), -10);
  const talentTotals = { EffSpPercent: -50, EffSpValue: 0 };
  // Talent alone: -10 at -50% = -5.
  assert.equal(adjustedSkillRageCost(Number(ultimate.Cost), talentTotals), -5);
  // Talent + AT22 (-10% permanent): -5 at -10% = -4.5 -> -4. A second
  // talent application would give -2 instead, so -4 proves single use.
  const permanent = status(22, { valuePercent: -10 });
  const battle = { round: 0, activeSkillBuffers: [permanent] };
  const adjusted = applyEnemyRage({
    battle, livingId,
    skill: { ...ultimate, Cost: adjustedSkillRageCost(Number(ultimate.Cost), talentTotals) },
    currentRage: 20,
  });
  assert.equal(adjusted.cost, -4);
  assert.equal(adjusted.rage, 16);
  assert.equal(permanent.remainingTriggers, undefined,
    'AT22 is never consumed');
  // Talent + AT11 (-50% one-shot) + AT22 (-10%): -5 at -60% = -2, and
  // only the AT11 status is consumed.
  const oneShot = status(11, { valuePercent: -50, remainingTriggers: 1 });
  const battle2 = { round: 0, activeSkillBuffers: [oneShot, permanent] };
  const combined = applyEnemyRage({
    battle: battle2, livingId,
    skill: { ...ultimate, Cost: adjustedSkillRageCost(Number(ultimate.Cost), talentTotals) },
    currentRage: 20,
  });
  assert.equal(combined.cost, -2);
  assert.equal(combined.rage, 18);
  assert.equal(oneShot.remainingTriggers, 0);
  assert.equal(permanent.remainingTriggers, undefined);
  // A rage-free skill (Cost 0) pays nothing and consumes no discount.
  const free = applyEnemyRage({
    battle: battle2, livingId,
    skill: { ...ultimate, Cost: 0 },
    currentRage: 0,
  });
  assert.equal(free.cost, 0);
  assert.equal(oneShot.remainingTriggers, 0);
  // Cooldown flows through the same totals: 30 s at -25% and -20 s.
  assert.equal(adjustedSkillCooldown(30000, { EffCdPercent: -25, EffCdValue: -20000 }), 2500);
});
// Audit Fase 6, §11 — the rune-hole activation skills ARE the Boost
// passives, so their rows flow through activeSkillTalentEffectRows()
// when unlocked: Intercept Boost 91033 (rank 3) cuts Intercept's
// cooldown by 4 s, Ultimate Slasher Boost 91081 (rank 1) adds +2%
// damage, Delphic Destroyer Boost 91101 (rank 1) cuts its rage cost by
// 2. The family dedup keeps only the highest unlocked rank per icon,
// so ranks never stack.
test('rune-hole Boost rows flow through the talent-effect totals (audit Fase 6, §11)', () => {
  const intercept = activeSkillTalentEffectRows([91031, 91032, 91033], 103, skillTemplates, effectMap);
  assert.equal(intercept.length, 1, 'only the highest unlocked Intercept rank applies');
  assert.equal(Number(intercept[0].TemplateId), 91033);
  const interceptSkill = skillTemplates.get(10331);
  assert.equal(adjustedSkillCooldown(Number(interceptSkill.CoolDown),
    skillTalentEffectTotals(intercept)), 60000 - 4000);

  const slasher = activeSkillTalentEffectRows([91081], 108, skillTemplates, effectMap);
  assert.equal(skillTalentEffectTotals(slasher).EffDamPercent, 2);
  assert.equal(adjustedSkillDamage(10000, skillTalentEffectTotals(slasher)), 10200);

  const destroyer = activeSkillTalentEffectRows([91101], 110, skillTemplates, effectMap);
  const destroyerSkill = skillTemplates.get(11011);
  assert.equal(adjustedSkillRageCost(Number(destroyerSkill.Cost),
    skillTalentEffectTotals(destroyer)), Number(destroyerSkill.Cost) + 2);
});

// Audit Fase 6, §11 — the Boost crit must not be counted twice: the
// row resolved from the cast skill is the SAME row the totals already
// sum when the hero unlocked it via a rune hole (+25 at rank 5 must
// stay +25, not become +50). When the hero has NOT unlocked it, the
// cast-skill resolution is the only source and still applies.
test('Boost crit is counted once: totals or cast-skill row, never both (audit Fase 6, §11)', () => {
  const deepFreeze = skillTemplates.get(21251);
  const boostRow = skillBoostTalentEffectRow(deepFreeze, skillTemplates, effectMap);
  assert.ok(boostRow, 'Deep Freeze rank 5 resolves its Boost row');
  assert.equal(Number(boostRow.TemplateId), 92125);
  assert.equal(Number(boostRow.EffCriValue), 25);

  const unlocked = activeSkillTalentEffectRows([92125], 212, skillTemplates, effectMap);
  assert.equal(unlocked.length, 1);
  assert.equal(skillTalentEffectTotals(unlocked).EffCriValue, 25);
  assert.equal(boostCritValue(unlocked, boostRow), 0,
    'already in the totals: the cast-skill row adds nothing');
  assert.equal(skillTalentEffectTotals(unlocked).EffCriValue
    + boostCritValue(unlocked, boostRow), 25);

  assert.equal(boostCritValue([], boostRow), 25,
    'not unlocked: the cast-skill row is the only source');
  assert.equal(boostCritValue(null, boostRow), 25);
  assert.equal(boostCritValue([], null), 0);
});
