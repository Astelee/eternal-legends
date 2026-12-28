'use strict';

const FASHION_COMPOSE_REQUESTS = Object.freeze([
  Object.freeze({
    request: 'static sendFashionCompose(t=!1,e=0){let i=new $q;i.count=e,vZ.Instance.send(Bn.C_FASHION_COMPOSE,i)}',
    patched: 'static sendFashionCompose(t=!1,e=0){let i=new $q;i.count=e;let s=V$.selectedItemInfo;s&&(i.bagType=Number.isFinite(Number(s.bagType))?Number(s.bagType):1,i.bagPos=Number(s.pos)||0,i.composeId=Number(s.templateId)||0,i.composeNum=Number(s.count)||e),vZ.Instance.send(Bn.C_FASHION_COMPOSE,i)}',
  }),
  Object.freeze({
    request: 'static sendFashionCompose(t=!1,e=0){let i=new DQ;i.count=e,U1.Instance.send(Wn.C_FASHION_COMPOSE,i)}',
    patched: 'static sendFashionCompose(t=!1,e=0){let i=new DQ;i.count=e;let s=i3.selectedItemInfo;s&&(i.bagType=Number.isFinite(Number(s.bagType))?Number(s.bagType):1,i.bagPos=Number(s.pos)||0,i.composeId=Number(s.templateId)||0,i.composeNum=Number(s.count)||e),U1.Instance.send(Wn.C_FASHION_COMPOSE,i)}',
  }),
]);

// Bulk engulf ("Engolir Todas"): a new game packet, C_FASHION_COMPOSE_ALL
// (8596, free: 8595 is C_FASHION_SWITCH, 8597 is C_APPELL_EXCHANGE). The
// sender gets a sendFashionComposeAll() next to sendFashionCompose, and the
// fashion panel (i3 in 4.2, V$ in legacy) gets an "Engolir Todas" button
// next to the engulf button. The panel anchors are identical in both
// bundles; only the sender class/message differ.
const FASHION_COMPOSE_ALL_SENDERS = Object.freeze([
  Object.freeze({
    id: 'legacy',
    request: 'static sendFashionSwitch(){let t=new $q;vZ.Instance.send(Bn.C_FASHION_SWITCH,t)}',
    patched: 'static sendFashionComposeAll(){let i=new $q;vZ.Instance.send(8596,i)}static sendFashionSwitch(){let t=new $q;vZ.Instance.send(Bn.C_FASHION_SWITCH,t)}',
    bulkHandler: '__bulkComposeHandler(){iz.sendFashionComposeAll()}',
  }),
  Object.freeze({
    id: '4.2',
    request: 'static sendFashionSwitch(){let t=new DQ;U1.Instance.send(Wn.C_FASHION_SWITCH,t)}',
    patched: 'static sendFashionComposeAll(){let i=new DQ;U1.Instance.send(8596,i)}static sendFashionSwitch(){let t=new DQ;U1.Instance.send(Wn.C_FASHION_SWITCH,t)}',
    bulkHandler: '__bulkComposeHandler(){BQ.sendFashionComposeAll()}',
  }),
]);

const BULK_COMPOSE_INIT_EVENT_REQUEST = 'initEvent(){this.btn_compose.onClick(this,this.__composeHandler),this.btn_detail.onClick(this,this.onBonusDetailBtn),';
const BULK_COMPOSE_INIT_EVENT_PATCHED = 'initEvent(){this.btn_compose.onClick(this,this.__composeHandler),this.btn_detail.onClick(this,this.onBonusDetailBtn),this.__initBulkComposeBtn(),';
const BULK_COMPOSE_REMOVE_EVENT_REQUEST = 'removeEvent(){this.isInited=!1,this.btn_compose.offClick(this,this.__composeHandler),this.btn_detail.offClick(this,this.onBonusDetailBtn),';
const BULK_COMPOSE_REMOVE_EVENT_PATCHED = 'removeEvent(){this.isInited=!1,this.btn_compose.offClick(this,this.__composeHandler),this.btn_detail.offClick(this,this.onBonusDetailBtn),this.btn_bulk&&this.btn_bulk.offClick(this,this.__bulkComposeHandler),';
const BULK_COMPOSE_METHODS_REQUEST = '__composeHandler(t){this.doCompose()}';
// Recreate the exact FairyGUI component used by the existing Engolir button
// so the bulk action inherits its original background, border, font and states.
// Place both controls in one centered horizontal row. The button is created
// once per panel lifetime; its click listener is re-attached on every initEvent.
const BULK_COMPOSE_INIT_METHOD = '__initBulkComposeBtn(){if(!this.btn_bulk||this.btn_bulk.isDisposed){this.btn_bulk=null;let b=null;try{let u=this.btn_compose&&this.btn_compose.resourceURL;u&&(b=fgui.UIPackage.createObjectFromURL(u))}catch(e){}if(!b){try{b=fgui.UIPackage.createObject("Dialog","Btn_2red")}catch(e){}}if(!b){try{b=fgui.UIPackage.createObject("Dialog","Btn_3red")}catch(e){}}if(!b)return;this.btn_bulk=b;b.title="Engolir Todas";b.height=this.btn_compose.height;this.addChild(b)}let g=8,w=this.btn_compose.width,bw=Math.max(w,160),h=this.btn_compose.height;this.btn_bulk.setSize?this.btn_bulk.setSize(bw,h): (this.btn_bulk.width=bw,this.btn_bulk.height=h);let total=w+g+bw,start=Math.max(0,(this.width-total)/2);this.btn_compose.x=start;this.btn_bulk.x=start+w+g;this.btn_bulk.y=this.btn_compose.y;this.btn_bulk.offClick(this,this.__bulkComposeHandler);this.btn_bulk.onClick(this,this.__bulkComposeHandler)}';

function patchFashionClientBundle(source) {
  let contents = String(source);
  if (!FASHION_COMPOSE_REQUESTS.some(({ patched }) => contents.includes(patched))) {
    const matches = FASHION_COMPOSE_REQUESTS.filter(({ request }) => contents.includes(request));
    if (matches.length !== 1) {
      throw new Error(`Expected one supported fashion-engulf request builder, found ${matches.length}`);
    }
    contents = contents.replace(matches[0].request, matches[0].patched);
  }
  if (!contents.includes('sendFashionComposeAll')) {
    const senderMatches = FASHION_COMPOSE_ALL_SENDERS.filter(({ request }) => contents.includes(request));
    // A minimal fragment (the compose-only tests) has no bulk sender and is
    // left alone. A full bundle has exactly one; a bundle with a sender but
    // missing panel anchors is a shape change that must fail loudly.
    if (senderMatches.length === 0) return contents;
    if (senderMatches.length !== 1) {
      throw new Error(`Expected one supported fashion bulk-engulf sender, found ${senderMatches.length}`);
    }
    if (!contents.includes(BULK_COMPOSE_INIT_EVENT_REQUEST)
      || !contents.includes(BULK_COMPOSE_REMOVE_EVENT_REQUEST)
      || !contents.includes(BULK_COMPOSE_METHODS_REQUEST)) {
      throw new Error('Fashion panel is missing the bulk-engulf injection points');
    }
    const sender = senderMatches[0];
    contents = contents.replace(sender.request, sender.patched);
    contents = contents.replace(BULK_COMPOSE_INIT_EVENT_REQUEST, BULK_COMPOSE_INIT_EVENT_PATCHED);
    contents = contents.replace(BULK_COMPOSE_REMOVE_EVENT_REQUEST, BULK_COMPOSE_REMOVE_EVENT_PATCHED);
    contents = contents.replace(BULK_COMPOSE_METHODS_REQUEST,
      BULK_COMPOSE_METHODS_REQUEST + BULK_COMPOSE_INIT_METHOD + sender.bulkHandler);
  }
  return contents;
}

module.exports = { patchFashionClientBundle };
