'use strict';

/* ============================================================
   Shared by the 2D and 3D games (load after extras.js):
   - Music: background tunes made with WebAudio, a different tune
     every level (and a special one for bosses), on/off button
   - Daily: a daily gift of points, bigger every day in a row
   - Progress: remembers the level + upgrades so you can continue
   ============================================================ */

// ---------- background music ----------
const Music = {
  KEY: 'rs_music',
  ctx: null, master: null, timer: null,
  track: null, wanted: null, step: 0, nextTime: 0,

  get on() { return safeGet(this.KEY, true) !== false; },

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },

  // scales (semitones) and moods for each kind of tune
  MOODS: {
    menu:    { bpm: 112, root: 60, scale: [0, 2, 4, 7, 9], drums: 1 },
    world1:  { bpm: 124, root: 62, scale: [0, 2, 4, 7, 9], drums: 2 },
    world2:  { bpm: 132, root: 57, scale: [0, 3, 5, 7, 10], drums: 2 },
    world3:  { bpm: 138, root: 59, scale: [0, 2, 3, 5, 7, 8, 10], drums: 2 },
    boss:    { bpm: 150, root: 55, scale: [0, 1, 3, 5, 7, 8, 10], drums: 3 },
    pvp:     { bpm: 144, root: 64, scale: [0, 2, 4, 5, 7, 9, 11], drums: 3 },
    victory: { bpm: 120, root: 67, scale: [0, 2, 4, 7, 9], drums: 1 },
  },

  // a tune = mood + seed; the seed makes every level's melody different
  build(mood, seed) {
    const m = this.MOODS[mood] || this.MOODS.menu;
    let s = (seed * 9301 + 49297) % 233280 || 1;
    const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
    const note = deg => m.root + m.scale[((deg % m.scale.length) + m.scale.length) % m.scale.length] + 12 * Math.floor(deg / m.scale.length);
    // 4 bars x 8 steps; chord roots move every bar
    const prog = [0, Math.floor(rnd() * 3) + 2, Math.floor(rnd() * 2) + 3, 1];
    const melody = [], bass = [];
    let deg = 4;
    for (let bar = 0; bar < 4; bar++) {
      for (let i = 0; i < 8; i++) {
        bass.push(i % 2 === 0 ? note(prog[bar] - m.scale.length) - 12 : null);
        const rest = rnd() < (i % 2 ? 0.45 : 0.15);
        deg += Math.floor(rnd() * 5) - 2;
        deg = Math.max(2, Math.min(m.scale.length * 2 + 2, deg));
        melody.push(rest ? null : note(deg));
      }
    }
    return { mood, bpm: m.bpm + (seed % 4) * 3, drums: m.drums, melody, bass, steps: 32 };
  },

  play(mood, seed) {
    const key = `${mood}:${seed || 0}`;
    this.wanted = { mood, seed: seed || 0, key };
    if (!this.on) return;
    if (this.track && this.track.key === key) return;
    if (!this.ensure()) return;
    this.track = Object.assign(this.build(mood, seed || 0), { key });
    this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.08;
    if (!this.timer) this.timer = setInterval(() => this.tick(), 40);
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.track = null;
  },

  toggle() {
    const next = !this.on;
    safeSet(this.KEY, next);
    if (next && this.wanted) { this.track = null; this.play(this.wanted.mood, this.wanted.seed); }
    if (!next) this.stop();
    this.refreshButton();
  },

  tick() {
    const t = this.track;
    if (!t || !this.ctx) return;
    const stepDur = 60 / t.bpm / 2;
    while (this.nextTime < this.ctx.currentTime + 0.15) {
      const i = this.step % t.steps;
      const at = this.nextTime;
      if (t.melody[i] != null) this.voice(t.melody[i], at, stepDur * 0.9, 'square', 0.05);
      if (t.bass[i] != null) this.voice(t.bass[i], at, stepDur * 1.8, 'triangle', 0.11);
      if (t.drums >= 1 && i % 4 === 0) this.kick(at);
      if (t.drums >= 2 && i % 2 === 1) this.hat(at, 0.025);
      if (t.drums >= 3 && i % 8 === 4) this.hat(at, 0.07, 0.12);
      this.nextTime += stepDur;
      this.step++;
    }
  },

  voice(midi, at, dur, type, vol) {
    const c = this.ctx;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(this.master);
    o.start(at); o.stop(at + dur + 0.02);
  },
  kick(at) {
    const c = this.ctx;
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(140, at);
    o.frequency.exponentialRampToValueAtTime(40, at + 0.12);
    g.gain.setValueAtTime(0.22, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
    o.connect(g).connect(this.master);
    o.start(at); o.stop(at + 0.16);
  },
  hat(at, vol, len) {
    const c = this.ctx;
    const dur = len || 0.04;
    if (!this.noiseBuf) {
      this.noiseBuf = c.createBuffer(1, c.sampleRate * 0.2, c.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
    src.buffer = this.noiseBuf;
    f.type = 'highpass'; f.frequency.value = 6000;
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(at); src.stop(at + dur + 0.01);
  },

  // music for a campaign level: bosses get the boss tune, others their world's
  forLevel(level, index) {
    if (!level) return;
    if (level.boss || level.final) this.play('boss', index);
    else this.play('world' + (level.world || 1), index);
  },

  refreshButton() {
    const b = document.getElementById('musicBtn');
    if (b) { b.textContent = this.on ? '🎵' : '🔇'; b.title = this.on ? 'כיבוי מוזיקה' : 'הדלקת מוזיקה'; b.classList.toggle('off', !this.on); }
  },
};

// ---------- daily gift ----------
const Daily = {
  KEY: 'rs_daily',
  // Shabbat is respected: no gift on Saturday, and skipping it never breaks the streak
  key(d) { return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; },
  today() { return this.key(new Date()); },
  daysAgo(n) { return this.key(new Date(Date.now() - n * 864e5)); },
  isShabbat() { return new Date().getDay() === 6; },
  state() { const s = safeGet(this.KEY, {}); return s && typeof s === 'object' ? s : {}; },
  available() { return !this.isShabbat() && this.state().last !== this.today(); },
  // streak 1..7: day 1 = 30 points, then +20 per day in a row (on Sunday, Friday counts as "yesterday")
  nextStreak() {
    const s = this.state();
    const prev = new Date().getDay() === 0 ? [this.daysAgo(1), this.daysAgo(2)] : [this.daysAgo(1)];
    return prev.includes(s.last) ? Math.min(7, (s.streak || 0) + 1) : 1;
  },
  amount(streak) { return 30 + (streak - 1) * 20; },

  show() {
    if (!this.available()) return;
    const streak = this.nextStreak();
    const el = document.getElementById('dailyScreen');
    el.querySelector('.daily-amount').textContent = `+${this.amount(streak)}`;
    el.querySelector('.daily-streak').textContent = streak > 1 ? `${streak} ימים ברצף! 🔥` : 'יום ראשון ברצף';
    const days = el.querySelector('.daily-days');
    days.innerHTML = '';
    for (let i = 1; i <= 7; i++) {
      const d = document.createElement('div');
      d.className = 'daily-day' + (i < streak ? ' done' : i === streak ? ' now' : '');
      d.innerHTML = `<b>יום ${i}</b><span>${this.amount(i)} 💰</span>`;
      days.appendChild(d);
    }
    el.classList.remove('hidden');
  },

  claim() {
    if (!this.available()) return;
    const streak = this.nextStreak();
    safeSet(this.KEY, { last: this.today(), streak });
    Points.add(this.amount(streak));
    document.getElementById('dailyScreen').classList.add('hidden');
    if (typeof Shop !== 'undefined' && Shop.refresh) Shop.refresh();
  },
};

// ---------- saved progress (continue where you stopped) ----------
const Progress = {
  key(mode) { return 'rs_progress_' + mode; },
  get(mode) {
    const p = safeGet(this.key(mode), null);
    return p && p.level > 1 ? p : null;
  },
  // called when a level starts: level number + the upgrades the robot had then
  save(mode, level, log, score) { safeSet(this.key(mode), { level, log: (log || []).slice(), score: score || 0 }); },
  clear(mode) { try { localStorage.removeItem(this.key(mode)); } catch (e) { /* ignore */ } },

  // the "continue from level X" button on the start screen
  mount(mode, onContinue) {
    const btn = document.getElementById('continueBtn');
    if (!btn) return;
    btn.onclick = () => { const p = this.get(mode); if (p) onContinue(p); };
    this.refresh(mode);
  },
  refresh(mode) {
    const btn = document.getElementById('continueBtn');
    if (!btn) return;
    const p = this.get(mode);
    btn.classList.toggle('hidden', !p);
    if (p) btn.textContent = `▶ המשך משלב ${p.level}`;
  },
};

// ---------- shared screens + buttons ----------
(function injectFeatureScreens() {
  const app = document.getElementById('app');
  app.insertAdjacentHTML('beforeend', `
  <button id="musicBtn" class="music-btn" title="מוזיקה">🎵</button>
  <div id="dailyScreen" class="overlay daily hidden">
    <div class="panel">
      <div class="gift">🎁</div>
      <h2 class="win">פרס יומי!</h2>
      <p class="daily-streak subtitle"></p>
      <div class="daily-amount"></div>
      <p class="subtitle">נקודות 💰 לקנות צבעים, כובעים ושובלים בהאנגר</p>
      <div class="daily-days"></div>
      <button id="dailyBtn" class="btn">לקחת את הפרס!</button>
      <p class="hint small">חוזרים כל יום — הפרס גדל בכל יום ברצף. בשבת אין פרס, והרצף לא נשבר 🕯️</p>
    </div>
  </div>`);
  const start = document.getElementById('startBtn');
  if (start) start.insertAdjacentHTML('beforebegin', '<button id="continueBtn" class="btn continue-btn hidden"></button><br>');
  document.getElementById('musicBtn').onclick = e => { e.currentTarget.blur(); Music.toggle(); };
  document.getElementById('dailyBtn').onclick = () => { Daily.claim(); Music.play('menu', 0); };
  Music.refreshButton();
  // browsers allow sound only after the first tap/click: start the menu tune then
  const firstTouch = () => {
    window.removeEventListener('pointerdown', firstTouch, true);
    window.removeEventListener('keydown', firstTouch, true);
    if (!Music.wanted) Music.play('menu', 0);
  };
  window.addEventListener('pointerdown', firstTouch, true);
  window.addEventListener('keydown', firstTouch, true);
  setTimeout(() => Daily.show(), 400);
  if (typeof Fun !== 'undefined') Fun.decorateScreens();
})();
