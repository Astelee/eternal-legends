'use strict';

// Retry the image/atlas fetch in the client's ImageBitmap loader patch
// (Diego, 2 Jan 2027 — the game froze at 5% of the boot loading screen
// with "TypeError: Failed to fetch" and a "TENTAR DE NOVO" button, and the
// retry froze again at the same 5%).
//
// Why: the boot loads its first images/atlases through the ImageBitmap
// loader patch, which fetches each image with a single window.fetch() and
// no retry. Laya's own loader uses XHR (no fetch() anywhere in the Laya
// core lib), so a raw "TypeError: Failed to fetch" can only come from that
// patch — it is the only fetch() in the boot resource path (the other
// fetch, Fa.httpFetch, wraps its errors as "Error: Failed to fetch", not
// the raw TypeError). On Diego's 45–64 KB/s mobile connection a transient
// drop (carrier reset, momentary signal loss) rejects that one fetch, the
// patch falls back to the native Image load — which hits the same dead
// network — and the boot dies at 5% with the error on screen. The
// "TENTAR DE NOVO" button re-runs the same single-shot load, so it fails
// again at the same 5% for the same reason.
//
// The fix retries the fetch itself: up to 5 attempts with exponential
// backoff (1 s, 2 s, 4 s, 8 s — ~15 s of grace for the connection to
// recover) before giving up and letting the existing native fallback run.
// HTTP errors (404/500, deterministic) are NOT retried — only network
// rejections (the fetch promise rejecting) get another attempt. Nothing
// else changes: the blob()/createImageBitmap() steps, the native fallback
// and the loading view's own retry button all keep their behavior; this
// just makes each load attempt survive a short outage instead of dying on
// the first dropped packet.
//
// The anchor is the exact minified function from the 4.2 bundle (verified
// in the live 4.2.1.0 bundle, bundle_release-6476d7123a.js). The legacy
// (4.1.12) bundles do not contain the ImageBitmap loader patch, so this
// fix only applies to the 4.2 chain.

const IMAGE_BITMAP_FETCH_ORIGINAL = 'async function n(t){const e=await window.fetch(t,{credentials:"same-origin"});if(!e.ok)throw new Error("HTTP "+e.status);const i=await e.blob();return window.createImageBitmap(i,{premultiplyAlpha:"premultiply"})}';
const IMAGE_BITMAP_FETCH_PATCHED = 'async function n(t){let e=null;for(let r=0;r<5;r++){let o=null;try{o=await window.fetch(t,{credentials:"same-origin"})}catch(c){if(r>=4)throw c;await new Promise(function(s){setTimeout(s,1000*Math.pow(2,r))});continue}if(!o.ok)throw new Error("HTTP "+o.status);e=o;break}const i=await e.blob();return window.createImageBitmap(i,{premultiplyAlpha:"premultiply"})}';

function patchImageBitmapFetchRetryClientBundle(source) {
  const contents = String(source);
  if (contents.includes(IMAGE_BITMAP_FETCH_PATCHED)) return contents;
  if (!contents.includes(IMAGE_BITMAP_FETCH_ORIGINAL)) {
    throw new Error('Could not find the ImageBitmap fetch loader in the client bundle');
  }
  return contents.split(IMAGE_BITMAP_FETCH_ORIGINAL).join(IMAGE_BITMAP_FETCH_PATCHED);
}

module.exports = {
  patchImageBitmapFetchRetryClientBundle,
  IMAGE_BITMAP_FETCH_ORIGINAL,
  IMAGE_BITMAP_FETCH_PATCHED,
};
