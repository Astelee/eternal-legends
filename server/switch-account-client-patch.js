'use strict';

// The native AccountSetting panel already contains btn_account above
// btn_region. Keep it visible in the APK and route its confirmation through
// the web session logout, which revokes the bearer token, clears account
// storage, and reloads into the native login screen.
const ACCOUNT_BUTTON_VISIBLE_ORIGINAL = 'onInit(){this.offEvent(),this.onInitData(),this.addEvent(),this._btn_account.visible=$It.isApp()}';
const ACCOUNT_BUTTON_VISIBLE_PATCHED = 'onInit(){this.offEvent(),this.onInitData(),this.addEvent(),this._btn_account.visible=!0}';
const ACCOUNT_BUTTON_LOGOUT_ORIGINAL = 'if(t)return cn.Instance.emit(Ee.SWITCH_ACCOUNT),void _0.Instance.exit(Hht.LoginSetting)';
const ACCOUNT_BUTTON_LOGOUT_PATCHED = 'if(t)return void(window.__elPerformLogout?window.__elPerformLogout():(_0.Instance.exit(Hht.LoginSetting),cn.Instance.emit(Ee.SWITCH_ACCOUNT)))';

// Legacy login-window switch handler. Keep its existing behavior for clients
// that still expose the older confirmation path.
const SWITCH_ACCOUNT_ORIGINAL = 'onSwitchAccountHandler(){Zr.Instance.Show(null,null,null,B.Instance.GetTranslation("Login.SwitchAccountTip"),null,null,t=>{t&&($It.isAndroid()?(this.clearUserData(),f1.Instance.getChannel().logout(!0)):$It.isIOS()&&f1.Instance.getChannel().logout(!0))})}';
const SWITCH_ACCOUNT_PATCHED = 'onSwitchAccountHandler(){Zr.Instance.Show(null,null,null,B.Instance.GetTranslation("Login.SwitchAccountTip"),null,null,t=>{t&&($It.isAndroid()?(this.clearUserData(),f1.Instance.getChannel().logout(!0),window.location.reload()):$It.isIOS()&&(f1.Instance.getChannel().logout(!0),window.location.reload()))})}';

function replaceAll(contents, original, patched) {
  return contents.includes(original) ? contents.split(original).join(patched) : contents;
}

function patchSwitchAccountClientBundle(source) {
  let contents = String(source);
  contents = replaceAll(contents, ACCOUNT_BUTTON_VISIBLE_ORIGINAL, ACCOUNT_BUTTON_VISIBLE_PATCHED);
  contents = replaceAll(contents, ACCOUNT_BUTTON_LOGOUT_ORIGINAL, ACCOUNT_BUTTON_LOGOUT_PATCHED);
  contents = replaceAll(contents, SWITCH_ACCOUNT_ORIGINAL, SWITCH_ACCOUNT_PATCHED);
  return contents;
}

module.exports = { patchSwitchAccountClientBundle };
