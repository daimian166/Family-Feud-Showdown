(function (global) {
  'use strict';

  const SOUND_URLS = {
    intro: '/sounds/' + encodeURIComponent('Family Feud 2010 Present Opening Theme.mp3'),
    bed: '/sounds/' + encodeURIComponent('Jeopardy Theme thinking song.mp3'),
    win: '/sounds/' + encodeURIComponent('fast-money-round-win-family-feud.mp3'),
    buzz: '/sounds/' + encodeURIComponent('family-feud-buzzer.mp3'),
    correct: '/sounds/' + encodeURIComponent('family-feud-Ding-good-answer.mp3'),
    wrong: '/sounds/' + encodeURIComponent('The Family Feud Wrong Buzzer.mp3'),
    fm_ding: '/sounds/' + encodeURIComponent('Ding Fast Money.mp3'),
    fm_duplicate: '/sounds/' + encodeURIComponent('Try Again.mp3'),
    fm_reveal: '/sounds/' + encodeURIComponent('fast-money-reveal.mp3'),
    courage_crisis: '/sounds/' + encodeURIComponent('courage-crisis-theme_OKGfp4H.mp3'),
    courage_bald: '/sounds/' + encodeURIComponent('courage-you-sir-are-bald.mp3'),
    courage_gibberish: '/sounds/' + encodeURIComponent('courage-gibberish.mp3')
  };

  // Measured active-RMS loudness normalization (~ -21.5 dBFS target across all cues)
  const SOUND_GAINS = {
    intro: 1.0,
    bed: 0.85,
    win: 1.0,
    buzz: 0.97,
    correct: 0.52,
    wrong: 1.0,
    fm_ding: 0.98,
    fm_duplicate: 0.27,
    fm_reveal: 1.0,
    courage_crisis: 0.98,
    courage_bald: 0.73,
    courage_gibberish: 1.0
  };

  // Fun SFX clips play exclusively (one at a time — starting a new one stops any currently playing Fun SFX)
  const FUN_SFX_KEYS = new Set(['courage_crisis', 'courage_bald', 'courage_gibberish']);

  class ShowAudio {
    constructor() {
      let savedMute = false;
      let savedVol = 0.7;
      try {
        savedMute = localStorage.getItem('ss_tv_muted') === '1';
        const rawVol = localStorage.getItem('ss_tv_vol');
        if (rawVol !== null && !Number.isNaN(Number(rawVol))) {
          savedVol = Math.max(0, Math.min(1, Number(rawVol)));
        }
      } catch {}
      this.muted = savedMute;
      this.volume = savedVol;
      this.unlocked = false;
      this.ctx = null;
      this.musicPlayer = null;
      this.musicMode = null;
      this.musicStopTimer = null;
      this.musicDuckFactor = 1.0;
      this._duckRaf = null;
      this.activeEffects = new Set();
      this.funSfxPlayer = null;
      this.preloaded = {};
      this.onStatus = null;

      // Preload small SFX eagerly for zero-latency dings/buzzers; lazy-metadata music tracks so initial load is instant
      const eagerKeys = new Set(['buzz', 'correct', 'wrong', 'fm_ding', 'fm_duplicate']);
      for (const [key, url] of Object.entries(SOUND_URLS)) {
        const a = new Audio();
        a.preload = eagerKeys.has(key) ? 'auto' : 'metadata';
        a.src = url;
        this.preloaded[key] = a;
      }
    }

    ensureContext() {
      if (this.muted) return null;
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return null;
      if (!this.ctx) this.ctx = new AC();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    }

    isUnlocked() {
      return this.unlocked || (this.ctx && this.ctx.state === 'running');
    }

    unlock() {
      this.unlocked = true;
      if (this.muted) return Promise.resolve(true);
      const a = this.ensureContext();
      if (a && a.state === 'suspended') {
        return a.resume().then(() => true).catch(() => true);
      }
      return Promise.resolve(true);
    }

    effectiveVolume(key, isMusic = false) {
      const gain = SOUND_GAINS[key] ?? 1.0;
      const duck = isMusic ? this.musicDuckFactor : 1.0;
      return Math.max(0, Math.min(1, this.volume * gain * duck));
    }

    rampMusicDuck(targetFactor, durationMs = 260) {
      if (this._duckRaf) {
        cancelAnimationFrame(this._duckRaf);
        this._duckRaf = null;
      }
      const startFactor = this.musicDuckFactor;
      const clampedTarget = Math.max(0.05, Math.min(1.0, targetFactor));
      if (Math.abs(startFactor - clampedTarget) < 0.005 || durationMs <= 0) {
        this.musicDuckFactor = clampedTarget;
        if (this.musicPlayer) this.musicPlayer.volume = this.effectiveVolume(this.musicMode, true);
        return;
      }
      const startTime = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - startTime) / durationMs);
        const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        this.musicDuckFactor = startFactor + (clampedTarget - startFactor) * eased;
        if (this.musicPlayer) this.musicPlayer.volume = this.effectiveVolume(this.musicMode, true);
        if (t < 1) {
          this._duckRaf = requestAnimationFrame(step);
        } else {
          this._duckRaf = null;
        }
      };
      this._duckRaf = requestAnimationFrame(step);
    }

    setVolume(val) {
      this.volume = Math.max(0, Math.min(1, val));
      try { localStorage.setItem('ss_tv_vol', String(this.volume)); } catch {}
      if (this.musicPlayer) this.musicPlayer.volume = this.effectiveVolume(this.musicMode, true);
      for (const p of this.activeEffects) p.volume = this.effectiveVolume(p._soundKey);
    }

    setMuted(m) {
      this.muted = !!m;
      try { localStorage.setItem('ss_tv_muted', this.muted ? '1' : '0'); } catch {}
      if (this.muted) {
        this.stopMusic();
        this.stopEffects();
        if (this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => {});
        }
      }
    }

    stopFunSfx(keepDuck = false) {
      if (this.funSfxPlayer) {
        this.funSfxPlayer.pause();
        try { this.funSfxPlayer.currentTime = 0; } catch {}
        this.activeEffects.delete(this.funSfxPlayer);
        this.funSfxPlayer = null;
      }
      if (!keepDuck) this.rampMusicDuck(1.0, 460);
    }

    stopEffects() {
      this.funSfxPlayer = null;
      this.rampMusicDuck(1.0, 320);
      for (const p of this.activeEffects) {
        p.pause();
        try { p.currentTime = 0; } catch {}
      }
      this.activeEffects.clear();
    }

    stopMusic() {
      if (this.musicStopTimer) {
        clearTimeout(this.musicStopTimer);
        this.musicStopTimer = null;
      }
      if (this.musicPlayer) {
        this.musicPlayer.pause();
        try { this.musicPlayer.currentTime = 0; } catch {}
      }
      this.musicMode = null;
      if (this.onStatus) this.onStatus(false);
    }

    playTrack(key, loop = false) {
      if (this.muted || !SOUND_URLS[key]) return;
      this.stopMusic();
      if (!this.musicPlayer) {
        this.musicPlayer = new Audio();
        this.musicPlayer.addEventListener('ended', () => {
          if (!this.musicPlayer.loop) {
            this.musicMode = null;
            if (this.onStatus) this.onStatus(false);
          }
        });
      }
      this.musicPlayer.src = SOUND_URLS[key];
      this.musicPlayer.loop = loop;
      this.musicPlayer.volume = this.effectiveVolume(key, true);
      this.musicMode = key;
      if (this.onStatus) this.onStatus(true);
      this.musicPlayer.play().catch(() => {
        this.musicMode = null;
        if (this.onStatus) this.onStatus(false);
      });
    }

    playIntro() {
      this.playTrack('intro', false);
    }

    playIntroBumper(seconds = 5) {
      if (this.muted) return;
      this.playTrack('intro', false);
      if (this.musicStopTimer) clearTimeout(this.musicStopTimer);
      this.musicStopTimer = setTimeout(() => {
        this.musicStopTimer = null;
        if (this.musicMode === 'intro') this.stopMusic();
      }, Math.max(1, Number(seconds) || 5) * 1000);
    }

    startBed() {
      this.playTrack('bed', true);
    }

    playVictory() {
      this.playTrack('win', false);
    }

    playTick() {
      const a = this.ensureContext();
      if (!a) return;
      const t = a.currentTime + 0.005;
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(820, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, this.volume * 0.09), t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      o.connect(g);
      g.connect(a.destination);
      o.start(t);
      o.stop(t + 0.065);
    }

    playFastMoneyRevealSynth() {
      const a = this.ensureContext();
      if (!a) return;
      const now = a.currentTime + 0.005;
      // Classic rapid digital LCD sweep (fallback until custom fast-money-reveal.mp3 is added)
      const freqs = [520, 660, 784, 988];
      freqs.forEach((f, idx) => {
        const t = now + idx * 0.045;
        const o = a.createOscillator();
        const g = a.createGain();
        o.type = 'triangle';
        o.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(Math.max(0.001, this.volume * 0.16), t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
        o.connect(g);
        g.connect(a.destination);
        o.start(t);
        o.stop(t + 0.065);
      });
    }

    playFX(kind) {
      if (this.muted) return;
      if (kind === 'tick') {
        this.playTick();
        return;
      }
      if (kind === 'win') {
        this.playVictory();
        return;
      }
      const lookupKind = kind === 'fm_zero' ? 'wrong' : kind;
      const url = SOUND_URLS[lookupKind];
      if (!url) return;
      const isFunSfx = FUN_SFX_KEYS.has(lookupKind);
      if (isFunSfx) {
        this.stopFunSfx(true);
        this.rampMusicDuck(0.2, 160);
      }
      // Clone/instantiate so overlapping game cues (buzzers/dings/strikes) play cleanly over background music;
      // Fun SFX clips are exclusive so only one plays at a time and smoothly auto-duck background music.
      const player = new Audio(url);
      player._soundKey = lookupKind;
      player.volume = this.effectiveVolume(lookupKind);
      this.activeEffects.add(player);
      if (isFunSfx) this.funSfxPlayer = player;
      const cleanup = () => {
        this.activeEffects.delete(player);
        if (this.funSfxPlayer === player) {
          this.funSfxPlayer = null;
          this.rampMusicDuck(1.0, 480);
        }
      };
      const onErr = () => {
        cleanup();
        if (lookupKind === 'fm_reveal') this.playFastMoneyRevealSynth();
      };
      player.addEventListener('ended', cleanup, { once: true });
      player.addEventListener('error', onErr, { once: true });
      player.play().catch(onErr);
    }
  }

  global.ShowAudio = ShowAudio;
})(window);
