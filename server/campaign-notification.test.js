'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const clientBundle = fs.readFileSync(path.resolve(
  __dirname, '..', 'js', 'bundle_release-ad60bfe795.js',
), 'utf8');

test('the bundled campaign system tip is centered and stays visible for one second', () => {
  assert.match(clientBundle, /aH\.SYSTEM_MESSAGETIPS=2/,
    'CampaignNotifyMsg id 2 selects the native system-tip action');
  assert.match(clientBundle,
    /case aH\.SYSTEM_MESSAGETIPS:a6\.Instance\.show\(n\[0\]\.toString\(\),e\)/,
    'the native handler passes the message body to the tip layer');
  assert.match(clientBundle,
    /defaultPoint=new Laya\.Point\(zn\.gameWidth\/2,zn\.gameHeight\/2\)/,
    'the tip starts at the center of the client viewport');
  assert.match(clientBundle, /this\.showTime=1e3/,
    'the native tip dwell time is one second');
});
