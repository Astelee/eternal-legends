'use strict';

const RARE_WEAPON_DEFAULTS = 'getDefaultRareWeapon(){return I_t.Instance.getConfigMap("t_s_rareweapontemplate").defaultDatas}';
const GUARDED_RARE_WEAPON_DEFAULTS = 'getDefaultRareWeapon(){const t=I_t.Instance.getConfigMap("t_s_rareweapontemplate");return t&&Array.isArray(t.defaultDatas)?t.defaultDatas:[]}';
const BLOCKING_DISPATCHER = 'dispatchMsg(){for(this._isBlock=!0;this._msgs.length;){let t=this._msgs.shift(),e=this._msgs.shift();if(this.dispatchEvent(t,e),Laya.stage.getTimeFromFrameStart()>this.timeout)return void Laya.timer.frameOnce(1,this,this.dispatchMsg)}this._isBlock=!1}';
const RECOVERING_DISPATCHER = 'dispatchMsg(){this._isBlock=!0;try{for(;this._msgs.length;){let t=this._msgs.shift(),e=this._msgs.shift();try{this.dispatchEvent(t,e)}catch(error){console.error("[local client packet handler]",error)}if(Laya.stage.getTimeFromFrameStart()>this.timeout)return void Laya.timer.frameOnce(1,this,this.dispatchMsg)}}finally{this._isBlock=!1}}';
const PROFILE_RETURN_TO_LOGIN = 'onBackToLogin(){Kr.Instance.Show(Kr.SIMPLE_ALERT,null,B.Instance.GetTranslation("public.prompt"),B.Instance.GetTranslation("PersonalCenter.userInfo1"),B.Instance.GetTranslation("public.confirm"),B.Instance.GetTranslation("public.cancel1"),(function(t){t&&(Kr.Instance.Hide(),QQ.Instance.open(Ent.Waiting),nZ.Instance.getChannel().logout())}))}';
// Keep the game's confirmation dialog, then restart the browser-hosted Laya
// client so it boots back to the realm/start screen.
const PROFILE_RETURN_TO_REALM_PICKER = 'onBackToLogin(){Kr.Instance.Show(Kr.SIMPLE_ALERT,null,B.Instance.GetTranslation("public.prompt"),B.Instance.GetTranslation("PersonalCenter.userInfo1"),B.Instance.GetTranslation("public.confirm"),B.Instance.GetTranslation("public.cancel1"),(function(t){t&&(Kr.Instance.Hide(),window.location.reload())}))}';
const UNSAFE_TD_ANALYTICS_LOGOUT = 'TDAnalytics.logout(),this.tdAnalyticsInit=!1';
const GUARDED_TD_ANALYTICS_LOGOUT = 'this.tdAnalyticsInit&&"undefined"!=typeof TDAnalytics&&"function"==typeof TDAnalytics.logout&&TDAnalytics.logout(),this.tdAnalyticsInit=!1';

function replaceOne(contents, before, after, label) {
  const occurrences = contents.split(before).length - 1;
  if (occurrences !== 1) throw new Error(`Expected one ${label}, found ${occurrences}`);
  return contents.replace(before, after);
}

function patchLoginDispatchRecoveryBundle(source) {
  let contents = String(source);

  if (contents.includes(PROFILE_RETURN_TO_LOGIN)) {
    contents = replaceOne(contents, PROFILE_RETURN_TO_LOGIN, PROFILE_RETURN_TO_REALM_PICKER,
      'profile return-to-login realm picker action');
  } else {
    const count = contents.split(PROFILE_RETURN_TO_REALM_PICKER).length - 1;
    if (count !== 1) throw new Error(`Expected one patched profile return-to-login action, found ${count}`);
  }

  if (contents.includes(UNSAFE_TD_ANALYTICS_LOGOUT)) {
    // The guarded replacement intentionally contains the original call. Hide
    // already-patched occurrences while replacing only remaining unsafe calls.
    const marker = '\u0000LOCAL_GUARDED_TD_LOGOUT\u0000';
    contents = contents.split(GUARDED_TD_ANALYTICS_LOGOUT).join(marker)
      .split(UNSAFE_TD_ANALYTICS_LOGOUT).join(GUARDED_TD_ANALYTICS_LOGOUT)
      .split(marker).join(GUARDED_TD_ANALYTICS_LOGOUT);
  } else if (!contents.includes(GUARDED_TD_ANALYTICS_LOGOUT)) {
    throw new Error('Expected the optional TDAnalytics logout call in the client bundle');
  }

  if (contents.includes(BLOCKING_DISPATCHER)) {
    contents = replaceOne(contents, BLOCKING_DISPATCHER, RECOVERING_DISPATCHER,
      'client packet dispatcher');
  } else {
    const count = contents.split(RECOVERING_DISPATCHER).length - 1;
    if (count !== 1) throw new Error(`Expected one patched client packet dispatcher, found ${count}`);
  }

  if (contents.includes(RARE_WEAPON_DEFAULTS)) {
    contents = replaceOne(contents, RARE_WEAPON_DEFAULTS, GUARDED_RARE_WEAPON_DEFAULTS,
      'rare-weapon startup defaults getter');
  } else {
    const count = contents.split(GUARDED_RARE_WEAPON_DEFAULTS).length - 1;
    if (count !== 1) throw new Error(`Expected one patched rare-weapon defaults getter, found ${count}`);
  }

  return contents;
}

module.exports = { patchLoginDispatchRecoveryBundle };
