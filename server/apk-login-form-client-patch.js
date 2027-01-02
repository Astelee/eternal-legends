'use strict';

// Native FairyGUI account-registration form. Reuses the three existing input rows
// (platform, account, password) for account name, password and confirmation, and
// replaces the old round play control with a standard rectangular Login button.

const API_BASE_URL = 'https://eternal-legends-production.up.railway.app';

const SCENE_ORIGINAL = 'n.isDebug?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';
const SCENE_PATCHED = '(n.isDebug||!e||!e.user)?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';

const DEBUG_LOGIN_INIT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.loginGame)}';
const DEBUG_LOGIN_INIT_PATCHED = 'window.__elInstallAccountRegisterForm(this,{fgui:fgui,Va:Va,B:B,Cn:Cn,_0:_0,Hht:Hht})}';

// LoginWnd / LoginWndOS is the server-selection page. It is intentionally
// left unchanged: successful registration opens this window with the new
// authenticated account, so the player can press Começar Jogo.
const LOGIN_WND_ADD_EVENT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.onEnterGame),this.btnLoginGame.onClick(this,this.onLoginGame)';
const LOGIN_WND_ADD_EVENT_PATCHED = LOGIN_WND_ADD_EVENT_ORIGINAL;

const NATIVE_REGISTER_INSTALL = "(function(){\nif(window.__elAccountRegisterFormInstalled)return;\nwindow.__elAccountRegisterFormInstalled=true;\nvar show=function(ctx,key,fallback){\ntry{if(key&&ctx&&ctx.Va&&ctx.B){ctx.Va.Instance.show(ctx.B.Instance.GetTranslation(key));return}}catch(e){}\ntry{if(ctx&&ctx.Va)ctx.Va.Instance.show(fallback)}catch(e){}\n};\nvar setPrompt=function(input,value){try{input.promptText=value}catch(e){};try{if(input.txt_web)input.txt_web.promptText=value}catch(e){};try{if(input.txt_mobile)input.txt_mobile.promptText=value}catch(e){}};\nvar setPasswordMode=function(input,enabled){try{input.password=!!enabled}catch(e){};try{if(input.txt_web)input.txt_web.password=!!enabled}catch(e){};try{if(input.txt_mobile)input.txt_mobile.password=!!enabled}catch(e){}};\nvar setRowLabel=function(input,oldText,newText){try{var parent=input&&input.parent;if(!parent)return;for(var i=0;i<(parent.numChildren||0);i++){var node=parent.getChildAt(i);if(node&&node!==input&&typeof node.text===\"string\"&&node.text.replace(/<[^>]*>/g,\"\").trim()===oldText){node.text=newText;return}}}catch(e){}};\nvar setTitle=function(button,value){try{button.title=value}catch(e){};try{var t=button.titleObject||(button.getChild&&button.getChild(\"title\"));if(t)t.text=value}catch(e){}};\nvar install=function(w,ctx){\ntry{\nif(!w||!ctx||!ctx.fgui||!w.ITextPlatfrom||!w.ITextAccount||!w.ITextPassword||!w.btnEnterGame){show(ctx,\"login.otherError\",\"Não foi possível preparar a tela de acesso.\");return}\nvar account=w.ITextAccount,password=w.ITextPassword,third=w.ITextPlatfrom,play=w.btnEnterGame;\nvar parent=play.parent||w.contentPane||w;\nvar register=null;\ntry{if(typeof play.clone===\"function\")register=play.clone()}catch(e){}\nif(!register){try{if(play.resourceURL)register=ctx.fgui.UIPackage.createObjectFromURL(play.resourceURL)}catch(e){}}\nif(!register){show(ctx,\"login.otherError\",\"Não foi possível preparar o botão de cadastro.\");return}\nregister.name=\"elOpenRegisterButton\";register.visible=true;register.enabled=true;\nvar playX=Number(play.x)||0,playY=Number(play.y)||0,playW=Number(play.width)||150,playH=Number(play.height)||150;\ntry{register.setSize(playW,playH)}catch(e){register.width=playW;register.height=playH}\nregister.x=Math.max(0,playX-playW-24);register.y=playY;\ntry{parent.addChild(register)}catch(e){show(ctx,\"login.otherError\",\"Não foi possível posicionar o botão de cadastro.\");return}\nthird.visible=false;account.visible=true;password.visible=true;\nsetPrompt(account,\"Conta\");setPrompt(password,\"Senha\");setPasswordMode(password,true);setPasswordMode(third,false);\nsetTitle(play,\"Começar a jogar\");setTitle(register,\"Criar conta\");\nplay.visible=true;play.enabled=true;register.visible=true;register.enabled=true;\nplay.onClick(w,w.loginGame);\nvar registering=false;\nvar restoreLogin=function(){\nregistering=false;third.visible=false;account.visible=true;password.visible=true;\nsetPrompt(account,\"Conta\");setPrompt(password,\"Senha\");\nsetRowLabel(third,\"Criar conta\",\"Plataforma\");setRowLabel(account,\"Senha\",\"Conta\");setRowLabel(password,\"Repetir senha\",\"Senha\");\nsetPasswordMode(password,true);setPasswordMode(third,false);\nplay.visible=true;play.enabled=true;register.visible=true;register.enabled=true;\nsetTitle(play,\"Começar a jogar\");setTitle(register,\"Criar conta\");\nplay.offClick(w,restoreLogin);play.onClick(w,w.loginGame);\n};\nvar showRegister=function(){\nregistering=true;third.visible=true;account.visible=true;password.visible=true;\nthird.text=\"\";account.text=\"\";password.text=\"\";\nsetPrompt(third,\"Criar conta\");setPrompt(account,\"Senha\");setPrompt(password,\"Repetir senha\");\nsetRowLabel(third,\"Plataforma\",\"Criar conta\");setRowLabel(account,\"Conta\",\"Senha\");setRowLabel(password,\"Senha\",\"Repetir senha\");\nsetPasswordMode(third,false);setPasswordMode(account,true);setPasswordMode(password,true);\nplay.visible=true;play.enabled=true;register.visible=true;register.enabled=true;\nsetTitle(play,\"Voltar\");setTitle(register,\"Cadastrar\");\nplay.offClick(w,w.loginGame);play.onClick(w,restoreLogin);\n};\nvar submitRegistration=function(){\nvar username=String(third.text||\"\").trim(),secret=String(account.text||\"\"),confirmation=String(password.text||\"\");\nif(!username){show(ctx,\"login.usernameNotEmpty\",\"Digite o nome da conta.\");return}\nif(username.length<3){show(ctx,\"login.usernameNotEmpty\",\"A conta deve ter pelo menos 3 caracteres.\");return}\nif(!secret||secret.length<8){show(ctx,\"login.otherError\",\"A senha deve ter pelo menos 8 caracteres.\");return}\nif(secret!==confirmation){show(ctx,\"login.otherError\",\"As senhas não coincidem.\");return}\nregister.enabled=false;\nvar accountCreated=false;\nreturn window.fetch(\"https://eternal-legends-production.up.railway.app/api/auth/register\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({username:username,password:secret}),credentials:\"include\"})\n.then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})})\n.then(function(reg){\nif(!reg.ok){\nvar duplicate=reg.data&&/already registered|username.*exists|já.*registrad|já.*cadastrad/i.test(String(reg.data.error||\"\"));\nshow(ctx,duplicate?null:\"login.otherError\",duplicate?\"Este nome de conta já está cadastrado. Toque em Voltar para entrar ou escolha outro nome.\":(reg.data&&reg.data.error?String(reg.data.error):\"Não foi possível criar a conta.\"));\nregister.enabled=true;return\n}\naccountCreated=true;\nreturn window.fetch(\"https://eternal-legends-production.up.railway.app/api/auth/login\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({username:username,password:secret}),credentials:\"include\"})\n.then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})})\n.then(function(auth){\nif(!auth.ok||!auth.data||!auth.data.token){show(ctx,\"login.otherError\",\"Conta criada, mas não foi possível entrar automaticamente. Volte e faça login.\");register.enabled=true;return}\ntry{ctx.Cn.Instance.setProperty(\"userName\",username,\"userNameDate\",Date.now());ctx.Cn.Instance.setProperty(\"userPassword\",secret,\"userPasswordDate\",Date.now())}catch(e){}\nctx._0.Instance.open(ctx.Hht.Login,{user:{user:username,platform:1},isDebug:false,isMobile:false,isWan:false});\n})\n})\n.catch(function(error){show(ctx,\"login.otherError\",accountCreated?\"A conta foi criada, mas ocorreu um erro ao entrar automaticamente.\":\"Falha ao comunicar com o servidor.\");register.enabled=true})\n};\nregister.onClick(w,function(){if(!registering){showRegister();return}submitRegistration()});\nw.__elRegisterUi={button:register,backButton:play,showRegister:showRegister,restoreLogin:restoreLogin,submit:submitRegistration};\n}catch(e){show(ctx,\"login.otherError\",\"Erro ao preparar a tela de acesso.\")}\n};\nwindow.__elInstallAccountRegisterForm=install;\n})();";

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
