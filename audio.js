(() => {
  'use strict';

  // =========================================================================
  // AUDIO MANAGER (Web Audio API + 21 Local MP3s + DynamicsCompressor + 16-bit Synth)
  // =========================================================================
  const AUDIO_FILES = {
    victory: 'waah_modiji.mp3',
    bossKO: 'khatam_tata.mp3',
    bossIntro: 'dono_yodha.mp3',
    ambush: 'aloo_sona.mp3',
    megaBlast: 'lavden_bhojyam.mp3',
    aayein: 'aayein.mp3',
    majaAaya: 'maja_aaya.mp3',
    sabChanga: 'modi-sab-changasi.mp3',
    takleef: 'iss-sajjan-ko-kya-takleef-hai-bhai.mp3',
    kbcSuspense: 'kbc-suspense.mp3',
    vineBoom: 'vine-boom.mp3',
    serialDrama: 'indian-serial-drama.mp3',
    dhoomTana: 'dhoom-tana.mp3',
    chaliyeShuru: 'chaliye-shuru-karte-hai_jD4Gwwq.mp3',
    shabashBeta: 'shabash-beta.mp3',
    moyeMoye: 'moye-moye.mp3',
    tejaswi: 'tejaswi-modi.mp3',
    waahScene: 'waah-kya-scene-hai.mp3',
    ohMyGod: 'modis-oh-my-god.mp3',
    ronaBand: 'modi-ji-rona-band-kijiye.mp3',
    modiKids: 'modi-modi-modi-modi-kids.mp3',
  };

  const HERO_POWERUP_VOICES = [
    'sabChanga',
    'victory',
    'takleef',
    'megaBlast',
    'tejaswi',
    'waahScene',
    'ohMyGod',
    'ronaBand',
    'modiKids',
  ];

  class AudioManager {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.volume = 0.85;
      this.noiseBuf = null;
      this.masterCompressor = null;
      this.masterGain = null;
      this.bgmGain = null;
      this.voiceBus = null;
      this.sfxBus = null;
      this.buffers = {};
      this.loadingStarted = false;
      this.activeVoice = null;
      this.cooldowns = {};
      this.bgmTimer = null;
      this.bgmStep = 0;
      this.bgmNextTime = 0;
      this.testIdx = 0;
      this.powerupPoolBag = [];
      this.lastPowerupVoice = null;
      this.bgmStateProvider = () => ({ active: false, boss: false });
    }

    setBGMStateProvider(fn) {
      if (typeof fn === 'function') this.bgmStateProvider = fn;
    }

    init() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        const len = this.ctx.sampleRate * 0.6;
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

        this.masterCompressor = this.ctx.createDynamicsCompressor();
        this.masterCompressor.threshold.value = -16;
        this.masterCompressor.knee.value = 18;
        this.masterCompressor.ratio.value = 6;
        this.masterCompressor.attack.value = 0.003;
        this.masterCompressor.release.value = 0.16;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume;

        this.bgmGain = this.ctx.createGain();
        this.bgmGain.gain.value = 1.0;

        this.voiceBus = this.ctx.createGain();
        this.voiceBus.gain.value = 1.0;

        this.sfxBus = this.ctx.createGain();
        this.sfxBus.gain.value = 1.0;

        this.bgmGain.connect(this.masterCompressor);
        this.voiceBus.connect(this.masterCompressor);
        this.sfxBus.connect(this.masterCompressor);
        this.masterCompressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.ctx && !this.loadingStarted) {
        this.preloadAll();
      }
    }

    preloadAll() {
      this.loadingStarted = true;
      if (typeof fetch !== 'function' || !this.ctx) return;
      Object.entries(AUDIO_FILES).forEach(([key, filename]) => {
        const url = `./audio/${encodeURIComponent(filename)}`;
        fetch(url)
          .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`))))
          .then((arr) => this.ctx.decodeAudioData(arr))
          .then((decoded) => { this.buffers[key] = decoded; })
          .catch(() => { /* Synth fallback handles missing/blocked files */ });
      });
    }

    setMuted(m) {
      this.muted = Boolean(m);
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
      }
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, v));
      if (this.masterGain && this.ctx && !this.muted) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
      }
    }

    duckBGM(active) {
      if (!this.bgmGain || !this.ctx) return;
      try {
        const t = this.ctx.currentTime;
        const cur = Number.isFinite(this.bgmGain.gain.value) ? this.bgmGain.gain.value : 1.0;
        this.bgmGain.gain.cancelScheduledValues(t);
        this.bgmGain.gain.setValueAtTime(Math.max(0.0001, cur), t);
        this.bgmGain.gain.linearRampToValueAtTime(active ? 0.22 : 1.0, t + (active ? 0.08 : 0.45));
      } catch (_) {}
    }

    playTweakedAudio(key, opts = {}) {
      try {
        this.init();
        const nowMs = performance.now();
        if (opts.cooldownMs) {
          const last = this.cooldowns[key] || 0;
          if (nowMs - last < opts.cooldownMs) return false;
          this.cooldowns[key] = nowMs;
        }

        const channel = opts.channel || 'voice';
        const priority = opts.priority != null ? opts.priority : 1;

        if (channel === 'voice' && this.activeVoice) {
          if (priority < this.activeVoice.priority) return false;
          this.stopActiveVoice();
        }

        if (typeof opts.synth === 'function') {
          try { opts.synth(); } catch (_) {}
        }

        const buf = this.buffers[key];
        if (!buf || !this.ctx) {
          return true;
        }

        const rate = Math.max(0.25, opts.playbackRate || 1.0);
        const startOffset = Math.max(0, opts.startOffset || 0);
        const startDelay = Math.max(0, opts.delay || 0);
        const t0 = this.ctx.currentTime + startDelay;

        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;

        const clipGain = this.ctx.createGain();
        const baseVol = Math.max(0.0001, opts.gain != null ? opts.gain : (channel === 'voice' ? 0.95 : 0.8));
        clipGain.gain.setValueAtTime(baseVol, t0);

        let head = src;
        if (opts.eq) {
          const eqList = Array.isArray(opts.eq) ? opts.eq : [opts.eq];
          eqList.forEach((cfg) => {
            const f = this.ctx.createBiquadFilter();
            f.type = cfg.type;
            if (cfg.frequency) f.frequency.value = cfg.frequency;
            if (cfg.gain != null) f.gain.value = cfg.gain;
            if (cfg.Q != null) f.Q.value = cfg.Q;
            head.connect(f);
            head = f;
          });
        }
        head.connect(clipGain);

        const destBus = channel === 'voice' ? this.voiceBus : this.sfxBus;
        if (!destBus) return true;
        clipGain.connect(destBus);

        if (opts.slapbackMs) {
          const delayNode = this.ctx.createDelay(0.5);
          delayNode.delayTime.value = Math.min(0.49, Math.max(0.01, opts.slapbackMs / 1000));
          const wetGain = this.ctx.createGain();
          wetGain.gain.value = 0.28;
          clipGain.connect(delayNode);
          delayNode.connect(wetGain);
          wetGain.connect(destBus);
        }

        const bufDur = Number.isFinite(buf.duration) ? buf.duration : 1.0;
        const availDur = Math.max(0.05, (bufDur - startOffset) / rate);
        const playDur = opts.maxDuration ? Math.min(availDur, opts.maxDuration) : availDur;

        if (opts.fadeOut && playDur > opts.fadeOut) {
          const fadeStart = Math.max(t0, t0 + playDur - opts.fadeOut);
          clipGain.gain.setValueAtTime(baseVol, fadeStart);
          clipGain.gain.linearRampToValueAtTime(0.001, Math.max(fadeStart + 0.01, t0 + playDur));
        }

        src.start(t0, Math.min(startOffset, Math.max(0, bufDur - 0.02)), playDur + 0.02);

        if (channel === 'voice') {
          this.duckBGM(true);
          const voiceEntry = { src, gainNode: clipGain, priority, ended: false };
          this.activeVoice = voiceEntry;
          src.onended = () => {
            if (voiceEntry.ended) return;
            voiceEntry.ended = true;
            if (this.activeVoice === voiceEntry) {
              this.activeVoice = null;
              this.duckBGM(false);
            }
          };
        }
        return true;
      } catch (_) {
        return false;
      }
    }

    stopActiveVoice() {
      if (!this.activeVoice || !this.ctx) return;
      const v = this.activeVoice;
      v.ended = true;
      this.activeVoice = null;
      try {
        const t = this.ctx.currentTime;
        v.gainNode.gain.cancelScheduledValues(t);
        v.gainNode.gain.setValueAtTime(v.gainNode.gain.value, t);
        v.gainNode.gain.linearRampToValueAtTime(0.001, t + 0.035);
        v.src.stop(t + 0.045);
      } catch (_) {}
      this.duckBGM(false);
    }

    // -----------------------------------------------------------------------
    // Procedural 16-bit Chiptune Chase BGM (speeds up in Wave 3 Boss Fight)
    // -----------------------------------------------------------------------
    startBGM() {
      this.init();
      if (this.bgmTimer || !this.ctx) return;
      this.bgmNextTime = this.ctx.currentTime + 0.05;
      this.bgmTimer = setInterval(() => this.tickBGM(), 35);
    }

    stopBGM() {
      if (this.bgmTimer) {
        clearInterval(this.bgmTimer);
        this.bgmTimer = null;
      }
    }

    tickBGM() {
      if (!this.ctx || this.muted) return;
      const st = this.bgmStateProvider();
      if (!st || !st.active) {
        this.bgmNextTime = this.ctx.currentTime + 0.05;
        return;
      }

      const isBossBGM = Boolean(st.boss);
      const stepDur = isBossBGM ? 0.088 : 0.112;

      const bassSeq = isBossBGM
        ? [110, 110, 146.8, 110, 130.8, 110, 164.8, 146.8, 98, 98, 130.8, 98, 123.5, 110, 146.8, 164.8]
        : [110, 0, 110, 164.8, 130.8, 0, 146.8, 110, 98, 0, 98, 146.8, 123.5, 0, 130.8, 146.8];
      const leadSeq = isBossBGM
        ? [440, 523.3, 659.3, 523.3, 587.3, 659.3, 784, 659.3, 440, 523.3, 659.3, 880, 784, 659.3, 587.3, 523.3]
        : [440, 0, 523.3, 659.3, 0, 587.3, 523.3, 0, 392, 0, 493.9, 587.3, 0, 523.3, 440, 0];

      while (this.bgmNextTime < this.ctx.currentTime + 0.12) {
        const s = this.bgmStep % 16;
        const t = this.bgmNextTime;
        const bf = bassSeq[s];
        if (bf) this.bgmNote(bf, stepDur * 0.85, 'sawtooth', 0.045, t);
        const lf = leadSeq[s];
        if (lf) this.bgmNote(lf, stepDur * 0.72, 'square', isBossBGM ? 0.032 : 0.025, t);
        if (s % 2 === 1) this.bgmHat(t);
        this.bgmNextTime += stepDur;
        this.bgmStep++;
      }
    }

    bgmNote(freq, dur, type, gainVal, t) {
      try {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        const safeDur = Math.max(0.02, dur);
        osc.type = type;
        osc.frequency.setValueAtTime(Math.max(20, freq), t);
        g.gain.setValueAtTime(Math.max(0.0005, gainVal), t);
        g.gain.exponentialRampToValueAtTime(0.0005, t + safeDur);
        osc.connect(g);
        g.connect(this.bgmGain);
        osc.start(t);
        osc.stop(t + safeDur + 0.01);
      } catch (_) {}
    }

    bgmHat(t) {
      if (!this.noiseBuf) return;
      try {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 5500;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.022, t);
        g.gain.exponentialRampToValueAtTime(0.0005, t + 0.03);
        src.connect(hp);
        hp.connect(g);
        g.connect(this.bgmGain);
        src.start(t);
        src.stop(t + 0.035);
      } catch (_) {}
    }

    // -----------------------------------------------------------------------
    // Procedural 16-bit Synth Primitives (SFX Bus)
    // -----------------------------------------------------------------------
    tone(freq, endFreq, dur, type = 'square', gainVal = 0.08, delay = 0) {
      if (this.muted || !this.ctx || !this.sfxBus) return;
      try {
        const t = this.ctx.currentTime + Math.max(0, delay);
        const safeDur = Math.max(0.02, dur);
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(Math.max(20, freq), t);
        if (endFreq !== freq) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + safeDur);
        }
        gain.gain.setValueAtTime(Math.max(0.0005, gainVal), t);
        gain.gain.exponentialRampToValueAtTime(0.0005, t + safeDur);
        osc.connect(gain);
        gain.connect(this.sfxBus);
        osc.start(t);
        osc.stop(t + safeDur + 0.01);
      } catch (_) {}
    }

    noise(dur, filterFreq = 800, gainVal = 0.1, delay = 0) {
      if (this.muted || !this.ctx || !this.noiseBuf || !this.sfxBus) return;
      try {
        const t = this.ctx.currentTime + Math.max(0, delay);
        const safeDur = Math.max(0.02, dur);
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime(Math.max(40, filterFreq), t);
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(Math.max(0.0005, gainVal), t);
        gain.gain.exponentialRampToValueAtTime(0.0005, t + safeDur);
        src.connect(filt);
        filt.connect(gain);
        gain.connect(this.sfxBus);
        src.start(t);
        src.stop(t + safeDur + 0.01);
      } catch (_) {}
    }

    shoot(powered = false) {
      this.tone(powered ? 720 : 560, 140, 0.075, 'square', 0.05);
      this.noise(0.04, 1800, 0.04);
    }
    lane() { this.tone(240, 380, 0.05, 'triangle', 0.045); }
    hit() { this.tone(190, 80, 0.06, 'sawtooth', 0.05); }
    explode(big = false) {
      this.noise(big ? 0.36 : 0.18, big ? 520 : 900, big ? 0.15 : 0.09);
      this.tone(big ? 120 : 160, 32, big ? 0.32 : 0.16, 'sawtooth', big ? 0.1 : 0.065);
    }
    pickup() {
      this.tone(523, 523, 0.07, 'square', 0.055, 0);
      this.tone(659, 659, 0.07, 'square', 0.055, 0.06);
      this.tone(784, 1046, 0.14, 'square', 0.065, 0.12);
    }
    special() {
      this.tone(330, 660, 0.12, 'sawtooth', 0.075, 0);
      this.tone(440, 880, 0.14, 'square', 0.075, 0.06);
      this.tone(660, 1320, 0.22, 'square', 0.075, 0.12);
      this.noise(0.22, 2200, 0.065, 0.04);
    }
    damage() {
      this.tone(130, 55, 0.18, 'sawtooth', 0.095);
      this.noise(0.14, 650, 0.085);
    }
    crit() {
      this.tone(880, 1320, 0.09, 'square', 0.07, 0);
      this.noise(0.06, 2400, 0.055);
    }

    // -----------------------------------------------------------------------
    // 13 Tweaked MP3 + Procedural Synth Hybrid Cue Methods
    // -----------------------------------------------------------------------
    playDhoomTana() {
      this.playTweakedAudio('dhoomTana', {
        playbackRate: 1.05,
        maxDuration: 4.5,
        fadeOut: 0.45,
        channel: 'voice',
        priority: 2,
        synth: () => {
          this.tone(1100, 420, 0.35, 'sawtooth', 0.06, 0);
          this.noise(0.32, 2800, 0.08, 0);
        },
      });
    }

    playSerialDrama() {
      this.playTweakedAudio('serialDrama', {
        playbackRate: 1.05,
        maxDuration: 2.8,
        fadeOut: 0.35,
        channel: 'voice',
        priority: 3,
        synth: () => {
          this.tone(220, 880, 0.18, 'sawtooth', 0.08, 0);
          this.tone(233, 932, 0.2, 'sawtooth', 0.07, 0.14);
        },
      });
    }

    playVineBoom() {
      this.playTweakedAudio('vineBoom', {
        playbackRate: 1.0,
        eq: { type: 'lowshelf', frequency: 90, gain: 3 },
        channel: 'sfx',
        gain: 0.85,
        synth: () => {
          this.tone(95, 28, 0.25, 'sine', 0.14, 0);
          this.noise(0.12, 320, 0.09, 0);
        },
      });
    }

    playKBCSuspense() {
      this.playTweakedAudio('kbcSuspense', {
        playbackRate: 1.0,
        maxDuration: 4.0,
        fadeOut: 0.6,
        channel: 'voice',
        priority: 2,
        synth: () => {
          this.tone(146.8, 146.8, 0.4, 'triangle', 0.07, 0);
          this.tone(155.6, 155.6, 0.4, 'triangle', 0.07, 0.45);
        },
      });
    }

    playAmbush() {
      this.playTweakedAudio('ambush', {
        playbackRate: 1.25,
        delay: 0.16,
        eq: [
          { type: 'highpass', frequency: 350, Q: 0.9 },
          { type: 'lowpass', frequency: 3200, Q: 0.9 },
        ],
        channel: 'voice',
        priority: 2,
        synth: () => {
          this.tone(392, 392, 0.12, 'sawtooth', 0.08, 0);
          this.tone(493.9, 493.9, 0.12, 'sawtooth', 0.08, 0);
        },
      });
    }

    playAayein() {
      this.playTweakedAudio('aayein', {
        playbackRate: 1.12,
        channel: 'voice',
        priority: 1,
        synth: () => {
          for (let i = 0; i < 4; i++) {
            this.tone(i % 2 === 0 ? 520 : 340, i % 2 === 0 ? 340 : 520, 0.12, 'triangle', 0.06, i * 0.11);
          }
        },
      });
    }

    sparkleChime() {
      // Crisp sparkling arpeggio layered behind Hero power-up voices
      [659.3, 880, 1046.5, 1318.5, 1568].forEach((freq, i) => {
        this.tone(freq, freq * 1.02, 0.085, i % 2 === 0 ? 'triangle' : 'square', 0.052, i * 0.042);
      });
    }

    _nextHeroPowerupKey() {
      const loaded = HERO_POWERUP_VOICES.filter((k) => Boolean(this.buffers[k]));
      const sourcePool = loaded.length >= 2 ? loaded : HERO_POWERUP_VOICES;

      if (this.powerupPoolBag.length === 0) {
        this.powerupPoolBag = sourcePool.slice();
        for (let i = this.powerupPoolBag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = this.powerupPoolBag[i];
          this.powerupPoolBag[i] = this.powerupPoolBag[j];
          this.powerupPoolBag[j] = tmp;
        }
        // Prevent repeating the same voice back-to-back across bag refills
        if (this.powerupPoolBag.length > 1 && this.powerupPoolBag[0] === this.lastPowerupVoice) {
          const swapIdx = 1 + Math.floor(Math.random() * (this.powerupPoolBag.length - 1));
          const tmp = this.powerupPoolBag[0];
          this.powerupPoolBag[0] = this.powerupPoolBag[swapIdx];
          this.powerupPoolBag[swapIdx] = tmp;
        }
      }

      const key = this.powerupPoolBag.shift();
      this.lastPowerupVoice = key;
      return key;
    }

    playHeroPowerupVoice() {
      this.init();
      this.sparkleChime();
      const key = this._nextHeroPowerupKey();
      this.playTweakedAudio(key, {
        playbackRate: 1.08,
        maxDuration: 2.6,
        fadeOut: 0.3,
        channel: 'voice',
        priority: 2,
      });
      return key;
    }

    playRunStart() {
      this.playTweakedAudio('chaliyeShuru', {
        playbackRate: 1.08,
        maxDuration: 2.4,
        fadeOut: 0.3,
        channel: 'voice',
        priority: 2,
        synth: () => {
          [392, 523.3, 659.3].forEach((n, i) => this.tone(n, n, 0.09, 'square', 0.055, i * 0.07));
        },
      });
    }

    playShabash() {
      this.playTweakedAudio('shabashBeta', {
        playbackRate: 1.08,
        maxDuration: 2.4,
        fadeOut: 0.3,
        cooldownMs: 3200,
        channel: 'voice',
        priority: 2,
        synth: () => {
          [523.3, 659.3, 784, 1046.5].forEach((n, i) => this.tone(n, n, 0.1, 'triangle', 0.065, i * 0.065));
        },
      });
    }

    playMoyeMoye() {
      this.playTweakedAudio('moyeMoye', {
        playbackRate: 1.0,
        maxDuration: 4.0,
        fadeOut: 0.45,
        channel: 'voice',
        priority: 3,
        synth: () => {
          [392, 349.2, 311.1, 261.6].forEach((n, i) => this.tone(n, n * 0.92, 0.24, 'triangle', 0.075, i * 0.24));
        },
      });
    }

    playSabChanga() {
      this.playHeroPowerupVoice();
    }

    playTakleef() {
      this.playTweakedAudio('takleef', {
        playbackRate: 1.15,
        channel: 'voice',
        priority: 1,
        cooldownMs: 6000,
        synth: () => {
          this.tone(260, 740, 0.07, 'triangle', 0.08, 0);
        },
      });
    }

    playMegaBlast() {
      this.playTweakedAudio('megaBlast', {
        playbackRate: 1.28,
        channel: 'voice',
        priority: 2,
        cooldownMs: 4000,
        synth: () => {
          this.tone(240, 1400, 0.25, 'sawtooth', 0.08, 0);
          this.noise(0.35, 1600, 0.11, 0.18);
        },
      });
    }

    bossIntro() {
      this.playTweakedAudio('bossIntro', {
        playbackRate: 1.0,
        eq: { type: 'lowshelf', frequency: 120, gain: 4 },
        maxDuration: 9.0,
        fadeOut: 0.8,
        channel: 'voice',
        priority: 3,
        synth: () => {
          this.tone(1850, 620, 0.18, 'square', 0.09, 0);
          this.tone(2420, 880, 0.22, 'sawtooth', 0.07, 0.02);
          this.noise(0.25, 4200, 0.1, 0);
        },
      });
    }

    playBossKO() {
      this.playTweakedAudio('bossKO', {
        playbackRate: 1.08,
        maxDuration: 3.1,
        fadeOut: 0.35,
        channel: 'voice',
        priority: 3,
        synth: () => {
          this.explode(true);
          setTimeout(() => this.explode(true), 240);
          setTimeout(() => this.explode(true), 520);
        },
      });
    }

    waveClear() {
      this.playTweakedAudio('shabashBeta', {
        playbackRate: 1.08,
        maxDuration: 2.5,
        fadeOut: 0.35,
        channel: 'voice',
        priority: 2,
        synth: () => {
          [440, 554, 659, 880].forEach((n, i) => this.tone(n, n, 0.12, 'square', 0.06, i * 0.09));
        },
      });
    }

    victory() {
      this.playTweakedAudio('victory', {
        playbackRate: 1.10,
        slapbackMs: 90,
        channel: 'voice',
        priority: 3,
        synth: () => {
          const notes = [523, 659, 784, 1046, 784, 1046];
          const times = [0, 0.11, 0.22, 0.33, 0.52, 0.66];
          notes.forEach((n, i) => this.tone(n, n, i === 5 ? 0.35 : 0.11, 'square', 0.07, times[i]));
        },
      });
    }

    playMajaAayaEscape() {
      this.playTweakedAudio('majaAaya', {
        playbackRate: 1.15,
        maxDuration: 2.2,
        fadeOut: 0.25,
        channel: 'voice',
        priority: 2,
        synth: () => {
          this.tone(920, 380, 0.28, 'sawtooth', 0.06, 0);
          this.noise(0.26, 2600, 0.07, 0);
        },
      });
    }

    playMajaAayaDefeat() {
      this.playTweakedAudio('majaAaya', {
        playbackRate: 1.08,
        channel: 'voice',
        priority: 3,
        synth: () => {
          [392, 349.2, 329.6, 261.6].forEach((n, i) => {
            this.tone(n, n * 0.94, 0.24, 'triangle', 0.08, i * 0.22);
          });
        },
      });
    }

    testNext() {
      const demos = [
        ['Chaliye Shuru', () => this.playRunStart()],
        ['Mody Powerup Pool', () => this.playHeroPowerupVoice()],
        ['Shabash Beta', () => this.playShabash()],
        ['Moye Moye', () => this.playMoyeMoye()],
        ['Dhoom Tana', () => this.playDhoomTana()],
        ['Serial Drama', () => this.playSerialDrama()],
        ['Vine Boom', () => this.playVineBoom()],
        ['KBC Suspense', () => this.playKBCSuspense()],
        ['Ambush (Aloo)', () => this.playAmbush()],
        ['Aayein!', () => this.playAayein()],
        ['Takleef Hai Bhai', () => this.playTakleef()],
        ['Mega Blast', () => this.playMegaBlast()],
        ['Boss Intro', () => this.bossIntro()],
        ['Boss KO', () => this.playBossKO()],
        ['Victory (Waah)', () => this.victory()],
        ['Maja Aaya', () => this.playMajaAayaEscape()],
      ];
      const [label, fn] = demos[this.testIdx % demos.length];
      this.testIdx++;
      fn();
      return label;
    }
  }

  window.AUDIO_FILES = AUDIO_FILES;
  window.HERO_POWERUP_VOICES = HERO_POWERUP_VOICES;
  window.AudioManager = AudioManager;
  window.sfx = new AudioManager();
})();
