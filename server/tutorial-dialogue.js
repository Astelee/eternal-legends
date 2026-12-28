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

module.exports = {
  createTutorialDialoguePayload,
  tutorialDialogueSceneState,
};
