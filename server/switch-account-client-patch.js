'use strict';

// Faz o botão "trocar de conta" da tela inicial do jogo voltar para a tela
// de conta do gate. No cliente oficial, o botão chama o logout do canal
// nativo; na nossa WebView o logout do canal é no-op, então confirmar a
// troca não fazia nada visível. Com este patch, depois do logout do canal a
// página recarrega; como uma sessão de jogo estava rodando, o gate mostra a
// tela de conta (em vez de entrar direto no jogo), onde "Sair" e o
// "Mudar de conta" da engrenagem fazem o logout de verdade.
const SWITCH_ACCOUNT_ORIGINAL = 'onSwitchAccountHandler(){Zr.Instance.Show(null,null,null,B.Instance.GetTranslation("Login.SwitchAccountTip"),null,null,t=>{t&&($It.isAndroid()?(this.clearUserData(),f1.Instance.getChannel().logout(!0)):$It.isIOS()&&f1.Instance.getChannel().logout(!0))})}';
const SWITCH_ACCOUNT_PATCHED = 'onSwitchAccountHandler(){Zr.Instance.Show(null,null,null,B.Instance.GetTranslation("Login.SwitchAccountTip"),null,null,t=>{t&&($It.isAndroid()?(this.clearUserData(),f1.Instance.getChannel().logout(!0),window.location.reload()):$It.isIOS()&&(f1.Instance.getChannel().logout(!0),window.location.reload()))})}';

function patchSwitchAccountClientBundle(source) {
  const contents = String(source);
  if (contents.includes(SWITCH_ACCOUNT_PATCHED)) return contents;
  if (!contents.includes(SWITCH_ACCOUNT_ORIGINAL)) return contents;
  return contents.split(SWITCH_ACCOUNT_ORIGINAL).join(SWITCH_ACCOUNT_PATCHED);
}

module.exports = { patchSwitchAccountClientBundle };
