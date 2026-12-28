'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { patchTalentNodeClickClientBundle42 } = require('../server/talent-node-click-client-patch');
const { applyPersistentClientFixes } = require('../server/persistent-client-fixes');

const bundlePath = path.join(
  __dirname,
  '..',
  'artifacts',
  'official-4.2.1.0-2026-12-06',
  'files',
  'js',
  'bundle_release-6476d7123a.js',
);

test('talent node click patch switches TSt to show the tooltip on press', () => {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = patchTalentNodeClickClientBundle42(source);
  assert.ok(
    patched.includes('class TSt extends GTt{constructor(){super(...arguments),this.extData="center",this.canOperate=!1,this.showType=nn.onMouseDown,this.startPoint=new Laya.Point(0,0)}'),
    'expected the TSt constructor to use nn.onMouseDown',
  );
  assert.ok(
    !patched.includes('class TSt extends GTt{constructor(){super(...arguments),this.extData="center",this.canOperate=!1,this.showType=nn.onClick,this.startPoint=new Laya.Point(0,0)}'),
    'expected no remaining nn.onClick in the TSt constructor',
  );
  assert.ok(
    patched.includes('__onTalentNodeClick(){if(this._itemdata&&this._itemdata.templateInfo){V7.Instance.ShowWind(Hht.TalentItemTips,[this._itemdata,this.canOperate,this.extData],!1)}}'),
    'expected a direct onClick handler that opens TalentItemTips',
  );
  // The patch is idempotent: applying it to an already-patched bundle is a no-op.
  assert.strictEqual(patchTalentNodeClickClientBundle42(patched), patched);
});

test('talent node click patch keeps the full 4.2 persistent chain parseable', () => {
  const source = fs.readFileSync(bundlePath, 'utf8');
  const patched = applyPersistentClientFixes(source, '4.2');
  assert.ok(
    patched.includes('this.showType=nn.onMouseDown'),
    'expected the patched bundle to carry the talent node fix',
  );
  new vm.Script(patched, { filename: 'bundle-4.2-patched.js' });
});
