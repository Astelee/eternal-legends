'use strict';

// Cache-Control for the static game files (serveStatic in server/index.js).
//
// Why (Diego, 2 Jan 2027 — the game stuck on "45 KB/S 0/1" / "64 KB/S
// Carregando 2/12 16%"): every static .js/.zip/.json was served with
// `no-store`, so the WebView re-downloaded the whole boot payload on
// EVERY app open — the 12 MB config zip, the ~5 MB of libs, the UI
// files — even though their names already carry a content hash. On
// Diego's 45–64 KB/s connection that is 8–10 minutes of loading on
// every boot, and the loading screen sits at 0/1 or 2/12 looking stuck.
// The server itself is fast (1.4–2.2 MB/s from a datacenter for every
// boot file); the bottleneck is the path, and no-store makes the client
// pay the full payload price on every open.
//
// Content-addressed files (basename carries a content hash, e.g.
// config-55df4180c6.zip, laya-14c709d9c8.core.js) never change under the
// same name — the version manifest points at a new name when the content
// changes — so the WebView can cache them for a year. The proxy path
// (proxyGameAssetSafe) already does exactly this for redirected assets.
//
// Kept on `no-store`:
//   * the client bundle (/js/bundle_release-*.js): its served bytes are
//     patched per deploy while the name stays put, so the hash in its
//     name is not a hash of what is served — its ?localBuild= query is
//     the cache-buster;
//   * the Realm activation config (t_s_runeactivation-*.json): patched
//     per request from the live skill templates, same reason;
//   * un-hashed names (version.zip, index.js, gameindex.js, siteConfig):
//     the manifest/entry must always be read fresh — the comment in
//     serveStatic explains why for version.zip.

const path = require('path');

const HASHED_BASENAME = /-[0-9a-f]{8,}\./;
const BUNDLE_PATHNAME = /^\/js\/bundle_release-[^/]+\.js$/;
const NO_STORE_EXTENSION = /\.(?:html|json|js|mjs|xml|zip)$/;

function staticCacheControl(pathname, filename) {
  const name = path.basename(String(filename || ''));
  // Patched on serve: the name is not a hash of the served bytes.
  if (BUNDLE_PATHNAME.test(String(pathname || ''))) return 'no-store';
  if (name.startsWith('t_s_runeactivation-')) return 'no-store';
  if (HASHED_BASENAME.test(name)) return 'public, max-age=31536000, immutable';
  return NO_STORE_EXTENSION.test(String(filename || '')) ? 'no-store' : 'public, max-age=3600';
}

module.exports = { staticCacheControl };
