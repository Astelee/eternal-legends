'use strict';

// Guard list order: the equipped guard goes first.
//
// The Guard panel (GuardWnd) builds its left list with
// getGuardListDataArr, which sorts the guards with sortByStatusAndId:
// activated guards first, then by TemplateId. The equipped guard
// (isFight) is not a sort key, so the equipped Scourge Mage (TemplateId
// 4, renamed MagaDex) sits 4th among the 7 activated guards instead of
// at the top, and the player has to scroll to find the guard that is
// actually in battle.
//
// The server cannot fix this by reordering the roster packet (4919):
// the client pre-creates one record per guard template at model init,
// in template order, and the roster handler updates those records in
// place — the Map order never changes. The sort itself has to prefer
// the equipped guard.
//
// This patch adds the isFight key first, keeping the rest of the order
// exactly as it was: equipped first, then activated before
// not-yet-activated, then by TemplateId. The handbook list
// (GuardBookView) has its own sortByStatusAndId — it sorts by
// illustrationStar instead of TemplateId — and is deliberately left
// alone: the book is about collection progress, not the battle guard.

const GUARD_LIST_SORT_BEFORE = 'sortByStatusAndId(t,e){return t.hasActive&&!e.hasActive?-1:!t.hasActive&&e.hasActive?1:t.templateId<e.templateId?-1:t.templateId>e.templateId?1:0}';
const GUARD_LIST_SORT_AFTER = 'sortByStatusAndId(t,e){return t.isFight&&!e.isFight?-1:!t.isFight&&e.isFight?1:t.hasActive&&!e.hasActive?-1:!t.hasActive&&e.hasActive?1:t.templateId<e.templateId?-1:t.templateId>e.templateId?1:0}';

function replaceExactlyOnce(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 1) return source;
  if (beforeCount !== 1) {
    throw new Error(`Expected one ${label} source, found ${beforeCount}`);
  }
  return source.replace(before, after);
}

function patchGuardListClientBundle42(source) {
  return replaceExactlyOnce(
    String(source),
    GUARD_LIST_SORT_BEFORE,
    GUARD_LIST_SORT_AFTER,
    'guard list sortByStatusAndId',
  );
}

module.exports = { patchGuardListClientBundle42 };
