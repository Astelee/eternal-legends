'use strict';

// Native FairyGUI account-registration form. Reuses the three existing input rows
// (platform, account, password) for account name, password and confirmation, and
// replaces the old round play control with a standard rectangular Login button.

const API_BASE_URL = 'https://eternal-legends-production.up.railway.app';

const SCENE_ORIGINAL = 'n.isDebug?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';
const SCENE_PATCHED = '(n.isDebug||!e||!e.user)?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';

const DEBUG_LOGIN_INIT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.loginGame)}';
const DEBUG_LOGIN_INIT_PATCHED = 'window.__elInstallAccountRegisterForm(this)}';

// LoginWnd / LoginWndOS is the server-selection page. It is intentionally
// left unchanged: successful registration opens this window with the new
// authenticated account, so the player can press Começar Jogo.
const LOGIN_WND_ADD_EVENT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.onEnterGame),this.btnLoginGame.onClick(this,this.onLoginGame)';
const LOGIN_WND_ADD_EVENT_PATCHED = LOGIN_WND_ADD_EVENT_ORIGINAL;

const NATIVE_REGISTER_INSTALL = "(function(){\nif(window.__elAccountRegisterFormInstalled)return;\nwindow.__elAccountRegisterFormInstalled=true;\nvar api=\"https://eternal-legends-production.up.railway.app\";\nvar show=function(message){try{Va.Instance.show(String(message))}catch(e){}};\nvar makeButton=function(name,title){\nvar button=null;\ntry{button=fgui.UIPackage.createObject(\"Base\",\"Btn_Common\")}catch(e){}\nif(!button)try{button=fgui.UIPackage.createObject(\"Base\",\"Btn_Common_Single\")}catch(e){}\nif(!button)return null;\nbutton.name=name;button.title=title;button.enabled=true;button.visible=true;\ntry{button.setSize(190,58)}catch(e){button.width=190;button.height=58}\ntry{var label=button.titleObject||(button.getChild&&button.getChild(\"title\"));if(label){label.fontSize=24;label.text=title}}catch(e){}\nreturn button;\n};\nvar setPrompt=function(input,value){try{input.promptText=value}catch(e){};try{if(input.txt_web)input.txt_web.promptText=value}catch(e){};try{if(input.txt_mobile)input.txt_mobile.promptText=value}catch(e){}};\nvar setPasswordMode=function(input,enabled){try{input.password=!!enabled}catch(e){};try{if(input.txt_web)input.txt_web.password=!!enabled}catch(e){};try{if(input.txt_mobile)input.txt_mobile.password=!!enabled}catch(e){}};\nvar setRowLabel=function(input,oldText,newText){\ntry{\nvar parent=input&&input.parent;if(!parent)return;\nfor(var i=0;i<(parent.numChildren||0);i++){\nvar node=parent.getChildAt(i);\nif(node&&node!==input&&typeof node.text===\"string\"&&node.text.replace(/<[^>]*>/g,\"\").trim()===oldText){node.text=newText;return}\n}\n}catch(e){}\n};\nvar install=function(w){\ntry{\nif(!w||!w.ITextPlatfrom||!w.ITextAccount||!w.ITextPassword||!w.btnEnterGame){show(\"Não foi possível preparar a tela de acesso.\");return}\nvar account=w.ITextAccount,password=w.ITextPassword,third=w.ITextPlatfrom,play=w.btnEnterGame;\nvar parent=play.parent||w.contentPane||w;\nvar register=makeButton(\"elOpenRegisterButton\",\"Criar conta\");\nvar back=makeButton(\"elBackToLoginButton\",\"Voltar para entrar\");\nif(!register||!back){show(\"Não foi possível preparar os botões de cadastro.\");return}\ntry{parent.addChild(register);parent.addChild(back)}catch(e){show(\"Não foi possível posicionar os botões de cadastro.\");return}\nvar playX=Number(play.x)||0,playY=Number(play.y)||0,playW=Number(play.width)||150,playH=Number(play.height)||150;\nvar buttonY=playY+(playH-58)/2;\nregister.x=Math.max(0,playX-205);register.y=buttonY;\nback.x=playX;back.y=buttonY;\nback.visible=false;\nthird.visible=false;account.visible=true;password.visible=true;\nsetPrompt(account,\"Conta\");setPrompt(password,\"Senha\");\nsetRowLabel(account,\"Conta\",\"Conta\");setRowLabel(password,\"Senha\",\"Senha\");\nsetPasswordMode(password,true);setPasswordMode(third,false);\nplay.visible=true;play.enabled=true;\nplay.onClick(w,w.loginGame);\nvar registering=false;\nvar restoreLogin=function(){\nregistering=false;third.visible=false;account.visible=true;password.visible=true;\nsetPrompt(account,\"Conta\");setPrompt(password,\"Senha\");\nsetRowLabel(third,\"Criar conta\",\"Plataforma\");setRowLabel(account,\"Senha\",\"Conta\");setRowLabel(password,\"Repetir senha\",\"Senha\");\nsetPasswordMode(password,true);setPasswordMode(third,false);\nplay.visible=true;play.enabled=true;register.visible=true;back.visible=false;register.title=\"Criar conta\";\ntry{var t=register.titleObject||(register.getChild&&register.getChild(\"title\"));if(t)t.text=\"Criar conta\"}catch(e){}\n};\nvar showRegister=function(){\nregistering=true;third.visible=true;account.visible=true;password.visible=true;\nthird.text=\"\";account.text=\"\";password.text=\"\";\nsetPrompt(third,\"Criar conta\");setPrompt(account,\"Senha\");setPrompt(password,\"Repetir senha\");\nsetRowLabel(third,\"Plataforma\",\"Criar conta\");setRowLabel(account,\"Conta\",\"Senha\");setRowLabel(password,\"Senha\",\"Repetir senha\");\nsetPasswordMode(third,false);setPasswordMode(account,true);setPasswordMode(password,true);\nplay.visible=false;play.enabled=false;register.visible=true;back.visible=true;register.title=\"Cadastrar\";\ntry{var t=register.titleObject||(register.getChild&&register.getChild(\"title\"));if(t)t.text=\"Cadastrar\"}catch(e){}\n};\nvar submitRegistration=function(){\nvar username=String(third.text||\"\").trim(),secret=String(account.text||\"\"),confirmation=String(password.text||\"\");\nif(!username){show(\"Digite o nome da conta.\");return}\nif(username.length<3){show(\"A conta deve ter pelo menos 3 caracteres.\");return}\nif(!secret||secret.length<8){show(\"A senha deve ter pelo menos 8 caracteres.\");return}\nif(secret!==confirmation){show(\"As senhas não coincidem.\");return}\nregister.enabled=false;\nvar accountCreated=false;\nreturn window.fetch(api+\"/api/auth/register\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({username:username,password:secret}),credentials:\"include\"})\n.then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})})\n.then(function(reg){\nif(!reg.ok){var errorText=String(reg.data&&reg.data.error||\"\");if(/already registered|already exists|username.*taken/i.test(errorText))show(\"Essa conta já está cadastrada. Toque em Voltar para entrar ou escolha outro nome.\");else show(errorText||\"Não foi possível criar a conta. Verifique os dados e tente novamente.\");register.enabled=true;return}\naccountCreated=true;\nreturn window.fetch(api+\"/api/auth/login\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({username:username,password:secret}),credentials:\"include\"})\n.then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})})\n.then(function(auth){\nif(!auth.ok||!auth.data||!auth.data.token){show(\"Conta criada, mas o login automático falhou: \"+(auth.data&&auth.data.error?auth.data.error:\"HTTP \"+auth.status)+\". Volte à tela de login e entre com sua conta.\");register.enabled=true;return}\ntry{if(typeof Cn!==\"undefined\"&&Cn.Instance){Cn.Instance.setProperty(\"userName\",username,\"userNameDate\",Date.now());Cn.Instance.setProperty(\"userPassword\",secret,\"userPasswordDate\",Date.now())}}catch(e){}\n_0.Instance.open(Hht.Login,{user:{user:username,platform:1},isDebug:false,isMobile:false,isWan:false});\n})\n})\n.catch(function(error){show(accountCreated?\"A conta foi criada, mas ocorreu um erro ao entrar automaticamente: \"+String(error&&error.message||error):\"Falha ao comunicar com o servidor: \"+String(error&&error.message||error));register.enabled=true})\n};\nregister.onClick(w,function(){if(!registering){showRegister();return}submitRegistration()});\nback.onClick(w,restoreLogin);\nw.__elRegisterUi={button:register,backButton:back,showRegister:showRegister,restoreLogin:restoreLogin,submit:submitRegistration};\n}catch(e){show(\"Erro ao preparar a tela de acesso: \"+String(e&&e.message||e))}\n};\nwindow.__elInstallAccountRegisterForm=install;\n})();";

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
