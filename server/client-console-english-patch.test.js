'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchClientConsoleEnglish } = require('./client-console-english-patch');

test('translates the active 4.2 console heartbeat and packet receive messages', () => {
  const bundle = [
    'console.log(`弱网检测 当前心跳速率 ${ga.heatbeatTime} 秒`)',
    'igt.socket("💛收到协议: 0x"+s)',
  ].join(';');

  const patched = patchClientConsoleEnglish(bundle);

  assert.match(patched, /Weak network: heartbeat interval \$\{ga\.heatbeatTime\} seconds/);
  assert.match(patched, /💛 Received protocol: 0x"\+s/);
  assert.doesNotMatch(patched, /弱网检测 当前心跳速率|💛收到协议:/);
});

test('renames conflicting Debug-panel switch variables so the active bundle parses', () => {
  const bundle = 'this.btnEventPost.onClick(null,()=>{let t=this.txtEventType.text.split(","),e=t[0],i=t[1],s=t[2];switch(e){case fK.ChangeStatusBar:let t=Number(i||50),e=Number(s||50);cn.Instance.sendNotification(Bi.STATUS_BAR_CHANGE,t,e,1);}})';

  const patched = patchClientConsoleEnglish(bundle);

  assert.match(patched, /let statusWidth=Number\(i\|\|50\),statusHeight=Number\(s\|\|50\)/);
  assert.doesNotThrow(() => new Function(patched));
});

test('translates Chinese diagnostics observed during the active 4.2 login', () => {
  const bundle = [
    'igt.base("登录反馈:"+e.message+"====="+e.userId)',
    'igt.info("旧版新手",e.noviceProcess)',
    'igt.info("新版新手",e.newNoviceProcess)',
    'igt.info("[PlayerManager]返回玩家秘典列表",e)',
    'igt.info("[ExtraJobModel]刷新秘典信息",t)',
    'igt.info("[SkillCategory]初始化专精技能")',
    'igt.info("[PlayerManager]返回玩家魂器列表",e)',
    'igt.info("###启动"+this.autoNewbie.channelName+"自动新手引导！！！")',
    'igt.info("###启动新手",this.finishNodeStr)',
    'igt.info("新手节点已经完成",this.mainNodeId)',
    'igt.info("打折商城",s)',
  ].join(';');

  const patched = patchClientConsoleEnglish(bundle);

  assert.match(patched, /Login result: /);
  assert.match(patched, /Legacy tutorial progress/);
  assert.match(patched, /Current tutorial progress/);
  assert.match(patched, /Received the player skill codex list/);
  assert.match(patched, /Refreshed skill codex data/);
  assert.match(patched, /Initialized specialization skills/);
  assert.match(patched, /Received the player artifact list/);
  assert.match(patched, /automatic tutorial guide/);
  assert.match(patched, /Tutorial node completed/);
  assert.match(patched, /Discount shop/);
  assert.doesNotMatch(patched, /[\u4e00-\u9fff]/);
});

test('does not dump localized login-language entries to the console', () => {
  const patched = patchClientConsoleEnglish(
    'igt.base("加载languageLogin 配置表 Finished....",i)',
  );

  assert.equal(patched, 'igt.base("Loaded the login language table.")');
  assert.doesNotMatch(patched, /[\u4e00-\u9fff]/);
});
