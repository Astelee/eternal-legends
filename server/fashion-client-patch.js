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

function patchFashionClientBundle(source) {
  const contents = String(source);
  if (FASHION_COMPOSE_REQUESTS.some(({ patched }) => contents.includes(patched))) return contents;
  const matches = FASHION_COMPOSE_REQUESTS.filter(({ request }) => contents.includes(request));
  if (matches.length !== 1) {
    throw new Error(`Expected one supported fashion-engulf request builder, found ${matches.length}`);
  }
  return contents.replace(matches[0].request, matches[0].patched);
}

module.exports = { patchFashionClientBundle };
