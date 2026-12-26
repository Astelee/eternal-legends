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
} = require('./tutorial-dialogue');

const dialogueTemplates = new Map(dialogueTable.map((row) => [Number(row.nameId), row]));
const xmlNode = (id, action) => newbieScript.split(/\r?\n/)
  .find((line) => line.trimStart().startsWith(`<node nodeId="${id}" actionType="${action}"`));

test('Bear approach uses the bundled Bear, Dinah, and Lord lines in order', () => {
  const payload = createTutorialDialoguePayload(2, dialogueTemplates);

  assert.equal(payload.sceneType, 3);
  assert.deepEqual(payload.info.map((line) => line.roleName), [
    'Demonic Bear', 'Dinah', '%s',
  ]);
  assert.deepEqual(payload.info.map((line) => line.text), [
    '*Growls* Nowhere to run!',
    "Even if you kill me, evil will never prevail over the gods' glory!",
    "Hey, you! Why don't you pick on someone of your own size?",
  ]);
  assert.deepEqual(payload.info.map((line) => line.index), [0, 1, 2]);
  assert.equal(tutorialDialogueSceneState(payload), 4);
});

test('Dinah blessing and native skill reveal wait for the next-scene enemy attack', () => {
  const payload = createTutorialDialoguePayload(16, dialogueTemplates);

  assert.equal(payload.sceneType, 4);
  assert.match(payload.info[0].text, /blessings/);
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
