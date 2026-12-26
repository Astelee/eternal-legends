'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  CLIENT_REQUEST_TYPE_COUNT,
  CLIENT_REQUEST_CODE_COUNT,
  CLIENT_REQUESTS_BY_CODE,
} = require('./client-request-catalog');

test('server request catalog covers every request name sent by the pinned client bundle', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'), 'utf8');
  const enumEnd = bundle.indexOf('}(Bn||(Bn={}))');
  const enumStart = bundle.lastIndexOf('}(Mn||(Mn={}))', enumEnd) + '}(Mn||(Mn={}))'.length;
  assert.ok(enumStart > 0 && enumEnd > enumStart, 'release protocol enum markers exist');

  const enumText = bundle.slice(enumStart, enumEnd);
  const commandCodes = new Map([...enumText.matchAll(
    /t\[t\.([A-Za-z_$][\w$]*)=(\d+)\]="([^"]+)"/g,
  )].map((match) => [match[1], Number(match[2])]));
  const sentNames = new Set();
  for (const pattern of [
    /\.send\(Bn\.([A-Za-z_$][\w$]*)/g,
    /\.sendProtoBuffer\(Bn\.([A-Za-z_$][\w$]*)/g,
    /\.sendProtobuffer\(Bn\.([A-Za-z_$][\w$]*)/g,
  ]) {
    for (const match of bundle.matchAll(pattern)) sentNames.add(match[1]);
  }

  const catalogNames = new Set();
  for (const [code, names] of CLIENT_REQUESTS_BY_CODE) {
    assert.ok(Number.isInteger(code) && code >= 0 && code <= 0xffff);
    assert.ok(Array.isArray(names) && names.length > 0);
    for (const name of names) {
      assert.equal(commandCodes.get(name), code, `${name} maps to its release wire code`);
      assert.ok(!catalogNames.has(name), `${name} appears only once in the catalog`);
      catalogNames.add(name);
    }
  }

  assert.deepEqual(catalogNames, sentNames);
  assert.equal(CLIENT_REQUEST_TYPE_COUNT, 569);
  assert.equal(CLIENT_REQUEST_CODE_COUNT, 558);
  assert.equal(catalogNames.size, CLIENT_REQUEST_TYPE_COUNT);
  assert.equal(CLIENT_REQUESTS_BY_CODE.size, CLIENT_REQUEST_CODE_COUNT);
});
