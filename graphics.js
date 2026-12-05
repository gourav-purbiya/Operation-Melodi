(() => {
  'use strict';

  // =========================================================================
  // GRAPHICS MODULE: 3D Angled Behind-The-Jeep Chase Camera + HD-2D Renderer
  // =========================================================================
  const W = 480;
  const H = 270;
  const ROAD_X = 138;
  const ROAD_W = 204;
  const LANE_W = 68;
  const LANES = [ROAD_X + 34, ROAD_X + 102, ROAD_X + 170];
  const ROAD_CENTER = ROAD_X + ROAD_W * 0.5;
  const HORIZON_Y = H * 0.28; // ~28% from top

  const PALETTE = {
    outline: '#120d16',
    obsidian: '#120e1a',
    obsidianLight: '#21192e',
    goldLight: '#fff099',
    goldMid: '#e6a82e',
    goldDark: '#7d5012',
    saffronLight: '#ffb347',
    saffronMid: '#f27918',
    saffronDark: '#a84208',
    whiteBright: '#fbf9f3',
    whiteShade: '#cfd4e0',
    navyLight: '#33549e',
    navyDark: '#192b59',
    crimson: '#ef4444',
    emerald: '#22c55e',
  };

  const Sprites = {};
  let texturesBuilt = false;
  let hitFlashCanvas = null;
  let hitFlashCtx = null;

  function isDrawableReady(img) {
    if (!img || typeof img !== 'object') return false;
    if ('complete' in img && !img.complete) return false;
    if ('naturalWidth' in img && img.naturalWidth <= 0) return false;
    if (!img.width || !img.height || img.width <= 0 || img.height <= 0) return false;
    return true;
  }

  function safeDrawImage(g, img, x, y, w, h) {
    if (!g || !isDrawableReady(img)) return false;
    try {
      if (w !== undefined && h !== undefined) {
        g.drawImage(img, x, y, w, h);
      } else {
        g.drawImage(img, x, y);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (g) {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
    }
    return { c, g };
  }

  function setupHiDPI(canvas, ctx) {
    if (!canvas || !ctx) return;
    const rect = typeof canvas.getBoundingClientRect === 'function'
      ? canvas.getBoundingClientRect()
      : { width: 1280, height: 720 };
    const cssW = Math.max(640, Math.round(rect.width || 1280));
    const cssH = Math.max(360, Math.round(rect.height || 720));
    const dpr = Math.min(typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1, 2.5);
    const targetW = Math.max(1280, Math.round(cssW * dpr));
    const targetH = Math.max(720, Math.round(cssH * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }

  function ensureHitFlashBuffer() {
    if (hitFlashCanvas && hitFlashCtx) return;
    const buf = makeCanvas(160, 160);
    hitFlashCanvas = buf.c;
    hitFlashCtx = buf.g;
  }

  function drawWithHitFlash(ctx, x, y, hitFlash, hitSquash, drawFn) {
    if (!ctx || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const sq = Number.isFinite(hitSquash) ? hitSquash : 0;
    const sx = 1 + sq * 0.22;
    const sy = 1 - sq * 0.18;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(sx, sy);
    ctx.translate(-x, -y);
    drawFn(ctx);

    if (hitFlash > 0) {
      ensureHitFlashBuffer();
      if (hitFlashCtx && hitFlashCanvas) {
        hitFlashCtx.clearRect(0, 0, 160, 160);
        hitFlashCtx.save();
        hitFlashCtx.translate(80 - x, 80 - y);
        drawFn(hitFlashCtx);
        hitFlashCtx.globalCompositeOperation = 'source-atop';
        hitFlashCtx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, hitFlash * 18)})`;
        hitFlashCtx.fillRect(x - 80, y - 80, 160, 160);
        hitFlashCtx.restore();
        safeDrawImage(ctx, hitFlashCanvas, x - 80, y - 80);
      }
    }
    ctx.restore();
  }

  // =========================================================================
  // 3D PERSPECTIVE PROJECTION & CAMERA HELPERS
  // =========================================================================
  function getCamera(game, player, extraZoom = 1, forcePlayerX = null) {
    const px = forcePlayerX != null ? forcePlayerX : (player ? player.x : ROAD_CENTER);
    const playerLaneNorm = (px - ROAD_CENTER) / (ROAD_W * 0.5);
    const bank = player ? (player.bank || 0) : 0;
    const liveRoll = player && player.liveRoll != null ? player.liveRoll : 0;
    const totalTilt = Math.max(-1.35, Math.min(1.35, bank * 0.85 + liveRoll * 0.5));
    const seamPhase = ((game ? game.scrollY : 0) % 128) / 128;
    const seamPitch = seamPhase < 0.10 ? Math.sin((seamPhase / 0.10) * Math.PI) * 1.4 : 0;

    return {
      horizonY: HORIZON_Y + seamPitch,
      vanishX: W * 0.5 - playerLaneNorm * 26 - totalTilt * 18,
      roll: -totalTilt * 0.0436, // ±2.5 deg camera banking
      zoom: extraZoom,
    };
  }

  function worldToLaneOffset(x) {
    return (x - ROAD_CENTER) / (ROAD_W * 0.5);
  }

  function worldYToDepth(y) {
    return Math.max(0.0, Math.min(1.18, (y + 32) / (H + 32)));
  }

  function project(cam, laneOffset, depthNorm, height = 0) {
    const d = Math.max(0.004, Math.min(1.22, depthNorm));
    const persp = Math.pow(d, 1.55);
    // Road expands smoothly from 18% of W at horizon to 88% of W at bottom camera edge
    const halfRoad = W * (0.09 + 0.35 * persp);
    const centerX = cam.vanishX + (W * 0.5 - cam.vanishX) * persp;
    const screenX = centerX + laneOffset * halfRoad;
    const scale = 0.32 + 0.98 * persp;
    const groundY = cam.horizonY + (H - cam.horizonY) * persp;
    const screenY = groundY - height * scale;
    return { x: screenX, y: screenY, groundY, scale, persp, halfRoad, depth: d };
  }

  function getThemeWeights(game) {
    const tv = game && game.visualTheme != null ? game.visualTheme : (game && game.wave ? game.wave : 1);
    const clamped = Math.max(1, Math.min(3, tv));
    if (clamped <= 2) {
      return { w1: Math.max(0, 2 - clamped), w2: Math.max(0, clamped - 1), w3: 0 };
    }
    return { w1: 0, w2: Math.max(0, 3 - clamped), w3: Math.max(0, clamped - 2) };
  }

  function getWaveMood(game) {
    if (!game || game.wave === 1) {
      return { headlightAlpha: 0.24, spotlights: false };
    }
    if (game.wave === 2) {
      return { headlightAlpha: 0.42, spotlights: false };
    }
    return {
      headlightAlpha: 0.72,
      spotlights: game.wavePhase === 'boss' || game.wavePhase === 'boss_intro',
    };
  }

  // =========================================================================
  // PROCEDURAL HIGH-RES PORTRAITS (HUD & VS Banners)
  // =========================================================================
  function buildHeroPortraitCanvas(size) {
    const { c, g } = makeCanvas(size, size);
    if (!g) return c;
    g.scale(size / 64, size / 64);
    const bg = g.createRadialGradient(32, 26, 4, 32, 32, 36);
    bg.addColorStop(0, '#593317');
    bg.addColorStop(1, '#1c1210');
    g.fillStyle = bg;
    g.fillRect(0, 0, 64, 64);

    g.fillStyle = '#ffffff';
    g.beginPath();
    g.ellipse(32, 58, 22, 16, 0, Math.PI, 0);
    g.fill();
    g.fillStyle = '#f27918';
    g.beginPath();
    g.moveTo(13, 64);
    g.lineTo(18, 45);
    g.lineTo(27, 45);
    g.lineTo(28, 64);
    g.closePath();
    g.fill();
    g.beginPath();
    g.moveTo(51, 64);
    g.lineTo(46, 45);
    g.lineTo(37, 45);
    g.lineTo(36, 64);
    g.closePath();
    g.fill();
    g.fillStyle = '#ffe373';
    g.beginPath();
    g.arc(32, 51, 1.8, 0, Math.PI * 2);
    g.arc(32, 58, 1.8, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = '#d4946a';
    g.fillRect(27, 36, 10, 10);
    const sg = g.createRadialGradient(29, 25, 4, 32, 27, 17);
    sg.addColorStop(0, '#f7c5a1');
    sg.addColorStop(1, '#cf8d63');
    g.fillStyle = sg;
    g.beginPath();
    g.ellipse(32, 27, 13, 15, 0, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = '#f4f2ec';
    g.beginPath();
    g.ellipse(32, 15, 14, 7, 0, Math.PI * 0.9, Math.PI * 2.1);
    g.fill();
    g.fillStyle = '#dcd9cf';
    g.fillRect(19, 17, 3, 10);
    g.fillRect(42, 17, 3, 10);

    g.fillStyle = '#f5f4ef';
    g.beginPath();
    g.moveTo(20, 29);
    g.quadraticCurveTo(32, 46, 44, 29);
    g.quadraticCurveTo(42, 43, 32, 44);
    g.quadraticCurveTo(22, 43, 20, 29);
    g.fill();

    g.strokeStyle = '#222633';
    g.lineWidth = 2;
    g.fillStyle = 'rgba(158, 232, 255, 0.35)';
    g.fillRect(21, 22, 9, 6);
    g.strokeRect(21, 22, 9, 6);
    g.fillRect(34, 22, 9, 6);
    g.strokeRect(34, 22, 9, 6);
    g.beginPath();
    g.moveTo(30, 24);
    g.lineTo(34, 24);
    g.stroke();
    g.fillStyle = '#ffffff';
    g.fillRect(22, 23, 3, 1.5);
    g.fillRect(35, 23, 3, 1.5);
    return c;
  }

  function buildRivalPortraitCanvas(size) {
    const { c, g } = makeCanvas(size, size);
    if (!g) return c;
    g.scale(size / 64, size / 64);
    const bg = g.createRadialGradient(32, 26, 4, 32, 32, 36);
    bg.addColorStop(0, '#4f1b24');
    bg.addColorStop(1, '#160d14');
    g.fillStyle = bg;
    g.fillRect(0, 0, 64, 64);

    g.fillStyle = '#f4f6fa';
    g.beginPath();
    g.ellipse(32, 58, 22, 16, 0, Math.PI, 0);
    g.fill();
    g.strokeStyle = '#cbd5e1';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(32, 44, 7, 0, Math.PI);
    g.stroke();

    g.fillStyle = '#c4835a';
    g.fillRect(27, 36, 10, 10);
    g.fillStyle = '#e6a87e';
    g.beginPath();
    g.ellipse(32, 27, 13, 15, 0, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = '#1e1a24';
    g.beginPath();
    g.ellipse(32, 15, 13, 7, 0, Math.PI * 0.9, Math.PI * 2.1);
    g.fill();
    g.beginPath();
    g.moveTo(20, 29);
    g.quadraticCurveTo(32, 44, 44, 29);
    g.quadraticCurveTo(42, 41, 32, 42);
    g.quadraticCurveTo(22, 41, 20, 29);
    g.fill();

    g.fillStyle = '#16131a';
    g.fillRect(23, 23, 4, 3);
    g.fillRect(37, 23, 4, 3);
    g.strokeStyle = '#ffffff';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(28, 34);
    g.quadraticCurveTo(34, 35, 37, 32);
    g.stroke();
    return c;
  }

  function buildHeroinePortraitCanvas(size) {
    const { c, g } = makeCanvas(size, size);
    if (!g) return c;
    g.scale(size / 64, size / 64);
    const bg = g.createRadialGradient(32, 26, 4, 32, 32, 36);
    bg.addColorStop(0, '#1e3a6e');
    bg.addColorStop(1, '#0d1528');
    g.fillStyle = bg;
    g.fillRect(0, 0, 64, 64);

    g.fillStyle = '#eab308';
    g.beginPath();
    g.ellipse(32, 29, 18, 20, 0, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = '#1e3a8a';
    g.beginPath();
    g.ellipse(32, 58, 22, 16, 0, Math.PI, 0);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.moveTo(26, 44);
    g.lineTo(38, 44);
    g.lineTo(32, 58);
    g.closePath();
    g.fill();
    g.fillStyle = '#16a34a';
    g.fillRect(21, 50, 2.5, 4);
    g.fillStyle = '#ffffff';
    g.fillRect(23.5, 50, 2.5, 4);
    g.fillStyle = '#dc2626';
    g.fillRect(26, 50, 2.5, 4);

    g.fillStyle = '#fbd2b8';
    g.beginPath();
    g.ellipse(32, 27, 12, 14, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fde047';
    g.beginPath();
    g.ellipse(32, 15, 14, 6, 0, Math.PI, 0);
    g.fill();
    g.fillStyle = '#1e3a8a';
    g.fillRect(25, 24, 3.5, 3.5);
    g.fillRect(35.5, 24, 3.5, 3.5);
    return c;
  }

  function buildAllSprites() {
    if (texturesBuilt && isDrawableReady(Sprites.portraitHero) && isDrawableReady(Sprites.roadCityTex)) return;
    Sprites.portraitHero = buildHeroPortraitCanvas(64);
    Sprites.portraitRival = buildRivalPortraitCanvas(64);
    Sprites.portraitHeroine = buildHeroinePortraitCanvas(64);

    // Build crisp 2x oversampled offscreen road/curb/shoulder textures for 2D mode
    const buildRoad = (c0, c1, c2, dashCol, cracked, glossy, ledGlow) => {
      const tw = 408, th = 256;
      const { c, g } = makeCanvas(tw, th);
      if (!g) return c;
      const bg = g.createLinearGradient(0, 0, tw, 0);
      bg.addColorStop(0, c0); bg.addColorStop(0.5, c1); bg.addColorStop(1, c2);
      g.fillStyle = bg; g.fillRect(0, 0, tw, th);
      let seed = cracked ? 1337 : (ledGlow ? 9091 : 7711);
      const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

      // Subtle surface grain only (zero green moss or bright patches inside playable lanes)
      for (let i = 0; i < 900; i++) {
        g.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.09)';
        g.fillRect(rnd() * tw, rnd() * th, 1.5, 1.5);
      }
      if (cracked) {
        for (let k = 0; k < 12; k++) {
          let cx = 20 + rnd() * (tw - 40), cy = rnd() * th;
          g.strokeStyle = 'rgba(12,10,14,0.42)';
          g.lineWidth = 1.2; g.beginPath(); g.moveTo(cx, cy);
          for (let s = 0; s < 4; s++) { cx += (rnd() - 0.5) * 16; cy += 8 + rnd() * 12; g.lineTo(cx, cy); }
          g.stroke();
        }
      }
      if (glossy) {
        [tw / 6, tw / 2, (tw * 5) / 6].forEach((cx) => {
          const sg = g.createLinearGradient(cx - 18, 0, cx + 18, 0);
          sg.addColorStop(0, 'rgba(186,230,253,0)');
          sg.addColorStop(0.5, 'rgba(186,230,253,0.11)');
          sg.addColorStop(1, 'rgba(186,230,253,0)');
          g.fillStyle = sg; g.fillRect(cx - 18, 0, 36, th);
        });
      }
      [tw / 3, (tw * 2) / 3].forEach((lx) => {
        for (let y = 10; y < th; y += 64) {
          if (ledGlow) {
            g.fillStyle = 'rgba(56, 189, 248, 0.35)';
            g.fillRect(lx - 5, y - 2, 10, 40);
          }
          g.fillStyle = dashCol;
          g.fillRect(lx - 3, y, 6, 36);
        }
      });
      return c;
    };

    const buildCurb = (cA, cB) => {
      const { c, g } = makeCanvas(24, 128);
      if (!g) return c;
      for (let r = 0; r < 4; r++) {
        g.fillStyle = '#141218'; g.fillRect(0, r * 32, 24, 32);
        g.fillStyle = r % 2 === 0 ? cA : cB;
        g.fillRect(2, r * 32 + 1, 20, 30);
      }
      return c;
    };

    const buildShoulder = (c0, c1, c2, lines, gravelBand = false) => {
      const tw = 276, th = 256;
      const { c, g } = makeCanvas(tw, th);
      if (!g) return c;
      const gg = g.createLinearGradient(0, 0, tw, 0);
      gg.addColorStop(0, c0);
      gg.addColorStop(gravelBand ? 0.78 : 0.75, c1);
      gg.addColorStop(1, c2);
      g.fillStyle = gg; g.fillRect(0, 0, tw, th);
      if (lines) {
        g.strokeStyle = 'rgba(0,0,0,0.28)'; g.lineWidth = 1.5;
        for (let y = 0; y < th; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(tw, y); g.stroke(); }
      }
      return c;
    };

    const flipX = (src) => {
      const { c, g } = makeCanvas(src.width, src.height);
      if (g) { g.save(); g.translate(src.width, 0); g.scale(-1, 1); safeDrawImage(g, src, 0, 0); g.restore(); }
      return c;
    };

    // Wave 1: Weathered dark charcoal asphalt + red/white hazard curbs + urban sidewalk
    Sprites.roadCityTex = buildRoad('#242028', '#38333d', '#221e26', '#ffd447', true, false, false);
    Sprites.roadTex = Sprites.roadCityTex;
    Sprites.curbCityTex = buildCurb('#ef4444', '#f8fafc');
    Sprites.curbTex = Sprites.curbCityTex;
    Sprites.shoulderCityLeft = buildShoulder('#1f191e', '#4b4146', '#3d3438', true, false);
    Sprites.shoulderCityRight = flipX(Sprites.shoulderCityLeft);

    // Wave 2: Clean dark slate-grey forest highway + mossy stone curbs + narrow gravel shoulder
    Sprites.roadJungleTex = buildRoad('#2a3138', '#3c454f', '#2a3138', '#f8fafc', false, false, false);
    Sprites.curbJungleTex = buildCurb('#65a30d', '#4d7c0f');
    Sprites.shoulderJungleLeft = buildShoulder('#0f2e16', '#215c29', '#8b7b65', false, true);
    Sprites.shoulderJungleRight = flipX(Sprites.shoulderJungleLeft);

    // Wave 3: Clean dark-indigo expressway + glowing cyan-white LED lane dividers + modern concrete barrier
    Sprites.roadTwilightTex = buildRoad('#181d34', '#262d4d', '#181d34', '#e0f2fe', false, true, true);
    Sprites.curbTwilightTex = buildCurb('#cbd5e1', '#94a3b8');
    Sprites.shoulderTwilightLeft = buildShoulder('#141830', '#252e4a', '#64748b', true, false);
    Sprites.shoulderTwilightRight = flipX(Sprites.shoulderTwilightLeft);

    texturesBuilt = true;
  }

  function drawPortraitMedallions() {
    buildAllSprites();
    const heroCanvas = typeof document !== 'undefined' ? document.getElementById('hudHeroPortrait') : null;
    if (heroCanvas && heroCanvas.getContext) {
      const g = heroCanvas.getContext('2d');
      if (g) {
        g.clearRect(0, 0, heroCanvas.width, heroCanvas.height);
        safeDrawImage(g, Sprites.portraitHero, 0, 0, heroCanvas.width, heroCanvas.height);
      }
    }
  }

  // =========================================================================
  // 3D SKYBOXES & PERSPECTIVE HIGHWAY GROUND PLANE (Waves 1, 2, 3)
  // =========================================================================
  function drawSkyboxes(ctx, game, cam) {
    const { w1, w2, w3 } = getThemeWeights(game);
    const hy = cam.horizonY + 4;
    const parallax = (cam.vanishX - W * 0.5) * 0.45;
    const t = game.t || 0;

    // WAVE 1: Fiery Orange-Crimson Smog Sky + Burning City Skyline Silhouette
    if (w1 > 0.01) {
      ctx.save();
      ctx.globalAlpha = w1;
      const sg = ctx.createLinearGradient(0, -16, 0, hy);
      sg.addColorStop(0, '#1a070c');
      sg.addColorStop(0.45, '#6e1912');
      sg.addColorStop(0.82, '#e85912');
      sg.addColorStop(1, '#ffad42');
      ctx.fillStyle = sg;
      ctx.fillRect(-20, -20, W + 40, hy + 20);

      // Smoky hazy sun behind skyline
      const sunX = W * 0.5 + parallax * 0.5;
      const sunG = ctx.createRadialGradient(sunX, hy - 14, 4, sunX, hy - 14, 58);
      sunG.addColorStop(0, 'rgba(255, 240, 170, 0.72)');
      sunG.addColorStop(1, 'rgba(255, 110, 20, 0)');
      ctx.fillStyle = sunG;
      ctx.beginPath();
      ctx.arc(sunX, hy - 14, 58, 0, Math.PI * 2);
      ctx.fill();

      // Distant city skyline silhouette
      const bWidths = [22, 30, 18, 34, 24, 28, 20, 32, 26, 20, 30, 24, 28, 22, 34, 24, 26, 22, 28];
      const bHeights = [28, 46, 22, 54, 34, 42, 25, 48, 30, 20, 44, 36, 50, 26, 38, 32, 45, 24, 35];
      let sx = -30 + parallax;
      bWidths.forEach((bw, idx) => {
        const bh = bHeights[idx % bHeights.length];
        ctx.fillStyle = idx % 2 === 0 ? '#1b0d14' : '#26131a';
        ctx.fillRect(sx, hy - bh, bw - 2, bh);
        if (idx % 3 === 0) {
          ctx.fillStyle = Math.sin(t * 10 + idx) > 0 ? '#ff8c24' : '#fde047';
          ctx.fillRect(sx + 4, hy - bh + 6, 3, 3);
          ctx.fillRect(sx + bw - 9, hy - bh + 12, 3, 3);
        }
        sx += bw;
      });
      ctx.restore();
    }

    // WAVE 2: Warm Sunlit Tropical Sky + Misty Emerald Mountains
    if (w2 > 0.01) {
      ctx.save();
      ctx.globalAlpha = w2;
      const jg = ctx.createLinearGradient(0, -16, 0, hy);
      jg.addColorStop(0, '#0c4a6e');
      jg.addColorStop(0.5, '#0d9488');
      jg.addColorStop(0.85, '#6ee7b7');
      jg.addColorStop(1, '#fef08a');
      ctx.fillStyle = jg;
      ctx.fillRect(-20, -20, W + 40, hy + 20);

      // Misty far mountain range
      ctx.fillStyle = 'rgba(20, 83, 45, 0.55)';
      ctx.beginPath();
      ctx.moveTo(-24, hy);
      for (let mx = -24; mx <= W + 40; mx += 36) {
        const my = hy - 18 - Math.abs(Math.sin(mx * 0.025 + 1.2)) * 28;
        ctx.lineTo(mx + parallax * 0.35, my);
      }
      ctx.lineTo(W + 40, hy);
      ctx.closePath();
      ctx.fill();

      // Closer lush jungle ridge silhouette
      ctx.fillStyle = '#14532d';
      ctx.beginPath();
      ctx.moveTo(-24, hy);
      for (let mx = -24; mx <= W + 40; mx += 22) {
        const my = hy - 8 - Math.abs(Math.cos(mx * 0.04)) * 16;
        ctx.lineTo(mx + parallax * 0.7, my);
      }
      ctx.lineTo(W + 40, hy);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // WAVE 3: Deep Sunset-to-Royal-Indigo Sky + Stars + Monument Horizon
    if (w3 > 0.01) {
      ctx.save();
      ctx.globalAlpha = w3;
      const tg = ctx.createLinearGradient(0, -16, 0, hy);
      tg.addColorStop(0, '#07061a');
      tg.addColorStop(0.45, '#1e1b4b');
      tg.addColorStop(0.78, '#7e2278');
      tg.addColorStop(1, '#fb923c');
      ctx.fillStyle = tg;
      ctx.fillRect(-20, -20, W + 40, hy + 20);

      // Twinkling stars in royal indigo upper sky
      for (let i = 0; i < 28; i++) {
        const stX = ((i * 73 + 17) % (W + 20)) - 10 + parallax * 0.2;
        const stY = ((i * 29 + 7) % Math.max(10, hy - 28));
        const tw = 0.45 + Math.sin(t * 4 + i * 1.9) * 0.45;
        ctx.fillStyle = `rgba(255, 250, 220, ${tw})`;
        ctx.fillRect(stX, stY, i % 4 === 0 ? 1.8 : 1.1, i % 4 === 0 ? 1.8 : 1.1);
      }

      // Glowing grand twilight monument dome silhouette on horizon
      const domX = cam.vanishX;
      ctx.fillStyle = '#1e1638';
      ctx.fillRect(-20, hy - 10, W + 40, 12);
      ctx.beginPath();
      ctx.arc(domX, hy - 10, 22, Math.PI, 0);
      ctx.fill();
      ctx.fillRect(domX - 30, hy - 22, 6, 14);
      ctx.fillRect(domX + 24, hy - 22, 6, 14);
      ctx.restore();
    }
  }

  function drawPerspectiveRoadSurface(ctx, game, cam) {
    const { w1, w2, w3 } = getThemeWeights(game);
    const hy = cam.horizonY;
    const scrollPhase = ((game.scrollY || 0) % 128) / 128;

    // Ground plane base outside the road
    const groundCol = w3 > 0.6 ? '#1c2238' : (w2 > 0.5 ? '#1c4f24' : '#2a2227');
    ctx.fillStyle = groundCol;
    ctx.fillRect(-24, hy, W + 48, H - hy + 24);

    if (w2 > 0.05) {
      ctx.save();
      ctx.globalAlpha = w2;
      const jg = ctx.createLinearGradient(0, hy, 0, H);
      jg.addColorStop(0, '#144420');
      jg.addColorStop(1, '#266b2e');
      ctx.fillStyle = jg;
      ctx.fillRect(-24, hy, W + 48, H - hy + 24);
      ctx.restore();
    }
    if (w3 > 0.05) {
      ctx.save();
      ctx.globalAlpha = w3;
      const pg = ctx.createLinearGradient(0, hy, 0, H);
      pg.addColorStop(0, '#181c36');
      pg.addColorStop(1, '#2a3352');
      ctx.fillStyle = pg;
      ctx.fillRect(-24, hy, W + 48, H - hy + 24);
      ctx.restore();
    }

    // Perspective foreshortened road slices + raised 3D curbs + dashed lane lines
    const SLICES = 28;
    const numStripes = 12;
    for (let i = 0; i < SLICES; i++) {
      const d0 = i / SLICES;
      const d1 = (i + 1) / SLICES;
      const p0 = project(cam, 0, d0);
      const p1 = project(cam, 0, d1);
      const bandPhase = Math.floor((d0 * numStripes - scrollPhase * 2 + 100) % 2);
      const alt = bandPhase === 0;

      // Blend asphalt color across the 3 wave themes (100% clean high-contrast tarmac in every wave)
      let roadFill;
      if (w3 >= 0.75) {
        roadFill = alt ? '#232946' : '#1b2038';
      } else if (w2 >= 0.6) {
        roadFill = alt ? '#3a424b' : '#303740'; // clean slate-grey forest highway tarmac
      } else {
        roadFill = alt ? '#36313b' : '#2c2730'; // crisp dark weathered charcoal asphalt
      }

      // Draw shoulder edges (narrow gravel strip on Wave 2, concrete/sidewalk on Wave 1 & 3)
      const sh0 = p0.halfRoad * 1.32;
      const sh1 = p1.halfRoad * 1.32;
      ctx.fillStyle = w3 > 0.6
        ? (alt ? '#37415c' : '#2c354d')
        : (w2 > 0.5 ? (alt ? '#8c7a62' : '#7a6953') : (alt ? '#473d41' : '#3b3236'));
      ctx.beginPath();
      ctx.moveTo(p0.x - sh0, p0.y);
      ctx.lineTo(p0.x + sh0, p0.y);
      ctx.lineTo(p1.x + sh1, p1.y + 0.8);
      ctx.lineTo(p1.x - sh1, p1.y + 0.8);
      ctx.closePath();
      ctx.fill();

      // Main 3-lane highway asphalt trapezoid
      ctx.fillStyle = roadFill;
      ctx.beginPath();
      ctx.moveTo(p0.x - p0.halfRoad, p0.y);
      ctx.lineTo(p0.x + p0.halfRoad, p0.y);
      ctx.lineTo(p1.x + p1.halfRoad, p1.y + 0.8);
      ctx.lineTo(p1.x - p1.halfRoad, p1.y + 0.8);
      ctx.closePath();
      ctx.fill();

      // Subtle glossy twilight reflection down center of Wave 3 expressway
      if (w3 > 0.15) {
        ctx.save();
        ctx.globalAlpha = w3 * 0.14;
        ctx.fillStyle = '#bae6fd';
        ctx.beginPath();
        ctx.moveTo(p0.x - p0.halfRoad * 0.35, p0.y);
        ctx.lineTo(p0.x + p0.halfRoad * 0.35, p0.y);
        ctx.lineTo(p1.x + p1.halfRoad * 0.35, p1.y + 0.8);
        ctx.lineTo(p1.x - p1.halfRoad * 0.35, p1.y + 0.8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // 3D Raised Curbs strictly outside playable lanes (Wave 1: red/white hazard; Wave 2: mossy stone; Wave 3: clean concrete barriers)
      const cw0 = p0.halfRoad * 0.085;
      const cw1 = p1.halfRoad * 0.085;
      const ch0 = p0.scale * (w3 > 0.6 ? 3.2 : 2.5);
      const ch1 = p1.scale * (w3 > 0.6 ? 3.2 : 2.5);
      const curbTopCol = w3 > 0.6
        ? (alt ? '#e2e8f0' : '#cbd5e1')
        : (w2 > 0.5 ? (alt ? '#65a30d' : '#4d7c0f') : (alt ? '#ef4444' : '#f8fafc'));
      const curbSideCol = w3 > 0.6 ? '#475569' : (w2 > 0.5 ? '#263d14' : '#1f181c');

      [-1, 1].forEach((dir) => {
        const ix0 = p0.x + dir * p0.halfRoad;
        const ox0 = p0.x + dir * (p0.halfRoad + cw0);
        const ix1 = p1.x + dir * p1.halfRoad;
        const ox1 = p1.x + dir * (p1.halfRoad + cw1);
        ctx.fillStyle = curbSideCol;
        ctx.beginPath();
        ctx.moveTo(ix0, p0.y);
        ctx.lineTo(ix0, p0.y - ch0);
        ctx.lineTo(ix1, p1.y + 0.8 - ch1);
        ctx.lineTo(ix1, p1.y + 0.8);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = curbTopCol;
        ctx.beginPath();
        ctx.moveTo(ix0, p0.y - ch0);
        ctx.lineTo(ox0, p0.y - ch0);
        ctx.lineTo(ox1, p1.y + 0.8 - ch1);
        ctx.lineTo(ix1, p1.y + 0.8 - ch1);
        ctx.closePath();
        ctx.fill();
      });

      // Depth-foreshortened dashed lane lines
      if (alt) {
        const lw0 = Math.max(0.8, p0.halfRoad * 0.030);
        const lw1 = Math.max(0.8, p1.halfRoad * 0.030);
        ctx.fillStyle = w3 > 0.6 ? '#e0f2fe' : (w2 > 0.5 ? '#f8fafc' : '#ffd447');
        [-0.333, 0.333].forEach((lo) => {
          const lx0 = p0.x + lo * p0.halfRoad;
          const lx1 = p1.x + lo * p1.halfRoad;
          ctx.beginPath();
          ctx.moveTo(lx0 - lw0, p0.y);
          ctx.lineTo(lx0 + lw0, p0.y);
          ctx.lineTo(lx1 + lw1, p1.y + 0.6);
          ctx.lineTo(lx1 - lw1, p1.y + 0.6);
          ctx.closePath();
          ctx.fill();
        });
      }
    }

    // Soft warm sunbeams & gentle glowing fireflies strictly along Wave 2 OUTER jungle shoulders (zero over playable lanes!)
    if (w2 > 0.08) {
      ctx.save();
      ctx.globalAlpha = w2 * 0.25;
      [-1.55, 1.55].forEach((lo, si) => {
        const pSh = project(cam, lo, 0.55, 0);
        const sg = ctx.createRadialGradient(pSh.x, pSh.groundY, 2, pSh.x, pSh.groundY, 34);
        sg.addColorStop(0, 'rgba(254, 240, 138, 0.45)');
        sg.addColorStop(1, 'rgba(74, 222, 128, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(pSh.x, pSh.groundY, 34, 0, Math.PI * 2);
        ctx.fill();
      });
      const t = game.t || 0;
      ctx.globalAlpha = w2 * 0.72;
      for (let i = 0; i < 10; i++) {
        const sideDir = i % 2 === 0 ? -1 : 1;
        const lo = sideDir * (1.38 + (i % 3) * 0.28);
        const d = ((i * 0.17 + t * 0.14) % 0.9) + 0.08;
        const pf = project(cam, lo, d, 12 + Math.sin(t * 4 + i) * 6);
        ctx.fillStyle = '#d9f99d';
        ctx.beginPath();
        ctx.arc(pf.x, pf.y, Math.max(0.8, 1.8 * pf.scale), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Sparse low-alpha outer embers in Wave 1 only (strictly outside road lanes so never mistaken for enemy bullets!)
    if (w1 > 0.08) {
      const t = game.t || 0;
      ctx.save();
      ctx.globalAlpha = w1 * 0.36;
      for (let i = 0; i < 10; i++) {
        const sideDir = i % 2 === 0 ? -1 : 1;
        const lo = sideDir * (1.35 + (i % 3) * 0.3);
        const d = ((i * 0.13 + t * 0.22) % 0.9) + 0.05;
        const pe = project(cam, lo, d, 16 + ((t * 20 + i * 7) % 24));
        ctx.fillStyle = i % 2 === 0 ? '#ff9524' : '#fde047';
        ctx.beginPath();
        ctx.arc(pe.x, pe.y, Math.max(0.6, 1.5 * pe.scale), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Distant horizon atmospheric haze seam blend
    const hazeG = ctx.createLinearGradient(0, hy - 5, 0, hy + 16);
    hazeG.addColorStop(0, w3 > 0.6 ? 'rgba(251, 146, 60, 0.35)' : (w2 > 0.5 ? 'rgba(134, 239, 172, 0.32)' : 'rgba(255, 140, 40, 0.38)'));
    hazeG.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = hazeG;
    ctx.fillRect(-24, hy - 5, W + 48, 22);
  }

  // =========================================================================
  // 3D EXTRUDED ROADSIDE PROPS (City Buildings, Jungle Trees, Arches, Pillars)
  // =========================================================================
  function drawBuilding3D(ctx, cam, sideDir, depthNorm, t, seed) {
    // Strictly placed well outside outer curbs (lo >= 1.72) so buildings & flames never clip road lanes
    const lo = sideDir * (1.76 + (seed % 2) * 0.25);
    const pBase = project(cam, lo, depthNorm, 0);
    const pTop = project(cam, lo, depthNorm, 52 + (seed % 3) * 14);
    const s = pBase.scale;
    const fw = 34 * s;
    const depthOffset = sideDir * -12 * s;

    const frontX = sideDir < 0 ? pBase.x - fw : pBase.x;
    const sideX = sideDir < 0 ? pBase.x : pBase.x;
    const topY = pTop.y;
    const botY = pBase.groundY;

    // Ground shadow onto sidewalk
    ctx.fillStyle = 'rgba(10, 6, 10, 0.38)';
    ctx.beginPath();
    ctx.ellipse(pBase.x - sideDir * 10 * s, botY, 30 * s, 7 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // Angled 3D inner side wall facing the highway
    ctx.fillStyle = '#38252b';
    ctx.beginPath();
    ctx.moveTo(sideX, topY);
    ctx.lineTo(sideX + depthOffset, topY + 6 * s);
    ctx.lineTo(sideX + depthOffset, botY - 2 * s);
    ctx.lineTo(sideX, botY);
    ctx.closePath();
    ctx.fill();

    // Front building facade
    ctx.fillStyle = seed % 2 === 0 ? '#241820' : '#1b1218';
    ctx.fillRect(frontX, topY, fw, botY - topY);
    ctx.strokeStyle = '#0c080c';
    ctx.lineWidth = Math.max(0.8, 1.2 * s);
    ctx.strokeRect(frontX, topY, fw, botY - topY);

    // Glowing lit fire windows on front & side walls
    const rows = 4;
    for (let r = 0; r < rows; r++) {
      const wy = topY + (r + 0.5) * ((botY - topY) / (rows + 0.5));
      for (let c = 0; c < 3; c++) {
        if ((r + c + seed) % 2 === 0) {
          const flick = Math.sin(t * 14 + seed + r + c) > 0;
          ctx.fillStyle = flick ? '#ff8c24' : '#fde047';
          ctx.fillRect(frontX + (c + 0.35) * (fw / 3.4), wy, 5 * s, 5 * s);
        }
      }
      if ((r + seed) % 2 === 0) {
        ctx.fillStyle = '#ff9524';
        ctx.fillRect(sideX + depthOffset * 0.55 - 2 * s, wy + 2 * s, 4 * s, 4 * s);
      }
    }

    // Tall animated rooftop fire plumes & rising dark smoke
    for (let f = 0; f < 2; f++) {
      const fx = frontX + (0.3 + f * 0.45) * fw;
      const fh = (14 + Math.sin(t * 18 + seed + f * 2) * 5) * s;
      const sway = Math.cos(t * 14 + f) * 4 * s;
      const smY = topY - (14 + ((t * 32 + f * 12 + seed * 7) % 24)) * s;
      ctx.fillStyle = 'rgba(26, 20, 24, 0.55)';
      ctx.beginPath();
      ctx.arc(fx + sway, smY, 8 * s, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ff6b1a';
      ctx.beginPath();
      ctx.moveTo(fx - 7 * s, topY + 2 * s);
      ctx.quadraticCurveTo(fx + sway, topY - fh, fx + 7 * s, topY + 2 * s);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fff099';
      ctx.beginPath();
      ctx.moveTo(fx - 3.5 * s, topY + 2 * s);
      ctx.quadraticCurveTo(fx + sway * 0.5, topY - fh * 0.65, fx + 3.5 * s, topY + 2 * s);
      ctx.closePath();
      ctx.fill();
    }
  }

  function drawJungleTree3D(ctx, cam, sideDir, depthNorm, t, seed) {
    // Strict outer curb clearance: trunk placed at lo >= 1.72 so foliage & shadows stay 100% off the 3 lanes!
    const lo = sideDir * (1.74 + (seed % 2) * 0.42);
    const pBase = project(cam, lo, depthNorm, 0);
    const pTop = project(cam, lo, depthNorm, 48);
    const s = pBase.scale;
    const sway = Math.sin(t * 2.5 + seed + depthNorm * 5) * 2.4 * s;

    // Ground shadow kept strictly on outer shoulder
    ctx.fillStyle = 'rgba(10, 28, 14, 0.34)';
    ctx.beginPath();
    ctx.ellipse(pBase.x, pBase.groundY, 16 * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // Tall upright trunk
    const tg = ctx.createLinearGradient(pBase.x - 4 * s, 0, pBase.x + 4 * s, 0);
    tg.addColorStop(0, '#854d0e');
    tg.addColorStop(1, '#422006');
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.moveTo(pBase.x - 4.5 * s, pBase.groundY);
    ctx.lineTo(pTop.x - 2.5 * s + sway * 0.3, pTop.y + 12 * s);
    ctx.lineTo(pTop.x + 2.5 * s + sway * 0.3, pTop.y + 12 * s);
    ctx.lineTo(pBase.x + 4.5 * s, pBase.groundY);
    ctx.closePath();
    ctx.fill();

    // Multi-tiered canopy & palm fronds kept outward of the curb boundary
    const puffs = [
      { ox: sideDir * 4, oy: 12, r: 12, c: '#15803d' },
      { ox: sideDir * 11, oy: 10, r: 13, c: '#166534' },
      { ox: sideDir * 2, oy: 3, r: 13, c: '#22c55e' },
      { ox: sideDir * 6, oy: -4, r: 12, c: '#4ade80' },
    ];
    puffs.forEach((pf) => {
      const cx = pTop.x + pf.ox * s + sway;
      const cy = pTop.y + pf.oy * s;
      const rg = ctx.createRadialGradient(cx - pf.r * 0.3 * s, cy - pf.r * 0.3 * s, 1, cx, cy, Math.max(1, pf.r * s));
      rg.addColorStop(0, pf.c);
      rg.addColorStop(1, '#0f3d1d');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.5, pf.r * s), 0, Math.PI * 2);
      ctx.fill();
    });

    // Hanging jungle vines & dense outer shoulder ferns/mile-marker (strictly outside curb!)
    if (seed % 2 === 0) {
      const vx = pTop.x + sideDir * 4 * s + sway;
      const vy = pTop.y + 12 * s;
      ctx.strokeStyle = '#16a34a';
      ctx.lineWidth = Math.max(1, 2 * s);
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.quadraticCurveTo(vx + sway * 1.2, vy + 10 * s, vx + sway * 0.8, vy + 18 * s);
      ctx.stroke();
    } else {
      // Wooden highway mile-marker post on shoulder
      const pMarker = project(cam, sideDir * 1.26, depthNorm, 0);
      ctx.fillStyle = '#fde047';
      ctx.fillRect(pMarker.x - 2.5 * pMarker.scale, pMarker.groundY - 10 * pMarker.scale, 5 * pMarker.scale, 10 * pMarker.scale);
      ctx.fillStyle = '#15803d';
      ctx.fillRect(pMarker.x - 2.5 * pMarker.scale, pMarker.groundY - 10 * pMarker.scale, 5 * pMarker.scale, 3.5 * pMarker.scale);
    }
  }

  function drawBanner3D(ctx, cam, sideDir, depthNorm, t, tricolor = true) {
    // Banner flag extends OUTWARD from outer pole (sideDir * 1.32) so zero banner cloth ever enters the road
    const lo = sideDir * 1.32;
    const pBase = project(cam, lo, depthNorm, 0);
    const pTop = project(cam, lo, depthNorm, 26);
    const s = pBase.scale;

    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(pBase.x - 1 * s, pTop.y, 2 * s, pBase.groundY - pTop.y);
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(pTop.x, pTop.y, 2 * s, 0, Math.PI * 2);
    ctx.fill();

    const cols = tricolor ? ['#ff8c24', '#ffffff', '#16a34a'] : ['#f59e0b', '#dc2626', '#f59e0b'];
    const wave = Math.sin(t * 10 + depthNorm * 8) * 2.2 * s;
    const bw = 15 * s;
    const bh = 3.2 * s;
    cols.forEach((col, bi) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(pTop.x, pTop.y + bi * bh);
      ctx.lineTo(pTop.x + sideDir * bw, pTop.y + bi * bh + wave);
      ctx.lineTo(pTop.x + sideDir * bw, pTop.y + (bi + 1) * bh + wave);
      ctx.lineTo(pTop.x, pTop.y + (bi + 1) * bh);
      ctx.closePath();
      ctx.fill();
    });
  }

  function drawStonePillar3D(ctx, cam, sideDir, depthNorm, t) {
    const lo = sideDir * 1.24;
    const pBase = project(cam, lo, depthNorm, 0);
    const pTop = project(cam, lo, depthNorm, 32);
    const s = pBase.scale;
    const pw = 8 * s;

    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(pBase.x - pw * 0.5, pTop.y, pw, pBase.groundY - pTop.y);
    ctx.fillStyle = '#eab308';
    ctx.fillRect(pBase.x - pw * 0.65, pTop.y - 2 * s, pw * 1.3, 3 * s);
    ctx.fillStyle = '#fff099';
    ctx.beginPath();
    ctx.arc(pTop.x, pTop.y - 4 * s, (2.6 + Math.sin(t * 6 + depthNorm * 5) * 0.4) * s, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawFloodlight3D(ctx, cam, sideDir, depthNorm) {
    const lo = sideDir * 1.38;
    const pBase = project(cam, lo, depthNorm, 0);
    const pTop = project(cam, lo, depthNorm, 50);
    const pHead = project(cam, sideDir * 0.92, depthNorm, 48);
    const s = pBase.scale;

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = Math.max(1, 2.5 * s);
    ctx.beginPath();
    ctx.moveTo(pBase.x, pBase.groundY);
    ctx.lineTo(pTop.x, pTop.y);
    ctx.lineTo(pHead.x, pHead.y);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(pHead.x, pHead.y, 3 * s, 0, Math.PI * 2);
    ctx.fill();

    // Clean warm-white streetlamp light pool strictly on outer shoulder (zero glare over playable lanes)
    const pGround = project(cam, sideDir * 1.26, depthNorm, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const lg = ctx.createLinearGradient(pHead.x, pHead.y, pGround.x, pGround.groundY);
    lg.addColorStop(0, 'rgba(255, 250, 228, 0.34)');
    lg.addColorStop(1, 'rgba(224, 242, 254, 0)');
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(pHead.x - 2 * s, pHead.y);
    ctx.lineTo(pHead.x + 2 * s, pHead.y);
    ctx.lineTo(pGround.x + 18 * s, pGround.groundY);
    ctx.lineTo(pGround.x - 18 * s, pGround.groundY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawOverheadArch3D(ctx, cam, depthNorm, t, isTwilightMonument = false) {
    const pL0 = project(cam, -1.18, depthNorm, 0);
    const pR0 = project(cam, 1.18, depthNorm, 0);
    const pL1 = project(cam, -1.18, depthNorm, 68);
    const pR1 = project(cam, 1.18, depthNorm, 68);
    const s = pL0.scale;
    const beamH = 12 * s;
    const postW = 8 * s;

    // Ground shadow strip across highway below arch
    ctx.fillStyle = 'rgba(8, 6, 16, 0.28)';
    ctx.fillRect(pL0.x, pL0.groundY - 3 * s, pR0.x - pL0.x, 6 * s);

    // Tall vertical pillars
    [pL0, pR0].forEach((pb, idx) => {
      const pt = idx === 0 ? pL1 : pR1;
      const pg = ctx.createLinearGradient(pb.x - postW * 0.5, 0, pb.x + postW * 0.5, 0);
      pg.addColorStop(0, isTwilightMonument ? '#fde68a' : '#ffe373');
      pg.addColorStop(0.5, '#d97706');
      pg.addColorStop(1, '#78350f');
      ctx.fillStyle = pg;
      ctx.fillRect(pb.x - postW * 0.5, pt.y, postW, pb.groundY - pt.y);
    });

    // Overhead cross-gantry passing OVER the camera!
    const ag = ctx.createLinearGradient(pL1.x, pL1.y, pR1.x, pR1.y);
    if (isTwilightMonument) {
      ag.addColorStop(0, '#f59e0b');
      ag.addColorStop(0.5, '#fef3c7');
      ag.addColorStop(1, '#d97706');
    } else {
      ag.addColorStop(0, '#f27918');
      ag.addColorStop(0.5, '#fbf8f1');
      ag.addColorStop(1, '#16a34a');
    }
    ctx.fillStyle = ag;
    ctx.beginPath();
    ctx.roundRect(pL1.x - postW * 0.5, pL1.y - beamH * 0.5, (pR1.x - pL1.x) + postW, beamH, 3 * s);
    ctx.fill();
    ctx.strokeStyle = '#fff099';
    ctx.lineWidth = Math.max(0.8, 1.4 * s);
    ctx.stroke();

    if (isTwilightMonument) {
      const ty = pL1.y - beamH * 0.25;
      const tw = pR1.x - pL1.x;
      ctx.fillStyle = '#ff8c24';
      ctx.fillRect(pL1.x, ty, tw, beamH * 0.18);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(pL1.x, ty + beamH * 0.18, tw, beamH * 0.18);
      ctx.fillStyle = '#16a34a';
      ctx.fillRect(pL1.x, ty + beamH * 0.36, tw, beamH * 0.18);
    } else {
      for (let k = 0.08; k <= 0.92; k += 0.12) {
        const gx = pL1.x + (pR1.x - pL1.x) * k;
        ctx.fillStyle = Math.round(k * 10) % 2 === 0 ? '#ff9524' : '#fde047';
        ctx.beginPath();
        ctx.arc(gx, pL1.y + beamH * 0.6, 2.2 * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // =========================================================================
  // 3D ANGLED REAR-3/4 HERO JEEP & REAR/FRONT-3/4 RIVAL JEEP
  // =========================================================================
  function drawWheel3D(ctx, x, y, w, h, t) {
    ctx.fillStyle = '#0f0d13';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 2);
    ctx.fill();
    const spin = Math.floor(t * 28) % 3;
    ctx.fillStyle = '#334155';
    for (let ty = 1 + spin; ty < h - 1; ty += 3) {
      ctx.fillRect(x + 1, y + ty, w - 2, 1.5);
    }
  }

  function drawHeroJeep3D(ctx, cam, game, player, x, y, recoil = 0, muzzle = false, hasHeroine = false) {
    const lo = worldToLaneOffset(x);
    const d = worldYToDepth(y);
    const p = project(cam, lo, d, 0);
    const s = p.scale;
    const bounce = Math.sin((game.t || 0) * 16) * 0.8 * s;
    const bank = player.bank !== undefined ? player.bank : (player.tilt || 0);

    // Warm ground shadow & projected headlight cones streaming toward horizon
    ctx.save();
    ctx.fillStyle = 'rgba(8, 6, 12, 0.48)';
    ctx.beginPath();
    ctx.ellipse(p.x + bank * 3 * s, p.groundY + 2 * s, 26 * s, 8 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // Additive Headlight Cones projecting forward along highway perspective
    const mood = getWaveMood(game);
    const pAhead = project(cam, lo, Math.max(0.08, d - 0.35), 0);
    ctx.globalCompositeOperation = 'lighter';
    const hg = ctx.createLinearGradient(p.x, p.groundY - 4 * s, pAhead.x, pAhead.groundY);
    hg.addColorStop(0, `rgba(255, 240, 170, ${mood.headlightAlpha})`);
    hg.addColorStop(1, 'rgba(255, 220, 120, 0)');
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.moveTo(p.x - 14 * s, p.groundY - 4 * s);
    ctx.lineTo(p.x + 14 * s, p.groundY - 4 * s);
    ctx.lineTo(pAhead.x + 36 * pAhead.scale, pAhead.groundY);
    ctx.lineTo(pAhead.x - 36 * pAhead.scale, pAhead.groundY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(p.x, p.groundY + bounce);
    ctx.scale(s, s);
    ctx.rotate(bank * 0.14);

    // Wide spinning rear tires + visible front corner tires
    drawWheel3D(ctx, -23, -15, 7, 15, game.t);
    drawWheel3D(ctx, 16, -15, 7, 15, game.t);
    drawWheel3D(ctx, -20, -28, 5, 10, game.t);
    drawWheel3D(ctx, 15, -28, 5, 10, game.t);

    // Front Hood extending forward toward horizon (perspectively tapered!)
    const hoodG = ctx.createLinearGradient(0, -34, 0, -20);
    hoodG.addColorStop(0, '#ffb347');
    hoodG.addColorStop(1, '#f27918');
    ctx.fillStyle = hoodG;
    ctx.beginPath();
    ctx.moveTo(-13, -24);
    ctx.lineTo(-10, -35);
    ctx.lineTo(10, -35);
    ctx.lineTo(13, -24);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(-3.5, -24);
    ctx.lineTo(-2.5, -35);
    ctx.lineTo(2.5, -35);
    ctx.lineTo(3.5, -24);
    ctx.closePath();
    ctx.fill();

    // Hood muzzle flash reflection
    if (muzzle) {
      ctx.fillStyle = player.tripleTimer > 0 ? 'rgba(78, 242, 255, 0.7)' : 'rgba(255, 245, 180, 0.75)';
      ctx.beginPath();
      ctx.moveTo(-10, -35);
      ctx.lineTo(10, -35);
      ctx.lineTo(12, -25);
      ctx.lineTo(-12, -25);
      ctx.closePath();
      ctx.fill();
    }

    // Slanted Windshield
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(-14, -22);
    ctx.lineTo(-12, -27);
    ctx.lineTo(12, -27);
    ctx.lineTo(14, -22);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Open-top cabin interior + side armor walls
    ctx.fillStyle = '#241a18';
    ctx.beginPath();
    ctx.roundRect(-15, -22, 30, 14, 2);
    ctx.fill();
    ctx.fillStyle = '#f27918';
    ctx.fillRect(-18, -23, 3.5, 18);
    ctx.fillRect(14.5, -23, 3.5, 18);

    // HERO seated inside facing forward (Rear-3/4 chase view: white kurta, saffron Nehru jacket, white hair & beard)
    const flutter = Math.sin(game.t * 24) * 1.4;
    const hOff = hasHeroine ? -5.5 : 0;
    ctx.save();
    ctx.translate(hOff, -15);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(-7.5, -4, 15, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#ff8c24';
    ctx.beginPath();
    ctx.roundRect(-6.5, -4, 13, 8, 2);
    ctx.fill();
    // Neck & head with white hair + white hair wisps fluttering back
    ctx.fillStyle = '#e6a87e';
    ctx.beginPath();
    ctx.arc(0, -8, 4.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#faf9f5';
    ctx.beginPath();
    ctx.arc(0, -9, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#faf9f5';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-3, -6);
    ctx.quadraticCurveTo(-4.5 + flutter * 0.4, -2, -3 + flutter, 1);
    ctx.moveTo(3, -6);
    ctx.quadraticCurveTo(4.5 - flutter * 0.4, -2, 3 - flutter, 1);
    ctx.stroke();
    ctx.restore();

    // Rescued HEROINE seated beside Hero in Victory Drive-off!
    if (hasHeroine) {
      const hw = Math.sin(game.t * 20) * 1.6;
      ctx.save();
      ctx.translate(6.5, -14.5);
      // Navy blazer back
      ctx.fillStyle = '#1e3a8a';
      ctx.beginPath();
      ctx.roundRect(-5, -4, 10, 9, 2.5);
      ctx.fill();
      // Shoulder-length fluttering blonde hair
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.ellipse(0, -8, 5, 5.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-3, -6);
      ctx.quadraticCurveTo(-4 + hw * 0.5, -1, -2.5 + hw, 2);
      ctx.moveTo(3, -6);
      ctx.quadraticCurveTo(4 - hw * 0.5, -1, 2.5 - hw, 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3D Vertical Rear Tailgate Body, Roll Bar, Spare Tire, Taillights & Exhausts
    const tailG = ctx.createLinearGradient(0, -10, 0, 4);
    tailG.addColorStop(0, '#f8f6f0');
    tailG.addColorStop(0.5, '#e2dfd5');
    tailG.addColorStop(1, '#a8a29e');
    ctx.fillStyle = tailG;
    ctx.beginPath();
    ctx.roundRect(-18, -10, 36, 14, 3);
    ctx.fill();
    ctx.strokeStyle = PALETTE.outline;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Saffron rear racing trim
    ctx.fillStyle = '#f27918';
    ctx.fillRect(-17, -9, 34, 4);

    // Metallic Roll Cage overhead
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-14, -10);
    ctx.lineTo(-12, -23);
    ctx.lineTo(12, -23);
    ctx.lineTo(14, -10);
    ctx.stroke();

    // Twin Front/Roof Turret Barrels aimed toward horizon (with recoil + starburst flash!)
    const ty = -37 + recoil;
    ctx.fillStyle = '#334155';
    ctx.fillRect(-5, ty + 4, 10, 7);
    ctx.fillStyle = player.tripleTimer > 0 ? '#38bdf8' : '#eab308';
    ctx.fillRect(-3.5, ty + 5, 7, 4);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(-3.2, ty - 4, 2.2, 9);
    ctx.fillRect(1, ty - 4, 2.2, 9);

    if (muzzle) {
      const spikes = 8;
      const isTri = player.tripleTimer > 0;
      ctx.save();
      ctx.translate(0, ty - 5);
      ctx.rotate(player.muzzleAngle || 0);
      ctx.fillStyle = isTri ? '#4ef2ff' : '#ff9524';
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const rad = i % 2 === 0 ? (isTri ? 12 : 9) : 3;
        const a = (i * Math.PI) / spikes;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, isTri ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Mounted Rear Spare Tire
    ctx.fillStyle = '#18181b';
    ctx.beginPath();
    ctx.arc(0, -3, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#94a3b8';
    ctx.beginPath();
    ctx.arc(0, -3, 2.6, 0, Math.PI * 2);
    ctx.fill();

    // Glowing Red Taillights + Bumper + Exhaust Pipes
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-16, -6, 5, 3);
    ctx.fillRect(11, -6, 5, 3);
    ctx.fillStyle = '#334155';
    ctx.fillRect(-19, 1, 38, 3.5);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(-12, 3, 3, 3);
    ctx.fillRect(9, 3, 3, 3);

    // Shield Dome / Triple Aura / Dizzy Rings
    if (player.shieldHits > 0) {
      ctx.strokeStyle = Math.floor(game.t * 10) % 2 === 0 ? '#fff099' : '#f59e0b';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(0, -14, 25, 22, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (player.tripleTimer > 0) {
      ctx.strokeStyle = 'rgba(78, 242, 255, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(0, -14, 23, 20, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (player.dizzyTimer > 0) {
      ctx.save();
      ctx.translate(0, -14);
      ctx.rotate(game.t * 5);
      ctx.strokeStyle = 'rgba(78, 242, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.ellipse(0, 0, 26, 20, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    if (player.dizzyTimer > 0) {
      drawDizzyStars(ctx, p.x, p.groundY - 36 * s, game.t, s);
    }
  }

  function drawRivalJeep3D(ctx, cam, game, x, y, facingFront = false, bubbleText = null, enraged = false, throwAnim = 0, opts = {}) {
    const lo = worldToLaneOffset(x);
    const d = worldYToDepth(y);
    const p = project(cam, lo, d, opts.height || 0);
    const s = p.scale * 1.05;
    const bounce = opts.wrecked ? 0 : Math.sin((game.t || 0) * 14 + 1) * 0.8 * s;

    // Ground shadow
    ctx.fillStyle = 'rgba(8, 6, 12, 0.45)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.groundY + 2 * s, 28 * s, 8 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(p.x, p.groundY + bounce);
    ctx.scale(s, s);
    if (opts.rot) ctx.rotate(opts.rot);

    if (enraged) {
      const pulse = 0.7 + Math.sin(game.t * 22) * 0.3;
      ctx.strokeStyle = Math.floor(game.t * 14) % 2 === 0 ? '#ff2b2b' : '#fde047';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(0, -16, 29 + pulse * 2, 24 + pulse * 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Rugged oversized tires
    if (!opts.wrecked) drawWheel3D(ctx, -24, -15, 7, 15, game.t);
    drawWheel3D(ctx, 17, -15, 7, 15, game.t);

    if (facingFront) {
      // FRONT-3/4 Boss Showdown Perspective (facing Hero down the highway!)
      const bodyG = ctx.createLinearGradient(-18, -32, 18, 2);
      bodyG.addColorStop(0, '#363b4a');
      bodyG.addColorStop(1, '#14161f');
      ctx.fillStyle = bodyG;
      ctx.beginPath();
      ctx.roundRect(-19, -24, 38, 24, 4);
      ctx.fill();
      ctx.strokeStyle = PALETTE.outline;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // White hood V-stripe + aggressive front grille & quad roof spotlights
      ctx.fillStyle = '#f1f5f9';
      ctx.beginPath();
      ctx.moveTo(-10, -14);
      ctx.lineTo(10, -14);
      ctx.lineTo(4, -2);
      ctx.lineTo(-4, -2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.fillRect(-16, -2, 32, 5);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(-17, -7, 5, 3);
      ctx.fillRect(12, -7, 5, 3);

      // Windshield & Roof Spotlight Bar
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.roundRect(-15, -30, 30, 8, 2);
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(-15, -33, 30, 3);
      [-9, -3, 3, 9].forEach((sx) => {
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(sx, -32, 2, 0, Math.PI * 2);
        ctx.fill();
      });

      // Rival Driver (white T-shirt + dark beard) leaning out if throwing crates
      const throwLeanX = throwAnim > 0 ? Math.sin(throwAnim * Math.PI) * 5 : 0;
      ctx.save();
      ctx.translate(-6 + throwLeanX, -23);
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.roundRect(-5, -3, 10, 7, 2);
      ctx.fill();
      ctx.fillStyle = '#e2a37a';
      ctx.beginPath();
      ctx.arc(0, -6, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1f1b24';
      ctx.beginPath();
      ctx.arc(0, -7.5, 4.2, Math.PI, 0);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -4.5, 3.6, 0.15, Math.PI - 0.15);
      ctx.fill();
      ctx.restore();

      // Heroine in Passenger Seat waving for help!
      if (!opts.hideHeroine) {
        const waveAng = Math.sin(game.t * 11) * 0.45;
        ctx.save();
        ctx.translate(7, -23);
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.ellipse(0, -6, 5.5, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1e3a8a';
        ctx.beginPath();
        ctx.roundRect(-5, -3, 10, 7, 2);
        ctx.fill();
        ctx.fillStyle = '#fad0b4';
        ctx.beginPath();
        ctx.arc(0, -6.5, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.rotate(-0.8 + waveAng);
        ctx.strokeStyle = '#fad0b4';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(4, 0);
        ctx.lineTo(4, -8);
        ctx.stroke();
        ctx.restore();
      }
    } else {
      // REAR-3/4 Chase View (driving ahead up the highway!)
      ctx.fillStyle = '#14161f';
      ctx.beginPath();
      ctx.roundRect(-19, -24, 38, 25, 4);
      ctx.fill();
      ctx.strokeStyle = PALETTE.outline;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Open cabin top showing Rival + Heroine leaning over back/side
      ctx.fillStyle = '#0f0c14';
      ctx.fillRect(-15, -26, 30, 11);

      // Rival driver
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.roundRect(-12, -25, 10, 8, 2);
      ctx.fill();
      ctx.fillStyle = '#1f1b24';
      ctx.beginPath();
      ctx.arc(-7, -28, 4.2, 0, Math.PI * 2);
      ctx.fill();

      // Heroine leaning over back/side waving for help!
      if (!opts.hideHeroine) {
        const waveAng = Math.sin(game.t * 11) * 0.45;
        const hairW = Math.sin(game.t * 22) * 1.6;
        ctx.save();
        ctx.translate(7, -24);
        ctx.fillStyle = '#1e3a8a';
        ctx.beginPath();
        ctx.roundRect(-5, -2, 10, 8, 2);
        ctx.fill();
        // Italian flag pin on blazer collar
        ctx.fillStyle = '#16a34a';
        ctx.fillRect(-3, 0, 1.2, 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-1.8, 0, 1.2, 2);
        ctx.fillStyle = '#dc2626';
        ctx.fillRect(-0.6, 0, 1.2, 2);

        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.ellipse(0, -5, 5.2, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(-2, -4);
        ctx.quadraticCurveTo(-3 + hairW * 0.5, 1, -2 + hairW, 4);
        ctx.stroke();

        ctx.save();
        ctx.translate(5, -2);
        ctx.rotate(-0.7 + waveAng);
        ctx.strokeStyle = '#fad0b4';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -9);
        ctx.stroke();
        ctx.restore();
        ctx.restore();
      }

      // White campaign tailgate + taillights + twin exhausts
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(-17, -14, 34, 12);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(-15, -12, 30, 3);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(-17, -7, 5, 3);
      ctx.fillRect(12, -7, 5, 3);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(-12, 0, 3.5, 3);
      ctx.fillRect(8.5, 0, 3.5, 3);
    }

    if (opts.surrender) {
      const fw = Math.sin(game.t * 10) * 2;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-9, -16);
      ctx.lineTo(-14, -36);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(-14, -36);
      ctx.lineTo(-28, -34 + fw);
      ctx.lineTo(-14, -27);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();

    if (bubbleText) {
      const text = bubbleText === true ? 'HELP, MODY!' : bubbleText;
      ctx.save();
      const fs = Math.max(6.5, 8.2 * Math.min(1.1, s * 1.15));
      ctx.font = `bold ${fs}px system-ui, sans-serif`;
      const tw = Math.max(38, ctx.measureText(text).width + 12);
      const bx = p.x + 12 * s;
      const by = p.groundY - 46 * s + Math.sin(game.t * 8) * 1.5;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 13, 4);
      ctx.fill();
      ctx.strokeStyle = PALETTE.outline;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = text.includes('HELP') ? '#dc2626' : '#181014';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + tw / 2, by + 6.5);
      ctx.restore();
    }
  }

  function drawDizzyStars(ctx, x, y, t, scale = 1) {
    for (let i = 0; i < 3; i++) {
      const a = t * 7 + (i * Math.PI * 2) / 3;
      const sx = x + Math.cos(a) * 12 * scale;
      const sy = y + Math.sin(a) * 4 * scale;
      ctx.fillStyle = i % 2 === 0 ? '#4ef2ff' : '#ffe84d';
      ctx.beginPath();
      ctx.arc(sx, sy, 2.4 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = PALETTE.outline;
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  }

  function drawYouthBiker3D(ctx, cam, en, t) {
    const lo = worldToLaneOffset(en.x);
    const d = worldYToDepth(en.y);
    const p = project(cam, lo, d, 0);
    const s = p.scale;
    const isMoto = en.type === 'youth_moto';
    const lean = en.lean !== undefined ? en.lean : ((LANES[en.lane] - en.x) * 0.015);
    const bounce = Math.sin(t * 20 + en.x) * 0.6 * s;

    ctx.fillStyle = 'rgba(8, 6, 12, 0.36)';
    ctx.beginPath();
    ctx.ellipse(p.x + lean * 8 * s, p.groundY + 1 * s, 12 * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(p.x, p.groundY + bounce);
    ctx.scale(s, s);
    ctx.rotate(lean);

    // Fat front/rear tire silhouette
    drawWheel3D(ctx, -3.5, -10, 7, 11, t);

    // Front fairing & handlebars
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-9, -14);
    ctx.lineTo(9, -14);
    ctx.stroke();

    const bg = ctx.createLinearGradient(-6, -18, 6, -4);
    bg.addColorStop(0, isMoto ? '#ef4444' : '#ff9f38');
    bg.addColorStop(1, isMoto ? '#991b1b' : '#c2410c');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(-6.5, -18, 13, 14, 4);
    ctx.fill();
    ctx.strokeStyle = PALETTE.outline;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Glowing headlight facing camera
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(0, -10, 2.8, 0, Math.PI * 2);
    ctx.fill();

    // Upright leaning rider
    ctx.fillStyle = isMoto ? '#1e293b' : '#f8fafc';
    ctx.beginPath();
    ctx.roundRect(-5.5, -26, 11, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#d4946a';
    ctx.beginPath();
    ctx.arc(0, -29, 4.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-4, -31, 8, 2.2);

    // Tall upright fluttering cloth rally flag!
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(5, -42, 1.6, 26);
    const w1 = Math.sin(t * 17 + en.y * 0.1) * 2;
    ctx.fillStyle = '#ff8c24';
    ctx.beginPath();
    ctx.moveTo(6.6, -42);
    ctx.lineTo(18, -39 + w1);
    ctx.lineTo(6.6, -34);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
    return p;
  }

  function drawLoudspeakerVan3D(ctx, cam, en, t) {
    const lo = worldToLaneOffset(en.x);
    const d = worldYToDepth(en.y);
    const p = project(cam, lo, d, 0);
    const s = p.scale;
    const charge = en.soundCharge || 0;
    const bounce = Math.sin(t * 12 + en.x) * 0.5 * s;

    ctx.fillStyle = 'rgba(8, 6, 12, 0.44)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.groundY + 2 * s, 26 * s, 8 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(p.x, p.groundY + bounce);
    ctx.scale(s, s);

    drawWheel3D(ctx, -20, -10, 6, 10, t);
    drawWheel3D(ctx, 14, -10, 6, 10, t);

    // Tall boxy 3D campaign van body (front face + roof perspective top!)
    const fg = ctx.createLinearGradient(-18, -26, 18, 0);
    fg.addColorStop(0, '#f1efe8');
    fg.addColorStop(1, '#c4bfb4');
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.roundRect(-18, -26, 36, 25, 3);
    ctx.fill();
    ctx.strokeStyle = PALETTE.outline;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Angled 3D roof receding toward horizon
    ctx.fillStyle = '#faf8f2';
    ctx.beginPath();
    ctx.moveTo(-18, -26);
    ctx.lineTo(-14, -36);
    ctx.lineTo(14, -36);
    ctx.lineTo(18, -26);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Colorful campaign posters on front & roof
    ctx.fillStyle = '#f97316';
    ctx.fillRect(-16, -24, 7, 10);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(9, -24, 7, 10);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(-8, -34, 16, 6);

    // Windshield & Headlights facing camera
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.roundRect(-12, -21, 24, 8, 2);
    ctx.fill();
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(-15, -7, 6, 3);
    ctx.fillRect(9, -7, 6, 3);

    // Twin Roof-Mounted Megaphones + cyan charge sparks
    const beaconOn = Math.floor(t * 8) % 2 === 0;
    ctx.fillStyle = beaconOn ? '#fef08a' : '#d97706';
    ctx.beginPath();
    ctx.arc(-11, -33, 2.2, 0, Math.PI * 2);
    ctx.arc(11, -33, 2.2, 0, Math.PI * 2);
    ctx.fill();

    [-6, 6].forEach((mx) => {
      ctx.fillStyle = '#475569';
      ctx.fillRect(mx - 3, -39, 6, 6);
      ctx.fillStyle = charge > 0 ? '#4ef2ff' : (beaconOn ? '#38bdf8' : '#ffe84d');
      ctx.beginPath();
      ctx.moveTo(mx - 3, -36);
      ctx.lineTo(mx + 3, -36);
      ctx.lineTo(mx + 5.5, -29);
      ctx.lineTo(mx - 5.5, -29);
      ctx.closePath();
      ctx.fill();
      if (charge > 0) {
        ctx.strokeStyle = `rgba(78, 242, 255, ${0.5 + charge * 0.5})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(mx, -32, (1 - charge) * 10 + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
    });

    ctx.restore();
    return p;
  }

  function drawObstacle3D(ctx, cam, en, t) {
    const isAir = en.arcT !== undefined && en.arcT < 1;
    const lo = worldToLaneOffset(en.x);
    const groundYLogical = isAir ? (en.groundY || en.y) : en.y;
    const d = worldYToDepth(groundYLogical);
    const height = isAir ? (en.arcHeight || 0) * 1.45 : 0;
    const p = project(cam, lo, d, height);
    const s = p.scale;

    if (isAir) {
      const pTarget = project(cam, worldToLaneOffset(en.targetX || en.x), worldYToDepth(en.targetY || groundYLogical), 0);
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
      ctx.fillStyle = 'rgba(239, 68, 68, 0.24)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(pTarget.x, pTarget.groundY, 20 * pTarget.scale, 7 * pTarget.scale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = 'rgba(8, 6, 12, 0.38)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.groundY + 1 * s, (en.w * 0.48) * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(s, s);
    if (isAir) ctx.rotate(en.arcT * Math.PI * 3);

    if (en.type === 'glow_crate') {
      const pulse = Math.floor(t * 10) % 2 === 0;
      ctx.fillStyle = '#78350f';
      ctx.fillRect(-20, -14, 40, 14);
      ctx.fillStyle = '#b45309';
      ctx.beginPath();
      ctx.moveTo(-20, -14);
      ctx.lineTo(-16, -22);
      ctx.lineTo(16, -22);
      ctx.lineTo(20, -14);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = pulse ? '#fff099' : '#fb923c';
      ctx.lineWidth = 1.8;
      ctx.strokeRect(-20, -14, 40, 14);
    } else if (en.type === 'roadblock') {
      ctx.fillStyle = '#78350f';
      ctx.fillRect(-23, -14, 46, 14);
      for (let sx = -20; sx < 20; sx += 10) {
        ctx.fillStyle = (Math.floor((sx + 20) / 10) % 2 === 0) ? '#facc15' : '#18181b';
        ctx.fillRect(sx, -12, 8, 9);
      }
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(-18, -16, 2.5, 0, Math.PI * 2);
      ctx.arc(18, -16, 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (en.type === 'spikes') {
      ctx.fillStyle = '#334155';
      ctx.fillRect(-23, -4, 46, 5);
      ctx.fillStyle = '#e2e8f0';
      for (let sx = -18; sx <= 18; sx += 7) {
        ctx.beginPath();
        ctx.moveTo(sx - 2.5, -4);
        ctx.lineTo(sx, -12);
        ctx.lineTo(sx + 2.5, -4);
        ctx.closePath();
        ctx.fill();
      }
    } else {
      const spin = Math.sin(t * 14) * 3;
      const bg = ctx.createLinearGradient(-10, -18, 10, 0);
      bg.addColorStop(0, '#ef4444');
      bg.addColorStop(0.5, '#f87171');
      bg.addColorStop(1, '#991b1b');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(-10, -18, 20, 18, 3);
      ctx.fill();
      ctx.fillStyle = '#facc15';
      ctx.fillRect(-10, -10 + spin * 0.5, 20, 4.5);
    }

    ctx.restore();
    return p;
  }

  function drawPickup3D(ctx, cam, pk, t) {
    const lo = worldToLaneOffset(pk.x);
    const d = worldYToDepth(pk.y);
    const height = 7 + Math.sin(pk.bob) * 4;
    const p = project(cam, lo, d, height);
    const s = p.scale;
    const cols = {
      triple: ['#ea580c', '#4ef2ff', '3X'],
      shield: ['#d97706', '#fff099', 'SH'],
      megablast: ['#7e22ce', '#fde047', '⚡'],
      chai: ['#f8fafc', '#22c55e', '☕'],
    }[pk.kind] || ['#f59e0b', '#ffffff', '+'];

    if (pk.trail && pk.trail.length > 1) {
      ctx.save();
      for (let i = 1; i < pk.trail.length; i++) {
        const ptA = project(cam, worldToLaneOffset(pk.trail[i - 1].x), worldYToDepth(pk.trail[i - 1].y), height);
        const ptB = project(cam, worldToLaneOffset(pk.trail[i].x), worldYToDepth(pk.trail[i].y), height);
        ctx.strokeStyle = cols[1];
        ctx.globalAlpha = (i / pk.trail.length) * 0.55;
        ctx.lineWidth = (i / pk.trail.length) * 4 * s;
        ctx.beginPath();
        ctx.moveTo(ptA.x, ptA.y);
        ctx.lineTo(ptB.x, ptB.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Glowing ground ring flat on angled road
    const ringR = (12 + Math.sin(t * 9 + pk.bob) * 2.5) * s;
    ctx.save();
    ctx.strokeStyle = cols[1];
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.6 * s;
    ctx.beginPath();
    ctx.ellipse(p.x, p.groundY, ringR, ringR * 0.38, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(s, s);
    const g = ctx.createRadialGradient(-2, -2, 2, 0, 0, 11);
    g.addColorStop(0, cols[1]);
    g.addColorStop(1, cols[0]);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#120d16';
    ctx.font = 'bold 8px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cols[2], 0, 0.5);
    ctx.restore();
  }

  function drawMultiExplosion3D(ctx, cam, ex) {
    if (!ex || !Number.isFinite(ex.x) || !Number.isFinite(ex.y)) return;
    const lo = worldToLaneOffset(ex.x);
    const d = worldYToDepth(ex.y);
    const p = project(cam, lo, d, 8);
    const maxL = Math.max(0.05, ex.maxLife || 0.56);
    const pr = Math.max(0, Math.min(1, 1 - Math.max(0, ex.life) / maxL));
    const sc = Math.max(0.1, (ex.scale || 1) * p.scale);

    ctx.save();
    ctx.translate(p.x, p.y - pr * 12 * sc);

    if (pr < 0.72) {
      const petalAlpha = Math.max(0, 1 - pr / 0.72);
      const rOuter = Math.max(0.5, (12 + pr * 38) * sc);
      const rInner = Math.max(0.2, (4 + pr * 14) * sc);
      const petals = 8;
      ctx.save();
      ctx.rotate((ex.rot || 0) + pr * 1.4);
      ctx.globalAlpha = petalAlpha;
      ctx.fillStyle = pr < 0.25 ? '#fff099' : '#ff8c24';
      ctx.beginPath();
      for (let i = 0; i < petals * 2; i++) {
        const rad = i % 2 === 0 ? rOuter : rInner;
        const a = (i * Math.PI) / petals;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    if (pr < 0.35) {
      ctx.globalAlpha = Math.max(0, 1 - pr / 0.35);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(0.2, (16 - pr * 16) * sc), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = Math.max(0, (1 - pr) * 0.7);
    ctx.strokeStyle = pr < 0.3 ? '#ffffff' : '#fbbf24';
    ctx.lineWidth = Math.max(0.8, (3.2 - pr * 2.5) * sc);
    ctx.beginPath();
    ctx.ellipse(0, pr * 8 * sc, Math.max(0.2, (8 + pr * 32) * sc), Math.max(0.2, (5 + pr * 18) * sc), 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  function drawAnimeSpeedLines(ctx, t, alpha = 0.35, color = '#ffffff') {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2 + Math.sin(t * 8 + i) * 0.04;
      const innerR = 145 + ((t * 180 + i * 31) % 60);
      const outerR = 320;
      ctx.lineWidth = (i % 3 === 0) ? 2.2 : 1.1;
      ctx.beginPath();
      ctx.moveTo(W / 2 + Math.cos(a) * innerR, H / 2 + Math.sin(a) * innerR * 0.65);
      ctx.lineTo(W / 2 + Math.cos(a) * outerR, H / 2 + Math.sin(a) * outerR * 0.65);
      ctx.stroke();
    }
    ctx.restore();
  }

  // =========================================================================
  // OBSIDIAN & GOLD ACTION-RPG UI PANELS (Canvas Cards & Banners)
  // =========================================================================
  function drawActionPanel(ctx, x, y, w, h) {
    ctx.save();
    const bg = ctx.createLinearGradient(x, y, x, y + h);
    bg.addColorStop(0, 'rgba(26, 21, 38, 0.94)');
    bg.addColorStop(1, 'rgba(13, 10, 20, 0.96)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 7);
    ctx.fill();
    ctx.strokeStyle = PALETTE.goldMid;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 240, 153, 0.22)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.roundRect(x + 2, y + 2, w - 4, h - 4, 5);
    ctx.stroke();
    ctx.restore();
  }

  function drawStyledText(ctx, text, x, y, size = 10, color = '#fff099', align = 'left', shadow = 'rgba(0,0,0,0.85)') {
    ctx.save();
    ctx.font = `800 ${size}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
    ctx.textAlign = align;
    ctx.textBaseline = 'top';
    if (shadow) {
      ctx.fillStyle = shadow;
      ctx.fillText(text, x + 0.8, y + 1.1);
    }
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  // =========================================================================
  // SHARED 3D WORLD & PAINTER-SORT RENDER HELPER
  // =========================================================================
  function buildRoadsideDrawList(renderList, cam, game, roadsideProps) {
    const { w1, w2, w3 } = getThemeWeights(game);

    roadsideProps.forEach((p, idx) => {
      const d = worldYToDepth(p.y);
      if (d <= 0.005 || d > 1.12) return;

      if (p.kind === 'crowd') {
        if (w1 > 0.05) {
          renderList.push({
            depth: d - 0.01,
            draw: (c) => {
              c.save();
              c.globalAlpha = w1;
              [-1.08, 1.08].forEach((lo) => {
                const pb = project(cam, lo, d, 0);
                const pt = project(cam, lo, d, 8);
                c.fillStyle = '#92400e';
                c.fillRect(pb.x - 3 * pb.scale, pt.y, 6 * pb.scale, pb.groundY - pt.y);
              });
              c.restore();
            },
          });
        }
        if (w3 > 0.05 && Math.abs(idx % 2) === 0) {
          renderList.push({
            depth: d,
            draw: (c) => {
              c.save();
              c.globalAlpha = w3;
              drawStonePillar3D(c, cam, -1, d, game.t);
              drawStonePillar3D(c, cam, 1, d, game.t);
              drawFloodlight3D(c, cam, -1, d);
              drawFloodlight3D(c, cam, 1, d);
              c.restore();
            },
          });
        }
      } else if (p.type === 'arch') {
        renderList.push({
          depth: d + 0.02, // overhead arch passes in front of ground traffic at same depth!
          draw: (c) => {
            if (w1 > 0.05) {
              c.save(); c.globalAlpha = w1; drawOverheadArch3D(c, cam, d, game.t, false); c.restore();
            }
            if (w3 > 0.05) {
              c.save(); c.globalAlpha = w3; drawOverheadArch3D(c, cam, d, game.t, true); c.restore();
            }
          },
        });
      } else {
        const sideDir = p.side === 'left' ? -1 : 1;
        renderList.push({
          depth: d,
          draw: (c) => {
            if (w1 > 0.05) {
              c.save();
              c.globalAlpha = w1;
              if (p.type === 'flag') drawBanner3D(c, cam, sideDir, d, game.t, p.flagColor === 0);
              else drawBuilding3D(c, cam, sideDir, d, game.t, idx);
              c.restore();
            }
            if (w2 > 0.05) {
              c.save();
              c.globalAlpha = w2;
              drawJungleTree3D(c, cam, sideDir, d, game.t, idx);
              c.restore();
            }
            if (w3 > 0.05) {
              c.save();
              c.globalAlpha = w3;
              drawBanner3D(c, cam, sideDir, d, game.t, true);
              c.restore();
            }
          },
        });
      }
    });
  }

  function drawWorldBackground(ctx, game, roadsideProps, player = null) {
    buildAllSprites();
    const cam = getCamera(game, player, 1);
    drawSkyboxes(ctx, game, cam);
    drawPerspectiveRoadSurface(ctx, game, cam);

    const list = [];
    buildRoadsideDrawList(list, cam, game, roadsideProps || []);
    list.sort((a, b) => a.depth - b.depth);
    list.forEach((it) => it.draw(ctx));
  }

  // =========================================================================
  // SCENE RENDERERS (Title, Cutscene, Gameplay, Endings)
  // =========================================================================
  function renderTitle(ctx, game, player, roadsideProps) {
    const cam = getCamera(game, player, 1, LANES[1]);
    drawSkyboxes(ctx, game, cam);
    drawPerspectiveRoadSurface(ctx, game, cam);

    const list = [];
    buildRoadsideDrawList(list, cam, game, roadsideProps || []);
    const rivalY = 66 + Math.sin(game.t * 2) * 8;
    list.push({
      depth: worldYToDepth(rivalY),
      draw: (c) => drawRivalJeep3D(c, cam, game, LANES[2], rivalY, false, 'HELP, MODY!', false),
    });
    list.push({
      depth: worldYToDepth(H - 56),
      draw: (c) => drawHeroJeep3D(c, cam, game, player, LANES[1], H - 56, 0, false, false),
    });
    list.sort((a, b) => a.depth - b.depth);
    list.forEach((it) => it.draw(ctx));

    drawActionPanel(ctx, 56, 24, 368, 134);
    drawStyledText(ctx, 'HIGHWAY RESCUE', 240, 36, 20, '#fff099', 'center');
    drawStyledText(ctx, 'MODY  •  RAHOOL  •  MELONY', 240, 60, 10, '#ff9f38', 'center');

    [
      [112, Sprites.portraitHero],
      [172, Sprites.portraitRival],
      [212, Sprites.portraitHeroine],
    ].forEach(([mx, img]) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(mx + 14, 94, 14, 0, Math.PI * 2);
      ctx.clip();
      safeDrawImage(ctx, img, mx, 80, 28, 28);
      ctx.restore();
      ctx.strokeStyle = PALETTE.goldLight;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(mx + 14, 94, 14, 0, Math.PI * 2);
      ctx.stroke();
    });
    drawStyledText(ctx, 'VS', 156, 88, 9.5, '#ef4444', 'center');
    drawStyledText(ctx, 'RAHOOL TOOK MELONY!', 250, 89, 8.2, '#93c5fd', 'left');
    drawStyledText(ctx, 'A/D or ARROWS: Switch 3 Lanes (ESP32 / Gyro)', 240, 118, 7.8, '#e2d7be', 'center');
    drawStyledText(ctx, 'SPACE / CLICK: Fire Turret   •   SHIFT / E: Mega Blast', 240, 132, 7.8, '#e2d7be', 'center');

    const pulse = 0.8 + Math.sin(game.t * 5) * 0.2;
    ctx.save();
    ctx.globalAlpha = pulse;
    drawActionPanel(ctx, 152, 168, 176, 28);
    drawStyledText(ctx, '▶ START MISSION', 240, 176, 10.5, '#fff099', 'center');
    ctx.restore();
  }

  function renderCutscene(ctx, game, player, roadsideProps) {
    const t = game.cutsceneTime;
    const zoom = t < 2.4 ? (1 + Math.min(0.14, t * 0.06)) : (1 + Math.sin((t - 2.4) * 0.8) * 0.06);
    const cam = getCamera(game, player, zoom, LANES[1]);

    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-W / 2, -H / 2);

    drawSkyboxes(ctx, game, cam);
    drawPerspectiveRoadSurface(ctx, game, cam);

    const list = [];
    buildRoadsideDrawList(list, cam, game, roadsideProps || []);

    if (t < 2.4) {
      const rJeepX = LANES[2] + Math.max(0, (t - 1.5) * 140);
      list.push({ depth: worldYToDepth(92), draw: (c) => drawRivalJeep3D(c, cam, game, rJeepX, 92, false, 'HELP, MODY!') });
      list.push({ depth: worldYToDepth(198), draw: (c) => drawHeroJeep3D(c, cam, game, player, LANES[1], 198, 0, false, false) });
    } else {
      const p = (t - 2.4) / 3.2;
      const ry = 90 - p * 120;
      const hy = H + 24 - Math.min(1, p * 1.35) * 80;
      if (ry > -30) {
        list.push({ depth: worldYToDepth(ry), draw: (c) => drawRivalJeep3D(c, cam, game, LANES[1] + Math.sin(t * 6) * 14, ry, false, 'HELP, MODY!') });
      }
      list.push({ depth: worldYToDepth(hy), draw: (c) => drawHeroJeep3D(c, cam, game, player, LANES[1], hy, 0, false, false) });
    }

    list.sort((a, b) => a.depth - b.depth);
    list.forEach((it) => it.draw(ctx));
    ctx.restore();

    drawAnimeSpeedLines(ctx, t, t < 2.4 ? 0.34 : 0.44, t < 2.4 ? '#fde047' : '#ffffff');

    if (t < 2.4) {
      drawActionPanel(ctx, 16, 12, W - 32, 46);
      ctx.save();
      ctx.beginPath();
      ctx.arc(38, 35, 14, 0, Math.PI * 2);
      ctx.clip();
      safeDrawImage(ctx, Sprites.portraitRival, 24, 21, 28, 28);
      ctx.restore();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(38, 35, 14, 0, Math.PI * 2);
      ctx.stroke();
      drawStyledText(ctx, 'RAHOOL:', 62, 20, 8.5, '#f87171');
      drawStyledText(ctx, '"RAHOOL TOOK MELONY! Catch me if you can!"', 62, 33, 8.5, '#f8f2e4');
    } else {
      drawActionPanel(ctx, 16, 12, W - 32, 46);
      ctx.save();
      ctx.beginPath();
      ctx.arc(38, 35, 14, 0, Math.PI * 2);
      ctx.clip();
      safeDrawImage(ctx, Sprites.portraitHero, 24, 21, 28, 28);
      ctx.restore();
      ctx.strokeStyle = PALETTE.goldLight;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(38, 35, 14, 0, Math.PI * 2);
      ctx.stroke();
      drawStyledText(ctx, 'MODY:', 62, 20, 8.5, '#ffad42');
      drawStyledText(ctx, '"Hold on, MELONY! Turret armed — full speed!"', 62, 33, 8.5, '#f8f2e4');
    }

    drawActionPanel(ctx, W - 134, H - 24, 124, 18);
    drawStyledText(ctx, 'SKIP [SPACE / CLICK]', W - 72, H - 19, 7.2, '#fff099', 'center');
  }

  function renderGameplay(ctx, state) {
    const {
      game, player, ambush, boss,
      bullets, enemyBullets, soundwaves, shockwaves,
      enemies, pickups, particles, hitSparks, shells, floatTexts, roadsideProps,
      explosions = [], scorchMarks = [], driftMarks = [],
    } = state;

    const isBossIntro = game.wavePhase === 'boss_intro';
    const zoom = isBossIntro
      ? 1.04 + Math.sin(Math.min(1, (2.8 - game.bossIntroTimer) / 2.8) * Math.PI) * 0.10
      : 1.045; // slight bleed so ±2.5° 3D camera banking never exposes corner gaps
    const cam = getCamera(game, player, zoom);

    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(zoom, zoom);
    ctx.rotate(cam.roll);
    ctx.translate(-W / 2, -H / 2);

    drawSkyboxes(ctx, game, cam);
    drawPerspectiveRoadSurface(ctx, game, cam);

    // -----------------------------------------------------------------------
    // 1. Flat Road-Plane Markings (Scorch Rings, Drift Skid Marks, Boss 1.1s Telegraphs, Soundwaves)
    // -----------------------------------------------------------------------
    scorchMarks.forEach((sm) => {
      const p = project(cam, worldToLaneOffset(sm.x), worldYToDepth(sm.y), 0);
      const a = Math.max(0, (sm.life / sm.maxLife) * 0.65);
      ctx.fillStyle = `rgba(10, 8, 12, ${a})`;
      ctx.beginPath();
      ctx.ellipse(p.x, p.groundY, sm.r * p.scale, sm.r * p.scale * 0.36, 0, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.save();
    ctx.lineCap = 'round';
    driftMarks.forEach((dm) => {
      const p1 = project(cam, worldToLaneOffset(dm.x1), worldYToDepth(dm.y1), 0);
      const p2 = project(cam, worldToLaneOffset(dm.x2), worldYToDepth(dm.y2), 0);
      ctx.strokeStyle = `rgba(18, 16, 24, ${Math.max(0, (dm.life / dm.maxLife) * 0.52)})`;
      ctx.lineWidth = Math.max(1.2, 2.8 * p2.scale);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.groundY);
      ctx.lineTo(p2.x, p2.groundY);
      ctx.stroke();
    });
    ctx.restore();

    // Boss Pulsing Crimson Danger Telegraph Lanes + Safe Lane Indicator projected onto 3D road
    if (game.wave === 3 && game.wavePhase === 'boss' && boss.active && boss.state === 'telegraph') {
      const tLanes = (boss.telegraphLanes && boss.telegraphLanes.length > 0)
        ? boss.telegraphLanes
        : [boss.telegraphLane];
      const prog = 1 - Math.max(0, boss.stateTimer / (boss.telegraphDuration || 1.05));
      const pulse = 0.55 + Math.sin(game.t * 24) * 0.45;
      const dTop = worldYToDepth(boss.y + 10);

      if (boss.safeLane >= 0) {
        const sLo = worldToLaneOffset(LANES[boss.safeLane]);
        const sT = project(cam, sLo, dTop, 0);
        const sB = project(cam, sLo, 1.0, 0);
        ctx.save();
        ctx.fillStyle = `rgba(52, 211, 153, ${0.14 + pulse * 0.10})`;
        ctx.beginPath();
        ctx.moveTo(sT.x - sT.halfRoad * 0.28, sT.groundY);
        ctx.lineTo(sT.x + sT.halfRoad * 0.28, sT.groundY);
        ctx.lineTo(sB.x + sB.halfRoad * 0.30, sB.groundY);
        ctx.lineTo(sB.x - sB.halfRoad * 0.30, sB.groundY);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      tLanes.forEach((laneIdx) => {
        const lo = worldToLaneOffset(LANES[laneIdx]);
        const pT = project(cam, lo, dTop, 0);
        const pB = project(cam, lo, 1.0, 0);
        ctx.save();
        const cg = ctx.createLinearGradient(pT.x, pT.groundY, pB.x, pB.groundY);
        cg.addColorStop(0, `rgba(239, 68, 68, ${0.42 * pulse + 0.14})`);
        cg.addColorStop(1, `rgba(220, 38, 38, ${0.24 * pulse + 0.08})`);
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.moveTo(pT.x - pT.halfRoad * 0.30, pT.groundY);
        ctx.lineTo(pT.x + pT.halfRoad * 0.30, pT.groundY);
        ctx.lineTo(pB.x + pB.halfRoad * 0.32, pB.groundY);
        ctx.lineTo(pB.x - pB.halfRoad * 0.32, pB.groundY);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = `rgba(254, 100, 100, ${0.65 + pulse * 0.35})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Advancing lock bar
        const dLock = dTop + prog * (1.0 - dTop);
        const pLock = project(cam, lo, dLock, 0);
        ctx.fillStyle = '#fca5a5';
        ctx.fillRect(pLock.x - pLock.halfRoad * 0.31, pLock.groundY - 1.5, pLock.halfRoad * 0.62, 3);
        ctx.restore();
      });
    }

    // Elliptical 3D Soundwave Rings flat along road plane
    soundwaves.forEach((sw) => {
      const p = project(cam, worldToLaneOffset(sw.x), worldYToDepth(sw.y), 0);
      const rx = sw.r * p.scale * 1.1;
      const ry = rx * 0.36;
      ctx.save();
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.38)';
      ctx.lineWidth = 5 * p.scale;
      ctx.beginPath();
      ctx.ellipse(p.x, p.groundY, rx + 3 * p.scale, ry + 1.5 * p.scale, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#4ef2ff';
      ctx.lineWidth = 2.6 * p.scale;
      ctx.beginPath();
      ctx.ellipse(p.x, p.groundY, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 232, 77, 0.8)';
      ctx.lineWidth = 1.3 * p.scale;
      ctx.beginPath();
      ctx.ellipse(p.x, p.groundY, Math.max(2, rx - 4 * p.scale), Math.max(1, ry - 1.5 * p.scale), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    });

    // Mega Blast Ground Vortex & Expanding Radial Shockwave Beams
    if (game.megaChargeTimer > 0) {
      const cp = 1 - game.megaChargeTimer / 0.08;
      const pHero = project(cam, worldToLaneOffset(player.x), worldYToDepth(player.y), 0);
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.6 * pHero.scale;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.ellipse(pHero.x, pHero.groundY, 38 * (1 - cp * 0.55) * pHero.scale, 14 * (1 - cp * 0.55) * pHero.scale, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    shockwaves.forEach((sh) => {
      const p = project(cam, worldToLaneOffset(sh.x), worldYToDepth(sh.y), 0);
      const alpha = Math.max(0, 1 - sh.r / sh.maxR);
      const rx = sh.r * p.scale;
      const ry = rx * 0.36;
      ctx.save();
      ctx.globalAlpha = alpha;
      for (let i = 0; i < (sh.beams || 10); i++) {
        const a = (sh.angle || 0) + (i / (sh.beams || 10)) * Math.PI * 2;
        ctx.strokeStyle = i % 2 === 0 ? '#ffffff' : '#fde047';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(p.x + Math.cos(a) * rx * 0.35, p.groundY + Math.sin(a) * ry * 0.35);
        ctx.lineTo(p.x + Math.cos(a) * (rx + 18), p.groundY + Math.sin(a) * (ry + 8));
        ctx.stroke();
      }
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(p.x, p.groundY, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    });

    // -----------------------------------------------------------------------
    // 2. Painter-Sorted Back-to-Front 3D Render Queue (by depthNorm)
    // -----------------------------------------------------------------------
    const renderList = [];
    buildRoadsideDrawList(renderList, cam, game, roadsideProps || []);

    pickups.forEach((pk) => {
      renderList.push({
        depth: worldYToDepth(pk.y),
        draw: (c) => drawPickup3D(c, cam, pk, game.t),
      });
    });

    enemies.forEach((en) => {
      const gy = en.arcT !== undefined && en.arcT < 1 ? (en.groundY || en.y) : en.y;
      const d = worldYToDepth(gy);
      renderList.push({
        depth: d,
        draw: (c) => {
          const pCenter = project(cam, worldToLaneOffset(en.x), d, en.arcHeight ? en.arcHeight * 1.45 : 0);
          drawWithHitFlash(c, pCenter.x, pCenter.groundY - 12 * pCenter.scale, en.hitFlash, en.hitSquash, (tc) => {
            if (en.type === 'youth_scooter' || en.type === 'youth_moto') {
              drawYouthBiker3D(tc, cam, en, game.t);
            } else if (en.type === 'loudspeaker_van') {
              drawLoudspeakerVan3D(tc, cam, en, game.t);
            } else {
              drawObstacle3D(tc, cam, en, game.t);
            }
          });
          const isVehicle = en.type === 'youth_scooter' || en.type === 'youth_moto' || en.type === 'loudspeaker_van';
          if (isVehicle || en.hp < en.maxHp) {
            const bw = (isVehicle ? 28 : 22) * pCenter.scale;
            const bx = pCenter.x - bw * 0.5;
            const by = pCenter.y - (isVehicle ? 38 : 24) * pCenter.scale;
            c.fillStyle = 'rgba(10, 8, 16, 0.85)';
            c.beginPath();
            c.roundRect(bx - 1, by - 1, bw + 2, 4.5, 2);
            c.fill();
            const ratio = Math.max(0, en.hp / en.maxHp);
            c.fillStyle = ratio > 0.5 ? '#22c55e' : (ratio > 0.25 ? '#f59e0b' : '#ef4444');
            c.beginPath();
            c.roundRect(bx, by, bw * ratio, 2.6, 1.5);
            c.fill();
          }
        },
      });
    });

    if (game.wavePhase === 'ambush' && ambush.active) {
      const dAmb = worldYToDepth(ambush.y);
      renderList.push({
        depth: dAmb,
        draw: (c) => {
          drawRivalJeep3D(c, cam, game, ambush.x, ambush.y, false, ambush.taunt, false, 0);
          const pA = project(cam, worldToLaneOffset(ambush.x), dAmb, 0);
          c.strokeStyle = 'rgba(203, 213, 225, 0.78)';
          c.lineWidth = 1.6 * pA.scale;
          c.beginPath();
          c.ellipse(pA.x, pA.groundY - 14 * pA.scale, 28 * pA.scale, 22 * pA.scale, 0, 0, Math.PI * 2);
          c.stroke();
        },
      });
    }

    if (game.wave === 3 && (game.wavePhase === 'boss' || game.wavePhase === 'boss_intro') && boss.active) {
      const dBoss = worldYToDepth(boss.y);
      const throwProg = boss.throwAnimTimer > 0 ? (boss.throwAnimTimer / 0.42) : 0;
      const bubbleTxt = !boss.dying
        ? (boss.phaseShiftInvuln > 0 ? 'SHIELD BARRIER!' : (Math.floor(game.t * 0.9) % 2 === 0 ? 'MELONY: HELP!' : 'RAHOOL: HAHA!'))
        : null;
      renderList.push({
        depth: dBoss,
        draw: (c) => {
          const pB = project(cam, worldToLaneOffset(boss.x), dBoss, 0);
          drawWithHitFlash(c, pB.x, pB.groundY - 14 * pB.scale, boss.hitFlash, boss.hitSquash, (tc) => {
            drawRivalJeep3D(
              tc,
              cam,
              game,
              boss.x,
              boss.y,
              true, // Front-3/4 menacing boss view facing Mody!
              bubbleTxt,
              boss.phase === 3 && !boss.dying,
              throwProg
            );
          });
          if (boss.phaseShiftInvuln > 0) {
            c.save();
            c.strokeStyle = Math.floor(game.t * 18) % 2 === 0 ? '#fde047' : '#ff4d4d';
            c.lineWidth = Math.max(1.5, 2.8 * pB.scale);
            c.fillStyle = 'rgba(253, 224, 71, 0.16)';
            c.beginPath();
            c.ellipse(pB.x, pB.groundY - 16 * pB.scale, 34 * pB.scale, 28 * pB.scale, 0, 0, Math.PI * 2);
            c.fill();
            c.stroke();
            c.restore();
          }
        },
      });
    }

    if (player.invuln <= 0 || Math.floor(game.t * 18) % 2 === 0) {
      renderList.push({
        depth: worldYToDepth(player.y),
        draw: (c) => drawHeroJeep3D(c, cam, game, player, player.x, player.y, player.recoil, player.muzzleTimer > 0, false),
      });
    }

    // 3D Projected Bullets (visibly taper & shrink as they fly forward into the horizon!)
    bullets.forEach((b) => {
      const dHead = worldYToDepth(b.y);
      renderList.push({
        depth: dHead,
        draw: (c) => {
          const tail = (b.trail && b.trail.length > 0) ? b.trail[0] : { x: b.prevX || b.x, y: b.prevY || b.y + 12 };
          const pH = project(cam, worldToLaneOffset(b.x), dHead, 12);
          const pT = project(cam, worldToLaneOffset(tail.x), worldYToDepth(tail.y), 12);
          const s = pH.scale;

          c.save();
          const tg = c.createLinearGradient(pT.x, pT.y, pH.x, pH.y);
          tg.addColorStop(0, 'rgba(255, 255, 255, 0)');
          tg.addColorStop(1, b.triple ? 'rgba(78, 242, 255, 0.92)' : 'rgba(255, 165, 40, 0.92)');
          c.strokeStyle = tg;
          c.lineWidth = Math.max(1.2, (b.triple ? 5 : 3.6) * s);
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(pT.x, pT.y);
          c.lineTo(pH.x, pH.y);
          c.stroke();

          c.fillStyle = b.triple ? '#ffffff' : (b.crit ? '#ffffff' : '#ffe373');
          c.beginPath();
          c.arc(pH.x, pH.y, Math.max(1.2, (b.triple ? 2.8 : 2.2) * s), 0, Math.PI * 2);
          c.fill();
          c.restore();
        },
      });
    });

    enemyBullets.forEach((eb) => {
      const d = worldYToDepth(eb.y);
      renderList.push({
        depth: d,
        draw: (c) => {
          const p = project(cam, worldToLaneOffset(eb.x), d, 10);
          c.fillStyle = '#ef4444';
          c.beginPath();
          c.arc(p.x, p.y, 4 * p.scale, 0, Math.PI * 2);
          c.fill();
          c.fillStyle = '#fef08a';
          c.beginPath();
          c.arc(p.x, p.y, 1.8 * p.scale, 0, Math.PI * 2);
          c.fill();
        },
      });
    });

    shells.forEach((sh) => {
      const d = worldYToDepth(sh.y);
      renderList.push({
        depth: d,
        draw: (c) => {
          const p = project(cam, worldToLaneOffset(sh.x), d, 10);
          c.save();
          c.translate(p.x, p.y);
          c.rotate(sh.rot || 0);
          c.fillStyle = '#eab308';
          c.fillRect(-2 * p.scale, -1 * p.scale, 4 * p.scale, 2 * p.scale);
          c.restore();
        },
      });
    });

    explosions.forEach((ex) => {
      renderList.push({
        depth: worldYToDepth(ex.y) + 0.01,
        draw: (c) => drawMultiExplosion3D(c, cam, ex),
      });
    });

    // Execute Strict Back-to-Front Painter's Sort!
    renderList.sort((a, b) => a.depth - b.depth);
    renderList.forEach((item) => item.draw(ctx));

    // Directional hit sparks & smoke/ember particles in 3D space
    hitSparks.forEach((sp) => {
      const p = project(cam, worldToLaneOffset(sp.x), worldYToDepth(sp.y), 12);
      const a = Math.max(0, sp.life / sp.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = Math.max(1, 1.8 * p.scale);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - sp.vx * 0.025 * p.scale, p.y - sp.vy * 0.025 * p.scale);
      ctx.stroke();
      ctx.restore();
    });

    particles.forEach((pt) => {
      const p = project(cam, worldToLaneOffset(pt.x), worldYToDepth(pt.y), pt.kind === 'smoke' ? 14 : 10);
      const alpha = pt.maxLife ? Math.max(0, Math.min(1, pt.life / pt.maxLife)) : 1;
      ctx.save();
      ctx.globalAlpha = pt.kind === 'smoke' ? alpha * 0.62 : alpha;
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pt.size * p.scale * (pt.kind === 'smoke' ? (1.25 - alpha * 0.4) : 0.55), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    // Wave 3 Twilight Arena Spotlights
    const mood = getWaveMood(game);
    if (mood.spotlights && boss.active) {
      const pBoss = project(cam, worldToLaneOffset(boss.x), worldYToDepth(boss.y), 14);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      [-1, 1].forEach((dir, i) => {
        const sx = dir < 0 ? 40 : W - 40;
        const tx = pBoss.x + Math.sin(game.t * 2.2 + i * 2) * 50;
        const sg = ctx.createLinearGradient(sx, 0, tx, pBoss.y);
        sg.addColorStop(0, 'rgba(255, 130, 160, 0.24)');
        sg.addColorStop(1, 'rgba(255, 230, 140, 0.04)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.moveTo(sx - 8, 0);
        ctx.lineTo(sx + 8, 0);
        ctx.lineTo(tx + 34, pBoss.y + 20);
        ctx.lineTo(tx - 34, pBoss.y + 20);
        ctx.closePath();
        ctx.fill();
      });
      ctx.restore();
    }

    // Floating crisp animated damage numbers rising vertically in 3D space
    floatTexts.forEach((ft) => {
      const p = project(cam, worldToLaneOffset(ft.x), worldYToDepth(ft.y), 24);
      const age = (ft.maxLife || 0.95) - ft.life;
      const bounceScale = age < 0.16 ? (1.55 - (age / 0.16) * 0.55) : 1.0;
      const fade = Math.min(1, ft.life * 3.5);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(bounceScale * Math.max(0.75, p.scale), bounceScale * Math.max(0.75, p.scale));
      ctx.globalAlpha = fade;
      const sz = ft.crit ? 10 : 8.5;
      ctx.font = `900 ${sz}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = '#09070c';
      ctx.lineWidth = 2.6;
      ctx.strokeText(ft.text, 0, 0);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, 0, 0);
      ctx.restore();
    });

    ctx.restore(); // restore 3D camera roll & zoom before screen-space UI overlays

    if (game.wavePhase === 'pre_boss') {
      const warnBlink = Math.floor(game.t * 8) % 2 === 0;
      drawActionPanel(ctx, 64, 98, 352, 48);
      drawStyledText(ctx, 'WARNING: RAHOOL APPROACHING!', 240, 108, 10.5, warnBlink ? '#ef4444' : '#fde047', 'center');
      drawStyledText(ctx, 'MODY VS RAHOOL — GET READY!', 240, 126, 8, '#e2d7be', 'center');
    } else if (game.wavePhase === 'boss_intro') {
      drawAnimeSpeedLines(ctx, game.t, 0.48, '#fde047');
      const slide = Math.min(1, (2.8 - game.bossIntroTimer) * 4);
      const barH = Math.round(28 * slide);
      ctx.fillStyle = '#09070d';
      ctx.fillRect(0, 0, W, barH);
      ctx.fillRect(0, H - barH, W, barH);
      ctx.fillStyle = PALETTE.goldMid;
      ctx.fillRect(0, barH - 2, W, 2);
      ctx.fillRect(0, H - barH, W, 2);

      const flashBar = Math.floor(game.t * 10) % 2 === 0;
      drawActionPanel(ctx, 36, 88, 408, 78);
      safeDrawImage(ctx, Sprites.portraitHero, 50, 109, 34, 34);
      safeDrawImage(ctx, Sprites.portraitRival, 396, 109, 34, 34);
      drawStyledText(ctx, 'MODY VS RAHOOL — FINAL SHOWDOWN!', 240, 100, 9.2, flashBar ? '#ffad42' : '#ef4444', 'center');
      drawStyledText(ctx, 'BOTH WARRIORS ENTER THE ARENA!', 240, 120, 8.2, '#f8f2e4', 'center');
      drawStyledText(ctx, 'RESCUE MELONY FROM RAHOOL!', 240, 138, 9.0, '#93c5fd', 'center');
    } else if (game.waveBannerTimer > 0) {
      drawActionPanel(ctx, 104, 102, 272, 44);
      drawStyledText(ctx, `WAVE ${game.wave} / 3`, 240, 109, 12, '#fff099', 'center');
      drawStyledText(ctx, game.waveBannerSub || 'HIGHWAY RESCUE', 240, 127, 8, '#ffad42', 'center');
    }

    if (game.flash > 0) {
      ctx.fillStyle = `rgba(255, 245, 210, ${Math.min(0.45, game.flash)})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  function renderEndScreen(ctx, isVictory, game, player, particles, roadsideProps, fireworks = []) {
    const et = game.endTime;

    if (isVictory) {
      const vc = game.victoryCut || { startHeroX: LANES[1], startHeroY: H - 56, startBossX: LANES[1], startBossY: 68 };
      const wreckBaseX = ROAD_X + ROAD_W + 24;
      const wreckBaseY = 122;

      // Step 2 lingers zoomed near Rahool's wreckage; Step 4 pulls back into wide highway celebration
      const zoom = et < 3.0
        ? (1.03 + Math.sin(Math.min(1, et / 3.0) * Math.PI) * 0.08)
        : (et < 6.8 ? 1.09 : (et < 8.5 ? 1.09 - ((et - 6.8) / 1.7) * 0.09 : 1.0));
      const cam = getCamera(game, player, zoom, LANES[1]);

      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-W / 2, -H / 2);

      drawSkyboxes(ctx, game, cam);
      drawPerspectiveRoadSurface(ctx, game, cam);

      const list = [];
      buildRoadsideDrawList(list, cam, game, roadsideProps || []);

      // Step 1 (0–3.0s): Spinout to Right Roadside Shoulder -> Wrecked & Smoking
      // Step 2 (3.0–6.5s): Extended Moye Moye comedy beat with dizzy stars & surrender flag
      // Step 4 (8.5–13.0s+): Recedes far behind on the roadside as Mody & Melony drive off!
      const spinP = Math.min(1, et / 2.0);
      const easeOut = 1 - Math.pow(1 - spinP, 3);
      const scrollBehind = et >= 8.5 ? (et - 8.5) * 105 : 0;
      const rivalX = vc.startBossX + (wreckBaseX - vc.startBossX) * easeOut;
      const rivalY = vc.startBossY + (wreckBaseY - vc.startBossY) * easeOut + scrollBehind;
      const rivalRot = spinP < 1 ? spinP * Math.PI * 3.55 : 0.28;

      if (rivalY < H + 85) {
        const moyeBubble = et >= 2.2 && et < 6.5
          ? (et >= 3.2 && et < 5.2 ? 'MOYE MOYE...!' : 'I SURRENDER!')
          : null;
        list.push({
          depth: worldYToDepth(rivalY),
          draw: (c) => {
            drawRivalJeep3D(c, cam, game, rivalX, rivalY, true, moyeBubble, false, 0, {
              rot: rivalRot,
              wrecked: true,
              hideHeroine: et >= 6.5,
              surrender: et >= 2.2,
            });
            const pR = project(cam, worldToLaneOffset(rivalX), worldYToDepth(rivalY), 24);
            if (et >= 2.1) drawDizzyStars(c, pR.x - 4 * pR.scale, pR.y, game.t, pR.scale);
            // Hood flames & smoke
            const fh = (10 + Math.sin(game.t * 22) * 3) * pR.scale;
            c.fillStyle = '#ff6b1a';
            c.beginPath();
            c.moveTo(pR.x - 6 * pR.scale, pR.groundY - 8 * pR.scale);
            c.quadraticCurveTo(pR.x, pR.groundY - 8 * pR.scale - fh, pR.x + 6 * pR.scale, pR.groundY - 8 * pR.scale);
            c.closePath();
            c.fill();
            if (Math.random() < 0.52 && particles.length < 240) {
              particles.push({
                x: rivalX + (Math.random() - 0.5) * 16,
                y: rivalY - 10,
                vx: (Math.random() - 0.5) * 20,
                vy: -26 - Math.random() * 22,
                life: 0.72, maxLife: 0.72, size: 5.5,
                color: Math.random() > 0.35 ? '#475569' : '#fbbf24',
                kind: 'smoke',
              });
            }
          },
        });
      }

      // Mody Jeep movement across Steps 1 -> 2 -> 3 -> 4
      const rescueTargetX = ROAD_X + ROAD_W - 22;
      const rescueTargetY = 138;
      let heroX = vc.startHeroX;
      let heroY = vc.startHeroY;
      let heroBank = 0;

      if (et < 3.0) {
        const p = Math.min(1, et / 2.6);
        heroX = vc.startHeroX + (LANES[1] - vc.startHeroX) * p;
        heroY = vc.startHeroY + (H - 64 - vc.startHeroY) * p;
      } else if (et < 5.3) {
        const p = (et - 3.0) / 2.3;
        const sm = p * p * (3 - 2 * p);
        heroX = LANES[1] + (rescueTargetX - LANES[1]) * sm;
        heroY = (H - 64) + (rescueTargetY - (H - 64)) * sm;
        heroBank = (rescueTargetX - LANES[1]) * 0.008 * (1 - p);
      } else if (et < 8.5) {
        heroX = rescueTargetX;
        heroY = rescueTargetY;
      } else {
        const p = Math.min(1, (et - 8.5) / 1.7);
        const sm = p * p * (3 - 2 * p);
        heroX = rescueTargetX + (LANES[1] - rescueTargetX) * sm;
        heroY = rescueTargetY + (186 - rescueTargetY) * sm + Math.sin(et * 3) * 2;
        heroBank = (LANES[1] - rescueTargetX) * 0.008 * (1 - p);
      }

      list.push({
        depth: worldYToDepth(heroY),
        draw: (c) => {
          const origBank = player.bank;
          player.bank = heroBank;
          drawHeroJeep3D(c, cam, game, player, heroX, heroY, 0, false, et >= 8.2);
          player.bank = origBank;
          if (et >= 8.2 && et < 10.0) {
            const pM = project(cam, worldToLaneOffset(heroX), worldYToDepth(heroY), 32);
            c.save();
            c.font = 'bold 8px system-ui, sans-serif';
            const bx = pM.x + 12 * pM.scale;
            const by = pM.y - 24 * pM.scale;
            c.fillStyle = '#ffffff';
            c.beginPath();
            c.roundRect(bx, by, 56, 13, 4);
            c.fill();
            c.strokeStyle = PALETTE.outline;
            c.lineWidth = 1.2;
            c.stroke();
            c.fillStyle = '#e11d48';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText('MODY!! ♥', bx + 28, by + 6.5);
            c.restore();
          }
        },
      });

      list.sort((a, b) => a.depth - b.depth);
      list.forEach((it) => it.draw(ctx));

      // Step 1: Bouncing loose tire during Spinout
      if (et < 2.6) {
        const tp = et / 2.6;
        const pTire = project(
          cam,
          worldToLaneOffset(vc.startBossX + 18 - tp * 145),
          worldYToDepth(vc.startBossY + 25 + tp * 74),
          Math.abs(Math.sin(tp * Math.PI * 4.2)) * 28
        );
        ctx.save();
        ctx.translate(pTire.x, pTire.y);
        ctx.rotate(-et * 14);
        ctx.fillStyle = '#0f0d13';
        ctx.beginPath();
        ctx.arc(0, 0, 6 * pTire.scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath();
        ctx.arc(0, 0, 2.2 * pTire.scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Step 3 (6.5–8.5s): Melony leaps in a high 3D celebratory arc with sparkles + heart pop!
      if (et >= 6.5 && et < 8.2) {
        const leapP = (et - 6.5) / 1.7;
        const lx = (wreckBaseX + 6) + (heroX + 6 - (wreckBaseX + 6)) * leapP;
        const ly = wreckBaseY + (heroY - 4 - wreckBaseY) * leapP;
        const lh = 18 + Math.sin(leapP * Math.PI) * 48;
        const pLeap = project(cam, worldToLaneOffset(lx), worldYToDepth(ly), lh);

        // Sparkle trail behind Melony's arc
        for (let sp = 1; sp <= 5; sp++) {
          const tp = Math.max(0, leapP - sp * 0.055);
          const sx = (wreckBaseX + 6) + (heroX + 6 - (wreckBaseX + 6)) * tp;
          const sy = wreckBaseY + (heroY - 4 - wreckBaseY) * tp;
          const sh = 18 + Math.sin(tp * Math.PI) * 48;
          const pS = project(cam, worldToLaneOffset(sx), worldYToDepth(sy), sh);
          ctx.fillStyle = sp % 2 === 0 ? '#fde047' : '#fb7185';
          ctx.beginPath();
          ctx.arc(pS.x, pS.y, Math.max(1, (4.2 - sp * 0.5) * pS.scale), 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.save();
        ctx.translate(pLeap.x, pLeap.y);
        ctx.scale(pLeap.scale, pLeap.scale);
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(0, -4, 5.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1e3a8a';
        ctx.beginPath();
        ctx.roundRect(-4.5, 1, 9, 8, 2);
        ctx.fill();
        ctx.fillStyle = '#fad0b4';
        ctx.beginPath();
        ctx.arc(0, -4, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Heart pop right as Melony lands in passenger seat (8.15s–8.95s)
      if (et >= 8.15 && et < 9.0) {
        const popP = (et - 8.15) / 0.85;
        const pPop = project(cam, worldToLaneOffset(heroX + 6), worldYToDepth(heroY), 28 + popP * 18);
        const hs = (1.1 + Math.sin(popP * Math.PI) * 0.9) * pPop.scale;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - popP);
        ctx.translate(pPop.x, pPop.y);
        ctx.scale(hs, hs);
        ctx.fillStyle = '#f43f5e';
        ctx.beginPath();
        ctx.arc(-2.5, 0, 2.8, 0, Math.PI * 2);
        ctx.arc(2.5, 0, 2.8, 0, Math.PI * 2);
        ctx.lineTo(0, 5.8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Step 4 (>= 8.2s): Continuous streams of floating animated hearts & sparkles behind Mody & Melony
      if (et >= 8.2) {
        const hp = et - 8.2;
        const pH = project(cam, worldToLaneOffset(heroX), worldYToDepth(heroY), 22);
        for (let h = 0; h < 8; h++) {
          const hx = pH.x - 26 + h * 8.5 + Math.sin(hp * 4 + h) * 6;
          const hy = pH.y - ((hp * 30 + h * 10) % 52);
          const hs = 0.9 + Math.sin(hp * 8 + h) * 0.28;
          ctx.save();
          ctx.translate(hx, hy);
          ctx.scale(hs, hs);
          ctx.fillStyle = h % 2 === 0 ? '#fb7185' : '#f43f5e';
          ctx.beginPath();
          ctx.arc(-2, 0, 2.3, 0, Math.PI * 2);
          ctx.arc(2, 0, 2.3, 0, Math.PI * 2);
          ctx.lineTo(0, 4.8);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      // Fireworks in the Twilight Sky
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      (fireworks || []).forEach((fw) => {
        const p = Math.max(0, Math.min(1, 1 - Math.max(0, fw.life) / Math.max(0.05, fw.maxLife || 0.72)));
        ctx.globalAlpha = Math.max(0, 1 - p);
        const cnt = fw.sparks || 18;
        const rad = Math.max(0.2, 2.2 * (1 - p * 0.5));
        for (let i = 0; i < cnt; i++) {
          const a = (i / cnt) * Math.PI * 2;
          const r = p * 38;
          ctx.fillStyle = i % 2 === 0 ? '#ffffff' : fw.color;
          ctx.beginPath();
          ctx.arc(fw.x + Math.cos(a) * r, fw.y + Math.sin(a) * r + p * p * 10, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      ctx.restore();

      (particles || []).forEach((pt) => {
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
        const p = project(cam, worldToLaneOffset(pt.x), worldYToDepth(pt.y), 10);
        const rad = Math.max(0.2, (pt.size || 3) * p.scale * 0.55);
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, pt.life / Math.max(0.05, pt.maxLife || 0.7))) * 0.7;
        ctx.fillStyle = pt.color || '#ffffff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      ctx.restore();

      // Step 5 (>= 13.0s): Victory Overlay Fade-In (after full 4-step extended celebration!)
      if (et >= 13.0) {
        const ovAlpha = Math.min(1, (et - 13.0) / 0.7);
        const rank = game.score >= 7000 && player.hp >= 65 ? 'S'
          : (game.score >= 5000 ? 'A' : (game.score >= 3000 ? 'B' : 'C'));

        ctx.save();
        ctx.globalAlpha = ovAlpha;
        drawActionPanel(ctx, 64, 16, 352, 106);
        drawStyledText(ctx, 'MELONY RESCUED! MODY WINS!', 240, 27, 12.2, '#34d399', 'center');
        drawStyledText(ctx, `FINAL SCORE: ${game.score}   •   RANK: ${rank}`, 240, 48, 9, '#fff099', 'center');
        drawStyledText(ctx, `BEST: ${Math.max(game.highScore, game.score)}   •   MODY HP: ${Math.ceil(player.hp)}%`, 240, 65, 8, '#e2d7be', 'center');
        drawActionPanel(ctx, 170, 84, 140, 24);
        drawStyledText(ctx, '▶ PLAY AGAIN', 240, 90, 9.5, '#ffad42', 'center');
        ctx.restore();
      }
    } else {
      // DEFEAT ENDING in 3D Perspective
      const cam = getCamera(game, player, 1, LANES[1]);
      drawSkyboxes(ctx, game, cam);
      drawPerspectiveRoadSurface(ctx, game, cam);

      const stallX = ROAD_X - 6;
      const stallY = 196;
      const list = [];
      buildRoadsideDrawList(list, cam, game, roadsideProps || []);
      const escY = 138 - et * 42;
      if (escY > -40) {
        list.push({ depth: worldYToDepth(escY), draw: (c) => drawRivalJeep3D(c, cam, game, LANES[1] + Math.sin(et * 5) * 10, escY, false, 'RAHOOL: HAHA!') });
      }
      list.push({ depth: worldYToDepth(stallY), draw: (c) => drawHeroJeep3D(c, cam, game, player, stallX, stallY, 0, false, false) });
      list.sort((a, b) => a.depth - b.depth);
      list.forEach((it) => it.draw(ctx));

      // Comic spinning detached wheels beside stalled Hero Jeep
      const pStall = project(cam, worldToLaneOffset(stallX), worldYToDepth(stallY), 0);
      [
        [pStall.x + 26 + Math.sin(et * 2.5) * 8, pStall.groundY - 4 + Math.abs(Math.cos(et * 6)) * 3, et * 9],
        [pStall.x - 24 - Math.min(20, et * 10), pStall.groundY - 2 + Math.abs(Math.sin(et * 7)) * 4, -et * 11],
      ].forEach(([wx, wy, wrot]) => {
        ctx.save();
        ctx.translate(wx, wy);
        ctx.rotate(wrot);
        ctx.fillStyle = '#0f0d13';
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath();
        ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      if (Math.random() < 0.5) {
        particles.push({
          x: stallX + (Math.random() - 0.5) * 16,
          y: stallY - 12,
          vx: (Math.random() - 0.5) * 20,
          vy: -26 - Math.random() * 22,
          life: 0.75, maxLife: 0.75, size: 6,
          color: Math.random() > 0.3 ? '#94a3b8' : '#475569',
          kind: 'smoke',
        });
      }
      particles.forEach((pt) => {
        const p = project(cam, worldToLaneOffset(pt.x), worldYToDepth(pt.y), 14);
        ctx.save();
        ctx.globalAlpha = Math.max(0, pt.life / (pt.maxLife || 0.75)) * 0.75;
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, pt.size * p.scale * 0.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      drawActionPanel(ctx, 74, 24, 332, 102);
      drawStyledText(ctx, 'MODY STALLED! RAHOOL ESCAPED!', 240, 34, 10.5, '#f87171', 'center');
      drawStyledText(ctx, `MELONY STILL NEEDS RESCUE • WAVE ${game.wave}/3`, 240, 52, 8.0, '#e2d7be', 'center');
      drawStyledText(ctx, `FINAL SCORE: ${game.score}`, 240, 68, 10, '#fff099', 'center');
      drawActionPanel(ctx, 170, 88, 140, 24);
      drawStyledText(ctx, '↻ TRY AGAIN', 240, 94, 9.5, '#f87171', 'center');
    }
  }

  // =========================================================================
  // CLASSIC HD-2D TOP-DOWN ENGINE (Toggled cleanly via game.viewMode === '2D')
  // =========================================================================
  const Render2D = (() => {
    function shadow2D(ctx, x, y, w, h, alpha = 0.34) {
      ctx.save();
      ctx.translate(x + 5, y + 6);
      ctx.transform(1, 0, 0.18, 1, 0, 0);
      ctx.fillStyle = `rgba(8, 6, 14, ${alpha})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(1, w * 0.56), Math.max(1, h * 0.5), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function drawWorld2D(ctx, game, roadsideProps) {
      buildAllSprites();
      const { w1, w2, w3 } = getThemeWeights(game);
      const sy = (game.scrollY % 128);

      const drawSet = (alpha, shL, shR, road, curb) => {
        if (alpha <= 0.01) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        for (let y = sy - 128; y < H + 64; y += 128) {
          safeDrawImage(ctx, shL, 0, y, ROAD_X, 128);
          safeDrawImage(ctx, shR, ROAD_X + ROAD_W, y, W - (ROAD_X + ROAD_W), 128);
          safeDrawImage(ctx, road, ROAD_X, y, ROAD_W, 128);
          safeDrawImage(ctx, curb, ROAD_X - 12, y, 12, 64);
          safeDrawImage(ctx, curb, ROAD_X - 12, y + 64, 12, 64);
          safeDrawImage(ctx, curb, ROAD_X + ROAD_W, y, 12, 64);
          safeDrawImage(ctx, curb, ROAD_X + ROAD_W, y + 64, 12, 64);
        }
        ctx.restore();
      };

      drawSet(w1, Sprites.shoulderCityLeft, Sprites.shoulderCityRight, Sprites.roadCityTex, Sprites.curbCityTex);
      drawSet(w2, Sprites.shoulderJungleLeft, Sprites.shoulderJungleRight, Sprites.roadJungleTex, Sprites.curbJungleTex);
      drawSet(w3, Sprites.shoulderTwilightLeft, Sprites.shoulderTwilightRight, Sprites.roadTwilightTex, Sprites.curbTwilightTex);

      if (w3 > 0.02) {
        ctx.save();
        ctx.globalAlpha = w3 * 0.55;
        const skyG = ctx.createLinearGradient(0, 0, 0, H * 0.48);
        skyG.addColorStop(0, '#1e1b4b'); skyG.addColorStop(0.5, '#581c87'); skyG.addColorStop(1, 'rgba(234,88,12,0)');
        ctx.fillStyle = skyG;
        ctx.fillRect(0, 0, ROAD_X - 12, H * 0.48);
        ctx.fillRect(ROAD_X + ROAD_W + 12, 0, W - (ROAD_X + ROAD_W + 12), H * 0.48);
        ctx.restore();
      }

      const roadLeftEdge = ROAD_X - 14;
      const roadRightEdge = ROAD_X + ROAD_W + 14;

      const props = roadsideProps || [];
      if (w1 > 0.02) {
        ctx.save();
        ctx.globalAlpha = w1;
        props.forEach((p, idx) => {
          if (p.kind === 'crowd') {
            [ROAD_X - 24, ROAD_X + ROAD_W + 17].forEach((bx) => {
              ctx.fillStyle = '#92400e'; ctx.fillRect(bx, p.y, 7, 64);
              ctx.fillStyle = '#94a3b8'; ctx.fillRect(bx - 1, p.y + 10, 9, 3);
            });
          } else if (p.type === 'tree' || p.type === 'stall') {
            const bx = p.side === 'left'
              ? Math.min(roadLeftEdge - 46, Math.max(8, p.x))
              : Math.max(roadRightEdge + 10, Math.min(W - 46, p.x));
            shadow2D(ctx, bx + 18, p.y + 18, 36, 40, 0.38);
            ctx.fillStyle = '#241820'; ctx.fillRect(bx, p.y - 6, 36, 40);
            ctx.fillStyle = '#ff9524';
            ctx.fillRect(bx + 6, p.y + 2, 6, 6); ctx.fillRect(bx + 22, p.y + 12, 6, 6);
            const fh = 9 + Math.sin(game.t * 18 + idx) * 4;
            ctx.beginPath();
            ctx.moveTo(bx + 10, p.y - 4); ctx.quadraticCurveTo(bx + 18, p.y - 4 - fh, bx + 26, p.y - 4);
            ctx.fill();
          } else if (p.type === 'flag') {
            const fx = p.side === 'left' ? Math.min(roadLeftEdge - 24, p.x) : Math.max(roadRightEdge + 6, p.x);
            ctx.fillStyle = '#cbd5e1'; ctx.fillRect(fx, p.y + 3, 2, 24);
            ['#ff881a', '#ffffff', '#22c55e'].forEach((c, bi) => {
              ctx.fillStyle = c; ctx.fillRect(p.side === 'left' ? fx - 14 : fx + 2, p.y + 4 + bi * 3.5, 14, 3.5);
            });
          } else if (p.type === 'arch') {
            ctx.save(); ctx.globalAlpha = 0.85;
            ctx.fillStyle = '#f27918'; ctx.fillRect(ROAD_X - 10, p.y - 12, ROAD_W + 20, 3);
            ctx.fillStyle = '#ffffff'; ctx.fillRect(ROAD_X - 10, p.y - 9, ROAD_W + 20, 3);
            ctx.fillStyle = '#16a34a'; ctx.fillRect(ROAD_X - 10, p.y - 6, ROAD_W + 20, 3);
            ctx.restore();
          }
        });
        // Sparse semi-transparent embers strictly on outer sidewalks (never on road lanes!)
        for (let i = 0; i < 10; i++) {
          const leftSide = i % 2 === 0;
          const ex = leftSide ? (10 + (i * 23) % 98) : (roadRightEdge + 12 + (i * 29) % 96);
          const ey = ((i * 47 + game.t * 65) % (H + 20)) - 10;
          ctx.fillStyle = 'rgba(255, 170, 50, 0.38)';
          ctx.beginPath(); ctx.arc(ex, ey, 1.5, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }

      if (w2 > 0.02) {
        ctx.save();
        ctx.globalAlpha = w2;
        props.forEach((p, idx) => {
          if (p.type === 'tree' || p.type === 'stall') {
            // Strictly clamped outside outer curbs (roadLeftEdge = 124, roadRightEdge = 356) -> zero greenery over lanes!
            const cx = p.side === 'left'
              ? (idx % 2 === 0 ? 32 : 84)
              : (idx % 2 === 0 ? W - 32 : W - 84);
            const sway = Math.sin(game.t * 2.4 + idx) * 2.0;
            shadow2D(ctx, cx, p.y + 26, 28, 20, 0.34);
            ctx.fillStyle = '#663a1c'; ctx.fillRect(cx - 4, p.y + 18, 8, 16);
            ctx.fillStyle = '#15803d'; ctx.beginPath(); ctx.arc(cx + sway, p.y + 15, 15, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#22c55e'; ctx.beginPath(); ctx.arc(cx - 2 + sway, p.y + 11, 11, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#4ade80'; ctx.beginPath(); ctx.arc(cx + 2 + sway, p.y + 8, 7, 0, Math.PI * 2); ctx.fill();
          } else if (p.type === 'flag') {
            // Outer jungle fern + wooden mile-marker outside curbs
            const mx = p.side === 'left' ? roadLeftEdge - 14 : roadRightEdge + 8;
            ctx.fillStyle = '#fde047'; ctx.fillRect(mx, p.y + 6, 5, 12);
            ctx.fillStyle = '#15803d'; ctx.fillRect(mx, p.y + 6, 5, 4);
          }
        });
        // Gentle glowing fireflies strictly along outer green shoulders (zero over playable lanes!)
        for (let i = 0; i < 12; i++) {
          const leftSide = i % 2 === 0;
          const fx = leftSide ? (14 + ((i * 31 + Math.sin(game.t * 1.8 + i) * 14 + 90) % 92)) : (roadRightEdge + 12 + ((i * 37 + Math.cos(game.t * 1.8 + i) * 14 + 90) % 92));
          const fy = (i * 53 + game.t * 20) % H;
          ctx.fillStyle = 'rgba(217, 249, 157, 0.72)';
          ctx.beginPath(); ctx.arc(fx, fy, 1.7, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }

      if (w3 > 0.02) {
        ctx.save();
        ctx.globalAlpha = w3;
        props.forEach((p, idx) => {
          if (p.kind === 'crowd' && Math.abs(idx % 2) === 0) {
            [ROAD_X - 24, ROAD_X + ROAD_W + 24].forEach((px, sideI) => {
              ctx.fillStyle = '#cbd5e1'; ctx.fillRect(px - 5, p.y + 6 + sideI * 24, 10, 14);
              ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(px, p.y + 5 + sideI * 24, 2.8, 0, Math.PI * 2); ctx.fill();
              // Clean warm-white streetlamp pool on outer shoulder only
              const lg = ctx.createRadialGradient(px, p.y + 10 + sideI * 24, 1, px, p.y + 10 + sideI * 24, 20);
              lg.addColorStop(0, 'rgba(255, 250, 220, 0.32)');
              lg.addColorStop(1, 'rgba(255, 250, 220, 0)');
              ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(px, p.y + 10 + sideI * 24, 20, 0, Math.PI * 2); ctx.fill();
            });
          } else if (p.type === 'arch') {
            ctx.save(); ctx.globalAlpha = 0.78;
            ctx.fillStyle = '#eab308'; ctx.fillRect(ROAD_X - 14, p.y - 14, ROAD_W + 28, 7);
            ctx.fillStyle = '#ff8c24'; ctx.fillRect(ROAD_X + 6, p.y - 13, ROAD_W - 12, 1.8);
            ctx.fillStyle = '#ffffff'; ctx.fillRect(ROAD_X + 6, p.y - 11, ROAD_W - 12, 1.8);
            ctx.fillStyle = '#16a34a'; ctx.fillRect(ROAD_X + 6, p.y - 9, ROAD_W - 12, 1.8);
            ctx.restore();
          } else if (p.type === 'flag' || p.type === 'tree') {
            const sx = p.side === 'left' ? 42 : W - 56;
            ctx.fillStyle = '#e2e8f0'; ctx.fillRect(sx, p.y + 2, 2, 22);
            ['#ff8c24', '#ffffff', '#16a34a'].forEach((c, bi) => { ctx.fillStyle = c; ctx.fillRect(p.side === 'left' ? sx - 14 : sx + 2, p.y + 3 + bi * 3, 14, 3); });
          }
        });
        ctx.restore();
      }
    }

    function drawHeroJeep2D(ctx, game, player, x, y, recoil = 0, muzzle = false, hasHeroine = false) {
      const bank = player.bank !== undefined ? player.bank : (player.tilt || 0);
      const bounce = Math.sin((game.t || 0) * 16) * 0.55;
      shadow2D(ctx, x, y, 42, 54, 0.42);
      ctx.save();
      ctx.translate(x, y + bounce);
      ctx.rotate(bank * 0.12);

      drawWheel3D(ctx, -21, -18, 6, 12, game.t); drawWheel3D(ctx, 15, -18, 6, 12, game.t);
      drawWheel3D(ctx, -21, 8, 6, 12, game.t); drawWheel3D(ctx, 15, 8, 6, 12, game.t);

      ctx.fillStyle = '#94a3b8'; ctx.fillRect(-12, -26, 24, 5);
      ctx.fillStyle = '#f8f6f0'; ctx.beginPath(); ctx.roundRect(-15, -22, 30, 44, 5); ctx.fill();
      ctx.strokeStyle = PALETTE.outline; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.fillStyle = '#f27918'; ctx.fillRect(-12, -21, 24, 17);
      ctx.fillStyle = '#ffffff'; ctx.fillRect(-3.5, -21, 7, 17);
      ctx.fillStyle = '#38bdf8'; ctx.fillRect(-12, -5, 24, 4.5);
      ctx.fillStyle = '#241a18'; ctx.fillRect(-12, 0, 24, 16);

      const hOff = hasHeroine ? -5 : 0;
      ctx.save(); ctx.translate(hOff, 0);
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.roundRect(-7, 5, 14, 8, 3); ctx.fill();
      ctx.fillStyle = '#ff8c24'; ctx.fillRect(-5.5, 5, 4, 8); ctx.fillRect(1.5, 5, 4, 8);
      ctx.fillStyle = '#eab18a'; ctx.beginPath(); ctx.arc(0, 4, 4.8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#faf9f5'; ctx.beginPath(); ctx.arc(0, 2.5, 4.8, Math.PI, 0); ctx.fill();
      ctx.restore();

      if (hasHeroine) {
        ctx.save(); ctx.translate(6.5, 2);
        ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(0, 1, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1e3a8a'; ctx.fillRect(-4.5, 4, 9, 7);
        ctx.fillStyle = '#fad0b4'; ctx.beginPath(); ctx.arc(0, 0.5, 3.6, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      const ty = -29 + recoil;
      ctx.fillStyle = '#334155'; ctx.fillRect(-5, ty + 6, 10, 8);
      ctx.fillStyle = '#e2e8f0'; ctx.fillRect(-3.5, ty, 2.4, 8); ctx.fillRect(1.1, ty, 2.4, 8);
      if (muzzle) {
        ctx.fillStyle = player.tripleTimer > 0 ? '#4ef2ff' : '#fff099';
        ctx.beginPath(); ctx.arc(0, ty - 2, 6, 0, Math.PI * 2); ctx.fill();
      }
      if (player.shieldHits > 0) {
        ctx.strokeStyle = '#fff099'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(0, 0, 24, 32, 0, 0, Math.PI * 2); ctx.stroke();
      } else if (player.tripleTimer > 0) {
        ctx.strokeStyle = 'rgba(78,242,255,0.85)'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.ellipse(0, 0, 22, 30, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
      if (player.dizzyTimer > 0) drawDizzyStars(ctx, x, y - 34, game.t, 1);
    }

    function drawRivalJeep2D(ctx, game, x, y, bubbleText = null, enraged = false, opts = {}) {
      shadow2D(ctx, x, y, 48, 60, 0.45);
      ctx.save();
      ctx.translate(x, y);
      if (opts.rot) ctx.rotate(opts.rot);
      if (enraged) {
        ctx.strokeStyle = Math.floor(game.t * 14) % 2 === 0 ? '#ef4444' : '#fde047';
        ctx.lineWidth = 2.4; ctx.beginPath(); ctx.ellipse(0, 0, 30, 37, 0, 0, Math.PI * 2); ctx.stroke();
      }
      if (!opts.wrecked) drawWheel3D(ctx, -24, -21, 7, 13, game.t);
      drawWheel3D(ctx, 17, -21, 7, 13, game.t); drawWheel3D(ctx, -24, 9, 7, 13, game.t); drawWheel3D(ctx, 17, 9, 7, 13, game.t);
      ctx.fillStyle = '#222530'; ctx.beginPath(); ctx.roundRect(-18, -25, 36, 52, 5); ctx.fill();
      ctx.strokeStyle = PALETTE.outline; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = '#f1f5f9'; ctx.fillRect(-18, -10, 4, 24); ctx.fillRect(14, -10, 4, 24);
      ctx.fillStyle = '#141118'; ctx.fillRect(-14, -8, 28, 22);
      ctx.fillStyle = '#f8fafc'; ctx.fillRect(-12, 1, 10, 8);
      ctx.fillStyle = '#1f1b24'; ctx.beginPath(); ctx.arc(-7, -1, 4.2, 0, Math.PI * 2); ctx.fill();
      if (!opts.hideHeroine) {
        ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(6.5, -1, 5.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1e3a8a'; ctx.fillRect(1, 2, 11, 9);
        ctx.fillStyle = '#fad0b4'; ctx.beginPath(); ctx.arc(6.5, -1.5, 4, 0, Math.PI * 2); ctx.fill();
      }
      if (opts.surrender) {
        ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(-9, -2); ctx.lineTo(-14, -20); ctx.stroke();
        ctx.fillStyle = '#ffffff'; ctx.fillRect(-26, -20, 12, 7);
      }
      ctx.restore();
      if (bubbleText) {
        const text = bubbleText === true ? 'HELP, MODY!' : bubbleText;
        ctx.save(); ctx.font = 'bold 7.5px system-ui, sans-serif';
        const tw = Math.max(38, ctx.measureText(text).width + 12);
        const bx = x + 12, by = y - 38;
        ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.roundRect(bx, by, tw, 13, 4); ctx.fill();
        ctx.strokeStyle = PALETTE.outline; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.fillStyle = text.includes('HELP') ? '#dc2626' : '#181014';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, bx + tw / 2, by + 6.5);
        ctx.restore();
      }
    }

    function drawEnemy2D(ctx, en, t) {
      if (en.type === 'youth_scooter' || en.type === 'youth_moto') {
        shadow2D(ctx, en.x, en.y, 20, 32, 0.35);
        ctx.save(); ctx.translate(en.x, en.y); ctx.rotate(en.lean || 0);
        drawWheel3D(ctx, -3, -16, 6, 8, t); drawWheel3D(ctx, -3, 8, 6, 8, t);
        ctx.fillStyle = en.type === 'youth_moto' ? '#ef4444' : '#ff9f38';
        ctx.beginPath(); ctx.roundRect(-6, -10, 12, 22, 4); ctx.fill();
        ctx.fillStyle = '#f8fafc'; ctx.fillRect(-5, -4, 10, 9);
        ctx.fillStyle = '#ff8c24'; ctx.fillRect(5, -14, 9, 4);
        ctx.restore();
      } else if (en.type === 'loudspeaker_van') {
        shadow2D(ctx, en.x, en.y, 44, 54, 0.42);
        ctx.save(); ctx.translate(en.x, en.y);
        drawWheel3D(ctx, -21, -18, 6, 11, t); drawWheel3D(ctx, 15, -18, 6, 11, t);
        drawWheel3D(ctx, -21, 9, 6, 11, t); drawWheel3D(ctx, 15, 9, 6, 11, t);
        ctx.fillStyle = '#e5e0d5'; ctx.beginPath(); ctx.roundRect(-17, -24, 34, 48, 4); ctx.fill();
        ctx.strokeStyle = PALETTE.outline; ctx.lineWidth = 1.3; ctx.stroke();
        ctx.fillStyle = '#f97316'; ctx.fillRect(-15, -18, 6, 11);
        ctx.fillStyle = '#2563eb'; ctx.fillRect(9, -18, 6, 11);
        ctx.fillStyle = en.soundCharge > 0 ? '#4ef2ff' : '#38bdf8';
        ctx.fillRect(-10, -4, 7, 8); ctx.fillRect(3, -4, 7, 8);
        ctx.restore();
      } else {
        shadow2D(ctx, en.x, en.y, en.w, en.h, 0.35);
        ctx.save(); ctx.translate(en.x, en.y);
        if (en.arcT !== undefined && en.arcT < 1) ctx.rotate(en.arcT * Math.PI * 3);
        ctx.fillStyle = en.type === 'barrel' ? '#ef4444' : (en.type === 'spikes' ? '#94a3b8' : '#b45309');
        ctx.beginPath(); ctx.roundRect(-en.w * 0.48, -en.h * 0.48, en.w * 0.96, en.h * 0.96, 3); ctx.fill();
        ctx.restore();
      }
    }

    function renderTitle(ctx, game, player, roadsideProps) {
      drawWorld2D(ctx, game, roadsideProps);
      drawRivalJeep2D(ctx, game, LANES[2], 74 + Math.sin(game.t * 2) * 6, 'HELP, MODY!', false);
      drawHeroJeep2D(ctx, game, player, LANES[1], H - 56, 0, false, false);
      drawActionPanel(ctx, 56, 24, 368, 134);
      drawStyledText(ctx, 'HIGHWAY RESCUE', 240, 36, 20, '#fff099', 'center');
      drawStyledText(ctx, 'MODY  •  RAHOOL  •  MELONY', 240, 60, 10, '#ff9f38', 'center');
      [[112, Sprites.portraitHero], [172, Sprites.portraitRival], [212, Sprites.portraitHeroine]].forEach(([mx, img]) => {
        ctx.save(); ctx.beginPath(); ctx.arc(mx + 14, 94, 14, 0, Math.PI * 2); ctx.clip();
        safeDrawImage(ctx, img, mx, 80, 28, 28); ctx.restore();
        ctx.strokeStyle = PALETTE.goldLight; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(mx + 14, 94, 14, 0, Math.PI * 2); ctx.stroke();
      });
      drawStyledText(ctx, 'VS', 156, 88, 9.5, '#ef4444', 'center');
      drawStyledText(ctx, 'RAHOOL TOOK MELONY!', 250, 89, 8.2, '#93c5fd', 'left');
      drawStyledText(ctx, 'A/D or ARROWS: Switch 3 Lanes (ESP32 / Gyro)', 240, 118, 7.8, '#e2d7be', 'center');
      drawStyledText(ctx, 'SPACE / CLICK: Fire Turret   •   SHIFT / E: Mega Blast', 240, 132, 7.8, '#e2d7be', 'center');
      const pulse = 0.8 + Math.sin(game.t * 5) * 0.2;
      ctx.save(); ctx.globalAlpha = pulse;
      drawActionPanel(ctx, 152, 168, 176, 28);
      drawStyledText(ctx, '▶ START MISSION', 240, 176, 10.5, '#fff099', 'center');
      ctx.restore();
    }

    function renderCutscene(ctx, game, player, roadsideProps) {
      drawWorld2D(ctx, game, roadsideProps);
      const t = game.cutsceneTime;
      if (t < 2.4) {
        drawRivalJeep2D(ctx, game, 250 + Math.max(0, (t - 1.5) * 210), 142, 'HELP, MODY!');
        drawHeroJeep2D(ctx, game, player, 165, 198, 0, false, false);
        drawAnimeSpeedLines(ctx, t, 0.32, '#fde047');
        drawActionPanel(ctx, 16, 12, W - 32, 46);
        safeDrawImage(ctx, Sprites.portraitRival, 24, 21, 28, 28);
        drawStyledText(ctx, 'RAHOOL:', 62, 20, 8.5, '#f87171');
        drawStyledText(ctx, '"RAHOOL TOOK MELONY! Catch me if you can!"', 62, 33, 8.5, '#f8f2e4');
      } else {
        const p = (t - 2.4) / 3.2;
        drawRivalJeep2D(ctx, game, LANES[1] + Math.sin(t * 6) * 14, 130 - p * 165, 'HELP, MODY!');
        drawHeroJeep2D(ctx, game, player, LANES[1], H + 30 - Math.min(1, p * 1.35) * 86, 0, false, false);
        drawAnimeSpeedLines(ctx, t, 0.42, '#ffffff');
        drawActionPanel(ctx, 16, 12, W - 32, 46);
        safeDrawImage(ctx, Sprites.portraitHero, 24, 21, 28, 28);
        drawStyledText(ctx, 'MODY:', 62, 20, 8.5, '#ffad42');
        drawStyledText(ctx, '"Hold on, MELONY! Turret armed — full speed!"', 62, 33, 8.5, '#f8f2e4');
      }
      drawActionPanel(ctx, W - 134, H - 24, 124, 18);
      drawStyledText(ctx, 'SKIP [SPACE / CLICK]', W - 72, H - 19, 7.2, '#fff099', 'center');
    }

    function renderGameplay(ctx, state) {
      const {
        game, player, ambush, boss,
        bullets, enemyBullets, soundwaves, shockwaves,
        enemies, pickups, particles, hitSparks, shells, floatTexts, roadsideProps,
        explosions = [], scorchMarks = [], driftMarks = [],
      } = state;

      drawWorld2D(ctx, game, roadsideProps);

      scorchMarks.forEach((sm) => {
        ctx.fillStyle = `rgba(10, 8, 12, ${Math.max(0, (sm.life / sm.maxLife) * 0.6)})`;
        ctx.beginPath(); ctx.ellipse(sm.x, sm.y, Math.max(0.5, sm.r), Math.max(0.5, sm.r * 0.72), 0, 0, Math.PI * 2); ctx.fill();
      });
      driftMarks.forEach((dm) => {
        ctx.strokeStyle = `rgba(18, 16, 24, ${Math.max(0, (dm.life / dm.maxLife) * 0.5)})`;
        ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(dm.x1, dm.y1); ctx.lineTo(dm.x2, dm.y2); ctx.stroke();
      });

      if (game.wave === 3 && game.wavePhase === 'boss' && boss.active && boss.state === 'telegraph') {
        if (boss.safeLane >= 0) {
          ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
          ctx.fillRect(LANES[boss.safeLane] - 30, boss.y + 18, 60, H - boss.y);
        }
        const tLanes = (boss.telegraphLanes && boss.telegraphLanes.length > 0) ? boss.telegraphLanes : [boss.telegraphLane];
        tLanes.forEach((l) => {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.30)';
          ctx.fillRect(LANES[l] - 30, boss.y + 18, 60, H - boss.y);
        });
      }

      shells.forEach((s) => { ctx.fillStyle = '#eab308'; ctx.fillRect(s.x, s.y, 2.2, 2.2); });
      pickups.forEach((p) => {
        ctx.fillStyle = p.kind === 'triple' ? '#4ef2ff' : '#fde047';
        ctx.beginPath(); ctx.arc(p.x, p.y + Math.sin(p.bob) * 2.5, 8.5, 0, Math.PI * 2); ctx.fill();
      });
      soundwaves.forEach((sw) => {
        ctx.strokeStyle = '#4ef2ff'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.arc(sw.x, sw.y, Math.max(0.5, sw.r), 0, Math.PI * 2); ctx.stroke();
      });
      shockwaves.forEach((sh) => {
        ctx.strokeStyle = '#fde047'; ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.arc(sh.x, sh.y, Math.max(0.5, sh.r), 0, Math.PI * 2); ctx.stroke();
      });

      enemies.forEach((en) => {
        drawWithHitFlash(ctx, en.x, en.y, en.hitFlash, en.hitSquash, (tc) => drawEnemy2D(tc, en, game.t));
        const isVehicle = en.type === 'youth_scooter' || en.type === 'youth_moto' || en.type === 'loudspeaker_van';
        if (isVehicle || en.hp < en.maxHp) {
          const bw = isVehicle ? 28 : 22;
          ctx.fillStyle = '#0a0810'; ctx.fillRect(en.x - bw / 2, en.y - en.h * 0.55 - 7, bw, 3.5);
          ctx.fillStyle = '#22c55e'; ctx.fillRect(en.x - bw / 2, en.y - en.h * 0.55 - 7, bw * Math.max(0, en.hp / en.maxHp), 3.5);
        }
      });

      if (game.wavePhase === 'ambush' && ambush.active) {
        drawRivalJeep2D(ctx, game, ambush.x, ambush.y, ambush.taunt, false);
      }
      if (game.wave === 3 && (game.wavePhase === 'boss' || game.wavePhase === 'boss_intro') && boss.active) {
        const bTxt = !boss.dying
          ? (boss.phaseShiftInvuln > 0 ? 'SHIELD BARRIER!' : (Math.floor(game.t * 0.9) % 2 === 0 ? 'MELONY: HELP!' : 'RAHOOL: HAHA!'))
          : null;
        drawWithHitFlash(ctx, boss.x, boss.y, boss.hitFlash, boss.hitSquash, (tc) => {
          drawRivalJeep2D(tc, game, boss.x, boss.y, bTxt, boss.phase === 3 && !boss.dying);
        });
        if (boss.phaseShiftInvuln > 0) {
          ctx.save();
          ctx.strokeStyle = Math.floor(game.t * 18) % 2 === 0 ? '#fde047' : '#ff4d4d';
          ctx.lineWidth = 2.6;
          ctx.fillStyle = 'rgba(253, 224, 71, 0.16)';
          ctx.beginPath(); ctx.ellipse(boss.x, boss.y, 34, 40, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.restore();
        }
      }
      if (player.invuln <= 0 || Math.floor(game.t * 18) % 2 === 0) {
        drawHeroJeep2D(ctx, game, player, player.x, player.y, player.recoil, player.muzzleTimer > 0, false);
      }

      bullets.forEach((b) => {
        ctx.fillStyle = b.triple ? '#4ef2ff' : (b.crit ? '#ffffff' : '#fde047');
        ctx.fillRect(b.x - 1.8, b.y - 6, 3.6, 12);
      });
      enemyBullets.forEach((eb) => {
        ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(eb.x, eb.y, 3.4, 0, Math.PI * 2); ctx.fill();
      });
      explosions.forEach((ex) => {
        const pr = 1 - Math.max(0, ex.life / Math.max(0.05, ex.maxLife || 0.56));
        ctx.fillStyle = pr < 0.35 ? '#ffffff' : '#ff9524';
        ctx.beginPath(); ctx.arc(ex.x, ex.y, Math.max(0.5, (14 + pr * 18) * (ex.scale || 1)), 0, Math.PI * 2); ctx.fill();
      });
      hitSparks.forEach((sp) => {
        ctx.fillStyle = sp.color; ctx.beginPath(); ctx.arc(sp.x, sp.y, 2, 0, Math.PI * 2); ctx.fill();
      });
      particles.forEach((pt) => {
        ctx.fillStyle = pt.color || '#ffffff'; ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(0.3, (pt.size || 3) * 0.55), 0, Math.PI * 2); ctx.fill();
      });
      floatTexts.forEach((ft) => drawStyledText(ctx, ft.text, ft.x, ft.y, ft.crit ? 10 : 8.5, ft.color, 'center'));

      if (game.wavePhase === 'pre_boss') {
        drawActionPanel(ctx, 64, 98, 352, 48);
        drawStyledText(ctx, 'WARNING: RAHOOL APPROACHING!', 240, 108, 10.5, '#ef4444', 'center');
        drawStyledText(ctx, 'MODY VS RAHOOL — GET READY!', 240, 126, 8, '#e2d7be', 'center');
      } else if (game.wavePhase === 'boss_intro') {
        drawAnimeSpeedLines(ctx, game.t, 0.45, '#fde047');
        drawActionPanel(ctx, 36, 88, 408, 78);
        safeDrawImage(ctx, Sprites.portraitHero, 50, 109, 34, 34);
        safeDrawImage(ctx, Sprites.portraitRival, 396, 109, 34, 34);
        drawStyledText(ctx, 'MODY VS RAHOOL — FINAL SHOWDOWN!', 240, 100, 9.2, '#ffad42', 'center');
        drawStyledText(ctx, 'BOTH WARRIORS ENTER THE ARENA!', 240, 120, 8.2, '#f8f2e4', 'center');
        drawStyledText(ctx, 'RESCUE MELONY FROM RAHOOL!', 240, 138, 9.0, '#93c5fd', 'center');
      } else if (game.waveBannerTimer > 0) {
        drawActionPanel(ctx, 104, 102, 272, 44);
        drawStyledText(ctx, `WAVE ${game.wave} / 3`, 240, 109, 12, '#fff099', 'center');
        drawStyledText(ctx, game.waveBannerSub || 'HIGHWAY RESCUE', 240, 127, 8, '#ffad42', 'center');
      }
      if (game.flash > 0) {
        ctx.fillStyle = `rgba(255, 245, 210, ${Math.min(0.45, game.flash)})`;
        ctx.fillRect(0, 0, W, H);
      }
    }

    function renderEndScreen(ctx, isVictory, game, player, particles, roadsideProps, fireworks = []) {
      drawWorld2D(ctx, game, roadsideProps);
      const et = game.endTime;
      if (isVictory) {
        const vc = game.victoryCut || { startHeroX: LANES[1], startHeroY: H - 56, startBossX: LANES[1], startBossY: 68 };
        const wreckBaseX = ROAD_X + ROAD_W + 24, wreckBaseY = 122;
        const spinP = Math.min(1, et / 2.0), easeOut = 1 - Math.pow(1 - spinP, 3);
        const scrollBehind = et >= 8.5 ? (et - 8.5) * 105 : 0;
        const rivalX = vc.startBossX + (wreckBaseX - vc.startBossX) * easeOut;
        const rivalY = vc.startBossY + (wreckBaseY - vc.startBossY) * easeOut + scrollBehind;
        if (rivalY < H + 85) {
          const moyeBubble = et >= 2.2 && et < 6.5 ? (et >= 3.2 && et < 5.2 ? 'MOYE MOYE...!' : 'I SURRENDER!') : null;
          drawRivalJeep2D(ctx, game, rivalX, rivalY, moyeBubble, false, {
            rot: spinP < 1 ? spinP * Math.PI * 3.55 : 0.28, wrecked: true, hideHeroine: et >= 6.5, surrender: et >= 2.2,
          });
          if (et >= 2.1) drawDizzyStars(ctx, rivalX - 4, rivalY - 22, game.t, 1);
        }
        if (et < 2.6) {
          const tp = et / 2.6;
          const wx = vc.startBossX + 18 - tp * 145;
          const wy = vc.startBossY + 25 + tp * 74 - Math.abs(Math.sin(tp * Math.PI * 4.2)) * 22;
          ctx.fillStyle = '#0f0d13'; ctx.beginPath(); ctx.arc(wx, wy, 5.5, 0, Math.PI * 2); ctx.fill();
        }
        let heroX = vc.startHeroX, heroY = vc.startHeroY;
        const rescueTargetX = ROAD_X + ROAD_W - 22, rescueTargetY = 138;
        if (et < 3.0) { const p = Math.min(1, et / 2.6); heroX += (LANES[1] - heroX) * p; heroY += (H - 64 - heroY) * p; }
        else if (et < 5.3) { const p = (et - 3.0) / 2.3, sm = p * p * (3 - 2 * p); heroX = LANES[1] + (rescueTargetX - LANES[1]) * sm; heroY = (H - 64) + (rescueTargetY - (H - 64)) * sm; }
        else if (et < 8.5) { heroX = rescueTargetX; heroY = rescueTargetY; }
        else { const p = Math.min(1, (et - 8.5) / 1.7), sm = p * p * (3 - 2 * p); heroX = rescueTargetX + (LANES[1] - rescueTargetX) * sm; heroY = rescueTargetY + (186 - rescueTargetY) * sm; }
        drawHeroJeep2D(ctx, game, player, heroX, heroY, 0, false, et >= 8.2);
        if (et >= 8.2 && et < 10.0) {
          ctx.save(); ctx.font = 'bold 7.5px system-ui, sans-serif';
          ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.roundRect(heroX + 12, heroY - 36, 54, 13, 4); ctx.fill();
          ctx.strokeStyle = PALETTE.outline; ctx.lineWidth = 1.2; ctx.stroke();
          ctx.fillStyle = '#e11d48'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('MODY!! ♥', heroX + 39, heroY - 29.5); ctx.restore();
        }
        if (et >= 6.5 && et < 8.2) {
          const lp = (et - 6.5) / 1.7;
          const hx = (wreckBaseX + 6) + (heroX + 6.5 - (wreckBaseX + 6)) * lp;
          const hy = wreckBaseY + (heroY + 2 - wreckBaseY) * lp - Math.sin(lp * Math.PI) * 38;
          for (let sp = 1; sp <= 4; sp++) {
            const tp = Math.max(0, lp - sp * 0.06);
            const sx = (wreckBaseX + 6) + (heroX + 6.5 - (wreckBaseX + 6)) * tp;
            const sy = wreckBaseY + (heroY + 2 - wreckBaseY) * tp - Math.sin(tp * Math.PI) * 38;
            ctx.fillStyle = sp % 2 === 0 ? '#fde047' : '#fb7185';
            ctx.beginPath(); ctx.arc(sx, sy, 3.6 - sp * 0.5, 0, Math.PI * 2); ctx.fill();
          }
          ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(hx, hy - 3, 5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#1e3a8a'; ctx.fillRect(hx - 4, hy + 2, 8, 8);
        }
        if (et >= 8.2) {
          const hp = et - 8.2;
          for (let h = 0; h < 8; h++) {
            const hx = heroX - 24 + h * 8.5 + Math.sin(hp * 4 + h) * 6;
            const hy = heroY + 24 + ((hp * 30 + h * 10) % 50);
            ctx.fillStyle = h % 2 === 0 ? '#fb7185' : '#f43f5e';
            ctx.beginPath(); ctx.arc(hx - 2, hy, 2.3, 0, Math.PI * 2); ctx.arc(hx + 2, hy, 2.3, 0, Math.PI * 2);
            ctx.lineTo(hx, hy + 4.8); ctx.closePath(); ctx.fill();
          }
        }
        (fireworks || []).forEach((fw) => {
          const p = Math.max(0, Math.min(1, 1 - fw.life / (fw.maxLife || 0.72)));
          for (let i = 0; i < (fw.sparks || 18); i++) {
            const a = (i / (fw.sparks || 18)) * Math.PI * 2;
            ctx.fillStyle = i % 2 === 0 ? '#ffffff' : fw.color;
            ctx.beginPath(); ctx.arc(fw.x + Math.cos(a) * p * 38, fw.y + Math.sin(a) * p * 38, Math.max(0.2, 2 * (1 - p * 0.5)), 0, Math.PI * 2); ctx.fill();
          }
        });
        if (et >= 13.0) {
          const ovAlpha = Math.min(1, (et - 13.0) / 0.7);
          const rank = game.score >= 7000 && player.hp >= 65 ? 'S' : (game.score >= 5000 ? 'A' : (game.score >= 3000 ? 'B' : 'C'));
          ctx.save(); ctx.globalAlpha = ovAlpha;
          drawActionPanel(ctx, 64, 16, 352, 106);
          drawStyledText(ctx, 'MELONY RESCUED! MODY WINS!', 240, 27, 12.2, '#34d399', 'center');
          drawStyledText(ctx, `FINAL SCORE: ${game.score}   •   RANK: ${rank}`, 240, 48, 9, '#fff099', 'center');
          drawStyledText(ctx, `BEST: ${Math.max(game.highScore, game.score)}   •   MODY HP: ${Math.ceil(player.hp)}%`, 240, 65, 8, '#e2d7be', 'center');
          drawActionPanel(ctx, 170, 84, 140, 24);
          drawStyledText(ctx, '▶ PLAY AGAIN', 240, 90, 9.5, '#ffad42', 'center');
          ctx.restore();
        }
      } else {
        drawHeroJeep2D(ctx, game, player, ROAD_X - 6, 196, 0, false, false);
        const escY = 148 - et * 48;
        if (escY > -70) drawRivalJeep2D(ctx, game, LANES[1] + Math.sin(et * 5) * 10, escY, 'RAHOOL: HAHA!');
        drawActionPanel(ctx, 74, 24, 332, 102);
        drawStyledText(ctx, 'MODY STALLED! RAHOOL ESCAPED!', 240, 34, 10.5, '#f87171', 'center');
        drawStyledText(ctx, `MELONY STILL NEEDS RESCUE • WAVE ${game.wave}/3`, 240, 52, 8.0, '#e2d7be', 'center');
        drawStyledText(ctx, `FINAL SCORE: ${game.score}`, 240, 68, 10, '#fff099', 'center');
        drawActionPanel(ctx, 170, 88, 140, 24);
        drawStyledText(ctx, '↻ TRY AGAIN', 240, 94, 9.5, '#f87171', 'center');
      }
    }

    return { drawWorld2D, drawHeroJeep2D, drawRivalJeep2D, renderTitle, renderCutscene, renderGameplay, renderEndScreen };
  })();

  window.HighwayGraphics = {
    W,
    H,
    ROAD_X,
    ROAD_W,
    LANE_W,
    LANES,
    PALETTE,
    Sprites,
    project,
    setupHiDPI,
    buildAllSprites,
    drawPortraitMedallions,
    safeDrawImage,
    drawWorldBackground: (ctx, game, roadsideProps, player) =>
      (game && game.viewMode === '2D'
        ? Render2D.drawWorld2D(ctx, game, roadsideProps)
        : drawWorldBackground(ctx, game, roadsideProps, player)),
    drawHeroJeep: (ctx, game, player, x, y, recoil, muzzle, frame, hasHeroine) =>
      (game && game.viewMode === '2D'
        ? Render2D.drawHeroJeep2D(ctx, game, player, x, y, recoil, muzzle, hasHeroine)
        : drawHeroJeep3D(ctx, getCamera(game, player, 1), game, player, x, y, recoil, muzzle, hasHeroine)),
    drawRivalJeep: (ctx, game, x, y, frame, bubbleText, enraged, throwAnim, opts) =>
      (game && game.viewMode === '2D'
        ? Render2D.drawRivalJeep2D(ctx, game, x, y, bubbleText, enraged, opts)
        : drawRivalJeep3D(ctx, getCamera(game, null, 1), game, x, y, false, bubbleText, enraged, throwAnim, opts)),
    renderTitle: (ctx, game, player, roadsideProps) =>
      (game && game.viewMode === '2D'
        ? Render2D.renderTitle(ctx, game, player, roadsideProps)
        : renderTitle(ctx, game, player, roadsideProps)),
    renderCutscene: (ctx, game, player, roadsideProps) =>
      (game && game.viewMode === '2D'
        ? Render2D.renderCutscene(ctx, game, player, roadsideProps)
        : renderCutscene(ctx, game, player, roadsideProps)),
    renderGameplay: (ctx, state) =>
      (state && state.game && state.game.viewMode === '2D'
        ? Render2D.renderGameplay(ctx, state)
        : renderGameplay(ctx, state)),
    renderEndScreen: (ctx, isVictory, game, player, particles, roadsideProps, fireworks) =>
      (game && game.viewMode === '2D'
        ? Render2D.renderEndScreen(ctx, isVictory, game, player, particles, roadsideProps, fireworks)
        : renderEndScreen(ctx, isVictory, game, player, particles, roadsideProps, fireworks)),
  };
})();
