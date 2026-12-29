'use strict';

function createTutorialDialoguePayload(nameId, dialogueTemplates) {
  const row = dialogueTemplates.get(Number(nameId));
  const lines = row && row.txts && row.txts.item;
  if (!Array.isArray(lines) || !lines.length) return null;

  const info = lines.map((line, index) => {
    const roleId = Number(line.roleId) || 0;
    return {
      index,
      direction: Number(line.direction) || 0,
      roleId,
      // The native plot parser substitutes the Lord's local nickname and
      // portrait for this token when roleId is zero.
      // The client never sends its language to the server, so there is no
      // per-player locale to pick here. The audience is Brazilian and the
      // Portuguese column of t_s_novicedialogue is complete, so prefer it
      // and fall back to English when a line has no Portuguese text.
      roleName: roleId === 0 ? '%s' : String(line.roleName_pt || line.roleName_en || ''),
      event: '',
      param: '',
      text: String(line.txt_pt || line.txt_en || ''),
      delayTime: Number(line.delayTime) || 0,
    };
  });

  return {
    loop: false,
    sceneType: Number(row.sceneType) || 3,
    info,
  };
}

function tutorialDialogueSceneState(payload) {
  const sceneType = Number(payload && payload.sceneType);
  if (sceneType === 3) return 4; // CAMPAIGN_MAP_SCENE
  if (sceneType === 4) return 5; // BATTLE_SCENE
  return 0;
}

// Queue tutorial dialogues for delivery by flushTutorialDialoguesForScene.
// Skips ids already played (persisted) or already queued, so a repeated
// arrival or map entry never replays a dialogue. Returns the ids actually
// queued. The caller flushes when the client is confirmed in the matching
// scene (the 5124 position sync / 5035 scene packet); queueing here only
// stages them, it never sends a PlotMsg itself.
function queueTutorialDialogues(session, account, dialogueIds) {
  if (!session || !account) return [];
  const played = Array.isArray(account.gameState && account.gameState.tutorialDialoguesPlayed)
    ? account.gameState.tutorialDialoguesPlayed.map(Number).filter(Number.isInteger)
    : [];
  const pending = Array.isArray(session.pendingTutorialDialogueIds)
    ? session.pendingTutorialDialogueIds.map(Number).filter(Number.isInteger)
    : [];
  const queued = [];
  const ids = (Array.isArray(dialogueIds) ? dialogueIds : [dialogueIds])
    .map(Number).filter(Number.isInteger);
  for (const id of ids) {
    if (played.includes(id) || pending.includes(id)) continue;
    pending.push(id);
    queued.push(id);
  }
  session.pendingTutorialDialogueIds = pending;
  return queued;
}

// Dialogue 27 is NOT in t_s_novicedialogue.json: it is the original
// Wartune tutorial's wrong-direction line, quoted by Diego from the
// reference playthrough ("Tenho uma forte sensação de que não estamos indo
// na direção certa. Vamos economizar tempo e usar o Portão do Místico para
// voltar para a vila."). The bundled client blocks the backward walk but
// the native newbie script that would show this line is stalled, so the
// server sends it itself when it detects the backward walk (see
// isDinahWrongDirectionMove in tutorial-campaign.js). Same row shape as
// the shipped table.
const TUTORIAL_WRONG_DIRECTION_DIALOGUE_ROW = {
  sceneType: '3',
  nameId: '27',
  leftIco: {},
  rightIco: {},
  txts: {
    item: [{
      direction: '1',
      roleId: '19',
      roleName_zhcn: '蒂娜',
      roleName_en: 'Dinah',
      roleName_pt: 'Dinah',
      txt_en: "I have a strong feeling we're not going the right way. Let's save time and use the Mystic Gate to return to the village.",
      txt_pt: 'Tenho uma forte sensação de que não estamos indo na direção certa. Vamos economizar tempo e usar o Portão do Místico para voltar para a vila.',
      delayTime: '10',
    }],
  },
};

module.exports = {
  createTutorialDialoguePayload,
  tutorialDialogueSceneState,
  queueTutorialDialogues,
  TUTORIAL_WRONG_DIRECTION_DIALOGUE_ROW,
};
