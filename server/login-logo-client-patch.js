'use strict';

const LOGIN_LOGO_BOOTSTRAP = String.raw`(function(){
  if (window.__mountWartuneUltraLogo) return;
  window.__mountWartuneUltraLogo = function(loginWindow) {
    try {
      // No global pending flag: each logo node loads independently. The
      // old global __wartuneUltraLogoPending made the second window give
      // up entirely when the first window's 1.6MB texture was still
      // loading (about 30s on a slow connection) — its mount returned
      // early and never retried.
      var findLogo = function(root) {
        var found = null;
        var isExact = function(node) {
          return node && node !== Laya.stage && node.visible !== false
            && Math.abs(node.x - 366.5) < 1
            && Math.abs(node.y + 1) < 1
            && Math.abs(node.width - 599) < 3
            && Math.abs(node.height - 312) < 3
            && node._children && node._children.length === 1
            && !node.__wartuneUltraLogoMounted
            && !node.__wartuneUltraLogoPending;
        };
        // The FUI package names the two logo slots "Logo" and "Logo2"
        // (one per login window, LoginWnd and LoginWndOS). Match by name
        // first: it does not depend on the DebugLogin slot sitting at
        // different coordinates from the normal Login slot.
        var isLogoNamed = function(node) {
          return node && node !== Laya.stage && node.visible !== false
            && (node.name === 'Logo' || node.name === 'Logo2')
            && node._children && node._children.length === 1
            && !node.__wartuneUltraLogoMounted
            && !node.__wartuneUltraLogoPending;
        };
        var isLogoLike = function(node) {
          // visible === false rejects HIDDEN nodes. The old code had
          // this backwards (visible !== false), which rejected every
          // visible logo slot — exactly the DebugLogin case, whose
          // Wartune logo is on screen.
          if (!node || node === Laya.stage || node.visible === false) return false;
          if (node.__wartuneUltraLogoMounted) return false;
          if (node.__wartuneUltraLogoPending) return false;
          if (!node._children || node._children.length !== 1) return false;
          var w = node.width, h = node.height;
          if (!(w >= 300 && w <= 1000 && h >= 150 && h <= 500)) return false;
          if (node.y > 600) return false;
          var cx = node.x + w / 2;
          if (cx < 500 || cx > 1450) return false;
          var child = node._children[0];
          if (!child) return false;
          if (child.url || child.texture) return true;
          var cname = '';
          try { cname = child.constructor ? child.constructor.name : ''; } catch (e) {}
          return /loader|image/i.test(cname);
        };
        var visit = function(node, test) {
          if (!node || found) return;
          if (test(node)) { found = node; return; }
          (node._children || []).forEach(function(c) { visit(c, test); });
        };
        if (root) visit(root, isExact);
        if (!found && root) visit(root, isLogoNamed);
        if (!found && root) visit(root, isLogoLike);
        if (!found) visit(Laya.stage, isExact);
        if (!found) visit(Laya.stage, isLogoNamed);
        if (!found) visit(Laya.stage, isLogoLike);
        return found;
      };
      var windowHasMountedLogo = function(root) {
        var found = false;
        var visit = function(node) {
          if (!node || found) return;
          if (node.__wartuneUltraLogoMounted) { found = true; return; }
          (node._children || []).forEach(visit);
        };
        if (root) visit(root);
        return found;
      };
      var target = findLogo(loginWindow);
      if (!target) {
        if (windowHasMountedLogo(loginWindow)) return;
        window.__wartuneUltraLogoAttempts = (window.__wartuneUltraLogoAttempts || 0) + 1;
        if (window.__wartuneUltraLogoAttempts <= 600) Laya.timer.once(16, window, window.__mountWartuneUltraLogo, [loginWindow]);
        else {
          try { window.__elLogoStatus = 'logo-not-found'; if (window.fetch) window.fetch('https://eternal-legends-production.up.railway.app/clientlog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'login-logo', status: 'logo-not-found', detail: 'no unmounted logo node found after 600 attempts' }) }).catch(function() {}); } catch (e) {}
        }
        return;
      }
      // A janela de login do cliente existe: avisa a página (a tela de
      // carregamento usa isso como fallback — se o auto-enter não acontecer
      // em alguns segundos, ela some para o jogador clicar no "Começar" do
      // próprio cliente em vez de ficar preso na tela de carregamento).
      if (!window.__elStartScreenReadyDispatched) {
        window.__elStartScreenReadyDispatched = true;
        try { window.dispatchEvent(new CustomEvent('local-game-start-screen-ready')); } catch (error) {}
      }
      if (target.__wartuneUltraLogoMounted || target.__wartuneUltraLogoPending) {
        return;
      }
      target.__wartuneUltraLogoPending = true;
      var vanillaLogo = target.__wartuneUltraVanillaLogo || target._children[0];
      target.__wartuneUltraVanillaLogo = vanillaLogo;
      if (vanillaLogo) vanillaLogo.visible = false;
      // Eternal Legends logo (Diego's file, res/game/logo/logo-eternal-legends.png)
      // in place of the vanilla logo. The logo is rectangular, so it is
      // scaled to the logo slot using the texture's real dimensions and
      // centered; no skeleton animation is loaded anymore.
      Laya.loader.load('res/game/logo/logo-eternal-legends.png', Laya.Handler.create(null, function(texture) {
        target.__wartuneUltraLogoPending = false;
        if (!texture) {
          window.__wartuneUltraLogoFallbackError = 'Could not load the Eternal Legends logo texture';
          window.__elLogoStatus = 'logo-load-failed';
          try { if (window.fetch) window.fetch('https://eternal-legends-production.up.railway.app/clientlog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'login-logo', status: 'logo-load-failed', detail: 'Laya.loader.load returned no texture for logo-eternal-legends.png' }) }).catch(function() {}); } catch (e) {}
          if (!target.__wartuneUltraLogoMounted && vanillaLogo) vanillaLogo.visible = true;
          return;
        }
        try {
          var crest = new Laya.Sprite();
          crest.name = 'eternalLegendsLogoCrest';
          var tw = texture.width, th = texture.height;
          var scale = Math.min((target.width - 12) / tw, (target.height - 24) / th);
          var w = tw * scale, h = th * scale;
          var frame = Laya.Texture.createFromTexture(texture, 0, 0, tw, th);
          crest.graphics.drawTexture(frame, (target.width - w) / 2, (target.height - h) / 2, w, h);
          target.addChild(crest);
          target.__wartuneUltraLogoMounted = true;
          window.__wartuneUltraLogoAttempts = 0;
          window.__elLogoStatus = 'logo-installed';
          try { if (window.fetch) window.fetch('https://eternal-legends-production.up.railway.app/clientlog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'login-logo', status: 'logo-installed', detail: 'texture ' + tw + 'x' + th + ' drawn ' + Math.round(w) + 'x' + Math.round(h) }) }).catch(function() {}); } catch (e2) {}
        } catch (error) {
          window.__wartuneUltraLogoError = String(error && error.message || error);
          if (!target.__wartuneUltraLogoMounted && vanillaLogo) vanillaLogo.visible = true;
        }
      }), null, Laya.Loader.IMAGE);
    } catch (error) {
      window.__wartuneUltraLogoError = String(error && error.message || error);
    }
  };
})();
`;

const LOGO_MOUNT_CALL = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
const CHARACTER_BOOTSTRAP = String.raw`(function(){
  if (window.__mountWartuneUltraCharacter) return;
  window.__mountWartuneUltraCharacter = function() {
    try {
      var findRig = function() {
        var found = null;
        var visit = function(node) {
          if (!node || found) return;
          if (node.__wartuneUltraCharacterMounted || node.__wartuneUltraCharacterPending) return;
          if (node._boneSlotArray && node._boneSlotArray.some(function(slot) {
            return /^juese_/.test(slot.name) && slot.currDisplayData;
          })) {
            found = node;
            return;
          }
          (node._children || []).forEach(visit);
        };
        visit(Laya.stage);
        return found;
      };
      var rig = findRig();
      if (!rig) {
        window.__wartuneUltraCharacterAttempts = (window.__wartuneUltraCharacterAttempts || 0) + 1;
        if (window.__wartuneUltraCharacterAttempts <= 240) Laya.timer.once(16, window, window.__mountWartuneUltraCharacter);
        return;
      }
      rig.__wartuneUltraCharacterPending = true;
      var rigSlots = rig._boneSlotArray.filter(function(slot) {
        return /^juese_/.test(slot.name) && slot.currDisplayData;
      });
      var bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      rigSlots.forEach(function(slot) {
        slot.draw({ drawSkin: function(mesh) {
          for (var i = 0; i < mesh.vertices.length; i += 2) {
            bounds.x0 = Math.min(bounds.x0, mesh.vertices[i]); bounds.x1 = Math.max(bounds.x1, mesh.vertices[i]);
            bounds.y0 = Math.min(bounds.y0, mesh.vertices[i + 1]); bounds.y1 = Math.max(bounds.y1, mesh.vertices[i + 1]);
          }
        } }, rig._boneMatrixArray, true);
      });
      if (!(bounds.x1 > bounds.x0 && bounds.y1 > bounds.y0)) {
        rig.__wartuneUltraCharacterPending = false;
        window.__wartuneUltraCharacterMeasureAttempts = (window.__wartuneUltraCharacterMeasureAttempts || 0) + 1;
        if (window.__wartuneUltraCharacterMeasureAttempts <= 40) {
          Laya.timer.once(16, window, window.__mountWartuneUltraCharacter);
        } else {
          window.__wartuneUltraCharacterError = 'Could not measure the login character rig before hiding its vanilla slots';
        }
        return;
      }
      if (!rig.__wartuneUltraCharacterVanillaHidden) {
        rigSlots.forEach(function(slot) { slot.showDisplayByIndex(-1); });
        rig._createGraphics(0);
        rig.__wartuneUltraCharacterVanillaHidden = true;
      }
      Laya.loader.load('res/game/login/skeleton-swimsuit-4592c971e8.png', Laya.Handler.create(null, function(texture) {
        if (!texture) {
          rig.__wartuneUltraCharacterPending = false;
          return;
        }
        try {
          var art = new Laya.Sprite();
          var scale = Math.min((bounds.x1 - bounds.x0) / texture.width, (bounds.y1 - bounds.y0) / texture.height);
          var width = texture.width * scale, height = texture.height * scale;
          art.graphics.drawTexture(texture, (bounds.x0 + bounds.x1 - width) / 2, (bounds.y0 + bounds.y1 - height) / 2, width, height);
          art.x = -148;
          art.y = -37;
          rig.addChild(art);
          var phase = 0;
          var baseY = art.y;
          Laya.timer.frameLoop(1, art, function() {
            phase += Math.min(Laya.timer.delta || 16, 50) * Math.PI * 2 / 3600;
            var breath = Math.sin(phase);
            art.scaleX = 1 + breath * 0.002;
            art.scaleY = 1 - breath * 0.004;
            art.y = baseY + Math.sin(phase - 0.45) * 1.5;
          });
          rig.__wartuneUltraCharacterMounted = true;
        } catch (error) {
          window.__wartuneUltraCharacterError = String(error && error.message || error);
        }
        rig.__wartuneUltraCharacterPending = false;
      }), null, Laya.Loader.IMAGE);
    } catch (error) {
      window.__wartuneUltraCharacterError = String(error && error.message || error);
    }
  };
})();
`;

const COPYRIGHT_BOOTSTRAP = String.raw`(function(){
  if (window.__mountWartuneUltraCopyright) return;
  window.__mountWartuneUltraCopyright = function(loginWindow) {
    try {
      // No global "mounted" flag: each login window has its OWN footer
      // text node, and the old global __wartuneUltraCopyrightMounted
      // stopped the second window's footer from ever being processed.
      if (window.__wartuneUltraCopyrightPending) return;
      window.__wartuneUltraCopyrightPending = true;
      var footer = null;
      var visited = [];
      var visit = function(node) {
        if (!node || footer || visited.indexOf(node) >= 0) return;
        visited.push(node);
        var text = null;
        try { text = node.text; } catch (_) {}
        if (typeof text === 'string') {
          var plainText = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').toLowerCase();
          if (plainText.indexOf('copyright') >= 0
            && (plainText.indexOf('7road') >= 0 || plainText.indexOf('el') >= 0)
            && (plainText.indexOf('rights reserved') >= 0 || plainText.indexOf('direitos reservados') >= 0)
            && !node.__wartuneUltraCopyrightMounted) {
            footer = node;
            return;
          }
        }
        var children = node._children;
        if (children && typeof children.length === 'number') {
          for (var i = 0; i < children.length; i++) visit(children[i]);
        }
        if ((!children || !children.length) && typeof node.getChildAt === 'function') {
          var count = 0;
          try { count = Number(node.numChildren) || 0; } catch (_) {}
          for (var j = 0; j < count; j++) {
            try { visit(node.getChildAt(j)); } catch (_) {}
          }
        }
      };
      visit(loginWindow);
      if (!footer && window.Laya && Laya.stage) visit(Laya.stage);
      if (!footer) {
        window.__wartuneUltraCopyrightAttempts = (window.__wartuneUltraCopyrightAttempts || 0) + 1;
        window.__wartuneUltraCopyrightPending = false;
        if (window.__wartuneUltraCopyrightAttempts <= 300 && window.Laya && Laya.timer) {
          Laya.timer.once(50, window, function() { window.__mountWartuneUltraCopyright(loginWindow); });
        } else {
          window.__wartuneUltraCopyrightError = 'Could not locate the existing EL copyright text';
        }
        return;
      }
      // Replace the old "7Road" copyright with the Eternal Legends brand.
      // The old code kept combinedText equal to the original text, so even
      // when it found the footer it never changed what the player sees.
      // The footer in the game is in Portuguese ("Todos os Direitos
      // Reservados"), so the English-only match never found it either.
      var originalText = String(footer.text || '');
      var combinedText = originalText.replace(/7Road/gi, 'Eternal Legends');
      if (combinedText === originalText) {
        combinedText = 'Copyright © Eternal Legends. Todos os Direitos Reservados';
      }
      var stageWidth = Number(Laya.stage && Laya.stage.width) || Number(window.innerWidth) || 1920;
      var parent = footer.parent || footer._parent;
      var parentWidth = Number(parent && parent.width) || stageWidth;
      if (parentWidth < stageWidth * 0.6) parentWidth = stageWidth;
      var oldWidth = Number(footer.width) || 0;
      var oldX = Number(footer.x) || 0;
      var centerX = oldWidth > 0 ? oldX + oldWidth / 2 : parentWidth / 2;
      if (Math.abs(centerX - parentWidth / 2) > parentWidth * 0.3) centerX = parentWidth / 2;
      var fontSize = Number(footer.fontSize || (footer.textField && footer.textField.fontSize)) || 24;
      var measuredWidth = Math.ceil(combinedText.length * fontSize * 0.58 + 40);
      try {
        var textField = footer.textField || footer._textField;
        if (textField && Number(textField.textWidth) > measuredWidth) measuredWidth = Math.ceil(Number(textField.textWidth) + 32);
      } catch (_) {}
      var maxWidth = parentWidth * 0.82;
      var newWidth = Math.min(maxWidth, Math.max(oldWidth, oldWidth * 1.8, measuredWidth));
      if (newWidth < measuredWidth) newWidth = Math.min(parentWidth * 0.9, measuredWidth);
      footer.text = combinedText;
      footer.align = 'center';
      if (typeof footer.wordWrap === 'boolean') footer.wordWrap = false;
      footer.width = newWidth;
      footer.x = centerX - newWidth / 2;
      window.__wartuneUltraCopyrightInfo = {
        originalText: originalText,
        combinedText: combinedText,
        x: footer.x,
        y: footer.y,
        width: newWidth,
        fontSize: fontSize
      };
      footer.__wartuneUltraCopyrightMounted = true;
      window.__wartuneUltraCopyrightPending = false;
    } catch (error) {
      window.__wartuneUltraCopyrightError = String(error && error.message || error);
      window.__wartuneUltraCopyrightPending = false;
    }
  };
})();
`;

const LOGO_MOUNT_PATCHED = 'window.__elLoginWindow=this,this.setLogoActive(),window.__mountWartuneUltraLogo&&window.__mountWartuneUltraLogo(this),window.__mountWartuneUltraCharacter&&window.__mountWartuneUltraCharacter(this),window.__mountWartuneUltraCopyright&&window.__mountWartuneUltraCopyright(this),this.btnLoginGame.btnInternal=3e3';

function patchLoginLogoClientBundle(source) {
  const contents = String(source);
  if (contents.includes(LOGO_MOUNT_PATCHED)) return contents;
  const occurrences = contents.split(LOGO_MOUNT_CALL).length - 1;
  if (occurrences < 1) {
    throw new Error('Could not find the login logo mount point');
  }
  return `${LOGIN_LOGO_BOOTSTRAP}${CHARACTER_BOOTSTRAP}${COPYRIGHT_BOOTSTRAP}${contents.split(LOGO_MOUNT_CALL).join(LOGO_MOUNT_PATCHED)}`;
}

module.exports = { patchLoginLogoClientBundle };
