'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dialogueTable = require('../res/release/config/t_s_novicedialogue-d58da78eca.json')
  .t_s_novicedialogue;
const newbieScript = fs.readFileSync(path.join(__dirname, '../res/release/xml/newbie-a5bb2ee50e.xml'), 'utf8');
const {
  createTutorialDialoguePayload,
  tutorialDialogueSceneState,
  queueTutorialDialogues,
  TUTORIAL_WRONG_DIRECTION_DIALOGUE_ROW,
} = require('./tutorial-dialogue');

const dialogueTemplates = new Map(dialogueTable.map((row) => [Number(row.nameId), row]));
const xmlNode = (id, action) => newbieScript.split(/\r?\n/)
  .find((line) => line.trimStart().startsWith(`<node nodeId="${id}" actionType="${action}"`));

test('Bear approach uses the bundled Bear, Dinah, and Lord lines in order', () => {
  const payload = createTutorialDialoguePayload(2, dialogueTemplates);

  assert.equal(payload.sceneType, 3);
  assert.deepEqual(payload.info.map((line) => line.roleName), [
    'Urso Demoníaco', 'Dinah', '%s',
  ]);
  assert.deepEqual(payload.info.map((line) => line.text), [
    '*Ruge* Não há para onde correr!',
    'Mesmo se me matar, o mal nunca prevalecerá sobre a glória dos deuses!',
    'Ei, você! Por que não escolhe alguém do seu tamanho?',
  ]);
  assert.deepEqual(payload.info.map((line) => line.index), [0, 1, 2]);
  assert.equal(tutorialDialogueSceneState(payload), 4);
});

test('Dinah blessing and native skill reveal wait for the next-scene enemy attack', () => {
  const payload = createTutorialDialoguePayload(16, dialogueTemplates);

  assert.equal(payload.sceneType, 4);
  assert.match(payload.info[0].text, /bênçãos/);
  assert.equal(payload.info[0].roleName, 'Dinah');
  assert.equal(tutorialDialogueSceneState(payload), 5);
  assert.match(newbieScript, /nodeId="13010" actionType="a7" actionParams="16" conditions="c2" conditionParams="4".*?nextId="13020"/);
  assert.match(newbieScript, /nodeId="13020" actionType="a39" actionParams="1,202"/);
  assert.match(newbieScript, /nodeId="13080" actionType="a15" actionParams="5_1_icon,.*?裂风.*?技能/);
  assert.match(xmlNode(17000, 'a24'), /conditions="c2,c5,c9" conditionParams="4\|202\|11".*?nextId="13010"/);
  assert.match(xmlNode(13080, 'a15'), /nextId="17005"/);
  assert.match(xmlNode(17005, 'a6'), /conditionParams="1000203,8"/);
  assert.match(xmlNode(13000, 'a24'), /nextId="13085"/);
  assert.match(xmlNode(13085, 'a6'), /conditionParams="1000106,8".*?saveId="13500"/);
});

test('the native tutorial keeps Dinah rescue and gate dialogue after the first Bear', () => {
  assert.match(xmlNode(14035, 'a7'), /actionParams="3"/);
  assert.match(xmlNode(15310, 'a7'), /actionParams="4"/);
  assert.match(xmlNode(15320, 'a31'), /actionParams="10001,1000106,2"/);
  assert.match(xmlNode(15510, 'a6'), /conditionParams="3,10002"/);
});

test('unknown dialogue IDs and scenes do not invent a payload or scene gate', () => {
  assert.equal(createTutorialDialoguePayload(999999, dialogueTemplates), null);
  assert.equal(tutorialDialogueSceneState({ sceneType: 1 }), 0);
});

test('dialogue lines without Portuguese text fall back to English', () => {
  const templates = new Map([[99, {
    sceneType: 3,
    txts: {
      item: [
        {
          roleId: '1', direction: '0', delayTime: '0',
          roleName_pt: '', roleName_en: 'Guard',
          txt_pt: '', txt_en: 'Halt!',
        },
        {
          roleId: '2', direction: '0', delayTime: '0',
          roleName_pt: 'Dinah', roleName_en: 'Dinah',
          txt_pt: 'Olá!', txt_en: 'Hello!',
        },
      ],
    },
  }]]);
  const payload = createTutorialDialoguePayload(99, templates);

  assert.equal(payload.info[0].roleName, 'Guard');
  assert.equal(payload.info[0].text, 'Halt!');
  assert.equal(payload.info[1].roleName, 'Dinah');
  assert.equal(payload.info[1].text, 'Olá!');
});

test('Dinah rescue and phase 2 dialogues are map-scene lines the server can deliver', () => {
  for (const id of [3, 4, 5, 6, 7]) {
    const payload = createTutorialDialoguePayload(id, dialogueTemplates);
    assert.equal(payload.sceneType, 3, `dialogue ${id} must be a map-scene line`);
    assert.equal(tutorialDialogueSceneState(payload), 4, `dialogue ${id} requires scene state 4`);
    assert.ok(payload.info.length > 0, `dialogue ${id} must have lines`);
  }
  assert.match(createTutorialDialoguePayload(3, dialogueTemplates).info[0].text, /Obrigada por me salvar/);
  const dialogue4 = createTutorialDialoguePayload(4, dialogueTemplates).info.map((line) => line.text).join(' ');
  assert.match(dialogue4, /Portão do Místico|Místico/);
  assert.match(createTutorialDialoguePayload(7, dialogueTemplates).info[0].text, /vamos seguindo/);
});

test('queueTutorialDialogues stages unplayed ids once and skips played or queued ones', () => {
  const session = {};
  const account = { gameState: { tutorialDialoguesPlayed: [2, 4] } };

  assert.deepEqual(queueTutorialDialogues(session, account, [3, 4]), [3]);
  assert.deepEqual(session.pendingTutorialDialogueIds, [3]);
  // Re-queueing the same ids is a no-op (already pending / already played).
  assert.deepEqual(queueTutorialDialogues(session, account, [3, 4]), []);
  assert.deepEqual(session.pendingTutorialDialogueIds, [3]);
  // Phase 2 intro queues all three the first time.
  assert.deepEqual(queueTutorialDialogues(session, account, [5, 6, 7]), [5, 6, 7]);
  assert.deepEqual(session.pendingTutorialDialogueIds, [3, 5, 6, 7]);
  // Nothing to queue without a session or an account.
  assert.deepEqual(queueTutorialDialogues(null, account, [3]), []);
  assert.deepEqual(queueTutorialDialogues(session, null, [3]), []);
});

test('wrong-direction line (27) is Dinah on the campaign map, in Portuguese', () => {
  const templates = new Map(dialogueTemplates);
  templates.set(27, TUTORIAL_WRONG_DIRECTION_DIALOGUE_ROW);
  const payload = createTutorialDialoguePayload(27, templates);
  assert.equal(payload.sceneType, 3);
  assert.equal(payload.info[0].roleName, 'Dinah');
  assert.match(payload.info[0].text, /forte sensação/);
  assert.match(payload.info[0].text, /Portão do Místico/);
  assert.equal(tutorialDialogueSceneState(payload), 4);
});
