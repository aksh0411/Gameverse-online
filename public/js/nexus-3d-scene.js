/**
 * GameVerse Cinematic Gold Orbit Showcase Controller
 * ------------------------------------------------------------------
 * Drives the left showcase panel of the auth modal:
 * - Twinkling starfield with warm ambient radial glow (Canvas 2D)
 * - Concentric tilted elliptical orbits with glowing amber core
 * - 12-14 dynamic game covers rotating with 3D depth and upright counter-rotation
 * - Hover lift, game title tooltip, and pause/slowdown
 * - Fallback tile with game initials on error
 * - Prefers-reduced-motion and tab-visibility pause controls
 */

(function () {
  'use strict';

  let _orbitInitialized = false;
  let _coversData = [];
  let _coversPromise = null;

  document.addEventListener('DOMContentLoaded', () => {
    initWarmupListeners();
    initModalObserver();
    initPasswordToggles();
  });

  /* ------------------------------------------------------------------
     1. Warm-up: Preload covers on login button hover/focus
     ------------------------------------------------------------------ */
  function initWarmupListeners() {
    const triggers = document.querySelectorAll('#avatarBtn, #loginBtn, .header-avatar-btn, [data-open-auth]');
    triggers.forEach(btn => {
      btn.addEventListener('mouseenter', () => { preloadCovers(); }, { once: true });
      btn.addEventListener('focus', () => { preloadCovers(); }, { once: true });
    });
  }

  function preloadCovers() {
    if (_coversData.length >= 12) {
      return Promise.resolve(_coversData);
    }
    if (_coversPromise) {
      return _coversPromise;
    }

    _coversPromise = (async () => {
      try {
        if (Array.isArray(window.__ALL_GAMES__) && window.__ALL_GAMES__.length >= 12) {
          processGamesList(window.__ALL_GAMES__);
          if (_coversData.length >= 12) return _coversData;
        }

        const base = (typeof API_BASE !== 'undefined' && API_BASE) ? API_BASE : '/api';
        const res = await fetch(`${base}/games?limit=40`);
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data) ? data : (data.games || []);
          processGamesList(list);
        }
      } catch (e) {
        console.warn('Cover warmup deferred:', e);
      } finally {
        if (_coversData.length === 0) {
          _coversPromise = null;
        }
      }
      return _coversData;
    })();

    return _coversPromise;
  }

  function processGamesList(list) {
    if (!Array.isArray(list)) return;
    const seenIds = new Set();
    const withCovers = [];
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (!g) continue;
      const gid = g.id || g.game_id;
      const rawCover = g.cover_image || g.hero_image;
      if (!rawCover || (gid && seenIds.has(String(gid)))) continue;
      if (gid) seenIds.add(String(gid));
      withCovers.push(g);
    }

    // Deterministic spread across loaded covers (up to 14 unique titles)
    const selected = withCovers.slice(0, 14);
    _coversData = selected.map(g => {
      const name = g.name || g.game_name || 'Game';
      const rawCover = g.cover_image || g.hero_image || '';
      let url = typeof window.getImageUrl === 'function' ? window.getImageUrl(rawCover) : rawCover;
      if (!url && rawCover) url = rawCover;
      const initials = name
        .split(' ')
        .filter(w => w.length > 0)
        .slice(0, 2)
        .map(w => w[0].toUpperCase())
        .join('') || 'GV';
      return { id: g.id || g.game_id, name, url, rawCover, initials };
    });
  }

  /* ------------------------------------------------------------------
     2. Modal Visibility Observer & Lifecycle
     ------------------------------------------------------------------ */
  function initModalObserver() {
    const modal = document.getElementById('loginModal');
    if (!modal) return;

    const observer = new MutationObserver(() => {
      const isVisible = !modal.classList.contains('hidden');
      if (isVisible) {
        startShowcase();
      } else {
        stopShowcase();
      }
    });

    observer.observe(modal, { attributes: true, attributeFilter: ['class'] });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopShowcase();
      } else if (modal && !modal.classList.contains('hidden')) {
        startShowcase();
      }
    });

    if (!modal.classList.contains('hidden')) {
      startShowcase();
    }
  }

  let _canvasRunning = false;
  let _canvasRaf = null;
  let _orbitRaf = null;
  let _orbitAngles = [0, 0, 0, 0];
  let _ringPaused = [false, false, false, false];

  function startShowcase() {
    if (!_orbitInitialized) {
      _orbitInitialized = true;
      initCanvasStarfield();
      buildOrbitScene();
    }
    resumeCanvas();
    resumeOrbit();
  }

  function stopShowcase() {
    pauseCanvas();
    pauseOrbit();
  }

  /* ------------------------------------------------------------------
     3. Canvas Starfield: ~50 Twinkling Dots & Warm Amber Glow
     ------------------------------------------------------------------ */
  let _canvasCtx = null;
  let _canvasEl = null;
  let _stars = [];
  let _canvasWidth = 0;
  let _canvasHeight = 0;

  function initCanvasStarfield() {
    _canvasEl = document.getElementById('nexusParticleCanvas');
    const panel = document.getElementById('nexusShowcasePanel');
    if (!_canvasEl || !panel) return;

    _canvasCtx = _canvasEl.getContext('2d');
    if (!_canvasCtx) return;

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
  }

  function resizeCanvas() {
    const panel = document.getElementById('nexusShowcasePanel');
    if (!_canvasEl || !panel || !_canvasCtx) return;

    const rect = panel.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    _canvasWidth = rect.width;
    _canvasHeight = rect.height;

    _canvasEl.width = Math.max(1, Math.floor(_canvasWidth * dpr));
    _canvasEl.height = Math.max(1, Math.floor(_canvasHeight * dpr));
    _canvasCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Generate ~50 tiny faint star dots with individual twinkle speeds
    _stars = Array.from({ length: 50 }, () => ({
      x: Math.random() * _canvasWidth,
      y: Math.random() * _canvasHeight,
      r: 0.6 + Math.random() * 0.9,
      baseAlpha: 0.2 + Math.random() * 0.45,
      twinkleSpeed: 0.015 + Math.random() * 0.035,
      phase: Math.random() * Math.PI * 2
    }));
  }

  function drawCanvas() {
    if (!_canvasCtx) return;
    _canvasCtx.clearRect(0, 0, _canvasWidth, _canvasHeight);

    // 1. Soft warm radial glow behind the orbit
    const cx = _canvasWidth * 0.5;
    const cy = _canvasHeight * 0.45;
    const glowRadius = Math.max(_canvasWidth, _canvasHeight) * 0.48;

    const radial = _canvasCtx.createRadialGradient(cx, cy, 0, cx, cy, glowRadius);
    radial.addColorStop(0, 'rgba(217, 164, 65, 0.12)');
    radial.addColorStop(0.35, 'rgba(184, 115, 51, 0.05)');
    radial.addColorStop(0.7, 'rgba(10, 16, 32, 0)');
    radial.addColorStop(1, 'rgba(10, 16, 32, 0)');

    _canvasCtx.fillStyle = radial;
    _canvasCtx.fillRect(0, 0, _canvasWidth, _canvasHeight);

    // 2. Twinkling faint stars
    for (let i = 0; i < _stars.length; i++) {
      const s = _stars[i];
      s.phase += s.twinkleSpeed;
      const alpha = s.baseAlpha * (0.6 + 0.4 * Math.sin(s.phase));

      _canvasCtx.beginPath();
      _canvasCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      _canvasCtx.fillStyle = `rgba(243, 230, 207, ${alpha.toFixed(3)})`;
      _canvasCtx.fill();
    }
  }

  function canvasLoop() {
    drawCanvas();
    _canvasRaf = requestAnimationFrame(canvasLoop);
  }

  function resumeCanvas() {
    if (!_canvasRunning && _canvasCtx) {
      _canvasRunning = true;
      canvasLoop();
    }
  }

  function pauseCanvas() {
    if (_canvasRunning) {
      _canvasRunning = false;
      cancelAnimationFrame(_canvasRaf);
    }
  }

  /* ------------------------------------------------------------------
     4. Dynamic Orbit Scene: 4 Concentric Tilted Rings & 14 Covers
     ------------------------------------------------------------------ */
  const RINGS_CONFIG = [
    // Ring 0: Inner (radius x: 75, y: 42), 2 tiles, speed 0.35 deg/frame
    { rx: 75, ry: 42, count: 2, speed: 0.28, dir: 1, baseAngle: 0.3 },
    // Ring 1: Mid-Inner (radius x: 125, y: 70), 3 tiles, speed -0.22 deg/frame
    { rx: 125, ry: 70, count: 3, speed: -0.20, dir: -1, baseAngle: 1.1 },
    // Ring 2: Mid-Outer (radius x: 180, y: 100), 4 tiles, speed 0.16 deg/frame
    { rx: 180, ry: 100, count: 4, speed: 0.14, dir: 1, baseAngle: 2.2 },
    // Ring 3: Outer (radius x: 235, y: 130), 5 tiles, speed -0.12 deg/frame
    { rx: 235, ry: 130, count: 5, speed: -0.10, dir: -1, baseAngle: 0.7 }
  ];

  let _orbitTiles = [];

  async function buildOrbitScene() {
    const stage = document.getElementById('nexus3dStage');
    if (!stage) return;

    if (_coversData.length === 0) {
      await preloadCovers();
    }

    // Default fallback titles if API response is pending
    const fallbackTitles = [
      'Cyberpunk 2077', 'Elden Ring', 'Hades', 'Hogwarts Legacy',
      'The Witcher 3', 'Baldurs Gate 3', 'Ghost of Tsushima', 'Starfield',
      'Doom Eternal', 'God of War', 'Sekiro', 'Red Dead 2', 'Horizon', 'Celeste'
    ];

    stage.innerHTML = '';

    // 1. Concentric gold ellipse tracks (CSS SVGs / borders)
    const ellipsesContainer = document.createElement('div');
    ellipsesContainer.className = 'nexus-ellipses-container';
    ellipsesContainer.innerHTML = `
      <div class="nexus-ellipse ellipse-1" aria-hidden="true"></div>
      <div class="nexus-ellipse ellipse-2" aria-hidden="true"></div>
      <div class="nexus-ellipse ellipse-3" aria-hidden="true"></div>
      <div class="nexus-ellipse ellipse-4" aria-hidden="true"></div>
      <div class="nexus-ellipse ellipse-5" aria-hidden="true">
        <div class="nexus-ellipse-dot"></div>
      </div>
      <div class="nexus-orbit-core" aria-hidden="true">
        <div class="nexus-core-satellite"></div>
      </div>
    `;
    stage.appendChild(ellipsesContainer);

    // 2. Rings container for cover tiles
    const tilesLayer = document.createElement('div');
    tilesLayer.className = 'nexus-orbit-tiles-layer';
    stage.appendChild(tilesLayer);

    _orbitTiles = [];
    let coverIndex = 0;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    RINGS_CONFIG.forEach((ring, ringIdx) => {
      const step = (Math.PI * 2) / ring.count;

      for (let i = 0; i < ring.count; i++) {
        const cover = _coversData[coverIndex] || {
          name: fallbackTitles[coverIndex % fallbackTitles.length],
          url: '',
          initials: fallbackTitles[coverIndex % fallbackTitles.length].slice(0, 2).toUpperCase()
        };
        coverIndex++;

        const tileEl = document.createElement('div');
        tileEl.className = 'nexus-orbit-tile-anchor';
        tileEl.dataset.ringIndex = ringIdx;

        // Tile inner DOM
        const inner = document.createElement('div');
        inner.className = 'nexus-orbit-tile-inner';

        if (cover.url) {
          const img = document.createElement('img');
          img.alt = cover.name;
          img.loading = 'eager';
          img.decoding = 'async';
          img.width = 62;
          img.height = 62;
          img.onerror = function () {
            if (!this.dataset.retriedJpg && /\.webp(\?.*)?$/i.test(this.src)) {
              this.dataset.retriedJpg = '1';
              this.src = this.src.replace(/\.webp/i, '.jpg');
              return;
            }
            if (!this.dataset.retriedRaw && cover.rawCover && this.src !== cover.rawCover) {
              this.dataset.retriedRaw = '1';
              const fallbackRaw = cover.rawCover.startsWith('/') || cover.rawCover.startsWith('http')
                ? cover.rawCover
                : `/${cover.rawCover}`;
              this.src = fallbackRaw;
              return;
            }
            inner.innerHTML = `<div class="nexus-tile-fallback">${cover.initials}</div>`;
          };
          img.src = cover.url;
          inner.appendChild(img);
        } else {
          inner.innerHTML = `<div class="nexus-tile-fallback">${cover.initials}</div>`;
        }

        tileEl.appendChild(inner);

        // Hover tooltip with game name (placed on tileEl so inner overflow:hidden doesn't clip it)
        const tooltip = document.createElement('div');
        tooltip.className = 'nexus-tile-tooltip';
        tooltip.textContent = cover.name;
        tileEl.appendChild(tooltip);

        // Hover interaction: pause or slow ring and lift tile
        tileEl.addEventListener('mouseenter', () => {
          _ringPaused[ringIdx] = true;
        });

        tileEl.addEventListener('mouseleave', () => {
          _ringPaused[ringIdx] = false;
        });

        tilesLayer.appendChild(tileEl);

        _orbitTiles.push({
          el: tileEl,
          innerEl: inner,
          ringIdx,
          rx: ring.rx,
          ry: ring.ry,
          angleOffset: ring.baseAngle + i * step
        });
      }
    });

    updateTilesPositions();
  }

  const TILT_RAD = (-12 * Math.PI) / 180;
  const COS_TILT = Math.cos(TILT_RAD);
  const SIN_TILT = Math.sin(TILT_RAD);

  function updateTilesPositions() {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    for (let i = 0; i < _orbitTiles.length; i++) {
      const tile = _orbitTiles[i];
      const ring = RINGS_CONFIG[tile.ringIdx];

      if (!prefersReducedMotion && !_ringPaused[tile.ringIdx]) {
        _orbitAngles[tile.ringIdx] += (ring.speed * Math.PI) / 180 * 0.05;
      }

      const currentAngle = tile.angleOffset + _orbitAngles[tile.ringIdx];

      // Ellipse parametric coordinates
      const ex = tile.rx * Math.cos(currentAngle);
      const ey = tile.ry * Math.sin(currentAngle);

      // Rotate by orbit tilt angle (-12 deg)
      const x = ex * COS_TILT - ey * SIN_TILT;
      const y = ex * SIN_TILT + ey * COS_TILT;

      // 3D Depth effect: front tiles (ey > 0) are larger and brighter
      const depthFactor = (ey + tile.ry) / (2 * tile.ry); // 0 (back) to 1 (front)
      const scale = 0.88 + depthFactor * 0.22; // 0.88 to 1.10
      const zIndex = Math.floor(10 + depthFactor * 20);

      tile.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      tile.el.style.zIndex = zIndex;

      tile.innerEl.style.transform = `scale(${scale.toFixed(2)})`;
      tile.innerEl.style.opacity = (0.75 + depthFactor * 0.25).toFixed(2);
    }
  }

  function orbitLoop() {
    updateTilesPositions();
    _orbitRaf = requestAnimationFrame(orbitLoop);
  }

  function resumeOrbit() {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      updateTilesPositions();
      return;
    }
    if (!_orbitRaf) {
      _orbitRaf = requestAnimationFrame(orbitLoop);
    }
  }

  function pauseOrbit() {
    if (_orbitRaf) {
      cancelAnimationFrame(_orbitRaf);
      _orbitRaf = null;
    }
  }

  /* ------------------------------------------------------------------
     5. Password Visibility Toggles
     ------------------------------------------------------------------ */
  function initPasswordToggles() {
    function setupToggle(toggleId, inputId) {
      const toggleBtn = document.getElementById(toggleId);
      const input = document.getElementById(inputId);
      if (!toggleBtn || !input) return;

      const eyeOpen = toggleBtn.querySelector('.eye-open');
      const eyeClosed = toggleBtn.querySelector('.eye-closed');

      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const isPassword = input.type === 'password';
        input.type = isPassword ? 'text' : 'password';

        if (eyeOpen && eyeClosed) {
          eyeOpen.classList.toggle('hidden', isPassword);
          eyeClosed.classList.toggle('hidden', !isPassword);
        }
      });
    }

    setupToggle('loginPasswordToggle', 'loginPassword');
    setupToggle('signUpPasswordToggle', 'signUpPassword');
  }

})();
