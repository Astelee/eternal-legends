'use strict';

// The shipped quest templates stamp the tutorial quests 10/20/30/40 (and
// 50/60) with EndDate '2000-01-01 00:00:00' — the "no expiry" sentinel. The
// client's checkIsAchieved treats that as a real expiry date, so those
// quests are always "achieved" (expired) and isAvailableTask rejects them
// when the 112 quest list arrives. The tracker then falls back to the
// client's local quest 174 "Bênçãos de Deus" (NeedMinLevel 15) with the
// broken "({0}/200 completo)" objective. Treat the sentinel as unbounded so
// the tutorial quests register from the first part of the tutorial.
//
// This patch lives here (not in tutorial-client-patch.js) because
// patchTutorialClientBundle throws on the 4.2.1.0 bundle (its
// BEAR_PLOT_ACTION_OVER marker does not exist there) and the 4.2 bundle
// serve path never calls it. applyPersistentClientFixes is the chain that
// runs on every bundle serve, so the fix reaches the live client.
const QUEST_ACHIEVED_CHECK = /checkIsAchieved\(t\)\{return 1e3\*([A-Za-z_$][A-Za-z0-9_$]*)\.Instance\.currentPlayerModel\.sysCurTimeBySecond>([A-Za-z_$][A-Za-z0-9_$]*)\.parse\(t\.EndDate,"YYYY-MM-DD hh:mm:ss"\)\.getTime\(\)\}/;
const QUEST_ACHIEVED_PATCHED_MARKER = 'startsWith("2000-01-01")';

function patchQuestExpiryClientBundle(source) {
  const contents = String(source);
  if (contents.includes(QUEST_ACHIEVED_PATCHED_MARKER)) return contents;
  const match = QUEST_ACHIEVED_CHECK.exec(contents);
  if (!match) {
    console.warn('quest-expiry client patch: checkIsAchieved pattern not found; leaving bundle unchanged');
    return contents;
  }
  const [, playerModel, dateParser] = match;
  const patched = `checkIsAchieved(t){return!String(t.EndDate||"").startsWith("2000-01-01")&&1e3*${playerModel}.Instance.currentPlayerModel.sysCurTimeBySecond>${dateParser}.parse(t.EndDate,"YYYY-MM-DD hh:mm:ss").getTime()}`;
  return contents.replace(QUEST_ACHIEVED_CHECK, () => patched);
}

module.exports = { patchQuestExpiryClientBundle };
