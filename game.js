'use strict';

/* ============================================================
   ROGUE STEEL — top-down arcade robot combat.
   Score-based wave survival with skill-based movement/aim/heat.
   Pick a robot + color in the hangar, choose one upgrade after each wave.
   ============================================================ */

// ---------- utility ----------
const TAU = Math.PI * 2;
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function rand(a, b) { return a + Math.random() * (b - a); }
function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function angleTo(ax, ay, bx, by) { return Math.atan2(by - ay, bx - ax); }
function lerp(a, b, t) { return a + (b - a) * t; }

function circleRectCollide(cx, cy, cr, rx, ry, rw, rh) {
  const nx = clamp(cx, rx, rx + rw);
  const ny = clamp(cy, ry, ry + rh);
  const dx = cx - nx, dy = cy - ny;
  return (dx * dx + dy * dy) < cr * cr;
}

// resolve a circle out of a rect (push out along shortest axis)
function resolveCircleRect(entity, rx, ry, rw, rh) {
  const cx = entity.x, cy = entity.y, cr = entity.r;
  const nx = clamp(cx, rx, rx + rw);
  const ny = clamp(cy, ry, ry + rh);
  let dx = cx - nx, dy = cy - ny;
  let d = Math.hypot(dx, dy);
  if (d === 0) { dx = 1; dy = 0; d = 1; }
  if (d < cr) {
    const push = cr - d;
    entity.x += (dx / d) * push;
    entity.y += (dy / d) * push;
  }
}

// ---------- audio (synthesized, no external assets) ----------
const Audio_ = {
  ctx: null,
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  tone(freq, dur, type, vol, sweepTo) {
    try {
      const ctx = this.ensure();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      if (sweepTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, sweepTo), ctx.currentTime + dur);
      gain.gain.setValueAtTime(vol || 0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + dur);
    } catch (e) { /* audio not available */ }
  },
  noise(dur, vol) {
    try {
      const ctx = this.ensure();
      const bufSize = ctx.sampleRate * dur;
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufSize);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(vol || 0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      src.connect(gain).connect(ctx.destination);
      src.start();
    } catch (e) { /* audio not available */ }
  },
  shoot() { this.tone(rand(760, 840), 0.08, 'sawtooth', 0.06, 220); },
  missile() { this.tone(260, 0.25, 'triangle', 0.1, 520); this.noise(0.15, 0.06); },
  slash() { this.noise(0.1, 0.1); this.tone(520, 0.1, 'square', 0.06, 180); },
  shockwave() { this.tone(70, 0.5, 'sine', 0.25, 30); this.noise(0.4, 0.18); },
  enemyShoot() { this.tone(rand(300, 360), 0.1, 'square', 0.05, 120); },
  hit() { this.noise(0.08, 0.12); },
  explosion() { this.noise(0.35, 0.28); this.tone(90, 0.3, 'sine', 0.15, 30); },
  dash() { this.tone(200, 0.15, 'sine', 0.1, 500); },
  powerup() { this.tone(500, 0.12, 'triangle', 0.12, 900); },
  overheat() { this.tone(140, 0.4, 'sawtooth', 0.1, 60); },
  playerHit() { this.tone(160, 0.18, 'square', 0.14, 70); },
  gameOver() { this.tone(220, 0.6, 'sawtooth', 0.15, 40); },
};

// ---------- input ----------
// Keyboard-only: arrows move, one key per attack. On-screen attack buttons
// feed the same codes through `virtual` so touch/mouse users can play too.
const Input = {
  keys: new Set(),
  virtual: new Set(),
  init() {
    window.addEventListener('keydown', e => {
      if (isTyping(e)) return;
      this.keys.add(e.code);
      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','Slash','Quote'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.virtual.clear(); });
    for (const btn of document.querySelectorAll('[data-code]')) {
      const code = btn.dataset.code;
      const release = () => this.virtual.delete(code);
      btn.addEventListener('pointerdown', e => { e.preventDefault(); this.virtual.add(code); });
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointerleave', release);
      btn.addEventListener('pointercancel', release);
    }
  },
  down(code) { return this.keys.has(code) || this.virtual.has(code); },
};

// ---------- particles ----------
class Particle {
  constructor(x, y, vx, vy, life, color, size) {
    this.x = x; this.y = y; this.vx = vx; this.vy = vy;
    this.life = life; this.maxLife = life;
    this.color = Math.random() < 0.45 ? Fun.pick(Fun.PALETTE) : color; this.size = size;
    this.kind = Fun.confettiShape(); this.rot = rand(0, TAU); this.spin = rand(-8, 8);
  }
  update(dt) {
    this.x += this.vx * dt; this.y += this.vy * dt;
    this.vx *= 0.94; this.vy *= 0.94;
    this.life -= dt;
    return this.life > 0;
  }
  draw(ctx) {
    const t = clamp(this.life / this.maxLife, 0, 1);
    this.rot += this.spin * 0.016;
    if (this.kind === 'circle') {
      ctx.globalAlpha = t;
      ctx.fillStyle = this.color;
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.size * t, 0, TAU);
      ctx.fill();
    } else {
      Fun.drawShape(ctx, this.kind, this.x, this.y, this.size * t * 1.4, this.color, this.rot, t);
    }
    ctx.globalAlpha = 1;
  }
}

function burst(game, x, y, color, count, speed, life) {
  for (let i = 0; i < count; i++) {
    const a = rand(0, TAU);
    const s = rand(speed * 0.3, speed);
    game.particles.push(new Particle(x, y, Math.cos(a) * s, Math.sin(a) * s, rand(life * 0.5, life), color, rand(2, 4)));
  }
}

// ---------- bullets ----------
class Bullet {
  constructor(x, y, angle, speed, dmg, owner, color, radius) {
    this.x = x; this.y = y;
    this.vx = Math.cos(angle) * speed;
    this.vy = Math.sin(angle) * speed;
    this.dmg = dmg; this.owner = owner; // 'player' | 'enemy'
    this.color = color || (owner === 'player' ? '#4ff3ff' : '#ff5b4d');
    this.r = radius || 4;
    this.dead = false;
    this.trail = [];
  }
  update(dt, game) {
    this.trail.push({ x: this.x, y: this.y });
    if (this.trail.length > 4) this.trail.shift();
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    if (this.x < -20 || this.x > game.W + 20 || this.y < -20 || this.y > game.H + 20) this.dead = true;
    for (const o of game.obstacles) {
      if (o.dead) continue;
      if (circleRectCollide(this.x, this.y, this.r, o.x, o.y, o.w, o.h)) {
        this.dead = true;
        if (o.breakable && !(this instanceof Missile)) o.hit(this.dmg, game);
        break;
      }
    }
  }
  draw(ctx) {
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.r;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.5;
    if (this.trail.length > 1) {
      ctx.beginPath();
      ctx.moveTo(this.trail[0].x, this.trail[0].y);
      for (const p of this.trail) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.color;
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.r, 0, TAU);
    ctx.fill();
    ctx.shadowColor = this.color;
    ctx.shadowBlur = 8;
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

// homing rocket: steers toward the nearest enemy and explodes on impact
class Missile extends Bullet {
  constructor(x, y, angle) {
    super(x, y, angle, 360, 40, 'player', '#ffd447', 6);
    this.angle = angle;
    this.blast = 75;
    this.turnRate = 4.2;
    this.life = 2.6;
  }
  update(dt, game) {
    let target = null, best = Infinity;
    for (const e of game.enemies) {
      const d = dist(this.x, this.y, e.x, e.y);
      if (!e.dead && d < best) { best = d; target = e; }
    }
    if (target) {
      let diff = angleTo(this.x, this.y, target.x, target.y) - this.angle;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.angle += clamp(diff, -this.turnRate * dt, this.turnRate * dt);
    }
    const speed = Math.hypot(this.vx, this.vy) + 260 * dt;
    this.vx = Math.cos(this.angle) * speed;
    this.vy = Math.sin(this.angle) * speed;
    game.particles.push(new Particle(this.x, this.y, rand(-20, 20), rand(-20, 20), 0.35, '#8a8f99', rand(2, 4)));
    super.update(dt, game);
    this.life -= dt;
    if (this.life <= 0) this.dead = true;
    if (this.dead) this.explode(game);
  }
  explode(game) {
    if (this.exploded) return;
    this.exploded = true;
    this.dead = true;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const d = dist(this.x, this.y, e.x, e.y);
      if (d < this.blast + e.r) {
        e.takeDamage(this.dmg * (d < e.r + this.r ? 1 : 0.6), game);
        const a = angleTo(this.x, this.y, e.x, e.y);
        e.knockX += Math.cos(a) * 260;
        e.knockY += Math.sin(a) * 260;
      }
    }
    hitWallsInRadius(game, this.x, this.y, this.blast, this.dmg);
    Audio_.explosion();
    burst(game, this.x, this.y, '#ffd447', 22, 240, 0.5);
    game.effects.push({ kind: 'ring', x: this.x, y: this.y, r0: 10, r1: this.blast, life: 0.3, maxLife: 0.3, color: '255,212,71' });
    game.shake = Math.min(18, game.shake + 6);
  }
  draw(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.angle);
    ctx.fillStyle = '#ffd447';
    ctx.shadowColor = '#ffd447';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(10, 0);
    ctx.lineTo(-6, 5);
    ctx.lineTo(-6, -5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ff8f3d';
    ctx.fillRect(-10, -2, 4, 4);
    ctx.restore();
  }
}

// one entry per attack: key, cooldown (seconds), HUD element id
const ATTACKS = {
  laser:   { code: 'KeyZ' },
  missile: { code: 'KeyX', cooldown: 1.1 },
  melee:   { code: 'KeyC', cooldown: 0.55 },
  shock:   { code: 'KeyV', cooldown: 7 },
};

// keys for one player, and for each side in the 2-player battle
const CONTROLS = {
  solo: { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
          laser: ['KeyZ'], missile: ['KeyX'], melee: ['KeyC'], shock: ['KeyV'], dash: ['ShiftLeft', 'ShiftRight'] },
  p1:   { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'],
          laser: ['KeyF'], missile: ['KeyG'], melee: ['KeyH'], shock: ['KeyT'], dash: ['KeyQ'] },
  p2:   { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
          laser: ['Slash', 'Numpad1'], missile: ['Period', 'Numpad2'], melee: ['Comma', 'Numpad3'], shock: ['KeyM', 'Numpad4'], dash: ['ShiftRight', 'Numpad0'] },
};

// ---------- power-ups ----------
const POWERUP_TYPES = {
  health: { color: '#4fe07d', symbol: '+' },
  overdrive: { color: '#ffd447', symbol: '⚡' },
  shield: { color: '#4ff3ff', symbol: '◈' },
};

class PowerUp {
  constructor(x, y, type) {
    this.x = x; this.y = y; this.type = type; this.r = 12;
    this.life = 9; this.bob = rand(0, TAU); this.dead = false;
  }
  update(dt) {
    this.life -= dt;
    this.bob += dt * 4;
    if (this.life <= 0) this.dead = true;
  }
  draw(ctx) {
    const def = POWERUP_TYPES[this.type];
    const y = this.y + Math.sin(this.bob) * 4;
    ctx.save();
    ctx.translate(this.x, y);
    if (this.life < 3) ctx.globalAlpha = 0.4 + 0.4 * Math.abs(Math.sin(this.life * 8));
    ctx.strokeStyle = def.color;
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, this.r, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.shadowColor = def.color;
    ctx.shadowBlur = 10;
    ctx.fillStyle = def.color;
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(def.symbol, 0, 1);
    ctx.restore();
  }
}

// ---------- obstacles ----------
class Obstacle {
  constructor(x, y, w, h, breakable) {
    this.x = x; this.y = y; this.w = w; this.h = h;
    this.breakable = !!breakable;
    this.hp = this.maxHp = 55;
    this.flash = 0;
  }
  // breakable walls crack and then shatter
  hit(dmg, game) {
    if (!this.breakable || this.dead) return;
    this.hp -= dmg;
    this.flash = 0.08;
    if (this.hp <= 0) {
      this.dead = true;
      const cx = this.x + this.w / 2, cy = this.y + this.h / 2;
      burst(game, cx, cy, '#ffb347', 26, 220, 0.6);
      Audio_.explosion();
      game.shake = Math.min(14, game.shake + 4);
      if (Math.random() < 0.35 && game.powerups) game.powerups.push(new PowerUp(cx, cy, pick(['health', 'overdrive', 'shield'])));
    }
  }
  draw(ctx) {
    if (!this.breakable) { Fun.drawObstacle(ctx, this); return; }
    // colorful bricks, more cracks as the wall gets hit
    ctx.save();
    const rows = Math.max(1, Math.round(this.h / 14)), bh = this.h / rows;
    const cols = ['#ff8fab', '#ffc6ff', '#bde0fe', '#caffbf', '#fdffb6', '#ffd6a5'];
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? 12 : 0;
      for (let x = -off, i = 0; x < this.w; x += 24, i++) {
        const bx = Math.max(0, x), bw = Math.min(24, this.w - bx, x + 24 - bx);
        if (bw <= 0) continue;
        ctx.fillStyle = this.flash > 0 ? '#ffffff' : cols[(r * 3 + i) % cols.length];
        ctx.fillRect(this.x + bx + 1, this.y + r * bh + 1, bw - 2, bh - 2);
      }
    }
    ctx.strokeStyle = '#7a3e9d';
    ctx.lineWidth = 2;
    ctx.strokeRect(this.x, this.y, this.w, this.h);
    const dmg = 1 - this.hp / this.maxHp;
    if (dmg > 0.2) {
      ctx.strokeStyle = 'rgba(60,20,80,0.8)';
      ctx.lineWidth = 2;
      const n = Math.ceil(dmg * 4);
      for (let k = 0; k < n; k++) {
        const sx = this.x + this.w * ((k * 0.37 + 0.15) % 1), sy = this.y + this.h * ((k * 0.61 + 0.2) % 1);
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + 8, sy + 6); ctx.lineTo(sx + 4, sy + 13); ctx.lineTo(sx + 11, sy + 18); ctx.stroke();
      }
    }
    ctx.restore();
    this.flash = Math.max(0, this.flash - 0.016);
  }
}

function hitWallsInRadius(game, x, y, radius, dmg) {
  for (const o of game.obstacles) {
    if (!o.breakable || o.dead) continue;
    const nx = clamp(x, o.x, o.x + o.w), ny = clamp(y, o.y, o.y + o.h);
    if (dist(x, y, nx, ny) < radius) o.hit(dmg, game);
  }
}

// ---------- lava pools: hot! standing in them hurts ----------
function drawLava(ctx, pool, t) {
  ctx.save();
  const g = ctx.createRadialGradient(pool.x, pool.y, pool.r * 0.1, pool.x, pool.y, pool.r);
  g.addColorStop(0, '#fff36b'); g.addColorStop(0.45, '#ff8a00'); g.addColorStop(0.85, '#ff2d2d'); g.addColorStop(1, '#a3001b');
  ctx.shadowColor = '#ff6a00'; ctx.shadowBlur = 24;
  ctx.fillStyle = g;
  ctx.beginPath();
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * TAU;
    const wob = pool.r * (1 + 0.06 * Math.sin(a * 5 + t * 2 + pool.seed));
    ctx.lineTo(pool.x + Math.cos(a) * wob, pool.y + Math.sin(a) * wob * 0.8);
  }
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  // bubbles
  for (let i = 0; i < 5; i++) {
    const ph = (t * 0.8 + i * 0.37 + pool.seed) % 1;
    const bx = pool.x + Math.cos(i * 2.4 + pool.seed) * pool.r * 0.5, by = pool.y + Math.sin(i * 1.7 + pool.seed) * pool.r * 0.35;
    ctx.globalAlpha = 1 - ph;
    ctx.fillStyle = '#fff6a8';
    ctx.beginPath(); ctx.arc(bx, by, 2 + ph * 6, 0, TAU); ctx.fill();
  }
  ctx.restore();
}

// ---------- player ----------
class Player {
  constructor(x, y, robotKey, color, look) {
    const def = ROBOTS[robotKey] || ROBOTS.warrior;
    this.hat = (look && look.hat) || 'none';
    this.trail = (look && look.trail) || 'none';
    this.trailTimer = 0;
    this.def = def;
    this.shape = def.shape;
    this.color = color || '#4ff3ff';
    this.rgb = hexToRgb(this.color);
    this.x = x; this.y = y; this.r = def.r;
    this.angle = 0;
    this.speed = def.speed;
    this.maxHealth = def.hp; this.health = def.hp;
    this.maxHeat = 100; this.heat = 0;
    this.overheated = false;
    this.fireRate = 0.09; this.fireTimer = 0;
    this.heatPerShot = 9;
    this.heatDecay = 38;
    this.overheatDecay = 22;
    this.laserDmg = def.laserDmg;
    this.missileCount = 1;
    this.missileCd = ATTACKS.missile.cooldown;
    this.meleeCd = ATTACKS.melee.cooldown;
    this.meleeRange = 58; this.meleeDmg = 32;
    this.shockCd = ATTACKS.shock.cooldown;
    this.shockRadius = 170;
    this.upgrades = {};
    this.dashCooldown = def.dashCd; this.dashTimer = 0;
    this.dashDuration = 0.18; this.dashing = 0;
    this.dashSpeed = 720;
    this.cooldowns = { missile: 0, melee: 0, shock: 0 };
    this.invuln = 0;
    this.hitFlash = 0;
    this.overdriveTimer = 0;
    this.shieldTimer = 0;
    this.alive = true;
  }

  get effectiveFireRate() { return this.overdriveTimer > 0 ? this.fireRate * 0.45 : this.fireRate; }
  get effectiveHeatPerShot() { return this.overdriveTimer > 0 ? this.heatPerShot * 0.4 : this.heatPerShot; }

  update(dt, game) {
    const K = this.controls || CONTROLS.solo;
    const down = list => list.some(code => Input.down(code));
    // movement
    let mx = 0, my = 0;
    if (down(K.up)) my -= 1;
    if (down(K.down)) my += 1;
    if (down(K.left)) mx -= 1;
    if (down(K.right)) mx += 1;
    const mlen = Math.hypot(mx, my);
    if (mlen > 0) { mx /= mlen; my /= mlen; }

    this.dashTimer = Math.max(0, this.dashTimer - dt);
    if (this.dashing > 0) {
      this.dashing -= dt;
      this.invuln = Math.max(this.invuln, 0.05);
    } else if (down(K.dash) && this.dashTimer <= 0 && mlen > 0) {
      this.dashing = this.dashDuration;
      this.dashTimer = this.dashCooldown;
      this.invuln = this.dashDuration + 0.1;
      Audio_.dash();
      burst(game, this.x, this.y, this.color, 14, 200, 0.4);
    }

    const curSpeed = this.dashing > 0 ? this.dashSpeed : this.speed;
    if (this.dashing > 0) {
      this.x += this._dashDx * curSpeed * dt;
      this.y += this._dashDy * curSpeed * dt;
    } else {
      if (mlen > 0) { this._dashDx = mx; this._dashDy = my; }
      this.x += mx * curSpeed * dt;
      this.y += my * curSpeed * dt;
    }

    this.x = clamp(this.x, this.r, game.W - this.r);
    this.y = clamp(this.y, this.r, game.H - this.r);
    for (const o of game.obstacles) resolveCircleRect(this, o.x, o.y, o.w, o.h);

    // trail bought in the hangar: little particles behind the robot while it moves
    this.trailTimer -= dt;
    if (this.trail !== 'none' && mlen > 0 && this.trailTimer <= 0) {
      this.trailTimer = 0.03;
      const bx = this.x - Math.cos(this.angle) * this.r * 0.8, by = this.y - Math.sin(this.angle) * this.r * 0.8;
      game.particles.push(new Particle(bx + rand(-4, 4), by + rand(-4, 4), rand(-25, 25), rand(-25, 25),
        this.trail === 'fire' ? 0.45 : 0.6, Shop.trailColor(this.trail, this.color), this.trail === 'fire' ? rand(3, 5) : rand(2, 3.5)));
    }

    // facing follows movement; attacks get a gentle aim-assist inside a cone
    if (mlen > 0 && this.dashing <= 0) {
      let diff = Math.atan2(my, mx) - this.angle;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.angle += clamp(diff, -12 * dt, 12 * dt);
    }
    const aim = this.aimAngle(game);

    // heat
    if (this.overheated) {
      this.heat -= this.overheatDecay * dt;
      if (this.heat <= 0) { this.heat = 0; this.overheated = false; }
    } else {
      this.heat = Math.max(0, this.heat - this.heatDecay * dt * (this._firing ? 0.15 : 1));
    }

    // firing
    this.fireTimer -= dt;
    this._firing = false;
    if (down(K.laser) && !this.overheated) {
      if (this.fireTimer <= 0) {
        this.fireTimer = this.effectiveFireRate;
        this._firing = true;
        this.heat = Math.min(this.maxHeat, this.heat + this.effectiveHeatPerShot);
        if (this.heat >= this.maxHeat) { this.overheated = true; Audio_.overheat(); }
        const spread = rand(-0.03, 0.03);
        game.bullets.push(new Bullet(
          this.x + Math.cos(aim) * 22,
          this.y + Math.sin(aim) * 22,
          aim + spread, 620, this.laserDmg + (this.overdriveTimer > 0 ? 3 : 0), 'player', this.color, 4
        ));
        Audio_.shoot();
        burst(game, this.x + Math.cos(aim) * 22, this.y + Math.sin(aim) * 22, '#bff9ff', 3, 80, 0.15);
      }
    }

    for (const k in this.cooldowns) this.cooldowns[k] = Math.max(0, this.cooldowns[k] - dt);

    if (down(K.missile) && this.cooldowns.missile <= 0) {
      this.cooldowns.missile = this.missileCd;
      for (let i = 0; i < this.missileCount; i++) {
        const off = (i - (this.missileCount - 1) / 2) * 0.35;
        game.bullets.push(new Missile(this.x + Math.cos(aim) * 22, this.y + Math.sin(aim) * 22, aim + off));
      }
      Audio_.missile();
    }

    if (down(K.melee) && this.cooldowns.melee <= 0) {
      this.cooldowns.melee = this.meleeCd;
      this.meleeAttack(game);
    }

    if (down(K.shock) && this.cooldowns.shock <= 0) {
      this.cooldowns.shock = this.shockCd;
      this.shockwave(game);
    }

    this.invuln = Math.max(0, this.invuln - dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    this.overdriveTimer = Math.max(0, this.overdriveTimer - dt);
    this.shieldTimer = Math.max(0, this.shieldTimer - dt);
  }

  // snap toward the closest enemy within ~35° of facing, else shoot straight ahead
  aimAngle(game) {
    let best = null, bestD = Infinity;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const a = angleTo(this.x, this.y, e.x, e.y);
      let diff = a - this.angle;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      const d = dist(this.x, this.y, e.x, e.y);
      if (Math.abs(diff) < 0.6 && d < 600 && d < bestD) { bestD = d; best = a; }
    }
    return best ?? this.angle;
  }

  // plasma blade: wide arc in front of the robot, heavy damage and knockback
  meleeAttack(game) {
    const range = this.r + this.meleeRange, halfArc = 1.15;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const d = dist(this.x, this.y, e.x, e.y);
      if (d > range + e.r) continue;
      let diff = angleTo(this.x, this.y, e.x, e.y) - this.angle;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      if (Math.abs(diff) > halfArc && d > this.r + e.r) continue;
      e.takeDamage(this.meleeDmg + (this.overdriveTimer > 0 ? 10 : 0), game);
      const a = angleTo(this.x, this.y, e.x, e.y);
      e.knockX += Math.cos(a) * 520;
      e.knockY += Math.sin(a) * 520;
    }
    // the blade also cuts enemy bullets out of the air
    for (const b of game.bullets) {
      if (b.owner !== 'enemy') continue;
      let diff = angleTo(this.x, this.y, b.x, b.y) - this.angle;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      if (dist(this.x, this.y, b.x, b.y) < range && Math.abs(diff) < halfArc) b.dead = true;
    }
    hitWallsInRadius(game, this.x + Math.cos(this.angle) * range * 0.6, this.y + Math.sin(this.angle) * range * 0.6, range * 0.5, this.meleeDmg);
    game.effects.push({ kind: 'slash', x: this.x, y: this.y, angle: this.angle, range, halfArc, life: 0.16, maxLife: 0.16 });
    Audio_.slash();
  }

  // shockwave: hits everything around the robot and erases nearby enemy bullets
  shockwave(game) {
    const radius = this.shockRadius;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const d = dist(this.x, this.y, e.x, e.y);
      if (d > radius + e.r) continue;
      e.takeDamage(22, game);
      const a = angleTo(this.x, this.y, e.x, e.y);
      e.knockX += Math.cos(a) * 700;
      e.knockY += Math.sin(a) * 700;
    }
    hitWallsInRadius(game, this.x, this.y, radius, 30);
    for (const b of game.bullets) {
      if (b.owner === 'enemy' && dist(this.x, this.y, b.x, b.y) < radius) b.dead = true;
    }
    this.invuln = Math.max(this.invuln, 0.3);
    game.effects.push({ kind: 'ring', x: this.x, y: this.y, r0: this.r, r1: radius, life: 0.4, maxLife: 0.4, color: this.rgb });
    game.shake = Math.min(20, game.shake + 10);
    Audio_.shockwave();
  }

  takeDamage(amount, game) {
    if (this.invuln > 0 || this.shieldTimer > 0 || !this.alive) return;
    this.health -= amount;
    this.hitFlash = 0.25;
    this.invuln = 0.5;
    Audio_.playerHit();
    game.shake = Math.min(18, game.shake + amount * 0.6);
    burst(game, this.x, this.y, '#ff5b4d', 10, 140, 0.35);
    if (this.health <= 0) { this.health = 0; this.alive = false; }
  }

  draw(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);

    if (this.shieldTimer > 0) {
      ctx.strokeStyle = `rgba(${this.rgb},0.7)`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, this.r + 8, 0, TAU);
      ctx.stroke();
    }
    if (this.invuln > 0 && this.dashing <= 0) {
      ctx.globalAlpha = 0.5 + 0.3 * Math.sin(performance.now() / 30);
    }

    ctx.rotate(this.angle);
    this.drawBody(ctx);
    ctx.restore();
  }
}

// shared by the arena and the hangar preview
function drawRobotBody(ctx, shape, r, color, opts) {
  const o = opts || {};
  const stroke = o.hitFlash ? '#ff8f80' : color;
  ctx.lineWidth = 3;
  const bodyFill = Fun.tint(color, 0.55);
  ctx.fillStyle = bodyFill;
  ctx.strokeStyle = o.hitFlash ? stroke : Fun.shade(color, 0.35);

  if (shape === 'block') {
    // treads
    ctx.fillStyle = Fun.shade(color, 0.45);
    ctx.fillRect(-r * 0.95, -r * 0.95, r * 1.7, r * 0.42);
    ctx.fillRect(-r * 0.95, r * 0.53, r * 1.7, r * 0.42);
    ctx.strokeRect(-r * 0.95, -r * 0.95, r * 1.7, r * 0.42);
    ctx.strokeRect(-r * 0.95, r * 0.53, r * 1.7, r * 0.42);
    ctx.fillStyle = bodyFill;
    ctx.beginPath();
    ctx.rect(-r * 0.75, -r * 0.6, r * 1.4, r * 1.2);
    ctx.fill(); ctx.stroke();
  } else if (shape === 'dart') {
    ctx.beginPath();
    ctx.moveTo(r * 1.15, 0);
    ctx.lineTo(-r * 0.6, r * 0.95);
    ctx.lineTo(-r * 0.25, 0);
    ctx.lineTo(-r * 0.6, -r * 0.95);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(r * 0.2, r * 0.8);
    ctx.lineTo(-r * 0.9, r * 0.6);
    ctx.lineTo(-r * 0.9, -r * 0.6);
    ctx.lineTo(r * 0.2, -r * 0.8);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  }

  // fun stickers on the body
  ctx.fillStyle = '#ffffff';
  ctx.globalAlpha = 0.85;
  for (const [dx, dy] of [[-0.45, -0.3], [-0.45, 0.3], [-0.15, 0.45], [-0.15, -0.45]]) {
    ctx.beginPath(); ctx.arc(r * dx, r * dy, r * 0.09, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // turret barrel
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = o.glow ? 16 : 6;
  const bw = shape === 'block' ? 8 : 6;
  ctx.fillRect(r * 0.1, -bw / 2, r * (shape === 'block' ? 1.0 : 1.1), bw);
  ctx.shadowBlur = 0;

  // core
  ctx.beginPath();
  ctx.fillStyle = o.overheated ? '#ff5b4d' : color;
  ctx.arc(0, 0, shape === 'block' ? 6 : 5, 0, TAU);
  ctx.fill();
  if (!o.overheated) Fun.drawShape(ctx, 'star', 0, 0, shape === 'block' ? 4 : 3.3, '#ffffff', 0);

  drawHat2D(ctx, o.hat, r, color);
}

Player.prototype.drawBody = function (ctx) {
  drawRobotBody(ctx, this.shape, this.r, this.color, {
    hitFlash: this.hitFlash > 0, glow: this.overdriveTimer > 0, overheated: this.overheated, hat: this.hat,
  });
};

// ---------- enemy types ----------
const ENEMY_DEFS = {
  scout: {
    r: 13, hp: 22, speed: 190, color: '#ff5b4d', score: 60, shape: 'dart',
    contactDmg: 12, behavior: 'charge',
  },
  gunner: {
    r: 15, hp: 34, speed: 110, color: '#ff8f3d', score: 90, shape: 'square',
    contactDmg: 8, behavior: 'ranged', fireRate: 1.3, bulletSpeed: 300, bulletDmg: 8,
  },
  heavy: {
    r: 24, hp: 90, speed: 70, color: '#c23bff', score: 160, shape: 'hex',
    contactDmg: 10, behavior: 'slam', slamRadius: 90, slamDmg: 26, slamCharge: 1.1,
  },
  wasp: {
    r: 12, hp: 18, speed: 230, color: '#ffe14d', score: 80, shape: 'wasp',
    contactDmg: 10, behavior: 'zigzag',
  },
  spreader: {
    r: 16, hp: 40, speed: 90, color: '#ff5fa2', score: 110, shape: 'tri',
    contactDmg: 8, behavior: 'spread', fireRate: 1.7, bulletSpeed: 260, bulletDmg: 7,
  },
  splitter: {
    r: 20, hp: 55, speed: 105, color: '#9dff4d', score: 120, shape: 'circle',
    contactDmg: 10, behavior: 'charge', splits: true,
  },
  mini: {
    r: 9, hp: 10, speed: 215, color: '#9dff4d', score: 20, shape: 'dart',
    contactDmg: 6, behavior: 'charge',
  },
  // bosses: each one cycles through its own special attacks
  crusher: {
    r: 34, hp: 420, speed: 95, color: '#ff8a3d', score: 500, shape: 'hex', isBoss: true,
    contactDmg: 18, behavior: 'boss', fireRate: 0.55, bulletSpeed: 250, bulletDmg: 9,
    patterns: ['aim', 'charge', 'summon', 'charge'], summon: 'scout',
  },
  twister: {
    r: 32, hp: 500, speed: 80, color: '#00e0ff', score: 650, shape: 'star', isBoss: true,
    contactDmg: 16, behavior: 'boss', fireRate: 0.5, bulletSpeed: 230, bulletDmg: 8,
    patterns: ['spiral', 'ring', 'aim', 'spiral', 'summon'], summon: 'wasp',
  },
  boss: {
    r: 40, hp: 800, speed: 85, color: '#ff2d55', score: 900, shape: 'boss', isBoss: true,
    contactDmg: 20, behavior: 'boss', fireRate: 0.5, bulletSpeed: 260, bulletDmg: 10,
    patterns: ['aim', 'bombs', 'ring', 'charge', 'spiral', 'summon', 'bombs'], summon: 'gunner',
  },
};

// built-in enemy, or one made in the enemy builder ('c_<id>')
function enemyDef(type) {
  if (ENEMY_DEFS[type]) return ENEMY_DEFS[type];
  const c = CustomEnemies.get(type);
  return c ? CustomEnemies.toDef(c) : ENEMY_DEFS.scout;
}


class Enemy {
  constructor(x, y, type) {
    const d = enemyDef(type);
    this.type = type;
    this.zig = rand(0, TAU);
    this.x = x; this.y = y; this.r = d.r;
    this.hp = d.hp; this.maxHp = d.hp;
    this.speed = d.speed;
    this.color = d.color;
    this.contactDmg = d.contactDmg;
    this.behavior = d.behavior;
    this.def = d;
    this.angle = 0;
    this.hitFlash = 0;
    this.dead = false;
    this.state = 'seek';
    this.stateTimer = rand(0.5, 1.5);
    this.fireTimer = rand(0.3, d.fireRate || 1);
    this.slamTelegraph = 0;
    this.chargeVec = { x: 0, y: 0 };
    this.knockX = 0; this.knockY = 0;
    this.bossPattern = 0;
    this.bossTimer = 2;
  }

  takeDamage(amount, game) {
    this.hp -= amount;
    this.hitFlash = 0.12;
    burst(game, this.x, this.y, this.color, 5, 90, 0.25);
    if (this.hp <= 0 && !this.dead) {
      this.dead = true;
      Audio_.explosion();
      burst(game, this.x, this.y, this.color, this.def.isBoss ? 60 : 18, this.def.isBoss ? 320 : 180, 0.6);
      game.shake = Math.min(20, game.shake + (this.def.isBoss ? 16 : 5));
      game.onEnemyKilled(this);
      if (this.def.splits) {
        for (const s of [-1, 1]) {
          const m = new Enemy(this.x + s * this.r * 0.6, this.y - s * this.r * 0.6, 'mini');
          m.knockX = s * 220; m.knockY = -s * 220;
          game.enemies.push(m);
        }
      }
    }
  }

  update(dt, game) {
    const p = game.player;
    const a = angleTo(this.x, this.y, p.x, p.y);
    this.angle = a;
    const d = dist(this.x, this.y, p.x, p.y);

    if (this.behavior === 'charge') {
      this.x += Math.cos(a) * this.speed * dt;
      this.y += Math.sin(a) * this.speed * dt;
    } else if (this.behavior === 'zigzag') {
      this.zig += dt * 6;
      const za = a + Math.sin(this.zig) * 1.0;
      this.x += Math.cos(za) * this.speed * dt;
      this.y += Math.sin(za) * this.speed * dt;
      this.angle = za;
    } else if (this.behavior === 'ranged' || this.behavior === 'spread') {
      const desired = 260;
      const dir = d < desired - 20 ? -1 : d > desired + 20 ? 1 : 0;
      this.x += Math.cos(a) * dir * this.speed * dt;
      this.y += Math.sin(a) * dir * this.speed * dt;
      this.fireTimer -= dt;
      if (this.fireTimer <= 0 && d < 520) {
        this.fireTimer = this.def.fireRate * rand(0.85, 1.15);
        const angles = this.behavior === 'spread' ? [a - 0.28, a, a + 0.28] : [a];
        for (const sa of angles) game.bullets.push(new Bullet(this.x, this.y, sa, this.def.bulletSpeed, this.def.bulletDmg, 'enemy', this.color, 5));
        Audio_.enemyShoot();
      }
    } else if (this.behavior === 'slam') {
      if (this.slamTelegraph > 0) {
        this.slamTelegraph -= dt;
        if (this.slamTelegraph <= 0) {
          if (d < this.def.slamRadius + this.r) {
            p.takeDamage(this.def.slamDmg, game);
          }
          burst(game, this.x, this.y, this.color, 24, 220, 0.4);
          game.shake = Math.min(16, game.shake + 8);
        }
      } else if (d < this.def.slamRadius) {
        this.slamTelegraph = this.def.slamCharge;
      } else {
        this.x += Math.cos(a) * this.speed * dt;
        this.y += Math.sin(a) * this.speed * dt;
      }
    } else if (this.behavior === 'boss') {
      this.updateBoss(dt, game, a, d);
    }

    // knockback integration
    if (Math.abs(this.knockX) > 0.5 || Math.abs(this.knockY) > 0.5) {
      this.x += this.knockX * dt;
      this.y += this.knockY * dt;
      this.knockX *= 0.85; this.knockY *= 0.85;
    }

    this.x = clamp(this.x, this.r, game.W - this.r);
    this.y = clamp(this.y, this.r, game.H - this.r);
    for (const o of game.obstacles) resolveCircleRect(this, o.x, o.y, o.w, o.h);

    // contact damage with player
    if (d < this.r + p.r) {
      p.takeDamage(this.contactDmg * dt * 3, game);
      const push = (this.r + p.r) - d || 1;
      const nx = (this.x - p.x) / (d || 1), ny = (this.y - p.y) / (d || 1);
      this.x += nx * push * 0.5;
      this.y += ny * push * 0.5;
    }

    this.hitFlash = Math.max(0, this.hitFlash - dt);
  }

  // ---- boss special attacks ----
  // aim: quick shots at you · ring: bullets in every direction
  // spiral: a turning spiral of bullets · charge: red line, then a super-fast dash
  // summon: calls helpers · bombs: red circles on the floor that explode
  updateBoss(dt, game, a, d) {
    const def = this.def;
    const patterns = def.patterns || ['aim', 'ring'];
    const pat = patterns[this.bossPattern % patterns.length];
    this.bossTimer -= dt;
    const enraged = this.hp < this.maxHp * 0.4; // faster when almost beaten
    const shot = (ang, spd, col) => game.bullets.push(new Bullet(this.x, this.y, ang, spd, def.bulletDmg, 'enemy', col || this.color, 6));

    if (pat !== 'charge' || this.chargeState === undefined) {
      const desired = 280;
      const dir = d < desired - 30 ? -1 : d > desired + 30 ? 1 : 0;
      this.x += Math.cos(a) * dir * this.speed * 0.6 * dt;
      this.y += Math.sin(a) * dir * this.speed * 0.6 * dt;
    }

    this.fireTimer -= dt;
    if (pat === 'aim') {
      if (this.fireTimer <= 0) {
        this.fireTimer = def.fireRate * (enraged ? 0.6 : 1);
        shot(a, def.bulletSpeed); shot(a - 0.15, def.bulletSpeed); shot(a + 0.15, def.bulletSpeed);
        Audio_.enemyShoot();
      }
    } else if (pat === 'ring') {
      if (this.fireTimer <= 0) {
        this.fireTimer = def.fireRate * 2;
        const n = enraged ? 16 : 12, off = rand(0, TAU);
        for (let i = 0; i < n; i++) shot(off + (TAU / n) * i, def.bulletSpeed * 0.8, Fun.PALETTE[i % Fun.PALETTE.length]);
        Audio_.enemyShoot();
      }
    } else if (pat === 'spiral') {
      this.spin = (this.spin || 0) + dt * 3.2;
      if (this.fireTimer <= 0) {
        this.fireTimer = enraged ? 0.07 : 0.1;
        const arms = enraged ? 3 : 2;
        for (let k = 0; k < arms; k++) shot(this.spin + (TAU / arms) * k, def.bulletSpeed * 0.75, Fun.PALETTE[(this.spinN = (this.spinN || 0) + 1) % Fun.PALETTE.length]);
        if (this.spinN % 4 === 0) Audio_.enemyShoot();
      }
    } else if (pat === 'charge') {
      if (this.chargeState === undefined) {
        this.chargeState = 'aim'; this.chargeT = 0.9;
        this.chargeVec = { x: Math.cos(a), y: Math.sin(a) };
        Audio_.tone(180, 0.5, 'sawtooth', 0.08, 420);
      }
      this.chargeT -= dt;
      if (this.chargeState === 'aim') {
        this.chargeVec = { x: Math.cos(a), y: Math.sin(a) }; // keeps aiming until the last moment
        if (this.chargeT <= 0.25) this.chargeState = 'lock';
      } else if (this.chargeState === 'lock') {
        if (this.chargeT <= 0) { this.chargeState = 'go'; this.chargeT = 0.75; Audio_.dash(); }
      } else {
        this.x += this.chargeVec.x * this.speed * 7 * dt;
        this.y += this.chargeVec.y * this.speed * 7 * dt;
        if (Math.random() < 0.6) burst(game, this.x, this.y, this.color, 2, 80, 0.3);
        const hitWall = this.x <= this.r + 1 || this.x >= game.W - this.r - 1 || this.y <= this.r + 1 || this.y >= game.H - this.r - 1;
        if (this.chargeT <= 0 || hitWall) {
          if (hitWall) { game.shake = Math.min(20, game.shake + 12); Audio_.explosion(); burst(game, this.x, this.y, '#ffffff', 20, 220, 0.5); }
          this.chargeState = 'rest'; this.chargeT = 0.6;
        }
      }
      if (this.chargeState === 'rest' && this.chargeT <= 0) { this.chargeState = undefined; this.bossTimer = 0; }
    } else if (pat === 'summon') {
      if (!this.summoned) {
        this.summoned = true;
        const n = enraged ? 4 : 3;
        for (let i = 0; i < n; i++) {
          const ang = (TAU / n) * i;
          const m = new Enemy(this.x + Math.cos(ang) * (this.r + 20), this.y + Math.sin(ang) * (this.r + 20), def.summon || 'scout');
          game.enemies.push(m);
          burst(game, m.x, m.y, m.color, 10, 140, 0.4);
        }
        Audio_.powerup();
      }
    } else if (pat === 'bombs') {
      if (this.fireTimer <= 0) {
        this.fireTimer = enraged ? 0.35 : 0.5;
        const p = game.player;
        const bx = clamp(p.x + rand(-90, 90), 30, game.W - 30), by = clamp(p.y + rand(-90, 90), 30, game.H - 30);
        game.effects.push({ kind: 'bomb', x: bx, y: by, r: 56, life: 1.1, maxLife: 1.1, dmg: 16 });
      }
    }

    // next special attack
    const busy = pat === 'charge' && this.chargeState !== undefined;
    if (this.bossTimer <= 0 && !busy) {
      this.bossPattern++;
      this.summoned = false;
      const next = patterns[this.bossPattern % patterns.length];
      this.bossTimer = next === 'spiral' ? 3 : next === 'summon' ? 1 : next === 'bombs' ? 2.6 : rand(2, 2.8);
      this.fireTimer = 0.4;
    }
  }

  draw(ctx) {
    // charge warning: red line along the path the boss is about to dash
    if (this.chargeState === 'aim' || this.chargeState === 'lock') {
      ctx.save();
      ctx.strokeStyle = `rgba(255,40,80,${this.chargeState === 'lock' ? 0.9 : 0.45})`;
      ctx.lineWidth = this.r * 1.4;
      ctx.lineCap = 'round';
      ctx.setLineDash([18, 12]);
      ctx.beginPath(); ctx.moveTo(this.x, this.y); ctx.lineTo(this.x + this.chargeVec.x * 900, this.y + this.chargeVec.y * 900); ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(this.x, this.y);

    if (this.behavior === 'slam' && this.slamTelegraph > 0) {
      const t = 1 - this.slamTelegraph / this.def.slamCharge;
      ctx.strokeStyle = `rgba(${hexToRgb(this.color)},${0.8 - t * 0.4})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, this.def.slamRadius * t, 0, TAU);
      ctx.stroke();
    }

    ctx.rotate(this.angle);
    ctx.shadowColor = 'rgba(40,10,70,0.6)'; ctx.shadowBlur = 8; // pops out of the bright background
    drawEnemyShape2D(ctx, this.def.shape, this.r, this.color, this.hitFlash > 0, this.def);
    ctx.shadowBlur = 0;

    ctx.restore();

    // health bar (bosses get a big one at the top of the screen)
    if (this.hp < this.maxHp && !this.def.isBoss) {
      const w = this.r * 2;
      const t = clamp(this.hp / this.maxHp, 0, 1);
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(this.x - w / 2, this.y - this.r - 12, w, 5);
      ctx.fillStyle = t > 0.5 ? '#4fe07d' : t > 0.25 ? '#ffd447' : '#ff5b4d';
      ctx.fillRect(this.x - w / 2, this.y - this.r - 12, w * t, 5);
    }
  }
}

// ---------- game ----------
class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = canvas.width;
    this.H = canvas.height;
    this.state = 'start'; // start | hangar | playing | upgrade | paused | gameover
    const saved = Loadout.load();
    this.robotKey = saved.robot;
    this.colorHex = saved.color;
    this.hat = saved.hat;
    this.trail = saved.trail;
    this.upgradeLog = [];
    this.levelStartLog = [];
    this.reset();
    this.lastTime = performance.now();
    Input.init();
    this.bindUI();
    requestAnimationFrame(this.loop.bind(this));
  }

  reset() {
    this.player = new Player(this.W / 2, this.H / 2, this.robotKey, this.colorHex, { hat: this.hat, trail: this.trail });
    this.levels = Campaign.build();
    this.pointsEarned = 0;
    this.bullets = [];
    this.enemies = [];
    this.particles = [];
    this.effects = [];
    this.powerups = [];
    this.obstacles = this.makeObstacles();
    this.lava = [];
    this.score = 0;
    this.wave = 0;
    this.shake = 0;
    this.spawnQueue = [];
    this.spawnTimer = 0;
    this.waveActive = false;
    this.waveBannerTimer = 0;
    this.upgradeTimer = 0;
    this.upgradeChoices = [];
  }

  makeObstacles() {
    const list = [];
    const margin = 120;
    const spots = [
      [this.W * 0.25, this.H * 0.3], [this.W * 0.75, this.H * 0.3],
      [this.W * 0.25, this.H * 0.7], [this.W * 0.75, this.H * 0.7],
      [this.W * 0.5, this.H * 0.5],
    ];
    for (const [sx, sy] of spots) {
      const w = rand(50, 90), h = rand(50, 90);
      list.push(new Obstacle(sx - w / 2, sy - h / 2, w, h));
    }
    return list.filter(o => dist(o.x + o.w / 2, o.y + o.h / 2, this.W / 2, this.H / 2) > 60);
  }

  // ---------- maps: every level gets its own arena ----------
  // classic · walls (breakable) · candy (many pillars) · lava · maze · boss · final · mixed
  buildMap(name) {
    const W = this.W, H = this.H;
    const obs = [], lava = [];
    const block = (cx, cy, w, h) => obs.push(new Obstacle(cx - w / 2, cy - h / 2, w, h));
    const wall = (cx, cy, w, h) => obs.push(new Obstacle(cx - w / 2, cy - h / 2, w, h, true));
    const pool = (x, y, r) => lava.push({ x, y, r, seed: rand(0, 10) });
    if (name === 'walls') {
      for (const fx of [0.3, 0.7]) {
        wall(W * fx, H * 0.22, 28, 110); wall(W * fx, H * 0.78, 28, 110);
      }
      wall(W * 0.5, H * 0.16, 130, 26); wall(W * 0.5, H * 0.84, 130, 26);
      block(W * 0.13, H * 0.5, 60, 60); block(W * 0.87, H * 0.5, 60, 60);
    } else if (name === 'candy') {
      for (const fx of [0.18, 0.38, 0.62, 0.82]) for (const fy of [0.22, 0.5, 0.78]) {
        if (Math.abs(fx - 0.5) < 0.15 && fy === 0.5) continue;
        const sz = rand(30, 44);
        block(W * fx, H * fy, sz, sz);
      }
    } else if (name === 'lava') {
      pool(W * 0.22, H * 0.28, 62); pool(W * 0.78, H * 0.72, 62);
      pool(W * 0.75, H * 0.25, 46); pool(W * 0.25, H * 0.75, 46);
      block(W * 0.5, H * 0.2, 90, 36); block(W * 0.5, H * 0.8, 90, 36);
    } else if (name === 'maze') {
      block(W * 0.25, H * 0.25, 150, 30); block(W * 0.75, H * 0.75, 150, 30);
      block(W * 0.25, H * 0.75, 30, 130); block(W * 0.75, H * 0.25, 30, 130);
      wall(W * 0.42, H * 0.25, 70, 30); wall(W * 0.58, H * 0.75, 70, 30);
      wall(W * 0.25, H * 0.52, 30, 60); wall(W * 0.75, H * 0.48, 30, 60);
    } else if (name === 'boss') {
      pool(70, 70, 50); pool(W - 70, 70, 50); pool(70, H - 70, 50); pool(W - 70, H - 70, 50);
      wall(W * 0.3, H * 0.5, 26, 90); wall(W * 0.7, H * 0.5, 26, 90);
    } else if (name === 'final') {
      pool(W * 0.5, 70, 56); pool(W * 0.5, H - 70, 56); pool(80, H * 0.5, 50); pool(W - 80, H * 0.5, 50);
      wall(W * 0.27, H * 0.27, 70, 26); wall(W * 0.73, H * 0.27, 70, 26);
      wall(W * 0.27, H * 0.73, 70, 26); wall(W * 0.73, H * 0.73, 70, 26);
    } else if (name === 'mixed') {
      pool(W * 0.2, H * 0.5, 54); pool(W * 0.8, H * 0.5, 54);
      wall(W * 0.5, H * 0.22, 120, 26); wall(W * 0.5, H * 0.78, 120, 26);
      block(W * 0.25, H * 0.2, 56, 56); block(W * 0.75, H * 0.8, 56, 56);
    } else if (name === 'pvp') {
      pool(W * 0.5, H * 0.5, 54);
      wall(W * 0.5, H * 0.17, 26, 110); wall(W * 0.5, H * 0.83, 26, 110);
      block(W * 0.3, H * 0.3, 50, 50); block(W * 0.7, H * 0.7, 50, 50);
      block(W * 0.3, H * 0.7, 50, 50); block(W * 0.7, H * 0.3, 50, 50);
    } else {
      return { obstacles: this.makeObstacles(), lava: [] };
    }
    return { obstacles: obs, lava };
  }

  setMap(name) {
    const m = this.buildMap(name);
    this.obstacles = m.obstacles;
    this.lava = m.lava;
    this.mapName = name;
    // never leave a robot stuck inside the new map
    for (const p of this.players ? this.players : [this.player]) {
      for (const o of this.obstacles) resolveCircleRect(p, o.x, o.y, o.w, o.h);
    }
  }

  // lava burns any robot standing in it
  lavaBurn(p, dt) {
    if (!this.lava || !p.alive) return;
    for (const pool of this.lava) {
      if (dist(p.x, p.y, pool.x, pool.y) < pool.r * 0.85) {
        p.takeDamage(7, this);
        if (Math.random() < dt * 20) this.particles.push(new Particle(p.x + rand(-8, 8), p.y + rand(-8, 8), rand(-30, 30), rand(-90, -40), 0.5, pick(['#ff8a00', '#fff36b', '#ff2d2d']), rand(2, 4)));
        break;
      }
    }
  }

  bindUI() {
    document.getElementById('startBtn').onclick = () => this.openHangar();
    document.getElementById('restartBtn').onclick = () => this.startGame();
    document.getElementById('retryBtn').onclick = () => this.retryLevel();
    document.getElementById('victoryAgainBtn').onclick = () => this.startGame();
    document.getElementById('victoryHangarBtn').onclick = () => this.openHangar();
    document.getElementById('builderBtnStart').onclick = () => this.openBuilder('startScreen');
    document.getElementById('builderBtnHangar').onclick = () => this.openBuilder('hangarScreen');
    document.getElementById('victoryBuilderBtn').onclick = () => this.openBuilder('victoryScreen');
    Loadout.bindTabs();
    Shop.build(document.getElementById('designPane'),
      () => ({ color: this.colorHex, hat: this.hat, trail: this.trail }),
      patch => this.applyLook(patch));
    document.getElementById('changeRobotBtn').onclick = () => this.openHangar();
    document.getElementById('battleBtn').onclick = () => this.startGame();
    this.buildHangar();
    document.getElementById('resumeBtn').onclick = () => this.togglePause(false);
    Progress.mount('2d', p => this.startGame(Math.min(p.level, Campaign.build().length), p.log));
    document.getElementById('pvpBtn').onclick = () => this.openPvp();
    document.getElementById('pvpGoBtn').onclick = () => this.startPvp();
    document.getElementById('pvpBackBtn').onclick = () => this.backToStart();
    document.getElementById('pvpAgainBtn').onclick = () => this.startPvp();
    document.getElementById('pvpMenuBtn').onclick = () => this.backToStart();
    window.addEventListener('keydown', e => {
      if (this.state === 'builder') { if (e.code === 'Escape') Builder.close(); return; }
      if (isTyping(e)) return;
      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (this.state === 'playing') this.togglePause(true);
        else if (this.state === 'paused') this.togglePause(false);
      }
      if (e.code === 'Enter') {
        if (this.state === 'pvpsetup' || this.state === 'pvpover') { this.startPvp(); return; }
        if (this.state === 'start') this.openHangar();
        else if (this.state === 'hangar' || this.state === 'victory') this.startGame();
        else if (this.state === 'gameover') this.retryLevel();
      }
      const num = Loadout.numKey(e.code);
      if (this.state === 'hangar') {
        const pick = Loadout.hangarKey(e.code, this.robotKey, this.colorHex);
        if (pick && pick.robot) this.selectRobot(pick.robot);
        if (pick && pick.color) this.selectColor(pick.color);
      } else if (this.state === 'upgrade' && num !== undefined && this.upgradeChoices[num]) {
        this.chooseUpgrade(this.upgradeChoices[num]);
      }
    });
  }

  // ---------- hangar: pick robot + color ----------
  buildHangar() {
    this.previews = Loadout.buildHangar(k => this.selectRobot(k), c => this.selectColor(c), true);
    this.refreshHangar();
  }

  selectRobot(key) { this.robotKey = key; Audio_.powerup(); this.saveLoadout(); this.refreshHangar(); }
  selectColor(hex) { this.colorHex = hex; Audio_.tone(700, 0.08, 'triangle', 0.08, 1000); this.saveLoadout(); this.refreshHangar(); }

  saveLoadout() { Loadout.save({ robot: this.robotKey, color: this.colorHex, hat: this.hat, trail: this.trail }); }

  // something from the "design with points" tab was bought or picked
  applyLook(patch) {
    if (patch.color) this.colorHex = patch.color;
    if (patch.hat) this.hat = patch.hat;
    if (patch.trail) this.trail = patch.trail;
    Audio_.powerup();
    this.saveLoadout();
    this.refreshHangar();
  }

  refreshHangar() {
    Loadout.refreshHangar(this.robotKey, this.colorHex);
    Shop.refresh();
    this.drawPreviews(performance.now());
  }

  drawPreviews(now) {
    for (const key of ROBOT_ORDER) {
      const cv = this.previews[key];
      const c = cv.getContext('2d');
      c.clearRect(0, 0, cv.width, cv.height);
      const selected = key === this.robotKey;
      const color = selected ? this.colorHex : '#6f8790';
      c.save();
      c.translate(cv.width / 2, cv.height / 2);
      c.scale(3.2, 3.2);
      c.rotate(-Math.PI / 2 + (selected ? Math.sin(now / 600) * 0.5 : 0));
      drawRobotBody(c, ROBOTS[key].shape, ROBOTS[key].r, color, { glow: selected, hat: selected ? this.hat : 'none' });
      c.restore();
    }
  }

  openHangar() {
    this.state = 'hangar';
    for (const id of ['startScreen', 'gameOverScreen', 'victoryScreen']) document.getElementById(id).classList.add('hidden');
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('hangarScreen').classList.remove('hidden');
    this.refreshHangar();
  }

  // ---------- enemy builder: opens over a menu screen and returns to it ----------
  openBuilder(fromId) {
    const prev = this.state;
    this.state = 'builder';
    document.getElementById(fromId).classList.add('hidden');
    Builder.open(() => {
      this.state = prev;
      document.getElementById(fromId).classList.remove('hidden');
      this.levels = Campaign.build();
      if (prev === 'hangar') this.refreshHangar();
    });
  }

  // =================== 2 players: robot vs robot on one keyboard ===================
  backToStart() {
    this.state = 'start';
    this.mode = 'solo';
    this.players = null;
    this.reset();
    for (const id of ['pvpScreen', 'pvpOverScreen', 'pvpHud', 'hud', 'pauseScreen']) document.getElementById(id).classList.add('hidden');
    document.getElementById('startScreen').classList.remove('hidden');
    Progress.refresh('2d');
    Music.play('menu', 0);
  }

  openPvp() {
    this.state = 'pvpsetup';
    if (!this.pvpPick) {
      this.pvpPick = [
        { robot: this.robotKey, color: this.colorHex },
        { robot: this.robotKey === 'tank' ? 'striker' : 'tank', color: this.colorHex === '#ff78f0' ? '#ffd447' : '#ff78f0' },
      ];
    }
    document.getElementById('startScreen').classList.add('hidden');
    document.getElementById('pvpScreen').classList.remove('hidden');
    this.buildPvpPickers();
    Music.play('pvp', 0);
  }

  buildPvpPickers() {
    [0, 1].forEach(i => {
      const box = document.getElementById('pvpPick' + (i + 1));
      const pickNow = this.pvpPick[i];
      box.querySelector('.pvp-robots').innerHTML = ROBOT_ORDER.map(k =>
        `<button class="chip ${k === pickNow.robot ? 'selected' : ''}" data-robot="${k}">${ROBOTS[k].name}</button>`).join('');
      box.querySelector('.pvp-colors').innerHTML = COLORS.map(c =>
        `<button class="swatch ${c.hex === pickNow.color ? 'selected' : ''}" data-color="${c.hex}" style="background:${c.hex};color:${c.hex}" title="${c.name}"></button>`).join('');
      box.style.setProperty('--enemy', pickNow.color);
      for (const b of box.querySelectorAll('[data-robot]')) b.onclick = () => { pickNow.robot = b.dataset.robot; Audio_.powerup(); this.buildPvpPickers(); };
      for (const b of box.querySelectorAll('[data-color]')) b.onclick = () => { pickNow.color = b.dataset.color; Audio_.tone(700, 0.08, 'triangle', 0.08, 1000); this.buildPvpPickers(); };
      const cv = box.querySelector('canvas');
      const c = cv.getContext('2d');
      c.clearRect(0, 0, cv.width, cv.height);
      c.save(); c.translate(cv.width / 2, cv.height / 2); c.scale(2.6, 2.6); c.rotate(i === 0 ? 0 : Math.PI);
      const def = ROBOTS[pickNow.robot];
      drawRobotBody(c, def.shape, def.r, pickNow.color, { glow: true, hat: i === 0 ? this.hat : 'none' });
      c.restore();
    });
  }

  startPvp() {
    this.mode = 'pvp';
    this.reset();
    this.wave = 0;
    this.pvpWins = [0, 0];
    this.pvpRound = 0;
    for (const id of ['pvpScreen', 'pvpOverScreen', 'startScreen', 'hud', 'pauseScreen']) document.getElementById(id).classList.add('hidden');
    document.getElementById('pvpHud').classList.remove('hidden');
    Input.keys.clear(); Input.virtual.clear();
    this.newPvpRound();
    this.state = 'playing';
    this.lastTime = performance.now();
    Music.play('pvp', 1);
  }

  newPvpRound() {
    this.pvpRound++;
    this.bullets = []; this.powerups = []; this.effects = []; this.enemies = [];
    const looks = [{ hat: this.hat, trail: this.trail }, { hat: 'none', trail: 'none' }];
    this.players = [0, 1].map(i => {
      const pk = this.pvpPick[i];
      const p = new Player(i === 0 ? 110 : this.W - 110, this.H / 2, pk.robot, pk.color, looks[i]);
      p.controls = i === 0 ? CONTROLS.p1 : CONTROLS.p2;
      p.angle = i === 0 ? 0 : Math.PI;
      p.knockX = 0; p.knockY = 0;
      p.num = i + 1;
      return p;
    });
    this.player = this.players[0];
    this.setMap(['pvp', 'walls', 'lava', 'candy', 'maze'][(this.pvpRound - 1) % 5]);
    this.pvpViews = [0, 1].map(i => this.pvpView(i));
    this.pvpPowerTimer = 4;
    this.pvpRoundOver = 0;
    this.showBanner(`סיבוב ${this.pvpRound} — קדימה!`);
    this.updatePvpHud();
  }

  showBanner(text) {
    const el = document.getElementById('pvpBanner');
    el.textContent = text;
    el.classList.add('hidden'); void el.offsetWidth; el.classList.remove('hidden');
    clearTimeout(this.bannerTO);
    this.bannerTO = setTimeout(() => el.classList.add('hidden'), 1600);
  }

  // what player i "sees" as enemies: just the other robot
  pvpView(i) {
    const game = this;
    const opp = () => game.players[1 - i];
    const target = {
      get x() { return opp().x; }, get y() { return opp().y; }, get r() { return opp().r; },
      get dead() { return !opp().alive; },
      get knockX() { return opp().knockX; }, set knockX(v) { opp().knockX = v; },
      get knockY() { return opp().knockY; }, set knockY(v) { opp().knockY = v; },
      takeDamage(n) { opp().takeDamage(n, game); },
    };
    const view = Object.create(game);
    view.enemies = [target];
    Object.defineProperty(view, 'shake', { get() { return game.shake; }, set(v) { game.shake = v; } });
    return view;
  }

  updatePvp(dt) {
    const P = this.players;
    P.forEach((p, i) => {
      if (!p.alive) return;
      const before = this.bullets.length;
      p.update(dt, this.pvpViews[i]);
      for (let k = before; k < this.bullets.length; k++) if (this.bullets[k].team == null) this.bullets[k].team = i;
      // being pushed by the other robot's blade / shockwave
      if (Math.abs(p.knockX) > 0.5 || Math.abs(p.knockY) > 0.5) {
        p.x += p.knockX * dt * 0.6; p.y += p.knockY * dt * 0.6;
        p.knockX *= 0.85; p.knockY *= 0.85;
        p.x = clamp(p.x, p.r, this.W - p.r); p.y = clamp(p.y, p.r, this.H - p.r);
        for (const o of this.obstacles) resolveCircleRect(p, o.x, o.y, o.w, o.h);
      }
      this.lavaBurn(p, dt);
    });
    // robots bump into each other
    if (P[0].alive && P[1].alive) {
      const d = dist(P[0].x, P[0].y, P[1].x, P[1].y), min = P[0].r + P[1].r;
      if (d < min && d > 0) {
        const nx = (P[1].x - P[0].x) / d, ny = (P[1].y - P[0].y) / d, push = (min - d) / 2;
        P[0].x -= nx * push; P[0].y -= ny * push; P[1].x += nx * push; P[1].y += ny * push;
      }
    }

    for (const b of this.bullets) b.update(dt, b.team != null ? this.pvpViews[b.team] : this);
    for (const b of this.bullets) {
      if (b.dead || b.team == null) continue;
      const opp = P[1 - b.team];
      if (!opp.alive) continue;
      if (dist(b.x, b.y, opp.x, opp.y) < b.r + opp.r) {
        if (b instanceof Missile) { b.explode(this.pvpViews[b.team]); continue; }
        opp.takeDamage(b.dmg, this);
        b.dead = true;
      }
    }
    this.bullets = this.bullets.filter(b => !b.dead);

    // power-ups pop up every few seconds
    this.pvpPowerTimer -= dt;
    if (this.pvpPowerTimer <= 0 && this.powerups.length < 3) {
      this.pvpPowerTimer = rand(5, 8);
      for (let tries = 0; tries < 20; tries++) {
        const x = rand(60, this.W - 60), y = rand(60, this.H - 60);
        const blocked = this.obstacles.some(o => circleRectCollide(x, y, 20, o.x, o.y, o.w, o.h)) || (this.lava || []).some(l => dist(x, y, l.x, l.y) < l.r + 20);
        if (!blocked) { this.powerups.push(new PowerUp(x, y, pick(['health', 'overdrive', 'shield']))); break; }
      }
    }
    for (const pu of this.powerups) pu.update(dt);
    for (const pu of this.powerups) {
      if (pu.dead) continue;
      for (const p of P) {
        if (p.alive && dist(pu.x, pu.y, p.x, p.y) < pu.r + p.r) {
          this.player = p; this.applyPowerup(pu.type); this.player = P[0];
          pu.dead = true; break;
        }
      }
    }
    this.powerups = this.powerups.filter(p => !p.dead);

    this.obstacles = this.obstacles.filter(o => !o.dead);
    for (const pt of this.particles) pt.update(dt);
    this.particles = this.particles.filter(p => p.life > 0);
    for (const fx of this.effects) fx.life -= dt;
    this.effects = this.effects.filter(fx => fx.life > 0);
    this.shake = Math.max(0, this.shake - dt * 40);

    // round over?
    if (!this.pvpRoundOver && (!P[0].alive || !P[1].alive)) {
      const winner = P[0].alive ? 0 : P[1].alive ? 1 : -1;
      if (winner >= 0) this.pvpWins[winner]++;
      const loser = P[winner === 0 ? 1 : 0];
      burst(this, loser.x, loser.y, loser.color, 50, 320, 0.8);
      Audio_.explosion();
      this.pvpRoundOver = 2.2;
      this.showBanner(winner >= 0 ? `שחקן ${winner + 1} ניצח בסיבוב!` : 'תיקו!');
    } else if (this.pvpRoundOver) {
      this.pvpRoundOver -= dt;
      if (this.pvpRoundOver <= 0) {
        if (Math.max(...this.pvpWins) >= 2) this.endPvp();
        else this.newPvpRound();
        return;
      }
    }
    this.updatePvpHud();
  }

  updatePvpHud() {
    this.players.forEach((p, i) => {
      const box = document.getElementById('pvpBar' + (i + 1));
      box.style.setProperty('--pc', p.color);
      box.querySelector('.bar-fill').style.width = clamp(p.health / p.maxHealth, 0, 1) * 100 + '%';
      box.querySelector('.pvp-wins').textContent = '⭐'.repeat(this.pvpWins[i]) + '☆'.repeat(2 - this.pvpWins[i]);
    });
  }

  endPvp() {
    this.state = 'pvpover';
    const w = this.pvpWins[0] > this.pvpWins[1] ? 0 : 1;
    document.getElementById('pvpHud').classList.add('hidden');
    const el = document.getElementById('pvpOverScreen');
    el.querySelector('.win').textContent = `שחקן ${w + 1} ניצח! 🏆`;
    el.querySelector('.win').style.color = this.players[w].color;
    el.querySelector('.subtitle').textContent = `תוצאה: ${this.pvpWins[0]} - ${this.pvpWins[1]}`;
    el.classList.remove('hidden');
    Music.play('victory', 2);
    Audio_.tone(523, 0.18, 'triangle', 0.15, 784);
  }

  // ---------- upgrades between waves ----------
  showUpgrades() {
    this.upgradeChoices = Loadout.rollUpgrades(this.player);
    this.state = 'upgrade';
    Input.keys.clear(); Input.virtual.clear();
    Loadout.showUpgradeScreen(this.wave, this.upgradeChoices, this.player, u => this.chooseUpgrade(u));
    Audio_.tone(440, 0.15, 'triangle', 0.1, 880);
  }

  chooseUpgrade(u) {
    if (this.state !== 'upgrade') return;
    const p = this.player;
    Loadout.applyUpgrade(p, u);
    this.upgradeLog.push(u.id);
    Audio_.powerup();
    burst(this, p.x, p.y, p.color, 24, 180, 0.5);
    this.state = 'playing';
    this.lastTime = performance.now();
    this.nextWave();
  }

  togglePause(pause) {
    if (pause) { this.state = 'paused'; document.getElementById('pauseScreen').classList.remove('hidden'); }
    else { this.state = 'playing'; document.getElementById('pauseScreen').classList.add('hidden'); }
  }

  // fromLevel/log let "try this level again" rebuild the robot with the upgrades it had then
  startGame(fromLevel, log) {
    this.mode = 'solo';
    this.players = null;
    document.getElementById('pvpHud').classList.add('hidden');
    document.getElementById('pvpOverScreen').classList.add('hidden');
    this.reset();
    this.upgradeLog = (log || []).slice();
    const p = this.player;
    for (const id of this.upgradeLog) {
      const u = UPGRADES.find(x => x.id === id);
      if (u) { u.apply(p); p.upgrades[id] = (p.upgrades[id] || 0) + 1; }
    }
    p.health = p.maxHealth;
    this.wave = (fromLevel || 1) - 1;
    this.state = 'playing';
    for (const id of ['startScreen', 'gameOverScreen', 'hangarScreen', 'upgradeScreen', 'victoryScreen']) document.getElementById(id).classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');
    document.getElementById('highscore').textContent = localStorage.getItem('rs_highscore') || 0;
    document.getElementById('score').textContent = 0;
    Points.refresh();
    this.nextWave();
  }

  retryLevel() { this.startGame(Math.min(this.wave, this.levels.length), this.levelStartLog); }

  get level() { return this.levels[this.wave - 1]; }

  nextWave() {
    this.wave++;
    this.levelStartLog = this.upgradeLog.slice();
    document.getElementById('wave').textContent = `${this.wave}/${this.levels.length}`;
    Campaign.showIntro(this.wave, this.levels.length, this.level.type, this.level);
    // new arena for the new level; the robot starts in the middle
    this.player.x = this.W / 2; this.player.y = this.H / 2;
    this.bullets = [];
    this.setMap(this.level.map || 'classic');
    Music.forLevel(this.level, this.wave);
    Progress.save('2d', this.wave, this.levelStartLog, this.score);
    Progress.refresh('2d');
    this.spawnQueue = Campaign.spawnList(this.level);
    this.spawnTimer = 2.2; // let the "new enemy" card show first
    this.waveActive = true;
  }

  earn(n) {
    n = Math.round(n);
    this.pointsEarned += n;
    Points.add(n);
  }

  onVictory() {
    this.state = 'victory';
    Progress.clear('2d');
    Progress.refresh('2d');
    Music.play('victory', 1);
    Campaign.hideIntro();
    this.earn(300);
    Audio_.tone(523, 0.18, 'triangle', 0.15, 784);
    setTimeout(() => Audio_.tone(784, 0.3, 'triangle', 0.15, 1046), 180);
    const hs = Math.max(this.score, Number(localStorage.getItem('rs_highscore') || 0));
    localStorage.setItem('rs_highscore', hs);
    document.getElementById('victoryStats').textContent = `ניקוד: ${this.score}   |   הרווחת ${this.pointsEarned} נקודות 💰 (כולל 300 בונוס ניצחון)`;
    document.getElementById('victoryScreen').classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  }

  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  spawnPos() {
    const side = (Math.random() * 4) | 0;
    const pad = 30;
    if (side === 0) return { x: rand(pad, this.W - pad), y: pad };
    if (side === 1) return { x: this.W - pad, y: rand(pad, this.H - pad) };
    if (side === 2) return { x: rand(pad, this.W - pad), y: this.H - pad };
    return { x: pad, y: rand(pad, this.H - pad) };
  }

  onEnemyKilled(enemy) {
    this.score += enemy.def.score;
    document.getElementById('score').textContent = this.score;
    this.earn(enemy.def.score / 10);
    if (Math.random() < 0.18) {
      const type = pick(['health', 'overdrive', 'shield']);
      this.powerups.push(new PowerUp(enemy.x, enemy.y, type));
    }
  }

  update(dt) {
    if (this.state !== 'playing') return;
    if (this.mode === 'pvp') { this.updatePvp(dt); return; }

    this.player.update(dt, this);
    this.lavaBurn(this.player, dt);
    if (!this.player.alive) { this.onGameOver(); return; }

    // spawn queue
    if (this.spawnQueue.length > 0) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this.spawnTimer = 0.55;
        const type = this.spawnQueue.shift();
        const pos = this.spawnPos();
        this.enemies.push(new Enemy(pos.x, pos.y, type));
      }
    } else if (this.waveActive && this.enemies.length === 0) {
      this.waveActive = false;
      this.score += 50 * this.wave;
      document.getElementById('score').textContent = this.score;
      this.earn(5 * this.wave);
      this.upgradeTimer = 1.2; // short breather, then the upgrade screen (or the win screen)
    } else if (this.upgradeTimer > 0) {
      this.upgradeTimer -= dt;
      if (this.upgradeTimer <= 0) {
        this.upgradeTimer = 0;
        if (this.level.final) this.onVictory(); else this.showUpgrades();
        return;
      }
    }

    for (const e of this.enemies) e.update(dt, this);
    this.enemies = this.enemies.filter(e => !e.dead);

    for (const b of this.bullets) b.update(dt, this);

    // bullet collisions
    for (const b of this.bullets) {
      if (b.dead) continue;
      if (b.owner === 'player') {
        for (const e of this.enemies) {
          if (e.dead) continue;
          if (dist(b.x, b.y, e.x, e.y) < b.r + e.r) {
            if (b instanceof Missile) { b.explode(this); break; }
            e.takeDamage(b.dmg, this);
            const knock = 90;
            e.knockX += Math.cos(Math.atan2(e.y - b.y, e.x - b.x)) * knock;
            e.knockY += Math.sin(Math.atan2(e.y - b.y, e.x - b.x)) * knock;
            b.dead = true;
            break;
          }
        }
      } else if (b.owner === 'enemy') {
        const p = this.player;
        if (dist(b.x, b.y, p.x, p.y) < b.r + p.r) {
          p.takeDamage(b.dmg, this);
          b.dead = true;
        }
      }
    }
    this.bullets = this.bullets.filter(b => !b.dead);

    for (const pu of this.powerups) pu.update(dt);
    for (const pu of this.powerups) {
      if (pu.dead) continue;
      if (dist(pu.x, pu.y, this.player.x, this.player.y) < pu.r + this.player.r) {
        this.applyPowerup(pu.type);
        pu.dead = true;
      }
    }
    this.powerups = this.powerups.filter(p => !p.dead);

    for (const pt of this.particles) pt.update(dt);
    this.particles = this.particles.filter(p => p.life > 0);

    this.obstacles = this.obstacles.filter(o => !o.dead);
    for (const fx of this.effects) {
      fx.life -= dt;
      if (fx.kind === 'bomb' && fx.life <= 0 && !fx.done) this.explodeBomb(fx);
    }
    this.effects = this.effects.filter(fx => fx.life > 0);

    this.shake = Math.max(0, this.shake - dt * 40);

    this.updateHUD();
  }

  applyPowerup(type) {
    Audio_.powerup();
    if (type === 'health') this.player.health = Math.min(this.player.maxHealth, this.player.health + 34);
    if (type === 'overdrive') this.player.overdriveTimer = 6;
    if (type === 'shield') this.player.shieldTimer = 5;
    burst(this, this.player.x, this.player.y, POWERUP_TYPES[type].color, 16, 150, 0.4);
  }

  // a boss bomb lands: hurts every robot inside the red circle
  explodeBomb(fx) {
    fx.done = true;
    for (const p of this.players || [this.player]) {
      if (p.alive && dist(p.x, p.y, fx.x, fx.y) < fx.r + p.r * 0.5) p.takeDamage(fx.dmg, this);
    }
    hitWallsInRadius(this, fx.x, fx.y, fx.r, 30);
    burst(this, fx.x, fx.y, '#ff4d6d', 18, 220, 0.5);
    this.effects.push({ kind: 'ring', x: fx.x, y: fx.y, r0: 10, r1: fx.r, life: 0.3, maxLife: 0.3, color: '255,77,109' });
    this.shake = Math.min(16, this.shake + 5);
    Audio_.explosion();
  }

  updateHUD() {
    document.getElementById('healthFill').style.width = clamp(this.player.health / this.player.maxHealth, 0, 1) * 100 + '%';
    document.getElementById('heatFill').style.width = clamp(this.player.heat / this.player.maxHeat, 0, 1) * 100 + '%';
    const dashPct = 1 - clamp(this.player.dashTimer / this.player.dashCooldown, 0, 1);
    document.getElementById('dashFill').style.width = dashPct * 100 + '%';
    document.getElementById('overheatWarning').classList.toggle('hidden', !this.player.overheated);
    const p = this.player;
    this.setSlot('slotLaser', p.overheated ? 1 : 0, p.overheated);
    this.setSlot('slotMissile', p.cooldowns.missile / p.missileCd);
    this.setSlot('slotMelee', p.cooldowns.melee / p.meleeCd);
    this.setSlot('slotShock', p.cooldowns.shock / p.shockCd);
    this.setSlot('slotDash', p.dashTimer / p.dashCooldown);
  }

  // fill a HUD attack slot's cooldown shade (0 = ready, 1 = just used)
  setSlot(id, frac, blocked) {
    const el = document.getElementById(id);
    el.querySelector('.cd').style.height = clamp(frac, 0, 1) * 100 + '%';
    el.classList.toggle('ready', frac <= 0 && !blocked);
  }

  onGameOver() {
    this.state = 'gameover';
    Music.play('menu', 2);
    Audio_.gameOver();
    const hs = Math.max(this.score, Number(localStorage.getItem('rs_highscore') || 0));
    localStorage.setItem('rs_highscore', hs);
    Campaign.hideIntro();
    document.getElementById('finalStats').textContent = `הגעת לשלב ${this.wave} מתוך ${this.levels.length}   |   ניקוד: ${this.score}   |   הרווחת ${this.pointsEarned} נקודות 💰`;
    document.getElementById('retryBtn').textContent = `נסה שוב את שלב ${this.wave}`;
    document.getElementById('gameOverScreen').classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  }

  draw() {
    const ctx = this.ctx;
    ctx.save();
    ctx.clearRect(0, 0, this.W, this.H);

    if (this.shake > 0.1) {
      ctx.translate(rand(-this.shake, this.shake), rand(-this.shake, this.shake));
    }

    // colorful arena: theme changes every level, floating shapes, rainbow border
    if (!this.decor) this.decor = Fun.makeDecor(this.W, this.H, 34);
    const fdt = this.state === 'playing' || this.state === 'start' || this.state === 'hangar' ? 0.016 : 0;
    ctx.fillStyle = '#7873f5';
    ctx.fillRect(-30, -30, this.W + 60, this.H + 60);
    // bosses get the fiery boss colors, other levels a theme of their own
    const lv = this.mode !== 'pvp' && this.wave > 0 && this.level;
    const themeNum = lv && (lv.boss || lv.final) ? Fun.THEMES.length : this.mode === 'pvp' ? this.pvpRound || 1 : ((this.wave - 1) % (Fun.THEMES.length - 1)) + 1;
    Fun.drawArena(ctx, this.W, this.H, themeNum, this.decor, fdt);

    const tnow = performance.now() / 1000;
    for (const pool of this.lava || []) drawLava(ctx, pool, tnow);
    for (const o of this.obstacles) o.draw(ctx);
    for (const pu of this.powerups) pu.draw(ctx);
    for (const pt of this.particles) pt.draw(ctx);
    for (const e of this.enemies) e.draw(ctx);
    for (const fx of this.effects) this.drawEffect(ctx, fx);
    for (const b of this.bullets) b.draw(ctx);
    if (this.mode === 'pvp' && this.players) {
      for (const p of this.players) {
        if (!p.alive) continue;
        p.draw(ctx);
        ctx.save();
        ctx.font = 'bold 16px Arial'; ctx.textAlign = 'center';
        ctx.lineWidth = 4; ctx.strokeStyle = '#2b1b3d'; ctx.fillStyle = '#ffffff';
        ctx.strokeText('P' + p.num, p.x, p.y - p.r - 12); ctx.fillText('P' + p.num, p.x, p.y - p.r - 12);
        ctx.restore();
      }
    }
    else if (this.player.alive) this.player.draw(ctx);

    ctx.restore();
    this.drawBossBar(ctx);
  }

  drawBossBar(ctx) {
    if (this.state !== 'playing' || this.mode === 'pvp') return;
    const boss = this.enemies.find(e => e.def.isBoss && !e.dead);
    if (!boss) return;
    const info = Campaign.info(boss.type);
    const w = 420, x = (this.W - w) / 2, y = this.H - 104;
    const t = clamp(boss.hp / boss.maxHp, 0, 1);
    ctx.save();
    ctx.fillStyle = 'rgba(40,10,70,0.6)';
    ctx.beginPath(); ctx.roundRect(x - 6, y - 22, w + 12, 42, 12); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 15px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('👑 ' + info.name, this.W / 2, y - 6);
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath(); ctx.roundRect(x, y, w, 12, 6); ctx.fill();
    const g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, '#ff4d6d'); g.addColorStop(0.5, '#ffd23f'); g.addColorStop(1, '#7bdc4f');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.roundRect(x, y, Math.max(6, w * t), 12, 6); ctx.fill();
    ctx.restore();
  }

  drawEffect(ctx, fx) {
    const t = 1 - fx.life / fx.maxLife;
    ctx.save();
    if (fx.kind === 'ring') {
      ctx.strokeStyle = `rgba(${fx.color},${1 - t})`;
      ctx.lineWidth = 6 * (1 - t) + 1;
      ctx.beginPath();
      ctx.arc(fx.x, fx.y, lerp(fx.r0, fx.r1, t), 0, TAU);
      ctx.stroke();
    } else if (fx.kind === 'bomb') {
      // red target circle that fills up, then boom
      ctx.strokeStyle = 'rgba(255,40,80,0.9)';
      ctx.fillStyle = `rgba(255,40,80,${0.15 + 0.35 * t})`;
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.beginPath(); ctx.arc(fx.x, fx.y, fx.r, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(fx.x, fx.y, fx.r * t, 0, TAU); ctx.fill();
      Fun.drawShape(ctx, 'bolt', fx.x, fx.y, 12, '#ffffff', 0, 0.9);
    } else if (fx.kind === 'slash') {
      ctx.translate(fx.x, fx.y);
      ctx.rotate(fx.angle);
      ctx.fillStyle = `rgba(255,120,240,${0.55 * (1 - t)})`;
      ctx.shadowColor = '#ff78f0';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(0, 0, fx.range, -fx.halfArc, fx.halfArc);
      ctx.arc(0, 0, fx.range * 0.45, fx.halfArc, -fx.halfArc, true);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  loop(now) {
    const dt = Math.min(0.033, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.update(dt);
    this.draw();
    if (this.state === 'hangar') this.drawPreviews(now);
    requestAnimationFrame(this.loop.bind(this));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById('game');
  window.game = new Game(canvas);
});
