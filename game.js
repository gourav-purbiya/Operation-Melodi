(() => {
  'use strict';

  const GFX = window.HighwayGraphics;
  const { W, H, ROAD_X, ROAD_W, LANES } = GFX;
  const sfx = window.sfx;

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d', { alpha: false });
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }
  if (typeof GFX.setupHiDPI === 'function') GFX.setupHiDPI(canvas, ctx);

  // =========================================================================
  // 1. SINGLE-ESP32 + MPU6050 WEB SERIAL HARDWARE CONTROLLER (115200 baud)
  // =========================================================================
  class HardwareController {
    constructor({ onCommand, onTilt, onStatusChange } = {}) {
      this.isSupported = typeof navigator !== 'undefined' && 'serial' in navigator;
      this.port = null;
      this.reader = null;
      this.writer = null;
      this.isConnected = false;
      this.isReading = false;

      this.rawRoll = 0;
      this.rawPitch = 0;
      this.roll = 0;
      this.pitch = 0;
      this.lastTiltTime = 0;
      this.lastCmd = '';
      this.lastCmdTime = 0;

      this._rxBuffer = '';
      this._decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
      this._encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
      this._writeQueue = Promise.resolve();
      this._serialListenerBound = false;

      this.onCommand = onCommand || (() => {});
      this.onTilt = onTilt || (() => {});
      this.onStatusChange = onStatusChange || (() => {});
    }

    async connect() {
      if (!this.isSupported) {
        this.onStatusChange(false, 'Web Serial N/A');
        return false;
      }
      if (this.isConnected) {
        await this.disconnect();
        return false;
      }

      try {
        if (!this._serialListenerBound && navigator.serial && navigator.serial.addEventListener) {
          navigator.serial.addEventListener('disconnect', (ev) => {
            if (this.port && ev.target === this.port) {
              this.disconnect();
            }
          });
          this._serialListenerBound = true;
        }

        const port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });
        this.port = port;
        this.writer = port.writable ? port.writable.getWriter() : null;
        this.isConnected = true;
        this.isReading = true;
        this._rxBuffer = '';
        this.onStatusChange(true, 'ESP32 Connected');
        this._readLoop();
        return true;
      } catch (err) {
        const msg = err && err.name === 'NotFoundError' ? 'No port selected' : 'Connect failed';
        this.onStatusChange(false, msg);
        return false;
      }
    }

    async disconnect() {
      this.isReading = false;
      this.isConnected = false;
      this.lastTiltTime = 0;
      this.rawRoll = 0;
      this.rawPitch = 0;
      this.roll = 0;
      this.pitch = 0;
      this._rxBuffer = '';

      try {
        if (this.reader) {
          await this.reader.cancel().catch(() => {});
          this.reader.releaseLock();
          this.reader = null;
        }
      } catch (_) {
        this.reader = null;
      }

      try {
        if (this.writer) {
          this.writer.releaseLock();
          this.writer = null;
        }
      } catch (_) {
        this.writer = null;
      }

      try {
        if (this.port) {
          await this.port.close().catch(() => {});
          this.port = null;
        }
      } catch (_) {
        this.port = null;
      }

      this.onStatusChange(false, 'ESP32 Offline');
    }

    async _readLoop() {
      while (this.port && this.port.readable && this.isReading) {
        try {
          this.reader = this.port.readable.getReader();
          while (this.isReading) {
            const { value, done } = await this.reader.read();
            if (done) break;
            if (value && this._decoder) {
              this._consumeChunk(this._decoder.decode(value, { stream: true }));
            }
          }
        } catch (_) {
          if (this.isReading) {
            await this.disconnect();
            return;
          }
        } finally {
          try {
            if (this.reader) {
              this.reader.releaseLock();
              this.reader = null;
            }
          } catch (_) {
            this.reader = null;
          }
        }
      }
    }

    _consumeChunk(text) {
      this._rxBuffer += text;
      let nlIdx = this._rxBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = this._rxBuffer.slice(0, nlIdx).trim();
        this._rxBuffer = this._rxBuffer.slice(nlIdx + 1);
        if (line.length > 0) this.parseLine(line);
        nlIdx = this._rxBuffer.indexOf('\n');
      }
      if (this._rxBuffer.length > 512) this._rxBuffer = '';
    }

    parseLine(rawLine) {
      const line = String(rawLine || '').trim();
      if (!line) return false;

      if (line.startsWith('TILT:')) {
        const parts = line.slice(5).split(',');
        if (parts.length >= 2) {
          const r = parseFloat(parts[0]);
          const p = parseFloat(parts[1]);
          if (Number.isFinite(r) && Number.isFinite(p)) {
            this.rawRoll = r;
            this.rawPitch = p;
            const alpha = 0.42;
            this.roll += (r - this.roll) * alpha;
            this.pitch += (p - this.pitch) * alpha;
            this.lastTiltTime = performance.now();
            this.onTilt(this.roll, this.pitch);
            return true;
          }
        }
        return false;
      }

      if (line.startsWith('CMD:')) {
        const cmd = line.slice(4).trim().toUpperCase();
        if (cmd) {
          this.lastCmd = cmd;
          this.lastCmdTime = performance.now();
          this.onCommand(cmd);
          return true;
        }
      }
      return false;
    }

    hasFreshTilt(maxAgeMs = 500) {
      return this.lastTiltTime > 0 && (performance.now() - this.lastTiltTime) <= maxAgeMs;
    }

    sendHardwareEvent(charCode) {
      if (!this.isConnected || !this.writer || !this._encoder) return false;
      const ch = String(charCode || '').charAt(0);
      if (!ch) return false;
      const payload = this._encoder.encode(ch);
      this._writeQueue = this._writeQueue
        .then(() => (this.isConnected && this.writer ? this.writer.write(payload) : undefined))
        .catch(() => {});
      return true;
    }
  }

  // =========================================================================
  // 2. GAME STATE & ENTITIES
  // =========================================================================
  const State = {
    TITLE: 'TITLE',
    CUTSCENE: 'CUTSCENE',
    PLAYING: 'PLAYING',
    VICTORY: 'VICTORY',
    GAMEOVER: 'GAMEOVER',
  };

  const VIEW_STORAGE_KEY = 'highway_rescue_view_mode';
  function loadSavedViewMode() {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(VIEW_STORAGE_KEY) : null;
      return saved === '2D' || saved === '3D' ? saved : '3D';
    } catch (_) {
      return '3D';
    }
  }
  function saveViewMode(mode) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(VIEW_STORAGE_KEY, mode);
    } catch (_) {}
  }

  const VICTORY_OVERLAY_TIME = 13.0;
  const BOSS_MAX_HP = 6800;
  const WAVE3_GOAL = 20;
  const WAVE3_MIN_TIME = 13.0;

  const game = {
    state: State.TITLE,
    viewMode: loadSavedViewMode(),
    t: 0,
    scrollY: 0,
    scrollSpeed: 135,
    score: 0,
    highScore: 0,
    combo: 1,
    comboStreak: 0,
    comboTimer: 0,
    wave: 1,
    visualTheme: 1,
    wavePhase: 'combat', // 'combat' | 'wave_clear' | 'ambush' | 'pre_boss' | 'boss_intro' | 'boss'
    waveProgress: 0,
    waveGoal: 12,
    waveTimer: 0,
    waveMinTime: 0,
    wave3PatternIdx: 0,
    volleyCounter: 0,
    waveBannerTimer: 0,
    waveBannerSub: '',
    waveClearPause: 0,
    preBossTimer: 0,
    bossIntroTimer: 0,
    hitStop: 0,
    megaChargeTimer: 0,
    endTime: 0,
    victoryCut: null,
    spawnTimer: 0,
    shake: 0,
    shakeX: 0,
    shakeY: 0,
    camSway: 0,
    flash: 0,
    elapsed: 0,
    paused: false,
    gyroEnabled: false,
    gyroGamma: 0,
    mouseDown: false,
    serialFireTimer: 0,
    keys: {},
    cutsceneTime: 0,
    cutsceneDramaFired: false,
    cutsceneChaseFired: false,
  };

  const player = {
    lane: 1,
    x: LANES[1],
    prevX: LANES[1],
    y: H - 56,
    tilt: 0,
    bank: 0,
    liveRoll: 0,
    hp: 100,
    maxHp: 100,
    fireCooldown: 0,
    recoil: 0,
    muzzleTimer: 0,
    muzzleAngle: 0,
    invuln: 0,
    tripleTimer: 0,
    shieldHits: 0,
    specialMeter: 100,
    dizzyTimer: 0,
  };

  const ambush = {
    active: false,
    stage: 'enter',
    lane: 1,
    x: LANES[1],
    y: -60,
    timer: 0,
    dropTimer: 0,
    dropsDone: 0,
    totalDrops: 3,
    taunt: 'EAT SPIKES!',
  };

  const boss = {
    active: false,
    phase: 1,
    lane: 1,
    x: LANES[1],
    y: -70,
    targetY: 68,
    hp: BOSS_MAX_HP,
    maxHp: BOSS_MAX_HP,
    state: 'weave',
    stateTimer: 1.4,
    fireTimer: 0.7,
    crateTimer: 1.8,
    summonTimer: 2.5,
    summonCount: 0,
    telegraphLane: 1,
    telegraphLanes: [],
    safeLane: -1,
    telegraphMode: 'megaphone',
    telegraphDuration: 1.05,
    phaseShiftInvuln: 0,
    dmgSinceWeave: 0,
    lastVolleyId: -1,
    volleyDamageUsed: 0,
    throwAnimTimer: 0,
    hitFlash: 0,
    hitSquash: 0,
    dying: false,
    dyingTimer: 0,
  };

  let bullets = [];
  let enemyBullets = [];
  let soundwaves = [];
  let shockwaves = [];
  let enemies = [];
  let pickups = [];
  let particles = [];
  let hitSparks = [];
  let shells = [];
  let floatTexts = [];
  let explosions = [];
  let scorchMarks = [];
  let driftMarks = [];
  let fireworks = [];
  let roadsideProps = [];

  sfx.setBGMStateProvider(() => ({
    active: game.state === State.PLAYING && !game.paused,
    boss: game.wave === 3 && (game.wavePhase === 'boss' || game.wavePhase === 'boss_intro'),
  }));

  function initRoadside() {
    roadsideProps = [];
    for (let y = -48; y < H + 64; y += 64) {
      roadsideProps.push({ y, kind: 'crowd' });
    }
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? 'left' : 'right';
      const y = i * 28 - 30;
      const x = side === 'left'
        ? (i % 4 === 0 ? 14 : 52)
        : (i % 4 === 1 ? W - 58 : W - 96);
      let type = 'tree';
      if (i % 5 === 4) type = 'stall';
      else if (i % 3 === 0) type = 'flag';
      roadsideProps.push({ x, y, type, side, flagColor: i % 2 });
    }
    roadsideProps.push({ x: ROAD_X, y: -180, type: 'arch', side: 'center' });
  }

  // =========================================================================
  // 3. DOM CONTROLS, PAUSE OVERLAY & HARDWARE CONTROLLER WIRING
  // =========================================================================
  const pauseOverlay = document.getElementById('pauseOverlay');
  const pauseBtn = document.getElementById('pauseBtn');
  const viewBtn = document.getElementById('viewBtn');
  const titleViewBtn = document.getElementById('titleViewBtn');
  const muteBtn = document.getElementById('muteBtn');
  const gyroBtn = document.getElementById('gyroBtn');
  const serialBtn = document.getElementById('serialBtn');
  const serialBadge = document.getElementById('serialBadge');
  const volumeSlider = document.getElementById('volumeSlider');
  const volumePct = document.getElementById('volumePct');
  const testAudioBtn = document.getElementById('testAudioBtn');
  const pauseMuteBtn = document.getElementById('pauseMuteBtn');
  const resumeBtn = document.getElementById('resumeBtn');
  const restartBtn = document.getElementById('restartBtn');
  const pauseStatus = document.getElementById('pauseStatus');

  // HD-2D HUD DOM references
  const hudBar = document.getElementById('hudBar');
  const hudHpText = document.getElementById('hudHpText');
  const hudHpFill = document.getElementById('hudHpFill');
  const hudShieldPips = document.getElementById('hudShieldPips');
  const hudBuffBadge = document.getElementById('hudBuffBadge');
  const hudDizzyBadge = document.getElementById('hudDizzyBadge');
  const hudWaveLabel = document.getElementById('hudWaveLabel');
  const hudPhaseTag = document.getElementById('hudPhaseTag');
  const hudWaveFill = document.getElementById('hudWaveFill');
  const hudBossPanel = document.getElementById('hudBossPanel');
  const hudBossPhase = document.getElementById('hudBossPhase');
  const hudBossFill = document.getElementById('hudBossFill');
  const hudScoreText = document.getElementById('hudScoreText');
  const hudComboBadge = document.getElementById('hudComboBadge');
  const hudSpecialLabel = document.getElementById('hudSpecialLabel');
  const hudSpecialFill = document.getElementById('hudSpecialFill');
  const hudSpecialIcon = document.getElementById('hudSpecialIcon');

  function syncHUD() {
    const inPlay = game.state === State.PLAYING;
    if (hudBar) {
      hudBar.classList.toggle('hidden', !inPlay);
      hudBar.setAttribute('aria-hidden', inPlay ? 'false' : 'true');
    }
    if (!inPlay) return;

    const hpPct = Math.max(0, Math.min(100, (player.hp / player.maxHp) * 100));
    if (hudHpText) hudHpText.textContent = `${Math.ceil(player.hp)}/${player.maxHp}`;
    if (hudHpFill) {
      hudHpFill.style.width = `${hpPct}%`;
      hudHpFill.classList.toggle('warn', hpPct <= 50 && hpPct > 25);
      hudHpFill.classList.toggle('crit', hpPct <= 25);
    }

    if (hudShieldPips && hudShieldPips.children) {
      const pips = hudShieldPips.children;
      if (pips[0]) pips[0].classList.toggle('active', player.shieldHits >= 1);
      if (pips[1]) pips[1].classList.toggle('active', player.shieldHits >= 2);
    }

    if (hudBuffBadge) {
      const hasTriple = player.tripleTimer > 0;
      hudBuffBadge.classList.toggle('hidden', !hasTriple);
      if (hasTriple) hudBuffBadge.textContent = `3X CANNON ${player.tripleTimer.toFixed(1)}s`;
    }

    if (hudDizzyBadge) {
      const isDizzy = player.dizzyTimer > 0;
      hudDizzyBadge.classList.toggle('hidden', !isDizzy);
      if (isDizzy) hudDizzyBadge.textContent = `DIZZY ${player.dizzyTimer.toFixed(1)}s`;
    }

    if (hudWaveLabel) hudWaveLabel.textContent = `WAVE ${game.wave} / 3`;
    if (hudPhaseTag) {
      if (game.wave === 3 && game.wavePhase === 'boss' && boss.active) {
        hudPhaseTag.textContent = boss.phase === 3 ? 'RAHOOL ENRAGED!' : `RAHOOL PHASE ${boss.phase}`;
      } else if (game.wavePhase === 'ambush') {
        hudPhaseTag.textContent = 'RAHOOL AMBUSH!';
      } else if (game.wavePhase === 'boss_intro' || game.wavePhase === 'pre_boss') {
        hudPhaseTag.textContent = 'RAHOOL INCOMING!';
      } else {
        hudPhaseTag.textContent = game.waveBannerSub || 'COMBAT';
      }
    }

    if (hudWaveFill) {
      let wavePct = 100;
      if (game.wavePhase !== 'ambush' && game.wavePhase !== 'boss' && game.wavePhase !== 'boss_intro' && game.wavePhase !== 'pre_boss') {
        const killPct = Math.min(1, game.waveProgress / Math.max(1, game.waveGoal));
        if (game.waveMinTime > 0) {
          const timePct = Math.min(1, game.waveTimer / game.waveMinTime);
          wavePct = (killPct >= 1 && timePct >= 1) ? 100 : Math.min(98, (killPct * 0.5 + timePct * 0.5) * 100);
        } else {
          wavePct = Math.max(0, killPct * 100);
        }
      }
      hudWaveFill.style.width = `${wavePct}%`;
    }

    const showBoss = game.wave === 3 && game.wavePhase === 'boss' && boss.active;
    if (hudBossPanel) hudBossPanel.classList.toggle('hidden', !showBoss);
    if (showBoss) {
      if (hudBossPhase) hudBossPhase.textContent = `PHASE ${boss.phase}/3`;
      if (hudBossFill) {
        const bPct = Math.max(0, Math.min(100, (boss.hp / Math.max(1, boss.maxHp)) * 100));
        hudBossFill.style.width = `${bPct}%`;
      }
    }

    if (hudScoreText) hudScoreText.textContent = String(game.score).padStart(6, '0');
    if (hudComboBadge) {
      const showCombo = game.combo > 1;
      hudComboBadge.classList.toggle('hidden', !showCombo);
      hudComboBadge.classList.toggle('hot', game.combo >= 3);
      if (showCombo) hudComboBadge.textContent = `x${game.combo}`;
    }

    const spPct = Math.max(0, Math.min(100, player.specialMeter));
    const spReady = spPct >= 100;
    if (hudSpecialLabel) hudSpecialLabel.textContent = spReady ? 'READY!' : 'MEGA BLAST';
    if (hudSpecialFill) hudSpecialFill.style.width = `${spPct}%`;
    if (hudSpecialIcon) hudSpecialIcon.classList.toggle('ready', spReady);
  }

  function syncUIButtons() {
    if (muteBtn) {
      muteBtn.textContent = sfx.muted ? '🔇 MUTE' : '🔊 SFX';
      muteBtn.classList.toggle('muted', sfx.muted);
    }
    if (pauseMuteBtn) {
      pauseMuteBtn.textContent = sfx.muted ? 'MUTE: ON' : 'MUTE: OFF';
      pauseMuteBtn.classList.toggle('muted', sfx.muted);
    }
    if (gyroBtn) {
      gyroBtn.textContent = game.gyroEnabled ? '📱 GYRO: ON' : '📱 GYRO';
      gyroBtn.classList.toggle('active', game.gyroEnabled);
    }
    const viewLabel = `🎥 VIEW: ${game.viewMode}`;
    const is3D = game.viewMode === '3D';
    if (viewBtn) {
      viewBtn.textContent = viewLabel;
      viewBtn.classList.toggle('mode-3d', is3D);
    }
    if (titleViewBtn) {
      titleViewBtn.textContent = viewLabel;
      titleViewBtn.classList.toggle('mode-3d', is3D);
      titleViewBtn.classList.toggle('hidden', game.state !== State.TITLE);
    }
    if (pauseBtn) {
      pauseBtn.classList.toggle('hidden', game.state !== State.PLAYING);
      pauseBtn.classList.toggle('active', game.paused);
    }
    if (pauseOverlay) {
      pauseOverlay.classList.toggle('hidden', !(game.state === State.PLAYING && game.paused));
    }
    if (volumeSlider) volumeSlider.value = String(Math.round(sfx.volume * 100));
    if (volumePct) volumePct.textContent = `${Math.round(sfx.volume * 100)}%`;
    syncHUD();
  }

  const hw = new HardwareController({
    onTilt: (roll, pitch) => {
      if (game.state !== State.PLAYING || game.paused) return;
      if (roll < -12 && player.lane !== 0) {
        player.lane = 0;
        player.tilt = -1;
      } else if (roll > 12 && player.lane !== 2) {
        player.lane = 2;
        player.tilt = 1;
      } else if (roll >= -7 && roll <= 7 && player.lane !== 1) {
        player.tilt = player.lane > 1 ? -1 : 1;
        player.lane = 1;
      }
      // Pitch forward nod/tilt can keep turret firing
      if (pitch < -14) {
        game.serialFireTimer = 0.25;
      }
    },
    onCommand: (cmd) => {
      sfx.init();
      if (game.state === State.TITLE && (cmd === 'START' || cmd === 'FIRE' || cmd === 'JUMP')) {
        startCutscene();
        return;
      }
      if (game.state === State.CUTSCENE && (cmd === 'START' || cmd === 'FIRE' || cmd === 'JUMP')) {
        finishCutscene();
        return;
      }
      if (game.state === State.VICTORY && game.endTime >= VICTORY_OVERLAY_TIME && (cmd === 'START' || cmd === 'FIRE')) {
        startCutscene();
        return;
      }
      if (game.state === State.GAMEOVER && (cmd === 'START' || cmd === 'FIRE')) {
        startCutscene();
        return;
      }
      if (cmd === 'PAUSE') {
        togglePause();
        return;
      }
      if (game.state === State.PLAYING && !game.paused) {
        if (cmd === 'LEFT') switchLane(-1);
        else if (cmd === 'RIGHT') switchLane(1);
        else if (cmd === 'FIRE' || cmd === 'SHOOT' || cmd === 'THROW') game.serialFireTimer = 0.35;
        else if (cmd === 'SPECIAL' || cmd === 'SHIELD' || cmd === 'BLAST' || cmd === 'JUMP') triggerSpecial();
      }
    },
    onStatusChange: (connected, msg) => {
      if (serialBtn) {
        serialBtn.classList.toggle('connected', connected);
        serialBtn.textContent = connected ? '🔌 ESP32 ON' : '🔌 ESP32';
      }
      if (serialBadge) {
        serialBadge.classList.toggle('connected', connected);
        serialBadge.textContent = msg;
      }
    },
  });

  if (serialBtn) {
    if (!hw.isSupported) serialBtn.classList.add('unsupported');
    serialBtn.addEventListener('click', () => {
      sfx.init();
      hw.connect();
    });
  }
  if (pauseBtn) pauseBtn.addEventListener('click', () => { sfx.init(); togglePause(); });
  if (viewBtn) viewBtn.addEventListener('click', () => { sfx.init(); toggleViewMode(); });
  if (titleViewBtn) titleViewBtn.addEventListener('click', (e) => { e.stopPropagation(); sfx.init(); toggleViewMode(); });
  if (muteBtn) muteBtn.addEventListener('click', () => { sfx.init(); sfx.setMuted(!sfx.muted); syncUIButtons(); });
  if (gyroBtn) gyroBtn.addEventListener('click', () => { sfx.init(); toggleGyro(); syncUIButtons(); });
  if (pauseMuteBtn) pauseMuteBtn.addEventListener('click', () => { sfx.init(); sfx.setMuted(!sfx.muted); syncUIButtons(); });
  if (resumeBtn) resumeBtn.addEventListener('click', () => { sfx.init(); togglePause(); });
  if (restartBtn) restartBtn.addEventListener('click', () => { game.paused = false; startCutscene(); });
  if (testAudioBtn) {
    testAudioBtn.addEventListener('click', () => {
      const label = sfx.testNext();
      if (pauseStatus) pauseStatus.textContent = `Testing: ${label}`;
    });
  }
  if (volumeSlider) {
    volumeSlider.addEventListener('input', (e) => {
      sfx.init();
      sfx.setVolume(Number(e.target.value) / 100);
      if (volumePct) volumePct.textContent = `${Math.round(sfx.volume * 100)}%`;
    });
  }

  // =========================================================================
  // 4. GAME FLOW & RESET
  // =========================================================================
  function resetRun() {
    game.score = 0;
    game.combo = 1;
    game.comboStreak = 0;
    game.comboTimer = 0;
    game.wave = 1;
    game.visualTheme = 1;
    game.wavePhase = 'combat';
    game.waveProgress = 0;
    game.waveGoal = 12;
    game.waveTimer = 0;
    game.waveMinTime = 0;
    game.wave3PatternIdx = 0;
    game.volleyCounter = 0;
    game.waveBannerTimer = 2.0;
    game.waveBannerSub = 'BURNING CITY HIGHWAY';
    game.waveClearPause = 0;
    game.preBossTimer = 0;
    game.bossIntroTimer = 0;
    game.hitStop = 0;
    game.megaChargeTimer = 0;
    game.endTime = 0;
    game.victoryCut = null;
    game.spawnTimer = 0.7;
    game.scrollSpeed = 140;
    game.shake = 0;
    game.shakeX = 0;
    game.shakeY = 0;
    game.camSway = 0;
    game.flash = 0;
    game.elapsed = 0;
    game.paused = false;
    game.serialFireTimer = 0;
    game.cutsceneDramaFired = false;
    game.cutsceneChaseFired = false;

    player.lane = 1;
    player.x = LANES[1];
    player.prevX = LANES[1];
    player.y = H - 56;
    player.tilt = 0;
    player.bank = 0;
    player.hp = 100;
    player.fireCooldown = 0;
    player.recoil = 0;
    player.muzzleTimer = 0;
    player.muzzleAngle = 0;
    player.invuln = 0;
    player.tripleTimer = 0;
    player.shieldHits = 0;
    player.specialMeter = 50;
    player.dizzyTimer = 0;

    ambush.active = false;
    boss.active = false;
    boss.dying = false;
    boss.phase = 1;
    boss.hp = boss.maxHp = BOSS_MAX_HP;
    boss.y = -70;
    boss.telegraphLanes = [];
    boss.safeLane = -1;
    boss.phaseShiftInvuln = 0;
    boss.dmgSinceWeave = 0;
    boss.lastVolleyId = -1;
    boss.volleyDamageUsed = 0;
    boss.summonCount = 0;
    boss.throwAnimTimer = 0;
    boss.hitFlash = 0;
    boss.hitSquash = 0;

    bullets = [];
    enemyBullets = [];
    soundwaves = [];
    shockwaves = [];
    enemies = [];
    pickups = [];
    particles = [];
    hitSparks = [];
    shells = [];
    floatTexts = [];
    explosions = [];
    scorchMarks = [];
    driftMarks = [];
    fireworks = [];
    syncUIButtons();
  }

  function startCutscene() {
    sfx.init();
    sfx.stopActiveVoice();
    resetRun();
    game.state = State.CUTSCENE;
    game.cutsceneTime = 0;
    syncUIButtons();
  }

  function jumpToWaveDevTest(w) {
    sfx.init();
    sfx.stopActiveVoice();
    resetRun();
    game.state = State.PLAYING;
    game.paused = false;
    game.wave = w;
    game.visualTheme = w;
    game.wavePhase = 'combat';
    game.waveProgress = 0;
    game.waveGoal = w === 3 ? WAVE3_GOAL : 12;
    game.waveTimer = 0;
    game.waveMinTime = w === 3 ? WAVE3_MIN_TIME : 0;
    game.wave3PatternIdx = 0;
    game.waveBannerTimer = 1.6;
    game.scrollSpeed = w === 1 ? 140 : (w === 2 ? 165 : 184);
    game.waveBannerSub = w === 1 ? 'BURNING CITY HIGHWAY' : (w === 2 ? 'DENSE JUNGLE HIGHWAY' : 'TWILIGHT EXPRESSWAY');
    scorchMarks.length = 0;
    driftMarks.length = 0;
    sfx.startBGM();
    syncUIButtons();
  }

  function jumpToBossDevTest(startHp = BOSS_MAX_HP) {
    sfx.init();
    sfx.stopActiveVoice();
    resetRun();
    game.state = State.PLAYING;
    game.paused = false;
    game.wave = 3;
    game.visualTheme = 3;
    game.wavePhase = 'boss';
    game.waveProgress = WAVE3_GOAL;
    game.waveGoal = WAVE3_GOAL;
    game.waveTimer = WAVE3_MIN_TIME;
    game.waveMinTime = WAVE3_MIN_TIME;
    game.waveBannerTimer = 0;
    game.waveBannerSub = 'TWILIGHT EXPRESSWAY';
    game.preBossTimer = 0;
    game.bossIntroTimer = 0;
    game.scrollSpeed = 184;

    ambush.active = false;
    enemies.length = 0;
    enemyBullets.length = 0;
    soundwaves.length = 0;
    scorchMarks.length = 0;

    boss.active = true;
    boss.dying = false;
    boss.maxHp = BOSS_MAX_HP;
    boss.hp = Math.max(1, Math.min(BOSS_MAX_HP, startHp));
    boss.phase = boss.hp <= BOSS_MAX_HP * 0.33 ? 3 : (boss.hp <= BOSS_MAX_HP * 0.66 ? 2 : 1);
    boss.lane = 1;
    boss.x = LANES[1];
    boss.y = boss.targetY;
    boss.state = 'weave';
    boss.stateTimer = 1.4;
    boss.fireTimer = 0.75;
    boss.crateTimer = 1.5;
    boss.summonTimer = 2.0;
    boss.summonCount = 0;
    boss.telegraphLanes = [];
    boss.safeLane = -1;
    boss.phaseShiftInvuln = 0;
    boss.dmgSinceWeave = 0;
    boss.lastVolleyId = -1;
    boss.volleyDamageUsed = 0;
    boss.hitFlash = 0;
    boss.hitSquash = 0;

    player.hp = 100;
    player.invuln = 0;
    addFloatText(W / 2, H / 2 - 20, boss.hp <= 100 ? 'DEV: RAHOOL 50 HP!' : 'DEV: RAHOOL FULL HP!', '#fde047', true);
    sfx.startBGM();
    syncUIButtons();
  }

  function dropBossToLowHpDevTest() {
    if (game.state === State.PLAYING && game.wave === 3 && game.wavePhase === 'boss' && boss.active && !boss.dying) {
      boss.hp = 50;
      boss.phase = 3;
      boss.phaseShiftInvuln = 0;
      boss.telegraphLanes = [];
      boss.safeLane = -1;
      addFloatText(boss.x, boss.y - 24, 'DEV: RAHOOL 50 HP!', '#fde047', true);
      syncUIButtons();
    } else {
      jumpToBossDevTest(50);
    }
  }

  function finishCutscene() {
    if (game.state !== State.CUTSCENE) return;
    game.state = State.PLAYING;
    game.waveBannerTimer = 2.0;
    game.waveBannerSub = 'BURNING CITY HIGHWAY';
    sfx.lane();
    sfx.playRunStart();
    sfx.startBGM();
    syncUIButtons();
  }

  function togglePause() {
    if (game.state !== State.PLAYING) return;
    game.paused = !game.paused;
    if (game.paused) {
      sfx.stopActiveVoice();
      game.mouseDown = false;
      if (pauseStatus) pauseStatus.textContent = '';
    } else {
      sfx.startBGM();
    }
    syncUIButtons();
  }

  // =========================================================================
  // 5. INPUT HANDLING (Keyboard, Mouse, Touch, DeviceOrientation Gyro)
  // =========================================================================
  function switchLane(dir) {
    if (game.state !== State.PLAYING || game.paused) return;
    const next = Math.max(0, Math.min(2, player.lane + dir));
    if (next !== player.lane) {
      player.lane = next;
      player.tilt = dir * 1.0;
      sfx.lane();
      for (let i = 0; i < 4; i++) {
        particles.push({
          x: player.x + (Math.random() - 0.5) * 20,
          y: player.y + 18,
          vx: -dir * (30 + Math.random() * 25),
          vy: 50 + Math.random() * 30,
          life: 0.25,
          maxLife: 0.25,
          size: 3,
          color: '#d9c6a3',
        });
      }
    }
  }

  function triggerSpecial() {
    if (game.state !== State.PLAYING || game.paused) return;
    if (player.specialMeter < 100 || game.megaChargeTimer > 0) return;
    player.specialMeter = 0;
    game.megaChargeTimer = 0.08;
    sfx.playMegaBlast();
    hw.sendHardwareEvent('S');
    game.shake = Math.max(game.shake, 4);
    addFloatText(player.x, player.y - 36, 'MEGA BLAST!', '#ffe373', true);
  }

  function executeMegaBlast() {
    game.shake = 10;
    game.flash = 0.34;
    game.hitStop = 0.042;
    sfx.explode(true);

    shockwaves.push({ x: player.x, y: player.y, r: 14, maxR: 380, angle: 0, beams: 10 });
    enemyBullets.forEach((eb) => spawnExplosion(eb.x, eb.y, '#ffe373', 5));
    soundwaves.forEach((sw) => spawnExplosion(sw.x, sw.y, '#4ef2ff', 8));
    enemyBullets = [];
    soundwaves = [];

    // Glowing embers flying radially across the screen
    for (let i = 0; i < 34; i++) {
      const ang = (i / 34) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const spd = 140 + Math.random() * 210;
      particles.push({
        x: player.x,
        y: player.y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.45 + Math.random() * 0.4,
        maxLife: 0.85,
        size: 3 + Math.random() * 2.5,
        color: i % 2 === 0 ? '#fff6d1' : '#ff9524',
        kind: 'ember',
      });
    }

    enemies.forEach((en) => {
      if (en.type === 'youth_scooter' || en.type === 'youth_moto' || en.type === 'roadblock' || en.type === 'glow_crate' || en.type === 'spikes' || en.type === 'barrel') {
        damageEnemy(en, 999, false);
      } else {
        damageEnemy(en, 110, true, true);
      }
    });
    if (boss.active && !boss.dying) {
      const megaBossDmg = Math.round(boss.maxHp * 0.11);
      damageBoss(megaBossDmg, true, { bypassVolleyCap: true });
    }
  }

  function toggleViewMode() {
    game.viewMode = game.viewMode === '3D' ? '2D' : '3D';
    saveViewMode(game.viewMode);
    sfx.lane();
    syncUIButtons();
    if (game.state === State.PLAYING) {
      addFloatText(player.x, player.y - 34, `VIEW: ${game.viewMode}`, '#4ef2ff', true);
    }
  }

  function toggleGyro() {
    if (game.gyroEnabled) {
      game.gyroEnabled = false;
      addFloatText(player.x, player.y - 26, 'GYRO OFF', '#e2ca91');
      syncUIButtons();
      return;
    }
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then((res) => {
        if (res === 'granted') {
          game.gyroEnabled = true;
          addFloatText(player.x, player.y - 26, 'GYRO ON', '#ffe373');
          syncUIButtons();
        }
      }).catch(() => {});
    } else {
      game.gyroEnabled = true;
      addFloatText(player.x, player.y - 26, 'GYRO ON', '#ffe373');
      syncUIButtons();
    }
  }

  window.addEventListener('deviceorientation', (e) => {
    if (!game.gyroEnabled || e.gamma == null) return;
    game.gyroGamma = e.gamma;
    if (game.state === State.PLAYING && !game.paused) {
      if (e.gamma < -11 && player.lane !== 0) {
        player.lane = 0;
        player.tilt = -1;
      } else if (e.gamma > 11 && player.lane !== 2) {
        player.lane = 2;
        player.tilt = 1;
      } else if (e.gamma >= -6 && e.gamma <= 6 && player.lane !== 1) {
        player.tilt = player.lane > 1 ? -1 : 1;
        player.lane = 1;
      }
    }
  });

  window.addEventListener('keydown', (e) => {
    const code = e.code;
    if (['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(code)) {
      e.preventDefault();
    }
    sfx.init();
    const fresh = !game.keys[code];
    game.keys[code] = true;

    if (code === 'KeyM' && fresh) {
      sfx.setMuted(!sfx.muted);
      syncUIButtons();
      return;
    }
    if (code === 'KeyG' && fresh) {
      toggleGyro();
      return;
    }
    if (code === 'KeyV' && fresh) {
      toggleViewMode();
      return;
    }
    if ((code === 'KeyP' || code === 'Escape') && fresh && game.state === State.PLAYING) {
      togglePause();
      return;
    }
    if (code === 'KeyB' && e.shiftKey && fresh) {
      jumpToBossDevTest(BOSS_MAX_HP);
      return;
    }
    if (code === 'KeyK' && e.shiftKey && fresh) {
      dropBossToLowHpDevTest();
      return;
    }
    if (e.shiftKey && fresh && (code === 'Digit1' || code === 'Digit2' || code === 'Digit3')) {
      jumpToWaveDevTest(Number(code.replace('Digit', '')));
      return;
    }

    if (game.state === State.PLAYING && game.paused) {
      if (code === 'ArrowLeft' || code === 'KeyA') {
        sfx.setVolume(sfx.volume - 0.08);
        syncUIButtons();
      } else if (code === 'ArrowRight' || code === 'KeyD') {
        sfx.setVolume(sfx.volume + 0.08);
        syncUIButtons();
      } else if (code === 'KeyT' && fresh) {
        const label = sfx.testNext();
        if (pauseStatus) pauseStatus.textContent = `Testing: ${label}`;
      }
      return;
    }

    if (game.state === State.TITLE && fresh && (code === 'Space' || code === 'Enter')) {
      startCutscene();
      return;
    }
    if (game.state === State.CUTSCENE && fresh && (code === 'Space' || code === 'Enter' || code === 'Escape')) {
      finishCutscene();
      return;
    }
    if (game.state === State.VICTORY && game.endTime >= VICTORY_OVERLAY_TIME && fresh && (code === 'Space' || code === 'Enter')) {
      startCutscene();
      return;
    }
    if (game.state === State.GAMEOVER && fresh && (code === 'Space' || code === 'Enter')) {
      startCutscene();
      return;
    }

    if (game.state === State.PLAYING && fresh) {
      if (code === 'ArrowLeft' || code === 'KeyA') switchLane(-1);
      if (code === 'ArrowRight' || code === 'KeyD') switchLane(1);
      if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyE') triggerSpecial();
    }
  });

  window.addEventListener('keyup', (e) => {
    game.keys[e.code] = false;
  });

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    sfx.init();
    if (game.state === State.TITLE) {
      startCutscene();
    } else if (game.state === State.CUTSCENE) {
      finishCutscene();
    } else if (game.state === State.VICTORY) {
      if (game.endTime >= VICTORY_OVERLAY_TIME) startCutscene();
    } else if (game.state === State.GAMEOVER) {
      startCutscene();
    } else if (game.state === State.PLAYING && !game.paused) {
      game.mouseDown = true;
    }
  });
  window.addEventListener('mouseup', () => {
    game.mouseDown = false;
  });

  let touchStartX = null;
  canvas.addEventListener('touchstart', (e) => {
    sfx.init();
    const t = e.touches[0];
    touchStartX = t.clientX;
    if (game.state === State.TITLE) startCutscene();
    else if (game.state === State.CUTSCENE) finishCutscene();
    else if (game.state === State.VICTORY) { if (game.endTime >= VICTORY_OVERLAY_TIME) startCutscene(); }
    else if (game.state === State.GAMEOVER) startCutscene();
    else if (game.state === State.PLAYING && !game.paused) game.mouseDown = true;
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    if (touchStartX == null || game.state !== State.PLAYING || game.paused) return;
    const dx = e.touches[0].clientX - touchStartX;
    if (dx > 28) {
      switchLane(1);
      touchStartX = e.touches[0].clientX;
    } else if (dx < -28) {
      switchLane(-1);
      touchStartX = e.touches[0].clientX;
    }
  }, { passive: true });
  canvas.addEventListener('touchend', () => {
    touchStartX = null;
    game.mouseDown = false;
  });

  // =========================================================================
  // 6. COMBAT, SPAWNING & WAVE/BOSS HELPERS
  // =========================================================================
  function addFloatText(x, y, text, color = '#ffe373', isCrit = false) {
    floatTexts.push({ x, y, text, color, crit: isCrit, life: 0.95, maxLife: 0.95 });
  }

  function addComboHit(weight = 1) {
    const prevCombo = game.combo;
    game.comboStreak += weight;
    const s = game.comboStreak;
    const nextCombo = s >= 14 ? 8 : (s >= 8 ? 5 : (s >= 4 ? 3 : (s >= 2 ? 2 : 1)));
    game.combo = Math.max(game.combo, nextCombo);
    game.comboTimer = 3.5;
    if (prevCombo < 5 && game.combo >= 5) {
      sfx.playShabash();
    }
  }

  function spawnMultiExplosion(x, y, sizeScale = 1, addScorch = true) {
    if (explosions.length < 24) {
      explosions.push({
        x,
        y,
        life: 0.56,
        maxLife: 0.56,
        scale: sizeScale,
        rot: Math.random() * Math.PI * 2,
      });
    }
    if (addScorch && scorchMarks.length < 28) {
      scorchMarks.push({
        x,
        y,
        r: (11 + Math.random() * 5) * sizeScale,
        life: 3.2,
        maxLife: 3.2,
      });
    }

    // Billowing warm smoke clouds
    const smokeCount = Math.round(5 * sizeScale);
    for (let i = 0; i < smokeCount && particles.length < 240; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 14 + Math.random() * 42;
      particles.push({
        x: x + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 12,
        life: 0.42 + Math.random() * 0.3,
        maxLife: 0.72,
        size: (5 + Math.random() * 5) * sizeScale,
        color: i % 2 === 0 ? '#4b5563' : '#1f2937',
        kind: 'smoke',
      });
    }

    // Drifting glowing embers
    const emberCount = Math.round(12 * sizeScale);
    for (let i = 0; i < emberCount && particles.length < 240; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 48 + Math.random() * 145;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd + 18,
        life: 0.35 + Math.random() * 0.4,
        maxLife: 0.75,
        size: 2.2 + Math.random() * 2.5,
        color: i % 3 === 0 ? '#ffffff' : (i % 2 === 0 ? '#ffe373' : '#ff8c24'),
        kind: 'ember',
      });
    }
  }

  function spawnExplosion(x, y, mainColor = '#ff881a', count = 16) {
    for (let i = 0; i < count && particles.length < 240; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 28 + Math.random() * 125;
      const colors = [mainColor, '#ff9524', '#ffe373', '#ffbd38', '#fff6d1'];
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd + 18,
        life: 0.25 + Math.random() * 0.38,
        maxLife: 0.6,
        size: 2 + Math.floor(Math.random() * 4),
        color: colors[i % colors.length],
        kind: 'spark',
      });
    }
  }

  function spawnHitSparks(x, y, isCrit = false) {
    const count = isCrit ? 12 : 7;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = (isCrit ? 145 : 95) + Math.random() * 65;
      hitSparks.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: isCrit ? 0.22 : 0.14,
        maxLife: isCrit ? 0.22 : 0.14,
        color: i % 2 === 0 ? '#ffffff' : '#ffe373',
        len: isCrit ? 5.5 : 3.2,
      });
    }
  }

  function firePlayerTurret() {
    const isTriple = player.tripleTimer > 0;
    const fireBoost = game.combo >= 8 ? 0.75 : (game.combo >= 5 ? 0.82 : (game.combo >= 3 ? 0.90 : 1));
    player.fireCooldown = (isTriple ? 0.12 : 0.17) * fireBoost;
    player.recoil = 4.2;
    player.muzzleTimer = 0.065;
    player.muzzleAngle = Math.random() * Math.PI;
    sfx.shoot(isTriple);
    hw.sendHardwareEvent('F');

    game.volleyCounter = (game.volleyCounter + 1) | 0;
    const volleyId = game.volleyCounter;

    const makeShot = (x, y, vx, vy, big) => {
      const isCrit = Math.random() < 0.22;
      return {
        x,
        y,
        prevX: x,
        prevY: y + 10,
        vx,
        vy,
        dmg: isCrit ? 60 : 25,
        crit: isCrit,
        big,
        triple: isTriple,
        volleyId,
        trail: [],
      };
    };

    if (isTriple) {
      bullets.push(makeShot(player.x, player.y - 26, 0, -430, true));
      bullets.push(makeShot(player.x - 10, player.y - 22, -122, -405, true));
      bullets.push(makeShot(player.x + 10, player.y - 22, 122, -405, true));
    } else {
      bullets.push(makeShot(player.x - 4, player.y - 24, 0, -400, false));
      bullets.push(makeShot(player.x + 4, player.y - 24, 0, -400, false));
    }

    shells.push({
      x: player.x + (Math.random() > 0.5 ? 7 : -7),
      y: player.y - 16,
      vx: (Math.random() > 0.5 ? 1 : -1) * (36 + Math.random() * 34),
      vy: 22 + Math.random() * 38,
      rot: Math.random() * Math.PI * 2,
      vRot: (Math.random() > 0.5 ? 1 : -1) * (18 + Math.random() * 14),
      life: 0.48,
      maxLife: 0.48,
    });
  }

  function spawnWave3Formation() {
    const activeVehicles = enemies.filter((e) => e.type === 'youth_scooter' || e.type === 'youth_moto' || e.type === 'loudspeaker_van').length;
    if (activeVehicles >= 5) return;

    const pattern = game.wave3PatternIdx % 4;
    game.wave3PatternIdx++;
    const safeLane = Math.floor(Math.random() * 3);
    const dangerLanes = [0, 1, 2].filter((l) => l !== safeLane);

    const pushBiker = (lane, yOffset, hp = 95) => {
      if (enemies.some((e) => e.lane === lane && e.y < 36)) return;
      const isMoto = Math.random() > 0.35;
      enemies.push({
        type: isMoto ? 'youth_moto' : 'youth_scooter',
        lane,
        x: LANES[lane],
        y: yOffset,
        w: 24,
        h: 34,
        vy: isMoto ? 150 : 136,
        hp,
        maxHp: hp,
        weaveTimer: 0.32 + Math.random() * 0.28,
        shootT: 0.8 + Math.random() * 0.4,
        hitFlash: 0,
      });
    };

    const pushVan = (lane, yOffset, hp = 235) => {
      if (enemies.some((e) => e.lane === lane && e.y < 48)) return;
      enemies.push({
        type: 'loudspeaker_van',
        lane,
        x: LANES[lane],
        y: yOffset,
        w: 40,
        h: 52,
        vy: 78,
        hp,
        maxHp: hp,
        soundTimer: 0.85,
        shootT: 1.15,
        hitFlash: 0,
      });
    };

    const pushRoadblock = (lane, yOffset, hp = 65) => {
      if (enemies.some((e) => e.lane === lane && Math.abs(e.y - yOffset) < 42)) return;
      enemies.push({
        type: 'roadblock',
        lane,
        x: LANES[lane],
        y: yOffset,
        w: 46,
        h: 18,
        vy: game.scrollSpeed,
        hp,
        maxHp: hp,
        shootT: 99,
        hitFlash: 0,
      });
    };

    if (pattern === 0) {
      // Fast-weaving Youth Wing Biker pair
      pushBiker(dangerLanes[0], -34, 95);
      pushBiker(dangerLanes[1], -64, 95);
    } else if (pattern === 1) {
      // Armored Loudspeaker Van + Escort Biker + Staggered Roadblock
      pushVan(dangerLanes[0], -50, 235);
      pushBiker(dangerLanes[1], -36, 95);
      pushRoadblock(safeLane, -118, 60);
    } else if (pattern === 2) {
      // Staggered roadblock chicane + fast Youth Moto flanking
      pushRoadblock(dangerLanes[0], -28, 65);
      pushRoadblock(safeLane, -98, 65);
      pushBiker(dangerLanes[1], -52, 105);
    } else {
      // Armored Van + Twin Biker pincer
      pushVan(safeLane, -52, 235);
      pushBiker(dangerLanes[0], -34, 95);
      pushBiker(dangerLanes[1], -78, 95);
    }
  }

  function spawnWaveEnemy() {
    if (game.wave === 3 && game.wavePhase === 'combat') {
      spawnWave3Formation();
      return;
    }

    const lane = Math.floor(Math.random() * 3);
    if (enemies.some((e) => e.lane === lane && e.y < 60)) return;

    const r = Math.random();
    if (game.wave === 1) {
      const isMoto = r > 0.5;
      enemies.push({
        type: isMoto ? 'youth_moto' : 'youth_scooter',
        lane,
        x: LANES[lane],
        y: -34,
        w: 24,
        h: 34,
        vy: isMoto ? 128 : 112,
        hp: isMoto ? 75 : 50,
        maxHp: isMoto ? 75 : 50,
        weaveTimer: 0.45 + Math.random() * 0.45,
        shootT: 1.05 + Math.random() * 0.5,
        hitFlash: 0,
      });
    } else if (game.wave === 2) {
      if (r < 0.38) {
        enemies.push({
          type: 'loudspeaker_van',
          lane,
          x: LANES[lane],
          y: -50,
          w: 40,
          h: 52,
          vy: 68,
          hp: 150,
          maxHp: 150,
          soundTimer: 0.95,
          shootT: 1.3,
          hitFlash: 0,
        });
      } else {
        const isMoto = Math.random() > 0.45;
        enemies.push({
          type: isMoto ? 'youth_moto' : 'youth_scooter',
          lane,
          x: LANES[lane],
          y: -34,
          w: 24,
          h: 34,
          vy: 126,
          hp: 50,
          maxHp: 50,
          weaveTimer: 0.35 + Math.random() * 0.4,
          shootT: 0.9 + Math.random() * 0.45,
          hitFlash: 0,
        });
      }
    }
  }

  function maybeDropPickup(x, y, guaranteed = false, bossMode = false) {
    const chance = bossMode ? 0.58 : 0.34;
    if (!guaranteed && Math.random() > chance) return;
    let pool;
    if (bossMode) {
      pool = (player.hp < 75 || player.shieldHits === 0)
        ? ['chai', 'shield', 'chai', 'shield', 'triple', 'megablast']
        : ['triple', 'shield', 'chai', 'megablast', 'shield'];
    } else {
      pool = player.hp < 65
        ? ['chai', 'triple', 'shield', 'megablast', 'chai']
        : ['triple', 'shield', 'megablast', 'chai'];
    }
    const kind = pool[Math.floor(Math.random() * pool.length)];
    pickups.push({ x, y, kind, vy: 86, bob: Math.random() * 6 });
  }

  function damagePlayer(amount, fromSoundwave = false, fromCrash = false) {
    if (player.invuln > 0) return;

    if (player.shieldHits > 0) {
      player.shieldHits--;
      player.invuln = 0.75;
      game.shake = 4;
      sfx.pickup();
      spawnExplosion(player.x, player.y, '#ffe373', 12);
      addFloatText(player.x, player.y - 28, player.shieldHits > 0 ? 'SHIELD! (1 LEFT)' : 'SHIELD BROKEN!', '#ffe373');
      return;
    }

    if (fromSoundwave) {
      player.dizzyTimer = 2.5;
      sfx.playAayein();
      addFloatText(player.x, player.y - 30, 'DIZZY! SLOWED', '#4ef2ff');
    } else if (fromCrash) {
      sfx.playVineBoom();
    }

    player.hp = Math.max(0, player.hp - amount);
    player.invuln = fromSoundwave ? 0.65 : 1.05;
    game.combo = 1;
    game.comboStreak = 0;
    game.shake = fromSoundwave ? 4.5 : 8;
    game.flash = 0.22;
    sfx.damage();
    hw.sendHardwareEvent('H');
    spawnExplosion(player.x, player.y, fromSoundwave ? '#4ef2ff' : '#ff4d2e', 10);
    addFloatText(player.x, player.y - 20, `-${amount} HP`, '#ff5e5e', true);
    if (player.hp <= 0) {
      sfx.explode(true);
      sfx.playMajaAayaDefeat();
      hw.sendHardwareEvent('D');
      game.endTime = 0;
      game.state = State.GAMEOVER;
      game.highScore = Math.max(game.highScore, game.score);
      syncUIButtons();
    }
  }

  function damageEnemy(en, dmg, showNum = true, isCrit = false) {
    en.hp -= dmg;
    en.hitFlash = 0.06;
    en.hitSquash = 1.0;
    const isVehicle = en.type === 'youth_scooter' || en.type === 'youth_moto' || en.type === 'loudspeaker_van';
    if (isVehicle) en.y -= isCrit ? 4.5 : 1.8;

    if (showNum && dmg < 900) {
      const label = isCrit ? `${dmg} CRIT!` : `${dmg}`;
      const col = isCrit ? '#ffe373' : (Math.random() > 0.45 ? '#ff9524' : '#ffffff');
      addFloatText(en.x + (Math.random() - 0.5) * 14, en.y - 16, label, col, isCrit);
      spawnHitSparks(en.x, en.y, isCrit);
      if (isCrit) {
        game.hitStop = Math.max(game.hitStop, 0.036);
        game.shake = Math.max(game.shake, 4.2);
        sfx.crit();
      }
    }
    if (en.hp <= 0) {
      en.dead = true;
      const isObstacle = !isVehicle;
      const isVan = en.type === 'loudspeaker_van';
      addComboHit(isVan ? 2 : 1);
      const pts = (isVan ? 240 : (isObstacle ? 75 : 130)) * game.combo;
      game.score += pts;
      if (!isObstacle && game.wavePhase === 'combat') game.waveProgress++;
      if (!isObstacle) player.specialMeter = Math.min(100, player.specialMeter + 10);
      game.shake = Math.max(game.shake, isVan ? 6.5 : 3.6);
      if (isVehicle) game.hitStop = Math.max(game.hitStop, isVan ? 0.045 : 0.032);
      sfx.explode(isVan);
      if (isVan) sfx.playTakleef();
      spawnMultiExplosion(en.x, en.y, isVan ? 1.35 : (isObstacle ? 0.8 : 1.0), true);
      addFloatText(en.x, en.y - 8, `+${pts}`, '#ffe373', isVan);
      if (!isObstacle) maybeDropPickup(en.x, en.y, false, game.wavePhase === 'boss');
    } else if (!isCrit) {
      sfx.hit();
    }
  }

  function damageBoss(dmg, isCrit = false, opts = {}) {
    if (!boss.active || boss.dying) return;

    if (boss.phaseShiftInvuln > 0) {
      spawnHitSparks(boss.x + (Math.random() - 0.5) * 14, boss.y + 8, false);
      sfx.hit();
      if (Math.random() < 0.18) addFloatText(boss.x, boss.y - 24, 'BARRIER!', '#fde047');
      return;
    }

    let applied = dmg;
    if (!opts.bypassVolleyCap && opts.volleyId != null) {
      if (boss.lastVolleyId !== opts.volleyId) {
        boss.lastVolleyId = opts.volleyId;
        boss.volleyDamageUsed = 0;
      }
      const volleyCap = opts.triple ? 68 : 78;
      const remaining = Math.max(0, volleyCap - boss.volleyDamageUsed);
      if (remaining <= 0) {
        spawnHitSparks(boss.x + (Math.random() - 0.5) * 12, boss.y + 6, false);
        return;
      }
      applied = Math.min(dmg, remaining);
      boss.volleyDamageUsed += applied;
    }

    const prevPhase = boss.phase;
    const p2Thresh = Math.ceil(boss.maxHp * 0.66);
    const p3Thresh = Math.ceil(boss.maxHp * 0.33);

    boss.hitFlash = 0.06;
    boss.hitSquash = 1.0;

    if (applied < 900) {
      const label = isCrit ? `${applied} CRIT!` : `${applied}`;
      const col = isCrit ? '#ffe373' : (Math.random() > 0.45 ? '#ff9524' : '#ffffff');
      addFloatText(boss.x + (Math.random() - 0.5) * 20, boss.y - 22, label, col, isCrit);
      spawnHitSparks(boss.x, boss.y, isCrit);
      game.shake = Math.max(game.shake, isCrit ? 5.2 : 2.2);
      if (isCrit) {
        addComboHit(1);
        game.hitStop = Math.max(game.hitStop, 0.032);
        sfx.crit();
      }
    }

    if (prevPhase === 1 && boss.hp - applied <= p2Thresh) {
      boss.hp = p2Thresh;
      boss.phase = 2;
      boss.phaseShiftInvuln = 1.2;
      boss.state = 'weave';
      boss.stateTimer = 1.35;
      boss.telegraphLanes = [];
      boss.safeLane = -1;
      boss.dmgSinceWeave = 0;
      boss.lane = (boss.lane + 1) % 3;
      game.hitStop = 0.045;
      game.shake = 7;
      game.flash = 0.28;
      shockwaves.push({ x: boss.x, y: boss.y, r: 12, maxR: 155, angle: 0, beams: 8 });
      sfx.playDhoomTana();
      sfx.special();
      addFloatText(boss.x, boss.y + 34, 'PHASE 2: BACKUP!', '#4ef2ff', true);
      maybeDropPickup(LANES[(player.lane + 1) % 3], 24, true, true);
      return;
    }

    if (prevPhase === 2 && boss.hp - applied <= p3Thresh) {
      boss.hp = p3Thresh;
      boss.phase = 3;
      boss.phaseShiftInvuln = 1.2;
      boss.state = 'weave';
      boss.stateTimer = 1.25;
      boss.telegraphLanes = [];
      boss.safeLane = -1;
      boss.dmgSinceWeave = 0;
      boss.lane = (boss.lane + 2) % 3;
      game.hitStop = 0.05;
      game.shake = 8.5;
      game.flash = 0.36;
      shockwaves.push({ x: boss.x, y: boss.y, r: 14, maxR: 175, angle: 0, beams: 10 });
      sfx.playSerialDrama();
      addFloatText(boss.x, boss.y + 34, 'PHASE 3: RAHOOL ENRAGED!', '#ff4d4d', true);
      maybeDropPickup(LANES[(player.lane + 1) % 3], 24, true, true);
      return;
    }

    boss.hp -= applied;

    // Proactive weave after sustained damage so Mody cannot camp one lane
    boss.dmgSinceWeave += applied;
    if (boss.dmgSinceWeave >= 260 && boss.state !== 'telegraph' && boss.hp > 0) {
      boss.dmgSinceWeave = 0;
      const altLanes = [0, 1, 2].filter((l) => l !== boss.lane);
      boss.lane = altLanes[Math.floor(Math.random() * altLanes.length)];
    }

    if (boss.hp <= 0) {
      boss.hp = 0;
      boss.dying = true;
      boss.active = false;
      boss.telegraphLanes = [];
      boss.safeLane = -1;
      game.hitStop = 0.08;
      game.shake = 11;
      game.flash = 0.45;
      enemyBullets.length = 0;
      soundwaves.length = 0;
      enemies.length = 0;
      bullets.length = 0;
      game.score += 2000;
      game.highScore = Math.max(game.highScore, game.score);
      try { sfx.playBossKO(); } catch (_) {}
      spawnMultiExplosion(boss.x, boss.y, 1.95, false);
      game.victoryCut = {
        startHeroX: player.x,
        startHeroY: player.y,
        startBossX: boss.x,
        startBossY: boss.y,
        burst1: false,
        burst2: false,
        moyePlayed: false,
        leapChimePlayed: false,
        fanfarePlayed: false,
      };
      game.endTime = 0;
      game.state = State.VICTORY;
      syncUIButtons();
    } else if (!isCrit) {
      sfx.hit();
    }
  }

  function startAmbush(afterWave) {
    game.wavePhase = 'ambush';
    ambush.active = true;
    ambush.stage = 'enter';
    ambush.lane = 1;
    ambush.x = LANES[1];
    ambush.y = -62;
    ambush.timer = 1.0;
    ambush.dropTimer = 0.3;
    ambush.dropsDone = 0;
    ambush.totalDrops = afterWave === 1 ? 3 : 4;
    ambush.taunt = afterWave === 1 ? 'EAT SPIKES!' : 'DODGE THESE!';
    game.waveBannerTimer = 1.6;
    game.waveBannerSub = 'RAHOOL AMBUSH!';
    sfx.playVineBoom();
    sfx.playAmbush();
  }

  function spawnAmbushDrop() {
    const safeLane = Math.floor(Math.random() * 3);
    for (let l = 0; l < 3; l++) {
      if (l === safeLane) continue;
      if (game.wave === 1) {
        const isSpike = (l + ambush.dropsDone) % 2 === 0;
        enemies.push({
          type: isSpike ? 'spikes' : 'roadblock',
          lane: l,
          x: LANES[l],
          y: ambush.y + 24,
          w: 46,
          h: isSpike ? 14 : 18,
          vy: game.scrollSpeed,
          hp: isSpike ? 25 : 50,
          maxHp: isSpike ? 25 : 50,
          shootT: 99,
          hitFlash: 0,
        });
      } else {
        const isBarrel = (l + ambush.dropsDone) % 2 === 0;
        enemies.push({
          type: isBarrel ? 'barrel' : 'roadblock',
          lane: l,
          x: LANES[l],
          y: ambush.y + 24,
          w: isBarrel ? 20 : 46,
          h: isBarrel ? 20 : 18,
          vy: isBarrel ? game.scrollSpeed + 45 : game.scrollSpeed,
          hp: isBarrel ? 25 : 50,
          maxHp: isBarrel ? 25 : 50,
          shootT: 99,
          hitFlash: 0,
        });
      }
    }
    sfx.playVineBoom();
  }

  function updateAmbush(dt) {
    if (ambush.stage === 'enter') {
      ambush.y += (58 - ambush.y) * Math.min(1, dt * 6);
      ambush.timer -= dt;
      if (ambush.timer <= 0) {
        ambush.stage = 'drop';
        ambush.dropTimer = 0.1;
      }
    } else if (ambush.stage === 'drop') {
      ambush.x += (LANES[ambush.lane] - ambush.x) * Math.min(1, dt * 8);
      ambush.dropTimer -= dt;
      if (ambush.dropTimer <= 0) {
        ambush.lane = (ambush.lane + 1 + Math.floor(Math.random() * 2)) % 3;
        spawnAmbushDrop();
        ambush.dropsDone++;
        ambush.dropTimer = game.wave === 1 ? 0.95 : 0.7;
        if (ambush.dropsDone >= ambush.totalDrops) {
          ambush.stage = 'exit';
          ambush.timer = 1.4;
          ambush.taunt = 'MAJA AAYA!';
          sfx.playMajaAayaEscape();
        }
      }
    } else if (ambush.stage === 'exit') {
      ambush.y -= 175 * dt;
      ambush.timer -= dt;
      if (ambush.timer <= 0 && enemies.length === 0) {
        ambush.active = false;
        game.wave++;
        game.wavePhase = 'combat';
        game.waveProgress = 0;
        game.waveBannerTimer = 2.0;
        if (game.wave === 2) {
          game.waveGoal = 12;
          game.waveMinTime = 0;
          game.waveTimer = 0;
          game.scrollSpeed = 165;
          game.waveBannerSub = 'DENSE JUNGLE HIGHWAY';
          scorchMarks.length = 0;
          driftMarks.length = 0;
          maybeDropPickup(LANES[1], 24, true);
        } else if (game.wave === 3) {
          game.waveGoal = WAVE3_GOAL;
          game.waveMinTime = WAVE3_MIN_TIME;
          game.waveTimer = 0;
          game.wave3PatternIdx = 0;
          game.scrollSpeed = 184;
          game.waveBannerSub = 'TWILIGHT EXPRESSWAY';
          scorchMarks.length = 0;
          driftMarks.length = 0;
          sfx.playKBCSuspense();
          maybeDropPickup(LANES[1], 24, true);
        }
      }
    }
  }

  function startBossIntro() {
    game.wavePhase = 'boss_intro';
    game.bossIntroTimer = 2.8;
    enemies = [];
    enemyBullets = [];
    soundwaves = [];
    boss.active = true;
    boss.dying = false;
    boss.phase = 1;
    boss.lane = 1;
    boss.x = LANES[1];
    boss.y = -68;
    boss.hp = boss.maxHp = BOSS_MAX_HP;
    boss.state = 'weave';
    boss.stateTimer = 1.4;
    boss.fireTimer = 0.72;
    boss.crateTimer = 1.5;
    boss.summonTimer = 2.0;
    boss.summonCount = 0;
    boss.telegraphLanes = [];
    boss.safeLane = -1;
    boss.phaseShiftInvuln = 0;
    boss.dmgSinceWeave = 0;
    boss.lastVolleyId = -1;
    boss.volleyDamageUsed = 0;
    sfx.bossIntro();
  }

  // =========================================================================
  // 7. UPDATE LOOP
  // =========================================================================
  function update(rawDt) {
    game.t += rawDt;
    if (game.paused) return;

    // Damped spring camera shake
    if (game.shake > 0) {
      game.shake *= Math.pow(0.0006, rawDt);
      if (game.shake < 0.08) game.shake = 0;
      game.shakeX = Math.sin(game.t * 74) * game.shake;
      game.shakeY = Math.cos(game.t * 59) * game.shake * 0.75;
    } else {
      game.shakeX = 0;
      game.shakeY = 0;
    }
    if (game.flash > 0) game.flash = Math.max(0, game.flash - rawDt);

    if (game.hitStop > 0) {
      game.hitStop = Math.max(0, game.hitStop - rawDt);
      return;
    }

    let dt = rawDt;
    if (game.megaChargeTimer > 0) {
      game.megaChargeTimer -= rawDt;
      dt = rawDt * 0.22;
      for (let i = 0; i < 3; i++) {
        const a = Math.random() * Math.PI * 2;
        const dist = 30 + Math.random() * 24;
        particles.push({
          x: player.x + Math.cos(a) * dist,
          y: player.y + Math.sin(a) * dist,
          vx: -Math.cos(a) * 140,
          vy: -Math.sin(a) * 140,
          life: 0.14,
          maxLife: 0.14,
          size: 3,
          color: '#fff6d1',
          kind: 'ember',
        });
      }
      if (game.megaChargeTimer <= 0) {
        game.megaChargeTimer = 0;
        executeMegaBlast();
      }
    }

    // Smoothly cross-fade between Wave 1 (Burning City) -> Wave 2 (Jungle) -> Wave 3 (Clean Twilight Expressway)
    let targetTheme = game.wave;
    if (game.state === State.TITLE || game.state === State.CUTSCENE) {
      targetTheme = 1;
    } else if (game.state === State.PLAYING && game.wavePhase === 'ambush' && ambush.stage === 'exit') {
      targetTheme = Math.min(3, game.wave + 1);
    }
    game.visualTheme += (targetTheme - game.visualTheme) * Math.min(1, dt * 1.45);
    if (Math.abs(targetTheme - game.visualTheme) < 0.005) game.visualTheme = targetTheme;

    const victoryScroll = game.state === State.VICTORY
      ? (game.endTime < 3.0 ? Math.max(14, 64 - game.endTime * 16) : (game.endTime < 8.5 ? 14 : Math.min(185, 14 + (game.endTime - 8.5) * 120)))
      : 35;
    const activeScroll = game.state === State.CUTSCENE
      ? (game.cutsceneTime > 2.2 ? 150 : 0)
      : (game.state === State.VICTORY ? victoryScroll : (game.state === State.GAMEOVER ? 120 : game.scrollSpeed));
    game.scrollY = (game.scrollY + activeScroll * dt) % 128;

    roadsideProps.forEach((p) => {
      p.y += activeScroll * dt;
      if (p.kind === 'crowd') {
        if (p.y > H + 16) p.y -= (Math.ceil((H + 64) / 64) * 64);
      } else if (p.type === 'arch') {
        if (p.y > H + 60) p.y = -220;
      } else if (p.y > H + 32) {
        p.y = -48;
      }
    });

    for (let i = scorchMarks.length - 1; i >= 0; i--) {
      const sm = scorchMarks[i];
      sm.y += activeScroll * dt;
      sm.life -= dt;
      if (sm.life <= 0 || sm.y > H + 30) scorchMarks.splice(i, 1);
    }
    for (let i = driftMarks.length - 1; i >= 0; i--) {
      const dm = driftMarks[i];
      dm.y1 += activeScroll * dt;
      dm.y2 += activeScroll * dt;
      dm.life -= dt;
      if (dm.life <= 0 || dm.y1 > H + 30) driftMarks.splice(i, 1);
    }

    if (game.state === State.CUTSCENE) {
      game.cutsceneTime += dt;
      if (game.cutsceneTime >= 0.15 && !game.cutsceneDramaFired) {
        game.cutsceneDramaFired = true;
        game.flash = 0.35;
        sfx.playSerialDrama();
      }
      if (game.cutsceneTime >= 2.4 && !game.cutsceneChaseFired) {
        game.cutsceneChaseFired = true;
        sfx.playDhoomTana();
      }
      if (game.cutsceneTime >= 5.6) finishCutscene();
      return;
    }

    if (game.state === State.VICTORY || game.state === State.GAMEOVER) {
      game.endTime += dt;
      if (game.state === State.VICTORY && game.victoryCut) {
        const vc = game.victoryCut;
        if (game.endTime >= 0.45 && !vc.burst1) {
          vc.burst1 = true;
          spawnMultiExplosion(vc.startBossX + 18, vc.startBossY + 12, 1.45, false);
          sfx.explode(true);
          game.shake = Math.max(game.shake, 6);
        }
        if (game.endTime >= 1.0 && !vc.burst2) {
          vc.burst2 = true;
          spawnMultiExplosion(ROAD_X + ROAD_W + 22, 118, 1.55, false);
          sfx.explode(true);
        }
        if (game.endTime >= 3.0 && !vc.moyePlayed) {
          vc.moyePlayed = true;
          try { sfx.playMoyeMoye(); } catch (_) {}
        }
        if (game.endTime >= 8.15 && !vc.leapChimePlayed) {
          vc.leapChimePlayed = true;
          try { sfx.sparkleChime(); } catch (_) {}
        }
        if (game.endTime >= 8.5 && !vc.fanfarePlayed) {
          vc.fanfarePlayed = true;
          try { sfx.victory(); } catch (_) {}
          try { hw.sendHardwareEvent('V'); } catch (_) {}
        }
      }
      if (game.state === State.VICTORY && game.endTime >= 8.5 && Math.random() < dt * 3.4 && fireworks.length < 24) {
        const fx = 60 + Math.random() * (W - 120);
        const fy = 22 + Math.random() * 98;
        const fwCols = ['#ff881a', '#fde047', '#38bdf8', '#fb7185', '#34d399', '#e879f9'];
        const col = fwCols[Math.floor(Math.random() * fwCols.length)];
        fireworks.push({ x: fx, y: fy, color: col, life: 0.78, maxLife: 0.78, sparks: 20 });
      }
      for (let i = fireworks.length - 1; i >= 0; i--) {
        fireworks[i].life -= dt;
        if (fireworks[i].life <= 0) fireworks.splice(i, 1);
      }
      updateParticles(dt);
      return;
    }

    if (game.state !== State.PLAYING) {
      updateParticles(dt);
      return;
    }

    game.elapsed += dt;
    if (game.waveBannerTimer > 0) game.waveBannerTimer = Math.max(0, game.waveBannerTimer - dt);
    if (game.serialFireTimer > 0) game.serialFireTimer = Math.max(0, game.serialFireTimer - dt);

    if (game.comboTimer > 0) {
      game.comboTimer -= dt;
      if (game.comboTimer <= 0) {
        game.combo = 1;
        game.comboStreak = 0;
      }
    }

    if (player.dizzyTimer > 0) {
      player.dizzyTimer = Math.max(0, player.dizzyTimer - dt);
      if (Math.random() < dt * 18 && particles.length < 240) {
        const a = Math.random() * Math.PI * 2;
        particles.push({
          x: player.x + Math.cos(a) * 18,
          y: player.y + Math.sin(a) * 22,
          vx: Math.cos(a) * 18,
          vy: -16 - Math.random() * 20,
          life: 0.28,
          maxLife: 0.28,
          size: 2.5,
          color: Math.random() > 0.4 ? '#4ef2ff' : '#93c5fd',
          kind: 'ember',
        });
      }
    }
    const laneSpeed = player.dizzyTimer > 0 ? 5.2 : 19;
    const targetX = LANES[player.lane];
    player.prevX = player.x;
    player.x += (targetX - player.x) * Math.min(1, dt * laneSpeed);
    player.tilt *= Math.pow(0.001, dt);

    // Live MPU6050 roll / mobile gyro tilt blended with lane steering bank
    let liveRoll = 0;
    if (hw.hasFreshTilt()) {
      liveRoll = Math.max(-1, Math.min(1, hw.roll / 22));
    } else if (game.gyroEnabled) {
      liveRoll = Math.max(-1, Math.min(1, game.gyroGamma / 22));
    }
    const lateralSpeed = (player.x - player.prevX) / Math.max(0.001, dt);
    const targetBank = Math.max(-1.3, Math.min(1.3, lateralSpeed * 0.0035 + liveRoll * 0.72));
    player.liveRoll = liveRoll;
    player.bank += (targetBank - player.bank) * Math.min(1, dt * 16);
    game.camSway += (player.bank * 4.2 - game.camSway) * Math.min(1, dt * 9);

    // Curved tire drift skid marks & dust plumes on sharp turns
    if (Math.abs(targetX - player.x) > 4.5 && driftMarks.length < 90) {
      [-15, 15].forEach((tx) => {
        driftMarks.push({
          x1: player.prevX + tx,
          y1: player.y + 18,
          x2: player.x + tx,
          y2: player.y + 18,
          life: 1.35,
          maxLife: 1.35,
        });
      });
      if (Math.random() < 0.7 && particles.length < 240) {
        particles.push({
          x: player.x + (player.x > player.prevX ? -14 : 14),
          y: player.y + 20,
          vx: (player.prevX - player.x) * 4 + (Math.random() - 0.5) * 18,
          vy: 45 + Math.random() * 25,
          life: 0.28,
          maxLife: 0.28,
          size: 4.5,
          color: '#d6c3a3',
          kind: 'smoke',
        });
      }
    }

    if (player.invuln > 0) player.invuln = Math.max(0, player.invuln - dt);
    if (player.recoil > 0) player.recoil = Math.max(0, player.recoil - dt * 26);
    if (player.muzzleTimer > 0) player.muzzleTimer = Math.max(0, player.muzzleTimer - dt);
    if (player.fireCooldown > 0) player.fireCooldown = Math.max(0, player.fireCooldown - dt);
    if (player.tripleTimer > 0) player.tripleTimer = Math.max(0, player.tripleTimer - dt);

    if (game.wavePhase === 'pre_boss') {
      game.preBossTimer -= dt;
      if (game.preBossTimer <= 0) startBossIntro();
      updateParticles(dt);
      return;
    }

    if (game.wavePhase === 'boss_intro') {
      game.bossIntroTimer -= dt;
      boss.y += (boss.targetY - boss.y) * Math.min(1, dt * 3.5);
      if (game.bossIntroTimer <= 0) {
        game.wavePhase = 'boss';
        maybeDropPickup(LANES[1], 24, true);
      }
      updateParticles(dt);
      return;
    }

    if ((game.keys['Space'] || game.mouseDown || game.serialFireTimer > 0) && player.fireCooldown <= 0) {
      firePlayerTurret();
    }

    if (game.wavePhase === 'wave_clear') {
      game.waveClearPause -= dt;
      if (game.waveClearPause <= 0) startAmbush(game.wave);
    } else if (game.wavePhase === 'combat') {
      game.waveTimer += dt;
      game.spawnTimer -= dt;
      if (game.spawnTimer <= 0) {
        spawnWaveEnemy();
        game.spawnTimer = game.wave === 1 ? (0.82 + Math.random() * 0.4)
          : (game.wave === 2 ? (0.72 + Math.random() * 0.35) : (0.95 + Math.random() * 0.25));
      }
      const waveTimeReady = game.waveMinTime <= 0 || game.waveTimer >= game.waveMinTime;
      if (game.waveProgress >= game.waveGoal && waveTimeReady && enemies.length === 0) {
        if (game.wave < 3) {
          game.wavePhase = 'wave_clear';
          game.waveClearPause = 1.65;
          sfx.waveClear();
          addFloatText(W / 2, H / 2 - 20, `WAVE ${game.wave}/3 CLEARED!`, '#ffe373', true);
        } else {
          game.wavePhase = 'pre_boss';
          game.preBossTimer = 2.4;
          sfx.playKBCSuspense();
        }
      }
    } else if (game.wavePhase === 'ambush') {
      updateAmbush(dt);
    } else if (game.wavePhase === 'boss' && boss.active) {
      updateBoss(dt);
    }

    for (let i = bullets.length - 1; i >= 0; i--) {
      if (game.state !== State.PLAYING) break;
      const b = bullets[i];
      if (!b) continue;
      b.trail.push({ x: b.x, y: b.y });
      if (b.trail.length > 4) b.trail.shift();
      b.prevX = b.x;
      b.prevY = b.y;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y < -20 || b.x < ROAD_X - 16 || b.x > ROAD_X + ROAD_W + 16) {
        bullets.splice(i, 1);
        continue;
      }
      let hit = false;
      for (const en of enemies) {
        const isAirborne = en.arcT !== undefined && en.arcT < 0.85;
        if (!en.dead && !isAirborne && Math.abs(b.x - en.x) < en.w * 0.55 && Math.abs(b.y - en.y) < en.h * 0.55) {
          damageEnemy(en, b.dmg, true, b.crit);
          hit = true;
          break;
        }
      }
      if (!hit && ambush.active && ambush.y > 0) {
        if (Math.abs(b.x - ambush.x) < 25 && Math.abs(b.y - ambush.y) < 30) {
          sfx.hit();
          spawnHitSparks(b.x, b.y, false);
          if (Math.random() < 0.35) addFloatText(ambush.x, ambush.y + 20, 'ARMORED!', '#c5cfde');
          hit = true;
        }
      }
      if (!hit && game.wavePhase === 'boss' && boss.active && !boss.dying) {
        if (Math.abs(b.x - boss.x) < 25 && Math.abs(b.y - boss.y) < 30) {
          damageBoss(b.dmg, b.crit, { volleyId: b.volleyId, triple: b.triple });
          hit = true;
        }
      }
      if (game.state !== State.PLAYING) break;
      if (hit && i < bullets.length) bullets.splice(i, 1);
    }

    for (let i = enemies.length - 1; i >= 0; i--) {
      const en = enemies[i];
      if (en.dead) {
        enemies.splice(i, 1);
        continue;
      }
      if (en.hitFlash > 0) en.hitFlash = Math.max(0, en.hitFlash - dt);
      if (en.hitSquash > 0) en.hitSquash = Math.max(0, en.hitSquash - dt * 10);

      // Airborne parabolic throw trajectory for Boss explosive crates/barrels
      if (en.arcT !== undefined && en.arcT < 1) {
        en.arcT = Math.min(1, en.arcT + dt / (en.arcDur || 0.48));
        const p = en.arcT;
        en.x = en.startX + (en.targetX - en.startX) * p;
        const baseLineY = en.startY + (en.targetY - en.startY) * p;
        en.arcHeight = Math.sin(p * Math.PI) * 34;
        en.y = baseLineY - en.arcHeight;
        en.groundY = baseLineY;
        if (en.arcT >= 1) {
          en.x = en.targetX;
          en.y = en.targetY;
          en.arcHeight = 0;
          spawnExplosion(en.x, en.y, '#fbbf24', 5);
        }
        continue;
      }

      en.y += en.vy * dt;

      if (en.type === 'youth_scooter' || en.type === 'youth_moto') {
        en.weaveTimer -= dt;
        if (en.weaveTimer <= 0 && en.y > 30 && en.y < H - 70) {
          en.weaveTimer = 0.55 + Math.random() * 0.45;
          if (en.lane !== player.lane && Math.random() < 0.65) {
            en.lane += en.lane < player.lane ? 1 : -1;
          } else {
            en.lane = (en.lane + (Math.random() > 0.5 ? 1 : 2)) % 3;
          }
          // Exhaust backfire pop when snapping into a weave
          if (particles.length < 240) {
            particles.push({
              x: en.x - 4,
              y: en.y - 16,
              vx: (Math.random() - 0.5) * 18,
              vy: -38,
              life: 0.16,
              maxLife: 0.16,
              size: 3.5,
              color: '#ff9524',
              kind: 'ember',
            });
          }
        }
        const prevEnX = en.x;
        en.x += (LANES[en.lane] - en.x) * Math.min(1, dt * 8.5);
        const velX = (en.x - prevEnX) / Math.max(0.001, dt);
        en.lean = Math.max(-0.36, Math.min(0.36, velX * 0.0022));
      } else {
        en.x += (LANES[en.lane] - en.x) * Math.min(1, dt * 8.5);
      }

      if (en.type === 'loudspeaker_van') {
        en.soundTimer -= dt;
        en.soundCharge = (en.soundTimer < 0.45 && en.y > 20 && en.y < H - 85)
          ? Math.max(0, Math.min(1, 1 - en.soundTimer / 0.45))
          : 0;
        if (en.soundCharge > 0.15 && Math.random() < dt * 20 && particles.length < 240) {
          const ang = Math.random() * Math.PI * 2;
          particles.push({
            x: en.x + Math.cos(ang) * 12,
            y: en.y + 4 + Math.sin(ang) * 8,
            vx: -Math.cos(ang) * 30,
            vy: -Math.sin(ang) * 20,
            life: 0.18,
            maxLife: 0.18,
            size: 2.4,
            color: '#4ef2ff',
            kind: 'ember',
          });
        }
        if (en.soundTimer <= 0 && en.y > 36 && en.y < H - 85) {
          en.soundTimer = 1.95;
          en.soundCharge = 0;
          soundwaves.push({ x: en.x, y: en.y + 18, r: 10, maxR: 138, speed: 122, hit: false });
          sfx.lane();
        }
      }

      if (en.shootT < 50) {
        en.shootT -= dt;
        if (en.shootT <= 0 && en.y > 25 && en.y < H - 90) {
          en.shootT = en.type === 'loudspeaker_van' ? 1.45 : 1.3;
          enemyBullets.push({ x: en.x, y: en.y + 18, vx: 0, vy: 205, dmg: 10 });
        }
      }

      if (Math.abs(en.x - player.x) < (en.w * 0.45 + 15) && Math.abs(en.y - player.y) < (en.h * 0.45 + 20)) {
        const isBiker = en.type === 'youth_scooter' || en.type === 'youth_moto';
        damagePlayer(18, false, true);
        damageEnemy(en, 999, false);
        if (isBiker && player.hp > 0) sfx.playTakleef();
      }

      if (en.y > H + 50) enemies.splice(i, 1);
    }

    for (let i = soundwaves.length - 1; i >= 0; i--) {
      const sw = soundwaves[i];
      sw.r += sw.speed * dt;
      sw.y += 45 * dt;
      if (!sw.hit) {
        const dist = Math.hypot(player.x - sw.x, player.y - sw.y);
        if (Math.abs(dist - sw.r) < 13) {
          sw.hit = true;
          damagePlayer(8, true);
        }
      }
      if (sw.r >= sw.maxR) soundwaves.splice(i, 1);
    }

    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const sh = shockwaves[i];
      sh.r += 440 * dt;
      sh.angle = (sh.angle || 0) + dt * 6;
      if (sh.r >= sh.maxR) shockwaves.splice(i, 1);
    }

    for (let i = enemyBullets.length - 1; i >= 0; i--) {
      const eb = enemyBullets[i];
      eb.x += eb.vx * dt;
      eb.y += eb.vy * dt;
      if (eb.y > H + 15 || eb.x < ROAD_X - 10 || eb.x > ROAD_X + ROAD_W + 10) {
        enemyBullets.splice(i, 1);
        continue;
      }
      if (Math.abs(eb.x - player.x) < 16 && Math.abs(eb.y - player.y) < 22) {
        damagePlayer(eb.dmg);
        enemyBullets.splice(i, 1);
      }
    }

    for (let i = pickups.length - 1; i >= 0; i--) {
      const p = pickups[i];
      p.trail = p.trail || [];
      p.trail.push({ x: p.x, y: p.y });
      if (p.trail.length > 6) p.trail.shift();

      const dx = player.x - p.x;
      const dy = player.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 105 && dist > 1) {
        // Magnetic curve pull into Hero Jeep
        const pull = (1 - dist / 105) * 320 + 95;
        p.x += (dx / dist) * pull * dt;
        p.y += (dy / dist) * pull * dt;
      } else {
        p.y += p.vy * dt;
      }
      p.bob += dt * 6;

      if (Math.abs(p.x - player.x) < 24 && Math.abs(p.y - player.y) < 28) {
        sfx.playHeroPowerupVoice();
        if (p.kind === 'chai') {
          player.hp = Math.min(player.maxHp, player.hp + 25);
          addFloatText(p.x, p.y - 12, '+25% CHAI REPAIR!', '#2da653', true);
        } else if (p.kind === 'triple') {
          player.tripleTimer = 8.0;
          addFloatText(p.x, p.y - 12, 'TRIPLE CANNON (8s)!', '#4ef2ff', true);
        } else if (p.kind === 'shield') {
          player.shieldHits = 2;
          addFloatText(p.x, p.y - 12, 'ARMOR SHIELD (2 HITS)!', '#ffe373', true);
        } else if (p.kind === 'megablast') {
          player.specialMeter = 100;
          addFloatText(p.x, p.y - 12, 'MEGA BLAST READY [E]!', '#ffe373', true);
        }
        game.score += 75;
        pickups.splice(i, 1);
        continue;
      }
      if (p.y > H + 24) pickups.splice(i, 1);
    }

    updateParticles(dt);
  }

  function throwBossObstacle(lane, kind = 'glow_crate') {
    boss.throwAnimTimer = 0.42;
    const isBarrel = kind === 'barrel';
    enemies.push({
      type: kind,
      lane,
      x: boss.x + 10,
      y: boss.y - 4,
      startX: boss.x + 10,
      startY: boss.y - 4,
      targetX: LANES[lane],
      targetY: boss.y + 38,
      groundY: boss.y + 38,
      arcT: 0,
      arcDur: 0.48,
      arcHeight: 0,
      w: isBarrel ? 20 : 46,
      h: isBarrel ? 20 : 18,
      vy: isBarrel ? game.scrollSpeed + 42 : game.scrollSpeed,
      hp: isBarrel ? 25 : 50,
      maxHp: isBarrel ? 25 : 50,
      shootT: 99,
      hitFlash: 0,
      hitSquash: 0,
    });
  }

  function updateBoss(dt) {
    if (boss.hitFlash > 0) boss.hitFlash = Math.max(0, boss.hitFlash - dt);
    if (boss.hitSquash > 0) boss.hitSquash = Math.max(0, boss.hitSquash - dt * 10);
    if (boss.throwAnimTimer > 0) boss.throwAnimTimer = Math.max(0, boss.throwAnimTimer - dt);
    if (boss.phaseShiftInvuln > 0) boss.phaseShiftInvuln = Math.max(0, boss.phaseShiftInvuln - dt);

    if (boss.dying) {
      boss.dyingTimer -= dt;
      if (Math.random() < 0.5) {
        spawnMultiExplosion(boss.x + (Math.random() - 0.5) * 38, boss.y + (Math.random() - 0.5) * 42, 0.9, false);
        sfx.explode(false);
      }
      if (boss.dyingTimer <= 0) {
        boss.active = false;
        game.endTime = 0;
        game.state = State.VICTORY;
        sfx.victory();
        hw.sendHardwareEvent('V');
        syncUIButtons();
      }
      return;
    }

    // Phase 3 raging red-gold sparks around Rahool's Jeep
    if (boss.phase === 3 && Math.random() < dt * 28 && particles.length < 240) {
      const ang = Math.random() * Math.PI * 2;
      particles.push({
        x: boss.x + Math.cos(ang) * 26,
        y: boss.y + Math.sin(ang) * 32,
        vx: Math.cos(ang) * 22,
        vy: -24 - Math.random() * 25,
        life: 0.25,
        maxLife: 0.25,
        size: 3,
        color: Math.random() > 0.45 ? '#ef4444' : '#fde047',
        kind: 'ember',
      });
    }

    const lerpRate = boss.phase === 3 ? 14.5 : (boss.phase === 2 ? 10 : 8.5);
    boss.x += (LANES[boss.lane] - boss.x) * Math.min(1, dt * lerpRate);
    boss.y += (boss.targetY - boss.y) * Math.min(1, dt * 6);

    // During 1.2s Phase-Shift Invulnerability Barrier, weave smoothly without starting attacks
    if (boss.phaseShiftInvuln > 0) {
      boss.fireTimer = Math.max(boss.fireTimer, 0.45);
      return;
    }

    if (boss.phase === 1) {
      boss.fireTimer -= dt;
      if (boss.fireTimer <= 0) {
        boss.fireTimer = 0.72;
        boss.lane = (boss.lane + (Math.random() > 0.5 ? 1 : 2)) % 3;
        const aimVx = Math.max(-75, Math.min(75, (player.x - boss.x) * 0.45));
        [aimVx - 55, aimVx, aimVx + 55].forEach((vx) => {
          enemyBullets.push({ x: boss.x, y: boss.y + 26, vx, vy: 210, dmg: 12 });
        });
      }
      if (boss.state === 'telegraph') {
        boss.stateTimer -= dt;
        if (boss.stateTimer <= 0) {
          boss.state = 'weave';
          boss.crateTimer = 1.45;
          boss.telegraphLanes.forEach((l) => throwBossObstacle(l, 'glow_crate'));
          boss.telegraphLanes = [];
          boss.safeLane = -1;
          sfx.playVineBoom();
        }
      } else {
        boss.crateTimer -= dt;
        if (boss.crateTimer <= 0) {
          const safeLane = [0, 1, 2].filter((l) => l !== player.lane)[Math.floor(Math.random() * 2)];
          const danger = [player.lane];
          if (Math.random() < 0.45) {
            const extra = [0, 1, 2].find((l) => l !== safeLane && l !== player.lane);
            if (extra !== undefined) danger.push(extra);
          }
          boss.state = 'telegraph';
          boss.telegraphMode = 'crate';
          boss.telegraphDuration = 1.0;
          boss.stateTimer = 1.0;
          boss.telegraphLanes = danger;
          boss.safeLane = safeLane;
          addFloatText(LANES[safeLane], boss.y + 42, 'SAFE LANE!', '#34d399', true);
        }
      }
    } else if (boss.phase === 2) {
      boss.summonTimer -= dt;
      if (boss.summonTimer <= 0) {
        boss.summonTimer = 3.1;
        boss.summonCount++;
        const spawnVanHere = boss.summonCount % 2 === 1 && !enemies.some((e) => e.type === 'loudspeaker_van');
        if (spawnVanHere) {
          const vanLane = Math.random() > 0.5 ? 0 : 2;
          if (!enemies.some((e) => e.lane === vanLane && e.y < 60)) {
            enemies.push({
              type: 'loudspeaker_van',
              lane: vanLane,
              x: LANES[vanLane],
              y: -48,
              w: 40,
              h: 52,
              vy: 82,
              hp: 165,
              maxHp: 165,
              soundTimer: 0.9,
              shootT: 1.25,
              hitFlash: 0,
              hitSquash: 0,
            });
          }
        }
        [0, 2].forEach((ol) => {
          if (!enemies.some((e) => e.lane === ol && e.y < 70)) {
            enemies.push({
              type: ol === 0 ? 'youth_scooter' : 'youth_moto',
              lane: ol,
              x: LANES[ol],
              y: -30,
              w: 24,
              h: 34,
              vy: 138,
              hp: 65,
              maxHp: 65,
              weaveTimer: 0.55,
              shootT: 1.05,
              hitFlash: 0,
              hitSquash: 0,
            });
          }
        });
      }

      if (boss.state === 'telegraph') {
        boss.lane = boss.telegraphLane;
        boss.stateTimer -= dt;
        if (boss.stateTimer <= 0) {
          const firedLanes = (boss.telegraphLanes && boss.telegraphLanes.length > 0)
            ? boss.telegraphLanes
            : [boss.telegraphLane];
          boss.state = 'weave';
          boss.stateTimer = 1.65;
          boss.telegraphLanes = [];
          boss.safeLane = -1;
          firedLanes.forEach((l) => {
            soundwaves.push({ x: LANES[l], y: boss.y + 24, r: 10, maxR: 130, speed: 162, hit: false });
            enemyBullets.push({ x: LANES[l], y: boss.y + 26, vx: 0, vy: 270, dmg: 14 });
          });
          sfx.special();
        }
      } else {
        boss.fireTimer -= dt;
        if (boss.fireTimer <= 0) {
          boss.fireTimer = 0.66;
          boss.lane = (boss.lane + 1) % 3;
          enemyBullets.push({ x: boss.x - 10, y: boss.y + 26, vx: -14, vy: 222, dmg: 12 });
          enemyBullets.push({ x: boss.x + 10, y: boss.y + 26, vx: 14, vy: 222, dmg: 12 });
        }
        boss.stateTimer -= dt;
        if (boss.stateTimer <= 0) {
          const otherLanes = [0, 1, 2].filter((l) => l !== player.lane);
          const safeLane = otherLanes[Math.floor(Math.random() * otherLanes.length)];
          const dangerLanes = [0, 1, 2].filter((l) => l !== safeLane);
          boss.state = 'telegraph';
          boss.telegraphMode = 'megaphone';
          boss.telegraphLane = player.lane;
          boss.telegraphLanes = dangerLanes;
          boss.safeLane = safeLane;
          boss.telegraphDuration = 1.05;
          boss.stateTimer = 1.05;
          addFloatText(LANES[safeLane], boss.y + 42, 'SAFE LANE!', '#34d399', true);
        }
      }
    } else {
      boss.summonTimer -= dt;
      if (boss.summonTimer <= 0) {
        boss.summonTimer = 3.6;
        const flankLane = Math.random() > 0.5 ? 0 : 2;
        if (!enemies.some((e) => e.lane === flankLane && e.y < 70)) {
          enemies.push({
            type: 'youth_moto',
            lane: flankLane,
            x: LANES[flankLane],
            y: -30,
            w: 24,
            h: 34,
            vy: 146,
            hp: 70,
            maxHp: 70,
            weaveTimer: 0.45,
            shootT: 0.95,
            hitFlash: 0,
            hitSquash: 0,
          });
        }
      }

      boss.fireTimer -= dt;
      if (boss.fireTimer <= 0) {
        boss.fireTimer = 0.42;
        boss.lane = (boss.lane + (Math.random() > 0.5 ? 1 : 2)) % 3;
        enemyBullets.push({ x: boss.x - 11, y: boss.y + 26, vx: -36, vy: 262, dmg: 13 });
        enemyBullets.push({ x: boss.x + 11, y: boss.y + 26, vx: 36, vy: 262, dmg: 13 });
      }
      if (boss.state === 'telegraph') {
        boss.stateTimer -= dt;
        if (boss.stateTimer <= 0) {
          boss.state = 'weave';
          boss.crateTimer = 1.25;
          boss.telegraphLanes.forEach((l, idx) => {
            throwBossObstacle(l, (l + idx + Math.floor(game.t * 3)) % 2 === 0 ? 'barrel' : 'glow_crate');
            enemyBullets.push({ x: LANES[l], y: boss.y + 26, vx: 0, vy: 280, dmg: 13 });
          });
          boss.telegraphLanes = [];
          boss.safeLane = -1;
          sfx.playVineBoom();
        }
      } else {
        boss.crateTimer -= dt;
        if (boss.crateTimer <= 0) {
          const safeLane = Math.floor(Math.random() * 3);
          const dangerLanes = [0, 1, 2].filter((l) => l !== safeLane);
          boss.state = 'telegraph';
          boss.telegraphMode = 'barrage';
          boss.telegraphDuration = 1.0;
          boss.stateTimer = 1.0;
          boss.telegraphLanes = dangerLanes;
          boss.safeLane = safeLane;
          addFloatText(LANES[safeLane], boss.y + 42, 'SAFE LANE!', '#34d399', true);
        }
      }
    }
  }

  function updateParticles(dt) {
    for (let i = explosions.length - 1; i >= 0; i--) {
      explosions[i].life -= dt;
      if (explosions[i].life <= 0) explosions.splice(i, 1);
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'ember') {
        p.vx *= Math.pow(0.25, dt);
        p.vy *= Math.pow(0.25, dt);
      }
      p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }
    for (let i = hitSparks.length - 1; i >= 0; i--) {
      const sp = hitSparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.life -= dt;
      if (sp.life <= 0) hitSparks.splice(i, 1);
    }
    for (let i = shells.length - 1; i >= 0; i--) {
      const s = shells[i];
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.rot = (s.rot || 0) + (s.vRot || 15) * dt;
      s.life -= dt;
      if (s.life <= 0) shells.splice(i, 1);
    }
    for (let i = floatTexts.length - 1; i >= 0; i--) {
      const ft = floatTexts[i];
      ft.y -= 28 * dt;
      ft.life -= dt;
      if (ft.life <= 0) floatTexts.splice(i, 1);
    }
  }

  // =========================================================================
  // 8. MAIN BOOTSTRAP & LOOP
  // =========================================================================
  GFX.buildAllSprites();
  if (typeof GFX.drawPortraitMedallions === 'function') GFX.drawPortraitMedallions();
  initRoadside();
  syncUIButtons();

  window.addEventListener('resize', () => {
    if (typeof GFX.setupHiDPI === 'function') GFX.setupHiDPI(canvas, ctx);
  });

  let lastTime = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    update(dt);
    syncHUD();

    if (ctx) {
      if (typeof GFX.setupHiDPI === 'function') GFX.setupHiDPI(canvas, ctx);
      ctx.save();
      if (game.shake > 0 || Math.abs(game.camSway) > 0.05) {
        ctx.translate((game.shakeX || 0) - game.camSway, game.shakeY || 0);
      }

      if (game.state === State.TITLE) {
        GFX.renderTitle(ctx, game, player, roadsideProps);
      } else if (game.state === State.CUTSCENE) {
        GFX.renderCutscene(ctx, game, player, roadsideProps);
      } else if (game.state === State.PLAYING) {
        GFX.renderGameplay(ctx, {
          game, player, ambush, boss,
          bullets, enemyBullets, soundwaves, shockwaves,
          enemies, pickups, particles, hitSparks, shells, floatTexts, roadsideProps,
          explosions, scorchMarks, driftMarks, fireworks,
        });
      } else if (game.state === State.VICTORY) {
        GFX.renderEndScreen(ctx, true, game, player, particles, roadsideProps, fireworks);
      } else if (game.state === State.GAMEOVER) {
        GFX.renderEndScreen(ctx, false, game, player, particles, roadsideProps, fireworks);
      }

      ctx.restore();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
