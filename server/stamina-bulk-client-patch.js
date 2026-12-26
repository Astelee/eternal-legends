'use strict';

const UPDATE_COUNT_START = 'updateCount(){let t=this._info.count,e=t;if(this._info.isWearyItem){';
const UPDATE_VIEW_START = 'updateView(){this.item.info=this._info';
const CONFIRM_START = 'onBtnSureClick(){let t=this._info,e="";';

const UPDATE_COUNT_LOCAL = String.raw`updateCount(){let t=this._info.count,e=t;if(this._info.isWearyItem){let i=Math.max(0,Math.floor(Number(this._info.templateInfo.Property2)||0)),s=Math.max(0,5e3-Math.floor(Number(this.playerInfo.weary)||0)),n=i>0?Math.floor(s/i):0,a=Math.max(0,Math.floor(Number(dJ.Instance.getGoodsNumByTempId(this._info.templateId))||0));t=Math.min(Math.max(0,Math.floor(Number(this._info.count)||0)),a,n),e=t}else if(this._info.isGoldBagItem){let i=eH.GOLD_LIMIT_MAX-qo.Instance.gold.count,s=Math.floor(i/this._info.templateInfo.Property2);t=Math.min(s,t),e=t}this._currCount=t,this._handler&&this._handler.recover(),this._handler=null,this._handler=Laya.Handler.create(this,this.stepperChangeHandler,null,!1),this.stepper.show(1,t,1,9999,e,1,this._handler)}`;
const CONFIRM_GUARD = String.raw`onBtnSureClick(){let t=this._info,e="";if(t&&t.isWearyItem){let i=Math.max(0,Math.floor(Number(t.templateInfo.Property2)||0)),s=Math.max(0,5e3-Math.floor(Number(this.playerInfo.weary)||0)),n=Math.max(0,Math.floor(Number(this._currCount)||0));if(i<=0||n<1||n*i>s)return void a6.Instance.show("This use would exceed the 5,000 stamina limit.")}`;

function patchStaminaBulkClientBundle(source) {
  let contents = String(source);
  if (contents.includes(UPDATE_COUNT_LOCAL) && contents.includes(CONFIRM_GUARD)) return contents;

  const updateCountOccurrences = contents.split(UPDATE_COUNT_START).length - 1;
  if (updateCountOccurrences !== 1) {
    throw new Error(`Expected one bundled bulk-use count handler, found ${updateCountOccurrences}`);
  }
  const start = contents.indexOf(UPDATE_COUNT_START);
  const end = contents.indexOf(UPDATE_VIEW_START, start + UPDATE_COUNT_START.length);
  if (end < 0) throw new Error('Could not find the end of the bundled bulk-use count handler');
  contents = contents.slice(0, start) + UPDATE_COUNT_LOCAL + contents.slice(end);

  const confirmOccurrences = contents.split(CONFIRM_START).length - 1;
  if (confirmOccurrences !== 1) {
    throw new Error(`Expected one bundled bulk-use confirmation handler, found ${confirmOccurrences}`);
  }
  contents = contents.replace(CONFIRM_START, CONFIRM_GUARD);
  if (!contents.includes(UPDATE_COUNT_LOCAL) || !contents.includes(CONFIRM_GUARD)) {
    throw new Error('Stamina bulk-use client patch was not applied');
  }
  return contents;
}

module.exports = { patchStaminaBulkClientBundle };
