'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchLoginLogoClientBundle } = require('./login-logo-client-patch');

test('login logo patch loads Diego\'s logo file with its real dimensions', () => {
  const source = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
  const patched = patchLoginLogoClientBundle(source);
  assert.match(patched, /res\/game\/logo\/logo-eternal-legends\.png/);
  assert.doesNotMatch(patched, /eternal-legends-crest\.png/);
  // Diego's logo is rectangular (2194x717), not a 512x512 square: the patch
  // must scale from the texture's real width/height, not a hardcoded 512.
  assert.match(patched, /var tw = texture\.width, th = texture\.height;/);
  assert.match(patched, /createFromTexture\(texture, 0, 0, tw, th\)/);
  assert.doesNotMatch(patched, /\/ 512/);
  // The game has TWO login windows (normal Login and DebugLogin), each with
  // its own logo node. The mount must run per logo node: findLogo skips
  // nodes that are already mounted, searches inside the login window that
  // opened, and falls back to a structural match for the DebugLogin slot
  // (whose coordinates differ from the normal Login slot). A global
  // once-only flag would leave the second window with the Wartune logo.
  assert.match(patched, /isLogoLike/);
  assert.match(patched, /windowHasMountedLogo/);
  assert.match(patched, /__mountWartuneUltraLogo\(this\)/);
  assert.match(patched, /isLogoNamed/);
  assert.match(patched, /node\.name === 'Logo' \|\| node\.name === 'Logo2'/);
  // No global pending flag: when the first window's 1.6MB texture is
  // still loading, the second window's mount must not give up — each
  // logo node tracks its own pending state.
  assert.doesNotMatch(patched, /window\.__wartuneUltraLogoPending/);
  assert.match(patched, /target\.__wartuneUltraLogoPending/);
  // isLogoLike must reject HIDDEN nodes (visible === false). The old code
  // had this backwards (visible !== false), which rejected every visible
  // logo slot — exactly the DebugLogin case.
  assert.match(patched, /node\.visible === false\) return false;/);
  assert.doesNotMatch(patched, /node\.visible !== false\) return false;/);
  // The copyright and character mounts have the same per-window rule:
  // no global "mounted" flag may stop the second window's footer or
  // character from being processed.
  assert.doesNotMatch(patched, /window\.__wartuneUltraCopyrightMounted/);
  assert.doesNotMatch(patched, /window\.__wartuneUltraCharacterMounted/);
  // The footer mount must match the Portuguese text: the game shows
  // "Copyright © 7Road. Todos os Direitos Reservados", so an English-only
  // "rights reserved" match never finds it. And it must actually replace
  // the text — the old code kept combinedText equal to the original.
  assert.match(patched, /direitos reservados/);
  assert.match(patched, /Eternal Legends/);
  assert.doesNotMatch(patched, /var combinedText = originalText;/);
  // The mount reports its outcome so a missing logo can be diagnosed
  // from the server log instead of silently keeping the Wartune logo.
  assert.match(patched, /logo-not-found/);
  assert.match(patched, /logo-installed/);
  assert.match(patched, /logo-load-failed/);
  assert.match(patched, /\/clientlog/);
  assert.equal(patchLoginLogoClientBundle(patched), patched, 'patch remains idempotent');
});

test('login logo patch rebrands the footer to Eternal Legends', () => {
  const source = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
  const patched = patchLoginLogoClientBundle(source);
  // The footer is rebranded (7Road -> Eternal Legends), not preserved as-is:
  // the old code kept combinedText equal to the original text, so the
  // Wartune copyright stayed on screen.
  assert.match(patched, /var originalText = String\(footer\.text \|\| ''\);/);
  assert.match(patched, /combinedText = originalText\.replace\(\/7Road\/gi, 'Eternal Legends'\)/);
  assert.doesNotMatch(patched, /var combinedText = originalText;/);
  assert.doesNotMatch(patched, /ZergLing|Modded By/);
  assert.equal(patchLoginLogoClientBundle(patched), patched, 'patch remains idempotent');
});
