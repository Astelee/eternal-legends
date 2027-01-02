'use strict';

// Start screen AS the login (Diego, 2 Jan 2027).
//
// Diego's spec: the game's start screen ("Começar Jogo", the client's own
// screen) IS the login — not a web form before it. The start screen must
// let the player create an account OR log in. Once logged in, the button
// changes to "Iniciar" with the account ID shown ABOVE it (so you know
// which account it is), and then the player enters. Clicking "Iniciar"
// loads the game and enters, or shows champion selection if there is no
// champion.
//
// How the pieces fit together:
//   * The entry page (index.html) loads the client directly on entry —
//     there is no web login form anymore. It resolves the session first
//     (server-injected window.__elSessionUser from the crossAccountSession
//     cookie, or a saved Bearer token validated via /api/profile) and sets
//     window.__elAccount = { userName, userId } before loading the client.
//     With no session the client loads without ?user= and the page shows
//     an HTML login/register overlay on top of the start screen.
//   * The client itself has no credential inputs: its login window gets
//     user + token from the URL (?user=&from=WAN) and the WAN branch
//     enables btnEnterGame when the server list loads. So the "create an
//     account OR log in" part lives in the page overlay; this patch does
//     the logged-in half — it relabels the button and shows the account.
//   * The auto-enter patch (server/auto-enter-client-patch.js) is gated on
//     ?autostart=1, so only the login app's autostart flow enters on its
//     own. In the normal flow the player is already logged in on the start
//     screen and taps "Iniciar" — auto-entering there would skip the
//     "Iniciar" state entirely.
//
// This patch prepends a bootstrap to the bundle. The bootstrap polls for
// the login window (window.__elLoginWindow, set by the login-logo patch
// when OnInitWind runs) and, when the player is logged in, relabels
// btnEnterGame to "Iniciar" and adds a FairyGUI text field above the
// button with the account ("Conta: <name> · ID <id>").
//
// The fairygui module is internal to the webpack bundle (there is no
// window.fairygui), so the label is created from the button's own title
// object's constructor (btn.titleObject is a GTextField). That also keeps
// the label inside the client's layout, so it scales and moves with the
// start screen instead of needing a DOM overlay positioned over the
// canvas.

const START_SCREEN_LOGIN_BOOTSTRAP = `(function(){
  // A tela inicial do jogo É o login (Diego, 2 jan 2027). Logado: o botão
  // vira "Iniciar" e o ID da conta aparece acima dele. Sem sessão a página
  // mostra o overlay de login/criação — aqui não há nada a fazer.
  var POLL_MS = 500;
  var MAX_POLLS = 60; // ~30 s: o bastante para o cliente iniciar
  var polls = 0;
  function accountInfo(){
    var acc = window.__elAccount || window.__elSessionUser || null;
    if (acc && (acc.userName || acc.userId)) {
      return { userName: acc.userName || null, userId: acc.userId || null };
    }
    try {
      var u = new URLSearchParams(window.location.search).get('user');
      if (u) return { userName: u, userId: null };
    } catch (e) {}
    return null;
  }
  function findTextFieldConstructor(win, btn){
    // O construtor de GTextField, sem depender de um global fairygui.
    var candidates = [];
    try { if (btn.titleObject) candidates.push(btn.titleObject); } catch (e) {}
    try { if (btn._titleObject) candidates.push(btn._titleObject); } catch (e) {}
    try {
      var pane = win.contentPane || btn.parent;
      if (pane && pane._children) {
        for (var i = 0; i < pane._children.length; i++) candidates.push(pane._children[i]);
      }
    } catch (e2) {}
    for (var j = 0; j < candidates.length; j++) {
      var c = candidates[j];
      if (c && typeof c.textWidth !== 'undefined' && typeof c.fontSize !== 'undefined' && c.constructor) {
        return c.constructor;
      }
    }
    return null;
  }
  function apply(){
    var win = window.__elLoginWindow;
    if (!win || !win.btnEnterGame) return 'waiting-window';
    var acc = accountInfo();
    if (!acc) return 'no-session';
    var btn = win.btnEnterGame;
    try { btn.title = 'Iniciar'; } catch (e) {}
    // Rótulo com o ID da conta acima do botão.
    try {
      var parent = btn.parent;
      if (!parent) return 'applied-no-label';
      var label = window.__elAccountLabel;
      if (label && label.isDisposed) label = null;
      if (!label) {
        var GTextField = findTextFieldConstructor(win, btn);
        if (!GTextField) return 'applied-no-label';
        label = new GTextField();
        label.name = '__elAccountLabel';
        try { label.touchable = false; } catch (e2) {}
        parent.addChild(label);
        window.__elAccountLabel = label;
      }
      var text = acc.userName ? ('Conta: ' + acc.userName) : '';
      if (acc.userId) text += (text ? ' \\u00b7 ' : '') + 'ID ' + acc.userId;
      if (!text) text = 'Conta';
      label.text = text;
      var fontSize = 20;
      try { fontSize = (btn.titleObject && btn.titleObject.fontSize) || 20; } catch (e3) {}
      try { label.fontSize = fontSize; } catch (e4) {}
      try { label.color = 0xFFD700; } catch (e5) {}
      try { label.stroke = 1; label.strokeColor = 0; } catch (e6) {}
      var w = 0, h = 0;
      try { w = label.textWidth || 0; h = label.textHeight || 0; } catch (e7) {}
      if (!(w > 0)) w = text.length * fontSize * 0.6;
      if (!(h > 0)) h = fontSize + 4;
      label.width = w + 8;
      label.height = h + 4;
      var lx = btn.x + (btn.width - label.width) / 2;
      var ly = btn.y - label.height - 10;
      try { label.setXY(lx, ly); } catch (e8) { label.x = lx; label.y = ly; }
      window.__elStartScreenLogin = { applied: true, buttonTitle: btn.title, labelText: text };
    } catch (e9) {
      window.__elStartScreenLogin = { applied: true, buttonTitle: btn.title, labelError: String(e9 && e9.message || e9) };
    }
    return 'applied';
  }
  function tick(){
    var state = apply();
    if (state === 'applied' || state === 'applied-no-label') {
      // Reaplica algumas vezes: a janela pode redesenhar o botão quando a
      // lista de servidores carrega. Depois para.
      var reapplies = 0;
      var reapply = function(){
        var s = apply();
        if ((s === 'applied' || s === 'applied-no-label') && ++reapplies < 5) setTimeout(reapply, 1000);
      };
      setTimeout(reapply, 1000);
      return;
    }
    if (state === 'no-session') {
      // Sem sessão o overlay da página é o login. Não há o que relabelar;
      // para de sondar (se o jogador logar, a página recarrega e o
      // bootstrap roda de novo já com a sessão).
      window.__elStartScreenLogin = { applied: false, reason: 'no-session' };
      return;
    }
    if (++polls < MAX_POLLS) setTimeout(tick, POLL_MS);
    else window.__elStartScreenLogin = { applied: false, reason: 'window-not-found' };
  }
  window.__elStartScreenLogin = { applied: false, reason: 'waiting' };
  setTimeout(tick, POLL_MS);
})();`;

const START_SCREEN_LOGIN_MARKER = 'window.__elStartScreenLogin';

function patchStartScreenLoginClientBundle(source) {
  const contents = String(source);
  if (contents.includes(START_SCREEN_LOGIN_MARKER)) return contents;
  return `${START_SCREEN_LOGIN_BOOTSTRAP}${contents}`;
}

module.exports = { patchStartScreenLoginClientBundle };
