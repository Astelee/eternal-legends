'use strict';

// Login nativo do APK sem sessão: mostrar o formulário do jogo e autenticar
// via /api/auth/login (Diego, 2 Jan 2027 — "Outro erro" na tela inicial,
// botão "Começar Jogo" cinza, Res v4.2.1.0; agora nem o navegador entra
// mais, porque o cookie expirou).
//
// O que o código mostra (bundle 4.2.1.0 ao vivo):
//   * A tela inicial do jogo NÃO autentica a conta. O cliente recebe o
//     usuário pela URL (?user=..., lido por $It.getUrlParams() e passado
//     como {user} para a cena de login), mas NUNCA envia a senha: em
//     launchCallBack ele gera um loginKey aleatório de 7 dígitos e o envia
//     como `pass` no L_CREATE_LOGIN (28678). O loginKey é um nonce gerado
//     no cliente (também em nativeReLogin/reLoginServer), não um
//     identificador emitido pelo servidor — o servidor não tem nenhum
//     registro dele (grep por loginKey em server/index.js não retorna
//     nada) e L_GET_PLAYER_LIST / L_PREPARE_LOGIN nem o leem. Validar o
//     `pass` como senha (6c9ef73) só funciona se a senha for enviada — e
//     o cliente real não a envia (sonda ao vivo: wisadex + loginKey
//     aleatório → result 1). Validar o loginKey "contra a sessão" não é
//     possível: não há sessão com esse identificador.
//   * A única autenticação real é /api/auth/login (usuário + senha →
//     cookie crossAccountSession + Bearer token). O formulário web que
//     chamava esse endpoint foi removido no b234525, e nada o substituiu
//     na tela nativa até este patch: sem sessão, o jogo carrega sem
//     conta autenticada e o servidor rejeita a entrada. (O botão
//     "Iniciar" do antigo start-screen-login-client-patch.js foi removido
//     a pedido do Diego, 2 jan 2027; o botão continua "Começar Jogo".)
//   * O socket de login (/ws/login) conecta de forma preguiçosa: só
//     quando o jogador toca "Começar Jogo" (onEnterGame → Lz.lunch →
//     socketConnect → onLoginSocketConnect → T1.connect). Por isso um
//     fetch a /api/auth/login ANTES desse toque resolve o problema: o
//     cookie é guardado no WebView e o upgrade do WebSocket já o carrega,
//     então o L_CREATE_LOGIN passa pelo caminho do cookie (globalAuth),
//     sem recarregar a página e sem mudar a validação do servidor.
//
// A correção, em 2 substituições de string no bundle 4.2.1.0 ao vivo:
//   1. Cena de login: sem dados de usuário (sem sessão), abre o
//      formulário nativo DebugLogin mesmo no app —
//      `(n.isDebug||!e||!e.user)`. Com sessão o fluxo não muda (vai para
//      Login, caminho do cookie). Nenhum campo HTML é
//      criado: o formulário é o do próprio jogo (DebugLoginWnd, com
//      ITextPlatfrom/ITextAccount/ITextPassword e btnEnterGame), então os
//      testes do b234525 (sem overlay web) continuam passando e não há
//      segunda tela.
//   2. loginGame() (confirmação do formulário, btnEnterGame.onClick):
//      antes de abrir a janela Login, chama /api/auth/login com a conta
//      e a senha digitadas. Sucesso → abre a janela Login como antes; o
//      "Começar Jogo" depois entra pelo cookie (o fetch com credentials
//      same-origin já guardou o crossAccountSession no WebView). Nada é
//      salvo no localStorage (Diego, 2 jan 2027, junto com a remoção do
//      botão "Iniciar"). Falha 401 → "Conta ou senha incorreta." e fica
//      no formulário; falha de rede → "Não foi possível conectar.
//      Verifique sua conexão." e fica no formulário. A senha digitada
//      nunca entra no pacote do jogo.
//   * O fluxo depois da autenticação não muda: o botão continua
//     "Começar Jogo" e, se a conta não tiver personagem, o servidor
//     responde a lista vazia / "Login Succeed No Visualize" e o cliente
//     abre a criação/seleção de campeão nativa.
//   * A conta do Diego NÃO precisa de redefinição de senha: wisadex tem
//     conta global (id 23, password_hash NOT NULL por schema) e o cookie
//     que funcionou até ~2 Jan só é emitido após verifyPassword — a senha
//     dele confere; ela só nunca chegava ao servidor.
//
// Só vale para o protocolo 4.2 (as âncoras são do bundle 4.2.1.0 ao vivo).
// Se alguma âncora não existir, falha alto em vez de servir um bundle sem
// o conserto.

const SCENE_ORIGINAL = 'n.isDebug?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';
const SCENE_PATCHED = '(n.isDebug||!e||!e.user)?_0.Instance.open(Hht.DebugLogin,e):_0.Instance.open(Hht.Login,e)';

const DEBUG_LOGIN_INIT_ORIGINAL = 'this.btnEnterGame.onClick(this,this.loginGame)}';
const DEBUG_LOGIN_INIT_PATCHED = 'this.ITextPlatfrom.text="1",this.ITextPlatfrom.visible=!1,this.btnEnterGame.onClick(this,this.loginGame),window.__elInstallRegisterUi&&window.__elInstallRegisterUi(this)}';
const REGISTER_UI_INSTALL = `(function(){if(window.__elRegisterUiInstalled)return;window.__elRegisterUiInstalled=true;window.__elInstallRegisterUi=function(loginWnd){var old=document.getElementById('el-register-launch');if(old)old.remove();var btn=document.createElement('button');btn.id='el-register-launch';btn.type='button';btn.textContent='Criar conta';btn.style.cssText='position:fixed;z-index:2147483000;left:50%;bottom:5.5%;transform:translateX(-50%);padding:12px 30px;border:1px solid #ff9b32;border-radius:9px;background:#171717;color:#fff;font:600 16px Arial;box-shadow:0 3px 14px #0009';btn.onclick=function(){var modal=document.getElementById('el-register-modal');if(!modal){modal=document.createElement('div');modal.id='el-register-modal';modal.style.cssText='position:fixed;inset:0;z-index:2147483001;background:#000d;display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;font-family:Arial';modal.innerHTML='<form id="el-register-form" style="width:min(360px,100%);box-sizing:border-box;background:#171717;border:1px solid #ff8b24;border-radius:14px;padding:22px;color:#fff;display:flex;flex-direction:column;gap:12px"><h2 style="margin:0 0 4px;text-align:center;color:#ff9b32">Criar conta</h2><input id="el-reg-user" autocomplete="username" placeholder="Login" minlength="3" maxlength="32" required style="padding:13px;border-radius:7px;border:1px solid #555;background:#292929;color:#fff;font-size:16px"><input id="el-reg-pass" type="password" autocomplete="new-password" placeholder="Senha (mínimo 8 caracteres)" minlength="8" maxlength="128" required style="padding:13px;border-radius:7px;border:1px solid #555;background:#292929;color:#fff;font-size:16px"><input id="el-reg-confirm" type="password" autocomplete="new-password" placeholder="Confirmar senha" required style="padding:13px;border-radius:7px;border:1px solid #555;background:#292929;color:#fff;font-size:16px"><div id="el-reg-msg" style="min-height:18px;color:#ffb36a;font-size:13px;text-align:center"></div><button id="el-reg-submit" type="submit" style="padding:13px;border:0;border-radius:8px;background:#ff8b24;color:#111;font-weight:bold;font-size:16px">Criar conta</button><button id="el-reg-cancel" type="button" style="padding:11px;border:1px solid #666;border-radius:8px;background:#292929;color:#fff;font-size:15px">Voltar ao login</button></form>';document.body.appendChild(modal);modal.querySelector('#el-reg-cancel').onclick=function(){modal.remove()};modal.querySelector('#el-register-form').onsubmit=function(ev){ev.preventDefault();var user=modal.querySelector('#el-reg-user').value.trim(),pass=modal.querySelector('#el-reg-pass').value,confirm=modal.querySelector('#el-reg-confirm').value,msg=modal.querySelector('#el-reg-msg'),submit=modal.querySelector('#el-reg-submit');if(pass!==confirm){msg.textContent='As senhas não conferem.';return}submit.disabled=true;submit.textContent='Criando...';fetch('/api/auth/register',{method:'POST',headers:{'content-type':'application/json'},credentials:'same-origin',body:JSON.stringify({username:user,password:pass})}).then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,data:j}})}).then(function(result){if(!result.ok){msg.textContent=result.data.error||'Não foi possível criar a conta.';submit.disabled=false;submit.textContent='Criar conta';return}modal.remove();var accountInput=loginWnd.ITextAccount,passInput=loginWnd.ITextPassword;if(accountInput)accountInput.text=user;if(passInput)passInput.text=pass;loginWnd.loginGame()}).catch(function(){msg.textContent='Falha de conexão. Tente novamente.';submit.disabled=false;submit.textContent='Criar conta'})};}modal.style.display='flex';};document.body.appendChild(btn);};})();`;
const LOGIN_GAME_ORIGINAL = 'let a=new Object;a.user=s,a.isDebug=!0,a.isMobile=!1,a.isWan=!1,_0.Instance.open(Hht.Login,a)';
// Intercepta a confirmação do formulário nativo: autentica a conta e a
// senha digitadas em /api/auth/login e só abre a janela Login se o
// servidor aceitar. `e` é a conta, `i` é a senha, `a` é o objeto que
// seria passado para a janela Login. O fetch usa credentials
// same-origin para que o Set-Cookie (crossAccountSession) seja guardado
// no WebView antes do socket de login conectar (ele conecta só no
// "Começar Jogo", depois daqui). Erro 401 mostra "Conta ou senha
// incorreta."; qualquer outra falha mostra a mensagem de conexão — o
// erro bruto do fetch nunca é exibido.
const LOGIN_GAME_PATCHED = 'let a=new Object;a.user=s,a.isDebug=!0,a.isMobile=!1,a.isWan=!1,this.btnEnterGame.enabled=!1,(function(self){window.fetch(\'/api/auth/login\',{method:\'POST\',headers:{\'content-type\':\'application/json\'},body:JSON.stringify({username:e,password:i}),credentials:\'same-origin\'}).then(function(r){return r.json().then(function(j){return{ok:r.ok,status:r.status,j:j}})}).then(function(x){if(!x.ok||!x.j||!x.j.token){var m=\'Conta ou senha incorreta.\';if(x.status&&401!==x.status)m=\'Não foi possível conectar. Verifique sua conexão.\';try{Va.Instance.show(m)}catch(_){}self.btnEnterGame.enabled=!0;return}if(typeof document!==\'undefined\'){var registerButton=document.getElementById(\'el-register-launch\');if(registerButton)registerButton.remove()}_0.Instance.open(Hht.Login,a)}).catch(function(){try{Va.Instance.show(\'Não foi possível conectar. Verifique sua conexão.\')}catch(_){}self.btnEnterGame.enabled=!0})})(this)';

function countOccurrences(contents, needle) {
  let count = 0;
  let index = -1;
  while ((index = contents.indexOf(needle, index + 1)) !== -1) count += 1;
  return count;
}

function patchApkLoginFormClientBundle(source) {
  const contents = String(source);
  if (contents.includes(LOGIN_GAME_PATCHED) && contents.includes(DEBUG_LOGIN_INIT_PATCHED)) return contents;
  if (countOccurrences(contents, SCENE_ORIGINAL) !== 1) {
    throw new Error('Could not find the login scene entry in the client bundle');
  }
  if (countOccurrences(contents, DEBUG_LOGIN_INIT_ORIGINAL) !== 1) {
    throw new Error('Could not find DebugLogin form initialization');
  }
  if (countOccurrences(contents, LOGIN_GAME_ORIGINAL) !== 1) {
    throw new Error('Could not find DebugLogin loginGame in the client bundle');
  }
  let patched = REGISTER_UI_INSTALL + contents.split(SCENE_ORIGINAL).join(SCENE_PATCHED);
  patched = patched.split(DEBUG_LOGIN_INIT_ORIGINAL).join(DEBUG_LOGIN_INIT_PATCHED);
  patched = patched.replace('(()=>{', '(()=>{');
  patched = patched.split(LOGIN_GAME_ORIGINAL).join(LOGIN_GAME_PATCHED);
  return patched;
}

module.exports = {
  patchApkLoginFormClientBundle,
  SCENE_ORIGINAL,
  SCENE_PATCHED,
  DEBUG_LOGIN_INIT_ORIGINAL,
  DEBUG_LOGIN_INIT_PATCHED,
  REGISTER_UI_INSTALL,
  LOGIN_GAME_ORIGINAL,
  LOGIN_GAME_PATCHED,
};
