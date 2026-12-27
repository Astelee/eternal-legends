'use strict';

// Hide the gem-socket circles on bag items that cannot receive gems.
//
// The item icon draws four inlay circles (inlayItem1..4) on the right edge
// of every item. For hero equipment the circles show the socketed gems
// (coloured) or an empty socket (dark). But initInlay is also called for
// consumables, medals and other non-equipment in the player bag, and it
// draws the same four circles there - empty, as if the item were waiting
// for gems. Worse, for template items (id == 0) it uses
// templateInfo.Property1 as the number of circles to draw, and Property1
// means something else entirely for those items (a value, a duration in
// seconds, ...), so they always show the full row of circles.
//
// Only hero equipment can receive gems (weapon, headdress, clothes,
// necklace, ring and the two insignia slots - SonTypes 101..108).
// Everything else keeps its inlay circles hidden.
const BAG_GEM_SOCKET_INIT_INLAY_BEFORE = 'initInlay(t){let e,i=1,s=A0.Instance.isFashion(t.templateInfo);if(this.clearInlayItem(),0==t.id){';
const BAG_GEM_SOCKET_INIT_INLAY_AFTER = 'initInlay(t){let e,i=1,s=A0.Instance.isFashion(t.templateInfo);if(this.clearInlayItem(),!(t&&t.templateInfo&&1===t.templateInfo.MasterType&&[101,102,103,104,105,106,107,108].indexOf(t.templateInfo.SonType)>=0))return;if(0==t.id){';

function replaceExactlyOnce(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 1) return source;
  if (beforeCount !== 1) {
    throw new Error(`Expected one ${label} source, found ${beforeCount}`);
  }
  return source.replace(before, after);
}

function patchBagGemSocketClientBundle42(source) {
  return replaceExactlyOnce(
    String(source),
    BAG_GEM_SOCKET_INIT_INLAY_BEFORE,
    BAG_GEM_SOCKET_INIT_INLAY_AFTER,
    'bag gem-socket initInlay',
  );
}

module.exports = { patchBagGemSocketClientBundle42 };
