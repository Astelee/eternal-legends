'use strict';

const LOGIN_LOGO_BOOTSTRAP = String.raw`(function(){
  if (window.__mountWartuneUltraLogo) return;
  window.__mountWartuneUltraLogo = function() {
    try {
      if (window.__wartuneUltraLogoPending || window.__wartuneUltraLogoMounted) return;
      var findLogo = function() {
        var found = null;
        var visit = function(node) {
          if (!node || found) return;
          if (node !== Laya.stage && node.visible !== false
            && Math.abs(node.x - 366.5) < 1
            && Math.abs(node.y + 1) < 1
            && Math.abs(node.width - 599) < 3
            && Math.abs(node.height - 312) < 3
            && node._children && node._children.length === 1) {
            found = node;
            return;
          }
          (node._children || []).forEach(visit);
        };
        visit(Laya.stage);
        return found;
      };
      var target = findLogo();
      if (!target) {
        window.__wartuneUltraLogoAttempts = (window.__wartuneUltraLogoAttempts || 0) + 1;
        if (window.__wartuneUltraLogoAttempts <= 600) Laya.timer.once(16, window, window.__mountWartuneUltraLogo);
        return;
      }
      if (target.__wartuneUltraLogoMounted) {
        window.__wartuneUltraLogoMounted = true;
        return;
      }
      window.__wartuneUltraLogoPending = true;
      var vanillaLogo = target.__wartuneUltraVanillaLogo || target._children[0];
      target.__wartuneUltraVanillaLogo = vanillaLogo;
      if (vanillaLogo) vanillaLogo.visible = false;

      var fallback = target.__wartuneUltraLogoFallback;
      if (!fallback) {
        fallback = new Laya.Sprite();
        fallback.name = 'wartuneUltraLogoStaticFallback';
        fallback.visible = false;
        target.__wartuneUltraLogoFallback = fallback;
        target.addChild(fallback);
        try {
          Laya.loader.load('res/game/logo/wartune-ultra-z.png', Laya.Handler.create(null, function(texture) {
            if (!texture) {
              window.__wartuneUltraLogoFallbackError = 'Could not load the static custom logo texture';
              if (!target.__wartuneUltraLogoMounted && vanillaLogo) vanillaLogo.visible = true;
              return;
            }
            if (target.__wartuneUltraLogoMounted) return;
            var fallbackScale = Math.min((target.width - 12) / 1774, (target.height - 24) / 887);
            var fallbackWidth = 1774 * fallbackScale;
            var fallbackHeight = 887 * fallbackScale;
            var fallbackFrame = Laya.Texture.createFromTexture(texture, 0, 0, 1774, 887);
            fallback.graphics.drawTexture(
              fallbackFrame,
              (target.width - fallbackWidth) / 2,
              (target.height - fallbackHeight) / 2,
              fallbackWidth,
              fallbackHeight
            );
            fallback.visible = true;
          }), null, Laya.Loader.IMAGE);
        } catch (fallbackError) {
          window.__wartuneUltraLogoFallbackError = String(fallbackError && fallbackError.message || fallbackError);
        }
      }
      var template = window.__wartuneUltraLogoTemplate;
      if (!template) {
        template = new Laya.Templet();
        window.__wartuneUltraLogoTemplate = template;
        template.once(Laya.Event.COMPLETE, template, function() {
          window.__wartuneUltraLogoReady = true;
          if (window.__wartuneUltraLogoWaiters) {
            window.__wartuneUltraLogoWaiters.splice(0).forEach(function(waiter) { waiter(); });
          }
        });
        template.once(Laya.Event.ERROR, template, function() {
          window.__wartuneUltraLogoFailed = true;
          window.__wartuneUltraLogoPending = false;
        });
        template.loadAni('res/game/logo/wartune-ultra-z.sk');
      }
      var mount = function() {
        if (window.__wartuneUltraLogoFailed || !window.__wartuneUltraLogoReady) {
          window.__wartuneUltraLogoPending = false;
          return;
        }
        try {
          var armature = template.buildArmature(1);
          var scale = Math.min((target.width - 12) / 1774, (target.height - 24) / 887);
          armature.scale(scale, scale);
          armature.pos(target.width / 2, target.height / 2);
          var oldShimmer = armature.getSlotByName('shimmerSlot');
          if (oldShimmer) oldShimmer.showDisplayByIndex(-1);
          if (vanillaLogo) vanillaLogo.visible = false;
          target.addChild(armature);
          armature.play(0, true);
          target.scrollRect = new Laya.Rectangle(0, 0, target.width, target.height);

          var baseTexture = template.getTexture('wartune-ultra-z.png');
          var logoArtwork = new Laya.Sprite();
          var artworkWidth = 1774 * scale;
          var artworkHeight = 887 * scale;
          var artworkFrame = Laya.Texture.createFromTexture(baseTexture, 0, 0, 1774, 887);
          logoArtwork.graphics.drawTexture(
            artworkFrame,
            (target.width - artworkWidth) / 2,
            (target.height - artworkHeight) / 2,
            artworkWidth,
            artworkHeight
          );
          target.addChild(logoArtwork);
          if (target.__wartuneUltraLogoFallback) target.__wartuneUltraLogoFallback.visible = false;
          var logoMask = new Laya.Sprite();
          var baseRow = artworkFrame;
          var artWidth = artworkWidth;
          var artHeight = artworkHeight;
          logoMask.graphics.drawTexture(
            baseRow,
            (target.width - artWidth) / 2,
            (target.height - artHeight) / 2,
            artWidth,
            artHeight
          );
          var sparkleTexture = window.__wartuneUltraSparkleTexture;
          if (!sparkleTexture) {
            var sparkleCanvas = new Laya.HTMLCanvas(true);
            sparkleCanvas.size(64, 64);
            var sparkleContext = sparkleCanvas.source.getContext('2d');
            var halo = sparkleContext.createRadialGradient(32, 32, 0, 32, 32, 31);
            halo.addColorStop(0, 'rgba(255,255,238,0.24)');
            halo.addColorStop(0.16, 'rgba(255,238,180,0.18)');
            halo.addColorStop(0.46, 'rgba(255,195,72,0.055)');
            halo.addColorStop(1, 'rgba(255,186,48,0)');
            sparkleContext.fillStyle = halo;
            sparkleContext.fillRect(0, 0, 64, 64);
            sparkleContext.fillStyle = 'rgba(255,255,246,0.96)';
            sparkleContext.beginPath();
            sparkleContext.moveTo(32, 6); sparkleContext.quadraticCurveTo(35, 27, 58, 32);
            sparkleContext.quadraticCurveTo(35, 35, 32, 58); sparkleContext.quadraticCurveTo(29, 35, 6, 32);
            sparkleContext.quadraticCurveTo(29, 27, 32, 6); sparkleContext.fill();
            sparkleTexture = sparkleCanvas.getTexture();
            window.__wartuneUltraSparkleTexture = sparkleTexture;
            window.__wartuneUltraSparkleCanvas = sparkleCanvas;
          }

          var glintPoints = [
            { x: 112, y: 133, size: 34, period: 3700, offset: 0 },
            { x: 194, y: 145, size: 32, period: 4300, offset: 900 },
            { x: 292, y: 128, size: 33, period: 3900, offset: 2050 },
            { x: 405, y: 144, size: 32, period: 4500, offset: 1450 },
            { x: 491, y: 135, size: 34, period: 4100, offset: 2900 },
            { x: 264, y: 221, size: 32, period: 4400, offset: 700 },
            { x: 351, y: 245, size: 34, period: 3800, offset: 2500 }
          ];
          var glintLayer = new Laya.Sprite();
          glintLayer.mask = logoMask;
          target.addChild(glintLayer);
          var glints = glintPoints.map(function(point) {
            var sprite = new Laya.Sprite();
            var size = point.size;
            sprite.graphics.drawTexture(sparkleTexture, -size / 2, -size / 2, size, size);
            sprite.pos(point.x, point.y);
            sprite.alpha = 0;
            glintLayer.addChild(sprite);
            return { sprite: sprite, point: point };
          });
          var glintStart = Date.now();
          Laya.timer.frameLoop(1, target, function() {
            if (oldShimmer && oldShimmer.displayIndex !== -1) oldShimmer.showDisplayByIndex(-1);
            var elapsed = Date.now() - glintStart;
            glints.forEach(function(entry) {
              var point = entry.point;
              var phase = ((elapsed + point.offset) % point.period) / point.period;
              var pulse = phase < 0.14 ? Math.sin(Math.PI * phase / 0.14) : 0;
              entry.sprite.alpha = pulse * 0.7;
              var scalePulse = 0.88 + pulse * 0.2;
              entry.sprite.scale(scalePulse, scalePulse);
            });
          });
          target.__wartuneUltraLogoMounted = true;
          window.__wartuneUltraLogoMounted = true;
          window.__wartuneUltraLogoPending = false;
        } catch (error) {
          window.__wartuneUltraLogoError = String(error && error.message || error);
          window.__wartuneUltraLogoPending = false;
        }
      };
      if (window.__wartuneUltraLogoReady) mount();
      else {
        window.__wartuneUltraLogoWaiters = window.__wartuneUltraLogoWaiters || [];
        window.__wartuneUltraLogoWaiters.push(mount);
      }
    } catch (error) {
      window.__wartuneUltraLogoError = String(error && error.message || error);
      window.__wartuneUltraLogoPending = false;
    }
  };
})();
`;

const LOGO_MOUNT_CALL = 'this.setLogoActive(),this.btnLoginGame.btnInternal=3e3';
const CHARACTER_BOOTSTRAP = String.raw`(function(){
  if (window.__mountWartuneUltraCharacter) return;
  window.__mountWartuneUltraCharacter = function() {
    try {
      if (window.__wartuneUltraCharacterPending || window.__wartuneUltraCharacterMounted) return;
      var findRig = function() {
        var found = null;
        var visit = function(node) {
          if (!node || found) return;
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
      window.__wartuneUltraCharacterPending = true;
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
        window.__wartuneUltraCharacterPending = false;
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
          window.__wartuneUltraCharacterPending = false;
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
          window.__wartuneUltraCharacterMounted = true;
        } catch (error) {
          window.__wartuneUltraCharacterError = String(error && error.message || error);
        }
        window.__wartuneUltraCharacterPending = false;
      }), null, Laya.Loader.IMAGE);
    } catch (error) {
      window.__wartuneUltraCharacterError = String(error && error.message || error);
      window.__wartuneUltraCharacterPending = false;
    }
  };
})();
`;

const COPYRIGHT_BOOTSTRAP = String.raw`(function(){
  if (window.__mountWartuneUltraCopyright) return;
  window.__mountWartuneUltraCopyright = function(loginWindow) {
    try {
      if (window.__wartuneUltraCopyrightMounted || window.__wartuneUltraCopyrightPending) return;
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
            && plainText.indexOf('7road') >= 0
            && plainText.indexOf('rights reserved') >= 0) {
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
          window.__wartuneUltraCopyrightError = 'Could not locate the existing 7Road copyright text';
        }
        return;
      }
      var originalText = String(footer.text || '');
      var suffix = ' And Modded By ZergLing For Local Play';
      var combinedText = originalText.indexOf(suffix.trim()) >= 0 ? originalText : originalText + suffix;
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
      window.__wartuneUltraCopyrightMounted = true;
      window.__wartuneUltraCopyrightPending = false;
    } catch (error) {
      window.__wartuneUltraCopyrightError = String(error && error.message || error);
      window.__wartuneUltraCopyrightPending = false;
    }
  };
})();
`;

const LOGO_MOUNT_PATCHED = 'this.setLogoActive(),window.__mountWartuneUltraLogo&&window.__mountWartuneUltraLogo(this),window.__mountWartuneUltraCharacter&&window.__mountWartuneUltraCharacter(this),window.__mountWartuneUltraCopyright&&window.__mountWartuneUltraCopyright(this),this.btnLoginGame.btnInternal=3e3';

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
