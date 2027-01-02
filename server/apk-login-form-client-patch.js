'use strict';

// Native FairyGUI login controls only. Never inject DOM/HTML over the game.
// The platform value remains 1 internally, but both its label and input are
// hidden. A second button is cloned from the game's own login button so it
// inherits the exact skin, fonts, states and animations.

const API_BASE_URL = 'https://eternal-legends-production.up.railway.app';

const SCENE_ORIGINAL = 'n.isDebug?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';
const SCENE_PATCHED = '(n.isDebug||!e||!e.user)?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';

const DEBUG_LOGIN_INIT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.loginGame)}';
const DEBUG_LOGIN_INIT_PATCHED = 'this.ITextPlatfrom.text="1",this.ITextPlatfrom.visible=!1,window.__elInstallNativeRegisterButton(this),this.btnEnterGame.onClick(this,this.loginGame)}';

// The first screen (LoginWnd / LoginWndOS, server selection) has its own
// buttons: btnLoginGame ("Logar", the platform channel login) and
// btnEnterGame ("Começar Jogo"). The register button and the Plataforma
// rename must be installed here too — the DebugLogin hook alone never
// touches this window. The anchor is the Login windows' addEvent; the
// DebugLogin wires btnEnterGame to loginGame instead, so it cannot match.
const LOGIN_WND_ADD_EVENT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.onEnterGame),this.btnLoginGame.onClick(this,this.onLoginGame)';
const LOGIN_WND_ADD_EVENT_PATCHED = 'this.btnEnterGame.onClick(this,this.onEnterGame),this.btnLoginGame.onClick(this,this.onLoginGame),window.__elHidePlatformLabel(this)';

const NATIVE_REGISTER_INSTALL = `(function(){
if(window.__elNativeRegisterInstalled)return;
window.__elNativeRegisterInstalled=true;
// Shared native-button creation (four fallback paths). The FairyGUI
// GButton constructor method the old code tried does not exist, so it is
// never used here.
window.__elCreateButtonFrom=function(base){
var button=null,method="";
try{var url=base.resourceURL;if(url){button=fgui.UIPackage.createObjectFromURL(url);if(button)method="createObjectFromURL"}}catch(e){}
if(!button){try{var pi=base.packageItem;if(pi&&pi.owner&&pi.owner.name&&pi.name){button=fgui.UIPackage.createObject(pi.owner.name,pi.name);if(button)method="createObject(pkg,res)"}}catch(e2){}}
if(!button){try{var pi2=base.packageItem;if(pi2&&pi2.owner&&pi2.owner.id){var pkg=fgui.UIPackage.getById(pi2.owner.id);if(pkg&&pkg.createObject){button=pkg.createObject(pi2.name);if(button)method="pkg.createObject"}}}catch(e3){}}
if(!button){try{if(window.fgui&&fgui.GButton&&base.packageItem){var g=new fgui.GButton();g.packageItem=base.packageItem;g.constructFromResource();button=g;method="new GButton+skin"}}catch(e4){button=null}}
// Path 5: the base button has no packageItem/resourceURL at all (the
// LoginWnd "Logar" button is built at runtime, so all four paths above
// fail). Create a fresh button from the Login package by component name
// instead — LoginAccountBtn is the "Logar" account button, Btn_Enter the
// "Enter Game" button, Btn_Common a generic fallback. Order the
// candidates by which base we are cloning so the new button matches.
if(!button){try{var names=["Btn_Common","Btn_Enter","LoginAccountBtn"];for(var i=0;i<names.length&&!button;i++){try{var b=fgui.UIPackage.createObject("Login",names[i]);if(b){button=b;method="createObject(Login,"+names[i]+")"}}catch(e5){}}}catch(e6){}}
return button?{button:button,method:method}:null;
};
var report=function(source,status,detail){try{window.__elRegisterButtonStatus=status;window.__elRegisterButtonError=detail||"";try{if(window.fetch){window.fetch("${API_BASE_URL}/clientlog",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({source:source,status:status,detail:detail||""})}).catch(function(){})}}catch(e2){}}catch(e){}};
var placeBeside=function(w,base,button){
var gap=8;
// The buttons may not be laid out yet when addEvent runs. A zero size
// made both buttons invisible in build 90, so fall back to the
// window's button row size — and a FUI design size (the "Logar" button
// reads 1178x189 before layout) is just as wrong: splitting it made a
// 585x189 "Criar conta", the giant button Diego kept seeing. So any
// size larger than the real button row is treated as "not laid out
// yet" and falls back to the row size too.
var originalWidth=base.width,originalX=base.x,originalY=base.y,height=base.height;
if(!originalWidth||originalWidth<=0||originalWidth>600){originalWidth=440}
if(!height||height<=0||height>100){height=64}
var buttonWidth=Math.max(110,Math.floor((originalWidth-gap)/2));
// The base is the game's own button, so setSize shrinks it normally.
base.setSize?base.setSize(buttonWidth,height):(base.width=buttonWidth,base.height=height);
// The new button is a package component whose visual ignores setSize
// (its background image keeps the FUI size and stays giant). Shrink
// the whole button — visual included — with scale instead. The
// component's logical width can be far smaller than its visual: a
// background child may overflow it, so measure the full content
// extent (the button plus every child) and scale that to the split
// size. Applied unconditionally — the build-91 guard
// (scaleX!==undefined) let the giant LoginAccountBtn slip through
// the setSize fallback, which never shrinks its image.
var natW=button.width||0,natH=button.height||0;
try{for(var ci=0;ci<(button.numChildren||0);ci++){var ch=button.getChildAt(ci);if(ch){var cw=(ch.x||0)+(ch.width||0),chh=(ch.y||0)+(ch.height||0);if(cw>natW)natW=cw;if(chh>natH)natH=chh}}}catch(e){}
if(!natW||natW<=0)natW=buttonWidth;
if(!natH||natH<=0)natH=height;
try{button.scaleX=buttonWidth/natW;button.scaleY=height/natH;}catch(e2){}
if(button.setSize)button.setSize(buttonWidth,height);
button.width=buttonWidth;button.height=height;
try{window.__elRegisterButtonScale=buttonWidth+"/"+natW+"x"+height+"/"+natH}catch(e3){}
base.x=originalX;button.x=originalX+buttonWidth+gap;button.y=originalY;
(base.parent||w.contentPane||w).addChild(button);
return buttonWidth;
};
window.__elHidePlatformLabel=function(root){try{var isLabel=function(node){try{return !!node&&typeof node.text==="string"&&node.text.replace(/<[^>]*>/g,"").trim()==="Plataforma"}catch(e){return false}};for(var k=0;k<(root.numChildren||0);k++){var child=root.getChildAt(k);if(!child)continue;if(child.name==="platformTxt"||child.name==="platformLabel"||child.name==="platformTitle"||isLabel(child)){child.visible=false}if(child.numChildren)window.__elHidePlatformLabel(child)}try{var input=root.ITextPlatfrom,p=input&&input.parent;if(input)input.visible=false;if(p){for(var j=0;j<(p.numChildren||0);j++){var sib=p.getChildAt(j);if(sib&&sib!==input&&isLabel(sib))sib.visible=false}}}catch(e2){}}catch(e){}};
window.__elInstallNativeRegisterButton=function(w){try{if(!w){report("register-button-debuglogin","no-window","DebugLogin window missing");return}window.__elHidePlatformLabel(w);var target=w.btnEnterGame||w.btnLoginGame;if(!target||target.isDisposed){report("register-button-debuglogin","no-target","DebugLogin login button missing");return}var old=w.__elRegisterButtonDebugLogin;if(old&&!old.isDisposed){report("register-button-debuglogin","already-installed","");return}var created=window.__elCreateButtonFrom(target);if(!created){report("register-button-debuglogin","create-failed","could not clone DebugLogin login button");return}var button=created.button;w.__elRegisterButtonDebugLogin=button;button.title="Criar conta";button.enabled=true;placeBeside(w,target,button);w.__elRegisterClickDebugLogin=function(){try{if(typeof w.loginGame==="function")w.loginGame();else report("register-button-debuglogin","click-no-handler","loginGame is unavailable")}catch(e){report("register-button-debuglogin","click-error",String(e&&e.message||e))}};button.onClick(w,w.__elRegisterClickDebugLogin);report("register-button-debuglogin","installed",created.method+" target="+(target.name||"btnEnterGame")+" size="+button.width+"x"+button.height)}catch(e){report("register-button-debuglogin","error",String(e&&e.message||e))}};
window.__elInstallLoginWndRegisterButton=function(w,openDebugLogin){try{if(!w){report("register-button-loginwnd","no-window","no LoginWnd window");return}var target=null;if(w.btnLoginGame&&!w.btnLoginGame.isDisposed&&w.btnLoginGame.visible!==false){target=w.btnLoginGame}else if(w.btnEnterGame&&!w.btnEnterGame.isDisposed){target=w.btnEnterGame}if(!target){report("register-button-loginwnd","no-window","no btnLoginGame or btnEnterGame");return}var old=w.__elRegisterButtonLoginWnd;if(old&&!old.isDisposed){old.offClick(w,w.__elRegisterClickLoginWnd);old.dispose()}
// Create the button from btnEnterGame, which is a real FUI button with a
// packageItem, so the clone is a proper button with the right skin and
// size. The runtime-built "Logar" button (btnLoginGame) has no
// packageItem, so cloning from it falls through to the component-name
// path, which produced a giant unclickable panel. Position the new
// button beside the target ("Logar" when present).
var source=(w.btnEnterGame&&!w.btnEnterGame.isDisposed)?w.btnEnterGame:target;
var created=window.__elCreateButtonFrom(source);
if(!created){report("register-button-loginwnd","create-failed","all button creation paths failed source="+(source&&source.name||"?")+" hasResourceURL="+!!(source&&source.resourceURL)+" hasPackageItem="+!!(source&&source.packageItem));return}var button=created.button;w.__elRegisterButtonLoginWnd=button;button.title="Criar conta";button.enabled=true;
// Place the button NOW, synchronously. Build 94 placed it only on a
// deferred timer and the button never appeared on the live client —
// the timer either never fired on the login screen or the window was
// already disposed by the time it ran. The size cap in placeBeside
// (any FUI design size falls back to the 440x64 row) guarantees this
// immediate placement can never come out giant, so it is safe to
// place right away. A second placement after the layout runs refines
// the size and position to the real on-screen row.
var place=function(){try{if(w.isDisposed||target.isDisposed||button.isDisposed)return;placeBeside(w,target,button);report("register-button-loginwnd","installed",created.method+" source="+(source===w.btnEnterGame?"btnEnterGame":"btnLoginGame")+" target="+(target===w.btnLoginGame?"btnLoginGame":"btnEnterGame")+" scale="+(window.__elRegisterButtonScale||"?")+" btnSize="+button.width+"x"+button.height);}catch(e){report("register-button-loginwnd","place-error",String(e&&e.message||e))}};
place();
try{if(typeof Laya!=="undefined"&&Laya.timer&&Laya.timer.once){Laya.timer.once(300,w,place)}else{setTimeout(place,300)}}catch(e){}w.__elRegisterClickLoginWnd=function(){try{if(typeof openDebugLogin==="function")openDebugLogin();}catch(e){try{Va.Instance.show("Não foi possível abrir a tela de cadastro.")}catch(e2){}}};button.onClick(w,w.__elRegisterClickLoginWnd);
// Rename the "Plataforma" label to the Eternal Legends name on this window.
var renamed=0;var rename=function(root){try{for(var k=0;k<(root.numChildren||0);k++){var child=root.getChildAt(k);if(!child)continue;try{if(typeof child.text==="string"&&child.text.replace(/<[^>]*>/g,"").trim()==="Plataforma"){child.text="Eternal Legends";renamed++}}catch(e){}if(child&&child.numChildren)rename(child)}}catch(e){}};try{rename(w)}catch(e){}report("register-button-loginwnd","platform-renamed","renamed="+renamed);}catch(e){report("register-button-loginwnd","error",String(e&&e.message||e))}};
})();`;

const LOGIN_GAME_ORIGINAL = 'let a=new Object;a.user=s,a.isDebug=!0,a.isMobile=!1,a.isWan=!1,_0.Instance.open(Hht.Login,a)';
const LOGIN_GAME_PATCHED = 'let a=new Object;a.user=s,a.isDebug=!0,a.isMobile=!1,a.isWan=!1,this.btnEnterGame.enabled=!1,(function(self){var doLogin=function(){return window.fetch("https://eternal-legends-production.up.railway.app/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:e,password:i}),credentials:"include"}).then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,j:j}})}).then(function(x){if(x.ok&&x.j&&x.j.token){_0.Instance.open(Hht.Login,a);return}if(x.status===401){return window.fetch("https://eternal-legends-production.up.railway.app/api/auth/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:e,password:i}),credentials:"include"}).then(function(rr){return rr.json().then(function(rj){return{ok:rr.ok,status:rr.status,j:rj}})}).then(function(y){if(y.ok){return doLogin()}var m="Conta ou senha incorreta.";if(y.j&&y.j.error)m=y.j.error;try{Va.Instance.show(m)}catch(_){}self.btnEnterGame.enabled=true})}var m="Conta ou senha incorreta.";if(x.status&&401!==x.status)m="Não foi possível conectar. Verifique sua conexão.";try{Va.Instance.show(m)}catch(_){}self.btnEnterGame.enabled=true})};doLogin().catch(function(){try{Va.Instance.show("Não foi possível conectar. Verifique sua conexão.")}catch(_){}self.btnEnterGame.enabled=true})})(this)';

function countOccurrences(contents, needle) {
  let count = 0;
  let index = -1;
  while ((index = contents.indexOf(needle, index + 1)) !== -1) count += 1;
  return count;
}

function patchApkLoginFormClientBundle(source) {
  const contents = String(source);
  if (contents.includes(LOGIN_GAME_PATCHED)
    && contents.includes(DEBUG_LOGIN_INIT_PATCHED)
    && contents.includes(LOGIN_WND_ADD_EVENT_PATCHED)
    && contents.startsWith(NATIVE_REGISTER_INSTALL)) return contents;
  if (countOccurrences(contents, SCENE_ORIGINAL) !== 1) {
    throw new Error('Could not find the login scene entry in the client bundle');
  }
  if (countOccurrences(contents, DEBUG_LOGIN_INIT_ORIGINAL) !== 1) {
    throw new Error('Could not find DebugLogin form initialization');
  }
  if (countOccurrences(contents, LOGIN_GAME_ORIGINAL) !== 1) {
    throw new Error('Could not find DebugLogin loginGame in the client bundle');
  }
  if (countOccurrences(contents, LOGIN_WND_ADD_EVENT_ORIGINAL) !== 2) {
    throw new Error('Could not find the two Login window addEvent initializations');
  }
  let patched = contents.split(SCENE_ORIGINAL).join(SCENE_PATCHED);
  patched = patched.split(DEBUG_LOGIN_INIT_ORIGINAL).join(DEBUG_LOGIN_INIT_PATCHED);
  patched = patched.split(LOGIN_GAME_ORIGINAL).join(LOGIN_GAME_PATCHED);
  patched = patched.split(LOGIN_WND_ADD_EVENT_ORIGINAL).join(LOGIN_WND_ADD_EVENT_PATCHED);
  return NATIVE_REGISTER_INSTALL + patched;
}

module.exports = {
  patchApkLoginFormClientBundle,
  API_BASE_URL,
  SCENE_ORIGINAL,
  SCENE_PATCHED,
  DEBUG_LOGIN_INIT_ORIGINAL,
  DEBUG_LOGIN_INIT_PATCHED,
  LOGIN_WND_ADD_EVENT_ORIGINAL,
  LOGIN_WND_ADD_EVENT_PATCHED,
  NATIVE_REGISTER_INSTALL,
  LOGIN_GAME_ORIGINAL,
  LOGIN_GAME_PATCHED,
};
