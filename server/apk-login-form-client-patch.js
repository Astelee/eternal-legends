'use strict';

// Native FairyGUI account-registration form. Reuses the three existing input rows
// (platform, account, password) for account name, password and confirmation.
// No extra floating button or decorative background is injected.

const API_BASE_URL = 'https://eternal-legends-production.up.railway.app';

const SCENE_ORIGINAL = 'n.isDebug?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';
const SCENE_PATCHED = '(n.isDebug||!e||!e.user)?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';

const DEBUG_LOGIN_INIT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.loginGame)}';
const DEBUG_LOGIN_INIT_PATCHED = 'window.__elInstallAccountRegisterForm(this)}';

// The first screen (LoginWnd / LoginWndOS, server selection) has its own
// buttons: btnLoginGame ("Logar", the platform channel login) and
// btnEnterGame ("Começar Jogo"). The register button and the Plataforma
// rename must be installed here too — the DebugLogin hook alone never
// touches this window. The anchor is the Login windows' addEvent; the
// DebugLogin wires btnEnterGame to loginGame instead, so it cannot match.
const LOGIN_WND_ADD_EVENT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.onEnterGame),this.btnLoginGame.onClick(this,this.onLoginGame)';
const LOGIN_WND_ADD_EVENT_PATCHED = LOGIN_WND_ADD_EVENT_ORIGINAL;

const NATIVE_REGISTER_INSTALL = "(function(){\nif(window.__elAccountRegisterFormInstalled)return;\nwindow.__elAccountRegisterFormInstalled=true;\nvar api=\"https://eternal-legends-production.up.railway.app\";\nvar show=function(message){try{Va.Instance.show(message)}catch(e){try{alert(message)}catch(e2){}}};\nvar renameLabel=function(input,oldText,newText){try{var p=input&&input.parent;if(!p)return;for(var i=0;i<(p.numChildren||0);i++){var c=p.getChildAt(i);if(c&&typeof c.text===\"string\"&&c.text.replace(/<[^>]*>/g,\"\").trim()===oldText)c.text=newText}}catch(e){}};\nwindow.__elInstallAccountRegisterForm=function(w){\ntry{\nif(!w||!w.ITextPlatfrom||!w.ITextAccount||!w.ITextPassword||!w.btnEnterGame){show(\"Não foi possível abrir o formulário de cadastro.\");return}\nvar user=w.ITextPlatfrom,pass=w.ITextAccount,repeat=w.ITextPassword;\nuser.visible=true;pass.visible=true;repeat.visible=true;\nuser.text=\"\";pass.text=\"\";repeat.text=\"\";\nuser.promptText=\"Criar conta\";pass.promptText=\"Senha\";repeat.promptText=\"Repetir senha\";\ntry{pass.displayAsPassword=true;repeat.displayAsPassword=true;user.displayAsPassword=false}catch(e){}\nrenameLabel(user,\"Plataforma\",\"Criar conta\");renameLabel(pass,\"Conta\",\"Senha\");renameLabel(repeat,\"Senha\",\"Repetir senha\");\ntry{if(w.checkSaveAccount)w.checkSaveAccount.visible=false;if(w.checkSavePwd)w.checkSavePwd.visible=false}catch(e){}\nw.btnEnterGame.title=\"Criar conta\";try{var titleObject=w.btnEnterGame.titleObject||(w.btnEnterGame.getChild&&w.btnEnterGame.getChild("title"));for(var bi=0;bi<(w.btnEnterGame.numChildren||0);bi++){var visual=w.btnEnterGame.getChildAt(bi);if(visual&&visual!==titleObject)visual.visible=false}}catch(e){}\nw.__elRegisterAccountHandler=function(){\nvar username=String(user.text||\"\").trim(),password=String(pass.text||\"\"),confirmation=String(repeat.text||\"\");\nif(!username){show(\"Digite o nome da conta.\");return}\nif(username.length<3){show(\"A conta deve ter pelo menos 3 caracteres.\");return}\nif(!password||password.length<8){show(\"A senha deve ter pelo menos 8 caracteres.\");return}\nif(password!==confirmation){show(\"As senhas não coincidem.\");return}\nw.btnEnterGame.enabled=false;\nreturn window.fetch(api+\"/api/auth/register\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({username:username,password:password}),credentials:\"include\"})\n.then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})})\n.then(function(reg){\nif(!reg.ok){show(reg.data&&reg.data.error?reg.data.error:\"Não foi possível criar a conta.\");w.btnEnterGame.enabled=true;return}\nreturn window.fetch(api+\"/api/auth/login\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({username:username,password:password}),credentials:\"include\"})\n.then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})})\n.then(function(auth){\nif(!auth.ok||!auth.data||!auth.data.token){show(auth.data&&auth.data.error?auth.data.error:\"Conta criada, mas não foi possível entrar automaticamente. Faça login.\");w.btnEnterGame.enabled=true;return}\ntry{if(typeof Cn!==\"undefined\"&&Cn.Instance){Cn.Instance.setProperty(\"userName\",username,\"userNameDate\",Date.now());Cn.Instance.setProperty(\"userPassword\",password,\"userPasswordDate\",Date.now())}}catch(e){}\n_0.Instance.open(Hht.Login,{user:{user:username,platform:1},isDebug:false,isMobile:false,isWan:false});\n})\n})\n.catch(function(){show(\"Falha de conexão ao criar a conta. Tente novamente.\");w.btnEnterGame.enabled=true})\n};\nw.btnEnterGame.onClick(w,w.__elRegisterAccountHandler);\n}catch(e){show(\"Erro ao preparar o cadastro: \"+String(e&&e.message||e))}\n};\n})();";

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
