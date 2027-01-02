'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchApkLoginFormClientBundle,
  SCENE_ORIGINAL, SCENE_PATCHED,
  LOGIN_GAME_ORIGINAL, LOGIN_GAME_PATCHED,
  DEBUG_LOGIN_INIT_ORIGINAL, DEBUG_LOGIN_INIT_PATCHED,
  LOGIN_WND_ADD_EVENT_ORIGINAL, LOGIN_WND_ADD_EVENT_PATCHED,
  NATIVE_REGISTER_INSTALL,
} = require('./apk-login-form-client-patch');

const BUNDLE_PATH = path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js');
function countOccurrences(contents, needle) {
  let count = 0, index = -1;
  while ((index = contents.indexOf(needle, index + 1)) !== -1) count += 1;
  return count;
}

test('login screen starts in login mode and exposes a styled create-account button', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  assert.equal(countOccurrences(source, SCENE_ORIGINAL), 1);
  assert.equal(countOccurrences(source, DEBUG_LOGIN_INIT_ORIGINAL), 1);
  assert.equal(countOccurrences(source, LOGIN_GAME_ORIGINAL), 1);
  assert.equal(countOccurrences(source, LOGIN_WND_ADD_EVENT_ORIGINAL), 2);
  const patched = patchApkLoginFormClientBundle(source);
  assert.ok(patched.startsWith(NATIVE_REGISTER_INSTALL));
  assert.equal(countOccurrences(patched, SCENE_PATCHED), 1);
  assert.equal(countOccurrences(patched, DEBUG_LOGIN_INIT_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_GAME_PATCHED), 1);
  assert.equal(countOccurrences(patched, LOGIN_WND_ADD_EVENT_PATCHED), 2);
  for (const needle of ['play.clone()','setTitle(play,"Voltar")','setTitle(register,"Cadastrar")','play.offClick(w,w.loginGame)','ctx.Va.Instance.show(ctx.B.Instance.GetTranslation(key))','third.visible=false','setPrompt(account,"Conta")','setPrompt(password,"Senha")','play.visible=true','play.onClick(w,w.loginGame)','registering=false','setPasswordMode(account,true)','setPasswordMode(password,true)','/api/auth/register','/api/auth/login','Hht.Login','already registered','Este nome de conta já está cadastrado','duplicate?null:"login.otherError"']) assert.ok(NATIVE_REGISTER_INSTALL.includes(needle), needle);
  assert.equal(patchApkLoginFormClientBundle(patched), patched);
  new vm.Script(patched, {filename:'bundle_release-6476d7123a.js'});
});

test('create account toggles fields and uses the original play button as return-to-login', async () => {
  const makeInput = (labelText) => {
    const label={text:labelText,visible:true,numChildren:0};
    return {text:'',promptText:'',visible:true,parent:{numChildren:1,getChildAt:()=>label},label};
  };
  const third=makeInput('Plataforma'),account=makeInput('Conta'),password=makeInput('Senha');
  const added=[];
  const play={x:900,y:400,width:150,height:150,visible:true,enabled:true,title:'Começar a jogar',parent:{addChild:b=>added.push(b)},onClick(owner,fn){this.handler=fn;},offClick(){},clone(){return{x:0,y:0,visible:true,enabled:true,title:'',setSize(w,h){this.width=w;this.height=h},onClick(owner,fn){this.handler=fn;}}}};
  const w={ITextPlatfrom:third,ITextAccount:account,ITextPassword:password,btnEnterGame:play,loginGame(){}};
  const sandbox={window:{},fgui:{UIPackage:{}},Va:{Instance:{show(m){sandbox.message=m}}},B:{Instance:{GetTranslation(k){return k}}},_0:{Instance:{open(){}}},Hht:{Login:'Login'},Cn:{Instance:{setProperty(){}}}};
  sandbox.window.window=sandbox.window;
  sandbox.window.fetch=async()=>{throw new Error('unexpected network request')};
  vm.createContext(sandbox);
  vm.runInContext(NATIVE_REGISTER_INSTALL,sandbox);
  sandbox.w=w;
  sandbox.ctx={fgui:sandbox.fgui,Va:sandbox.Va,B:sandbox.B,_0:sandbox._0,Hht:sandbox.Hht,Cn:sandbox.Cn};
  vm.runInContext('window.__elInstallAccountRegisterForm(w,ctx)',sandbox);
  assert.equal(third.visible,false);
  assert.equal(account.visible,true);
  assert.equal(password.visible,true);
  assert.equal(play.visible,true);
  assert.equal(added.length,1);
  const button=w.__elRegisterUi.button;
  assert.equal(button.title,'Criar conta');
  assert.ok(button.x<play.x);
  assert.equal(typeof play.handler,'function');
  assert.equal(w.__elRegisterUi.backButton,play);
  assert.equal(button.width,150);
  assert.equal(button.height,150);
  assert.equal(typeof button.handler,'function');
  assert.equal(play.title,'Começar a jogar');
  button.handler();
  assert.equal(third.visible,true);
  assert.equal(third.promptText,'Criar conta');
  assert.equal(account.promptText,'Senha');
  assert.equal(password.promptText,'Repetir senha');
  assert.equal(play.visible,true);
  assert.equal(button.title,'Cadastrar');
  assert.equal(play.title,'Voltar');
  assert.equal(typeof play.handler,'function');
  assert.equal(typeof w.__elRegisterUi.submit,'function');
  w.__elRegisterUi.restoreLogin();
  assert.equal(third.visible,false);
  assert.equal(play.visible,true);
  assert.equal(button.title,'Criar conta');
  assert.equal(play.title,'Começar a jogar');
});

test('patch refuses an unknown upstream bundle', () => {
  assert.throws(()=>patchApkLoginFormClientBundle('var x = 1;'),/Could not find the login scene entry/);
});
