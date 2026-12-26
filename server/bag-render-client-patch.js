'use strict';

const PLAYER_BAG_DELETE_HANDLER = '__bagItemDeleteHandler(t){this.updateItemlist();for(let e of t)this.list.removeSelection(e.pos)}';
const PLAYER_BAG_DELETE_HANDLER_WITH_REFRESH = '__bagItemDeleteHandler(t){this.updateItemlist();for(let e of t){this.list.removeSelection(e.pos);let i=this.list.itemIndexToChildIndex(e.pos);if(i>=0){let s=this.list.getChildAt(i);s&&(s.info=null,s.state=e.pos<this.bagLimit?_q.Empty:_q.Lock)}}this.list.refreshVirtualList()}';
const SPLIT_BAG_DELETE_HANDLER = '__bagItemDeleteHandler(t){this.updateItemlist();for(let e of t)e.pos>this._bagTotalNum/2-1?this.listCom.list1.removeSelection(e.pos-this._bagTotalNum/2):this.listCom.list0.removeSelection(e.pos)}';
const SPLIT_BAG_DELETE_HANDLER_WITH_REFRESH = '__bagItemDeleteHandler(t){this.updateItemlist();for(let e of t){let i=e.pos>this._bagTotalNum/2-1?this.listCom.list1:this.listCom.list0,n=e.pos>this._bagTotalNum/2-1?e.pos-this._bagTotalNum/2:e.pos;i.removeSelection(n);let a=i.itemIndexToChildIndex(n);if(a>=0){let r=i.getChildAt(a);r&&(r.info=null,r.state=e.pos<this.bagLimit?_q.Empty:_q.Lock)}}this.listCom.list0.refreshVirtualList();this.listCom.list1.refreshVirtualList()}';
const BAG_REFRESH = 'refreshBagList(){y_t.yyz("刷新背包物品！"),this.updateItemlist()}';
const BAG_REFRESH_WITH_INVALIDATION = 'refreshBagList(){y_t.yyz("刷新背包物品！"),this.updateItemlist(),this.list&&this.list.refreshVirtualList(),this.listCom&&(this.listCom.list0.refreshVirtualList(),this.listCom.list1.refreshVirtualList())}';

function replaceExactlyOnce(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 1) return source;
  if (beforeCount !== 1) {
    throw new Error(`Expected one ${label} source, found ${beforeCount}`);
  }
  return source.replace(before, after);
}

function replaceExactlyTwice(source, before, after, label) {
  const beforeCount = source.split(before).length - 1;
  const afterCount = source.split(after).length - 1;
  if (beforeCount === 0 && afterCount === 2) return source;
  if (beforeCount !== 2) {
    throw new Error(`Expected two ${label} sources, found ${beforeCount}`);
  }
  return source.replaceAll(before, after);
}

function patchBagRenderClientBundle(source) {
  let contents = String(source);
  // Keep the bag data refresh and the rendered empty-cell state in sync. The
  // list length stays constant when an item is deleted, so force the visible
  // cells to reset their item and Empty/Lock state before redrawing.
  contents = replaceExactlyOnce(contents, PLAYER_BAG_DELETE_HANDLER,
    PLAYER_BAG_DELETE_HANDLER_WITH_REFRESH, 'player bag delete handler');
  contents = replaceExactlyOnce(contents, SPLIT_BAG_DELETE_HANDLER,
    SPLIT_BAG_DELETE_HANDLER_WITH_REFRESH, 'split bag delete handler');
  contents = replaceExactlyTwice(contents, BAG_REFRESH,
    BAG_REFRESH_WITH_INVALIDATION, 'bag refresh');
  return contents;
}

module.exports = { patchBagRenderClientBundle };
