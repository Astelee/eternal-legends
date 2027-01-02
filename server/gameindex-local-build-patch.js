'use strict';

// Cache-buster for the 4.2 game client bundle.
//
// Root cause (World Boss, Dec 31 2026): the ce251df client patch (4174 handler
// keeps `arriveWorldBoss = true`) was live in the bundle the server serves,
// but Diego's app kept running the OLD bundle it had loaded before that
// deploy. The APK is a WebView shell (classes.dex loads
// https://eternal-legends-production.up.railway.app/); the bundle is loaded
// once when the page loads, and relogging does NOT reload it — only a full
// app restart (force-close / swipe away + reopen) reloads the page. The
// official gameindex.js pins the bundle URL with `?localBuild=61`, so even a
// fresh page load can reuse a URL-keyed cached copy of the old bundle.
//
// Fix: the server rewrites that query value in the gameindex.js it serves,
// so the bundle URL changes and any URL-keyed cache misses, forcing a fresh
// download of the patched bundle on the next app launch.
//
// Bump GAMEINDEX_LOCAL_BUILD whenever a client-side patch changes
// (persistent-client-fixes.js or any *-client-patch.js), so the client
// re-downloads the bundle and actually picks the fix up. The value only
// needs to differ from the previous one; it is NOT the bundle hash.

const GAMEINDEX_LOCAL_BUILD = 101;

// The official gameindex.js ships `?localBuild=61` on the release bundle.
const OFFICIAL_LOCAL_BUILD = 61;

function patchGameIndexLocalBuild(source) {
  if (typeof source !== 'string' || !source) {
    throw new Error('gameindex.js source is empty');
  }
  const needle = `localBuild=${OFFICIAL_LOCAL_BUILD}`;
  if (!source.includes(needle)) {
    throw new Error(`gameindex.js does not contain ${needle}; cannot bump the bundle cache-buster`);
  }
  // Replace only the release-bundle URL's query value. betaLibs has no
  // localBuild, and nothing else in the file mentions it.
  return source.replace(
    `bundle_release-6476d7123a.js?localBuild=${OFFICIAL_LOCAL_BUILD}`,
    `bundle_release-6476d7123a.js?localBuild=${GAMEINDEX_LOCAL_BUILD}`,
  );
}

module.exports = {
  GAMEINDEX_LOCAL_BUILD,
  OFFICIAL_LOCAL_BUILD,
  patchGameIndexLocalBuild,
};
