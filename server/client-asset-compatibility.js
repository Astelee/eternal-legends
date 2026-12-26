'use strict';

const path = require('node:path');

// Every supported asset version has one known entry bundle. When a release
// changes its hash, update this map and the preservation test together.
const CLIENT_BUNDLE_BY_ASSET_VERSION = Object.freeze({
  '4.1.12.0': Object.freeze({
    filename: 'bundle_release-ad60bfe795.js',
    source: path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'),
    protocol: 'legacy',
  }),
  '4.2.0.0': Object.freeze({
    filename: 'bundle_release-261fa38578.js',
    source: path.join(__dirname, '..', 'js', 'bundle_release-261fa38578.js'),
    protocol: '4.2',
  }),
  '4.2.0.2': Object.freeze({
    filename: 'bundle_release-bfda791c87.js',
    source: path.join(__dirname, '..', 'artifacts', 'official-4.2.0.2-2026-11-26',
      'files', 'js', 'bundle_release-bfda791c87.js'),
    protocol: '4.2',
  }),
  '4.2.0.3': Object.freeze({
    filename: 'bundle_release-7c5cd3ca60.js',
    source: path.join(__dirname, '..', 'artifacts', 'official-4.2.0.3-2026-11-29',
      'files', 'js', 'bundle_release-7c5cd3ca60.js'),
    protocol: '4.2',
  }),
  '4.2.1.0': Object.freeze({
    filename: 'bundle_release-6476d7123a.js',
    source: path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
      'files', 'js', 'bundle_release-6476d7123a.js'),
    protocol: '4.2',
  }),
});

function clientBundlePath(assetVersion) {
  const entry = CLIENT_BUNDLE_BY_ASSET_VERSION[String(assetVersion || '')];
  return entry ? `/js/${entry.filename}` : null;
}

module.exports = { CLIENT_BUNDLE_BY_ASSET_VERSION, clientBundlePath };
