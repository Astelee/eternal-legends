'use strict';

const MAP_BUTTON_METHOD_START = 'showMapBtn(){';
const MAP_BUTTON_METHOD_END = 'showMainToolBar(){';
const MAP_BUTTON_METHOD_PREFIX = 'showMapBtn(){switch(this.showUserInfoCtrl.selectedIndex=1,f_t.isWxMiniGame()&&(this.blank.width=this._wxBlankWidth,this.blank.height=this._wxBlankHeight),s6.Instance.currentType){';
const MAP_BUTTON_METHOD_PREFIX_4_2 = 'showMapBtn(){switch(this.showUserInfoCtrl.selectedIndex=1,$It.isWxMiniGame()&&(this.blank.width=this._wxBlankWidth,this.blank.height=this._wxBlankHeight),f7.Instance.currentType){';
const GUARDED_MAP_BUTTON_METHOD_PREFIX = 'showMapBtn(){if(!this.showMapCtrl)return;switch(this.showUserInfoCtrl&&(this.showUserInfoCtrl.selectedIndex=1),f_t.isWxMiniGame()&&this.blank&&(this.blank.width=this._wxBlankWidth,this.blank.height=this._wxBlankHeight),s6.Instance.currentType){';
const GUARDED_MAP_BUTTON_METHOD_PREFIX_4_2 = 'showMapBtn(){if(!this.showMapCtrl)return;switch(this.showUserInfoCtrl&&(this.showUserInfoCtrl.selectedIndex=1),$It.isWxMiniGame()&&this.blank&&(this.blank.width=this._wxBlankWidth,this.blank.height=this._wxBlankHeight),f7.Instance.currentType){';
const ORIGINAL_MAP_BUTTON_PREFIXES = [MAP_BUTTON_METHOD_PREFIX, MAP_BUTTON_METHOD_PREFIX_4_2];
const GUARDED_MAP_BUTTON_PREFIXES = [GUARDED_MAP_BUTTON_METHOD_PREFIX, GUARDED_MAP_BUTTON_METHOD_PREFIX_4_2];
const TOOLBAR_METHOD_PREFIX = 'static setMainToolBarBtn(t,e,i=null,s=0,n=1){s=Number(s),n=Number(n);let a=GM.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;';
const TOOLBAR_METHOD_PREFIX_4_2 = 'static setMainToolBarBtn(t,e,i=null,s=0,n=1){s=Number(s),n=Number(n);let a=gG.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;';
const GUARDED_TOOLBAR_METHOD_PREFIX = 'static setMainToolBarBtn(t,e,i=null,s=0,n=1){s=Number(s),n=Number(n);let a=GM.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;if(!a||!a.model)return void BL.execFunc(t,e);';
const GUARDED_TOOLBAR_METHOD_PREFIX_4_2 = 'static setMainToolBarBtn(t,e,i=null,s=0,n=1){s=Number(s),n=Number(n);let a=gG.Instance.getMainToolBar(),r=i&&""!=i?i.split("_"):null;if(!r)return;if(!a||!a.model)return void BL.execFunc(t,e);';
const TOOLBAR_METHOD_PREFIXES = [TOOLBAR_METHOD_PREFIX, TOOLBAR_METHOD_PREFIX_4_2];
const GUARDED_TOOLBAR_METHOD_PREFIXES = [GUARDED_TOOLBAR_METHOD_PREFIX, GUARDED_TOOLBAR_METHOD_PREFIX_4_2];

function replaceOne(contents, before, after, label) {
  const occurrences = contents.split(before).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one ${label}, found ${occurrences}`);
  }
  return contents.replace(before, after);
}

function patchMapUiButtonBundle(source) {
  let contents = String(source);
  const toolbarStart = contents.indexOf('static setMainToolBarBtn(');
  const toolbarEnd = contents.indexOf('static playBtnEffect(', toolbarStart);
  if (toolbarStart >= 0 && toolbarEnd > toolbarStart) {
    const toolbarMethod = contents.slice(toolbarStart, toolbarEnd);
    if (!toolbarMethod.includes('if(!a||!a.model)return void BL.execFunc(t,e);')) {
      const readyGate = 'if(!r)return;';
      const gateIndex = toolbarMethod.indexOf(readyGate);
      if (gateIndex < 0) {
        throw new Error('The bundled main-toolbar unlock updater changed; refusing an unsafe patch');
      }
      const insertAt = gateIndex + readyGate.length;
      const guardedToolbar = `${toolbarMethod.slice(0, insertAt)}if(!a||!a.model)return void BL.execFunc(t,e);${toolbarMethod.slice(insertAt)}`;
      contents = `${contents.slice(0, toolbarStart)}${guardedToolbar}${contents.slice(toolbarEnd)}`;
    }
  }

  const methodStart = contents.indexOf(MAP_BUTTON_METHOD_START);
  const methodEnd = contents.indexOf(MAP_BUTTON_METHOD_END, methodStart);
  if (methodStart < 0 || methodEnd < 0) {
    throw new Error('Expected the bundled home map-button method');
  }

  const method = contents.slice(methodStart, methodEnd);
  if (method.includes('if(!this.showMapCtrl)return;')) {
    if (GUARDED_MAP_BUTTON_PREFIXES.filter((prefix) => method.startsWith(prefix)).length !== 1) {
      throw new Error('The guarded home map-button method changed; refusing an unsafe patch');
    }
    return contents;
  }
  if (!ORIGINAL_MAP_BUTTON_PREFIXES.some((prefix) => method.startsWith(prefix))) {
    throw new Error('The bundled home map-button method changed; refusing an unsafe patch');
  }

  const guardedMethod = method
    .replace(MAP_BUTTON_METHOD_START, 'showMapBtn(){if(!this.showMapCtrl)return;')
    .replaceAll('this.showUserInfoCtrl.selectedIndex=0',
      'this.showUserInfoCtrl&&(this.showUserInfoCtrl.selectedIndex=0)')
    .replaceAll('this.showUserInfoCtrl.selectedIndex=1',
      'this.showUserInfoCtrl&&(this.showUserInfoCtrl.selectedIndex=1)')
    .replaceAll('f_t.isWxMiniGame()&&(this.blank.width=',
      'f_t.isWxMiniGame()&&this.blank&&(this.blank.width=')
    .replaceAll('$It.isWxMiniGame()&&(this.blank.width=',
      '$It.isWxMiniGame()&&this.blank&&(this.blank.width=');

  return `${contents.slice(0, methodStart)}${guardedMethod}${contents.slice(methodEnd)}`;
}

function patchMapUiStartupBundle(source) {
  let contents = String(source);
  const guardedToolbarOccurrences = GUARDED_TOOLBAR_METHOD_PREFIXES
    .reduce((count, prefix) => count + contents.split(prefix).length - 1, 0);
  const withoutGuardedToolbarPrefixes = GUARDED_TOOLBAR_METHOD_PREFIXES
    .reduce((value, prefix) => value.replaceAll(prefix, ''), contents);
  const unguardedToolbarOccurrences = TOOLBAR_METHOD_PREFIXES
    .reduce((count, prefix) => count + withoutGuardedToolbarPrefixes.split(prefix).length - 1, 0);
  if (guardedToolbarOccurrences > 0) {
    if (guardedToolbarOccurrences !== 1 || unguardedToolbarOccurrences !== 0) {
      throw new Error('Found mixed or duplicate main-toolbar unlock updaters');
    }
  } else {
    const unguardedPrefix = TOOLBAR_METHOD_PREFIXES.find((prefix) => withoutGuardedToolbarPrefixes.includes(prefix));
    if (!unguardedPrefix || unguardedToolbarOccurrences !== 1) {
      throw new Error(`Expected one main-toolbar unlock updater, found ${unguardedToolbarOccurrences}`);
    }
    const guardedPrefix = unguardedPrefix === TOOLBAR_METHOD_PREFIX_4_2
      ? GUARDED_TOOLBAR_METHOD_PREFIX_4_2
      : GUARDED_TOOLBAR_METHOD_PREFIX;
    contents = replaceOne(contents, unguardedPrefix, guardedPrefix, 'main-toolbar unlock updater');
  }

  return patchMapUiButtonBundle(contents);
}

module.exports = { patchMapUiButtonBundle, patchMapUiStartupBundle };
