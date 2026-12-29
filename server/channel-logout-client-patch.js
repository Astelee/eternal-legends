'use strict';

// Faz o botão "Retornar ao Login" da tela de Configurações (e todo outro
// caminho do cliente que chama o logout do canal) sair de verdade. No
// cliente oficial, o botão chama o logout do canal nativo; na nossa
// WebView o logout do canal web é um stub vazio (`logout(t=!1){}`), então
// clicar não fazia nada visível — só um carregamento que nunca terminava.
// Com este patch, o logout do canal web executa o logout real da página
// (`window.__elPerformLogout`, do index.html): revoga a sessão no
// servidor, limpa o token e recarrega para a tela de login. Se a página
// for antiga e não tiver o logout real (cache), recarrega do mesmo jeito
// para mostrar a tela de entrada. Não apaga personagem, progresso ou
// dados; o logout real já tem guarda contra duplo clique e tempo limite
// de 8 s quando o servidor não responde.
// Só o canal web é corrigido: a âncora inclui `openPersonalCenter` +
// `openURL` (que usa `Laya.Browser.window.open`), que só existe nele —
// os outros canais (WeChat etc.) mantêm o stub intacto.
const CHANNEL_LOGOUT_ORIGINAL = 'openPersonalCenter(t=""){}logout(t=!1){}exitGame(){}';
const CHANNEL_LOGOUT_PATCHED = 'openPersonalCenter(t=""){}logout(t){try{if(window.__elPerformLogout){window.__elPerformLogout()}else{window.location.reload()}}catch(e){window.location.reload()}}exitGame(){}';

function patchChannelLogoutClientBundle(source) {
  const contents = String(source);
  if (contents.includes(CHANNEL_LOGOUT_PATCHED)) return contents;
  if (!contents.includes(CHANNEL_LOGOUT_ORIGINAL)) return contents;
  return contents.split(CHANNEL_LOGOUT_ORIGINAL).join(CHANNEL_LOGOUT_PATCHED);
}

module.exports = { patchChannelLogoutClientBundle };
