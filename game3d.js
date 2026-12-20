'use strict';

/* ============================================================
   ROGUE STEEL 3D — the robot-battle arena rendered with Three.js.
   Gameplay runs on the XZ ground plane (same rules as the 2D game);
   Three.js only draws it. Arrows move, one key per attack, Esc pauses.
   ============================================================ */

// ---------- utility ----------
const TAU = Math.PI * 2;
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function rand(a, b) { return a + Math.random() * (b - a); }
function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }
function dist(ax, az, bx, bz) { return Math.hypot(ax - bx, az - bz); }
// angle convention: direction (sin a, cos a) on (x, z), so mesh.rotation.y = a faces it
function angleTo(ax, az, bx, bz) { return Math.atan2(bx - ax, bz - az); }
function angleDiff(a, b) { const d = b - a; return Math.atan2(Math.sin(d), Math.cos(d)); }
function lerp(a, b, t) { return a + (b - a) * t; }

function circleRectCollide(cx, cz, cr, o) {
  const nx = clamp(cx, o.x, o.x + o.w);
  const nz = clamp(cz, o.z, o.z + o.d);
  const dx = cx - nx, dz = cz - nz;
  return dx * dx + dz * dz < cr * cr;
}

function resolveCircleRect(e, o) {
  const nx = clamp(e.x, o.x, o.x + o.w);
  const nz = clamp(e.z, o.z, o.z + o.d);
  let dx = e.x - nx, dz = e.z - nz;
  let d = Math.hypot(dx, dz);
  if (d === 0) { dx = 1; dz = 0; d = 1; }
  if (d < e.r) {
    e.x += (dx / d) * (e.r - d);
    e.z += (dz / d) * (e.r - d);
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
  explosion() { this.noise(0.35, 0.28); this.tone(90, 0.3, 'sine', 0.15, 30); },
  dash() { this.tone(200, 0.15, 'sine', 0.1, 500); },
  powerup() { this.tone(500, 0.12, 'triangle', 0.12, 900); },
  overheat() { this.tone(140, 0.4, 'sawtooth', 0.1, 60); },
  playerHit() { this.tone(160, 0.18, 'square', 0.14, 70); },
  gameOver() { this.tone(220, 0.6, 'sawtooth', 0.15, 40); },
};

// ---------- input ----------
// Keyboard: arrows move, one key per attack. On-screen attack buttons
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

// ---------- shared meshes / materials ----------
const ARENA_W = 60, ARENA_D = 40; // x in [-30, 30], z in [-20, 20]
const HALF_W = ARENA_W / 2, HALF_D = ARENA_D / 2;
const SHOT_Y = 1.9;

const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(1, 12, 10),
  spark: new THREE.BoxGeometry(0.18, 0.18, 0.18),
  ring: new THREE.RingGeometry(0.88, 1, 48),
};
const FUN_COLORS = [0xff4d6d, 0xff8a3d, 0xffd23f, 0x7bdc4f, 0x2ec4b6, 0x3da5ff, 0x8f5cff, 0xff5fd2];
const glowMats = new Map();
function glowMat(color) {
  if (!glowMats.has(color)) glowMats.set(color, new THREE.MeshBasicMaterial({ color }));
  return glowMats.get(color);
}
function metal(color, emissive, emissiveIntensity) {
  return new THREE.MeshStandardMaterial({
    color, metalness: 0.6, roughness: 0.4,
    emissive: emissive || 0x000000, emissiveIntensity: emissiveIntensity || 0,
  });
}
function part(geo, mat, sx, sy, sz, x, y, z) {
  const m = new THREE.Mesh(geo, mat);
  m.scale.set(sx, sy, sz);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

// ---------- particles ----------
class Particle {
  constructor(game, x, y, z, vx, vy, vz, life, color, size) {
    this.vx = vx; this.vy = vy; this.vz = vz;
    this.life = life; this.maxLife = life; this.size = size;
    this.mesh = new THREE.Mesh(GEO.spark, glowMat(color));
    this.mesh.position.set(x, y, z);
    game.scene.add(this.mesh);
  }
  update(dt) {
    const p = this.mesh.position;
    p.x += this.vx * dt; p.y += this.vy * dt; p.z += this.vz * dt;
    this.vy -= 14 * dt;
    if (p.y < 0.1) { p.y = 0.1; this.vy *= -0.4; }
    this.vx *= 0.95; this.vz *= 0.95;
    this.life -= dt;
    const s = this.size * clamp(this.life / this.maxLife, 0, 1);
    this.mesh.scale.set(s, s, s);
    this.mesh.rotation.x += dt * 8;
    return this.life > 0;
  }
}

function burst(game, x, y, z, color, count, speed, life) {
  for (let i = 0; i < count && game.particles.length < 500; i++) {
    const a = rand(0, TAU), s = rand(speed * 0.3, speed);
    game.particles.push(new Particle(game, x, y, z,
      Math.sin(a) * s, rand(1, speed * 0.8), Math.cos(a) * s,
      rand(life * 0.5, life), color, rand(0.8, 1.6)));
  }
}

// ---------- bullets ----------
class Bullet {
  constructor(game, x, z, angle, speed, dmg, owner, color, r) {
    this.x = x; this.z = z;
    this.vx = Math.sin(angle) * speed;
    this.vz = Math.cos(angle) * speed;
    this.dmg = dmg; this.owner = owner;
    this.r = r; this.dead = false;
    this.mesh = new THREE.Mesh(GEO.sphere, glowMat(color));
    this.mesh.scale.set(r, r, r * 2.2);
    this.mesh.rotation.y = angle;
    this.mesh.position.set(x, SHOT_Y, z);
    game.scene.add(this.mesh);
  }
  update(dt, game) {
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    if (Math.abs(this.x) > HALF_W + 2 || Math.abs(this.z) > HALF_D + 2) this.dead = true;
    for (const o of game.obstacles) {
      if (o.dead) continue;
      if (circleRectCollide(this.x, this.z, this.r, o)) {
        this.dead = true;
        if (o.breakable && !(this instanceof Missile)) o.hit(this.dmg, game);
        break;
      }
    }
    this.mesh.position.set(this.x, SHOT_Y, this.z);
  }
}

// homing rocket: steers toward the nearest enemy and explodes on impact
class Missile extends Bullet {
  constructor(game, x, z, angle) {
    super(game, x, z, angle, 22, 40, 'player', 0xffd447, 0.35);
    game.scene.remove(this.mesh);
    this.mesh = new THREE.Group();
    const body = part(new THREE.ConeGeometry(0.3, 1.1, 8), metal(0xffd447, 0xffd447, 0.6), 1, 1, 1, 0, 0, 0);
    body.rotation.x = Math.PI / 2; // cone tip points along +Z
    this.mesh.add(body);
    this.mesh.add(part(GEO.sphere, glowMat(0xff8f3d), 0.22, 0.22, 0.22, 0, 0, -0.6));
    game.scene.add(this.mesh);
    this.angle = angle;
    this.blast = 4.7;
    this.turnRate = 4.2;
    this.life = 2.6;
  }
  update(dt, game) {
    let target = null, best = Infinity;
    for (const e of game.enemies) {
      const d = dist(this.x, this.z, e.x, e.z);
      if (!e.dead && d < best) { best = d; target = e; }
    }
    if (target) {
      const diff = angleDiff(this.angle, angleTo(this.x, this.z, target.x, target.z));
      this.angle += clamp(diff, -this.turnRate * dt, this.turnRate * dt);
    }
    const speed = Math.hypot(this.vx, this.vz) + 16 * dt;
    this.vx = Math.sin(this.angle) * speed;
    this.vz = Math.cos(this.angle) * speed;
    this.mesh.rotation.y = this.angle;
    if (Math.random() < 0.7) {
      game.particles.push(new Particle(game, this.x, SHOT_Y, this.z, rand(-1, 1), rand(0, 1.5), rand(-1, 1), 0.4, 0x8a8f99, 1.4));
    }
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
      const d = dist(this.x, this.z, e.x, e.z);
      if (d < this.blast + e.r) {
        e.takeDamage(this.dmg * (d < e.r + this.r ? 1 : 0.6), game);
        const a = angleTo(this.x, this.z, e.x, e.z);
        e.knockX += Math.sin(a) * 16;
        e.knockZ += Math.cos(a) * 16;
      }
    }
    hitWallsInRadius(game, this.x, this.z, this.blast, this.dmg);
    Audio_.explosion();
    burst(game, this.x, SHOT_Y, this.z, 0xffd447, 22, 12, 0.6);
    game.addRing(this.x, this.z, 0.6, this.blast, 0.3, 0xffd447);
    game.shake = Math.min(1.2, game.shake + 0.4);
  }
}

// one entry per attack: key and cooldown (seconds)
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
  health: { color: 0x4fe07d },
  overdrive: { color: 0xffd447 },
  shield: { color: 0x4ff3ff },
};

class PowerUp {
  constructor(game, x, z, type) {
    this.x = x; this.z = z; this.type = type; this.r = 0.9;
    this.life = 9; this.bob = rand(0, TAU); this.dead = false;
    const color = POWERUP_TYPES[type].color;
    this.mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.6), metal(color, color, 0.8));
    this.mesh.castShadow = true;
    game.scene.add(this.mesh);
  }
  update(dt) {
    this.life -= dt;
    this.bob += dt * 4;
    this.mesh.position.set(this.x, 1 + Math.sin(this.bob) * 0.25, this.z);
    this.mesh.rotation.y += dt * 2;
    this.mesh.visible = this.life > 3 || Math.sin(this.life * 20) > -0.3;
    if (this.life <= 0) this.dead = true;
  }
}

// ---------- robot model ----------
// Builds a walking biped: legs swing from the hips, the right arm is the gun.
// `shape` picks the variant: 'dart' = slim with back fins, 'block' = wide with a rocket pod.
function makeRobot(bodyColor, glowColor, scale, shape, hat) {
  const root = new THREE.Group();
  const rig = new THREE.Group();
  rig.scale.setScalar(scale);
  if (shape === 'dart') rig.scale.x *= 0.85;
  if (shape === 'block') rig.scale.x *= 1.15;
  root.add(rig);
  const armor = metal(bodyColor);
  const dark = metal(new THREE.Color(bodyColor).lerp(new THREE.Color(0x2b1b3d), 0.55).getHex());
  const glow = metal(glowColor, glowColor, 1.2);

  const legs = [];
  for (const side of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(side * 0.38, 1.05, 0);
    hip.add(part(GEO.box, dark, 0.32, 0.6, 0.32, 0, -0.3, 0));
    hip.add(part(GEO.box, armor, 0.38, 0.5, 0.42, 0, -0.75, 0.02));
    hip.add(part(GEO.box, dark, 0.44, 0.14, 0.6, 0, -1.0, 0.08));
    rig.add(hip);
    legs.push(hip);
  }
  const torso = new THREE.Group();
  torso.position.y = 1.1;
  torso.add(part(GEO.box, armor, 1.25, 0.95, 0.8, 0, 0.55, 0));
  torso.add(part(GEO.box, dark, 0.9, 0.3, 0.7, 0, 0.0, 0));
  torso.add(part(GEO.sphere, glow, 0.16, 0.16, 0.08, 0, 0.6, 0.41));
  // head with visor
  torso.add(part(GEO.box, armor, 0.55, 0.42, 0.55, 0, 1.25, 0));
  torso.add(part(GEO.box, glow, 0.45, 0.1, 0.05, 0, 1.28, 0.28));
  // shoulders + arms (right arm carries the cannon)
  for (const side of [-1, 1]) {
    torso.add(part(GEO.box, armor, 0.4, 0.4, 0.5, side * 0.8, 0.85, 0));
    torso.add(part(GEO.box, dark, 0.26, 0.7, 0.26, side * 0.8, 0.35, 0.05));
  }
  const cannon = part(new THREE.CylinderGeometry(0.12, 0.16, 0.9, 10), dark, 1, 1, 1, 0.8, 0.05, 0.45);
  cannon.rotation.x = Math.PI / 2;
  torso.add(cannon);
  torso.add(part(GEO.sphere, glow, 0.1, 0.1, 0.1, 0.8, 0.05, 0.92));
  // plasma blade on the left arm, visible only while slashing
  const blade = part(GEO.box, metal(0xff78f0, 0xff78f0, 1.5), 0.08, 0.08, 1.6, -0.8, 0.05, 0.8);
  blade.visible = false;
  torso.add(blade);
  if (shape === 'dart') {
    // swept-back fins and an antenna
    for (const side of [-1, 1]) {
      const fin = part(GEO.box, glow, 0.07, 0.55, 0.75, side * 0.42, 0.95, -0.55);
      fin.rotation.x = -0.5;
      fin.rotation.z = side * 0.35;
      torso.add(fin);
    }
    torso.add(part(GEO.box, dark, 0.05, 0.5, 0.05, 0.18, 1.65, 0));
    torso.add(part(GEO.sphere, glow, 0.07, 0.07, 0.07, 0.18, 1.92, 0));
  } else if (shape === 'block') {
    // rocket pod on the left shoulder + heavy backpack
    torso.add(part(GEO.box, armor, 0.55, 0.45, 0.75, -0.85, 1.3, -0.05));
    for (const dx of [-0.13, 0.13]) torso.add(part(GEO.sphere, glow, 0.09, 0.09, 0.05, -0.85 + dx, 1.3, 0.33));
    torso.add(part(GEO.box, dark, 0.9, 0.7, 0.4, 0, 0.6, -0.55));
    torso.add(part(GEO.box, glow, 0.6, 0.08, 0.05, 0, 0.75, -0.76));
  }
  addHat3D(torso, hat, glowColor);
  rig.add(torso);

  return { root, rig, legs, torso, blade, glow, armor };
}

// hats bought with points sit on top of the head (head top is at y 1.46 in torso space)
function addHat3D(torso, hat, glowColor) {
  if (!hat || hat === 'none') return;
  if (hat === 'antenna') {
    torso.add(part(GEO.box, metal(0xcfe3e8), 0.05, 0.6, 0.05, -0.12, 1.75, -0.05));
    torso.add(part(GEO.sphere, metal(glowColor, glowColor, 1.4), 0.11, 0.11, 0.11, -0.12, 2.08, -0.05));
  } else if (hat === 'horns') {
    const bone = metal(0xf2ead3);
    for (const side of [-1, 1]) {
      const h = part(new THREE.ConeGeometry(0.1, 0.55, 8), bone, 1, 1, 1, side * 0.3, 1.62, 0.05);
      h.rotation.z = -side * 0.6;
      h.rotation.x = 0.25;
      torso.add(h);
    }
  } else if (hat === 'mohawk') {
    const m = metal(glowColor, glowColor, 0.9);
    for (let i = 0; i < 4; i++) {
      const sp = part(new THREE.ConeGeometry(0.08, 0.4 - Math.abs(i - 1.5) * 0.06, 6), m, 1, 1, 1, 0, 1.62, 0.2 - i * 0.14);
      sp.rotation.x = -0.25;
      torso.add(sp);
    }
  } else if (hat === 'crown') {
    const gold = metal(0xffc83d, 0xffa000, 0.45);
    torso.add(part(new THREE.CylinderGeometry(0.3, 0.28, 0.16, 14, 1, true), gold, 1, 1, 1, 0, 1.55, 0));
    for (let i = 0; i < 6; i++) {
      const a = (TAU / 6) * i;
      torso.add(part(new THREE.ConeGeometry(0.06, 0.2, 5), gold, 1, 1, 1, Math.sin(a) * 0.29, 1.72, Math.cos(a) * 0.29));
    }
    torso.add(part(GEO.sphere, metal(0xff3b6b, 0xff3b6b, 0.8), 0.06, 0.06, 0.06, 0, 1.56, 0.3));
  }
}

// ---------- obstacles ----------
class Obstacle {
  constructor(game, x, z, w, d, breakable) {
    this.x = x; this.z = z; this.w = w; this.d = d;
    this.breakable = !!breakable;
    this.hp = this.maxHp = 55;
    if (this.breakable) { this.buildBricks(game); return; }
    const h = rand(2.5, 4);
    const col = FUN_COLORS[(Math.random() * FUN_COLORS.length) | 0];
    const m = new THREE.Mesh(GEO.box, new THREE.MeshStandardMaterial({ color: col, roughness: 0.45, metalness: 0.1, emissive: col, emissiveIntensity: 0.15 }));
    m.scale.set(w, h, d);
    m.position.set(x + w / 2, h / 2, z + d / 2);
    m.castShadow = m.receiveShadow = true;
    game.scene.add(m);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(GEO.box), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
    edge.scale.copy(m.scale);
    edge.position.copy(m.position);
    game.scene.add(edge);
    this.meshes = [m, edge];
  }

  // a wall of colorful bricks that cracks and then shatters
  buildBricks(game) {
    const group = new THREE.Group();
    const cols = [0xff4d6d, 0xff8a3d, 0xffd23f, 0x7bdc4f, 0x3da5ff, 0xb98cff];
    const along = this.w >= this.d ? 'x' : 'z';
    const len = along === 'x' ? this.w : this.d, thick = along === 'x' ? this.d : this.w;
    const rows = 3, bh = 0.7, bl = 1.4;
    this.brickMats = [];
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? bl / 2 : 0;
      for (let u = -off, i = 0; u < len; u += bl, i++) {
        const a = Math.max(0, u), b = Math.min(len, u + bl);
        if (b - a < 0.05) continue;
        const mat = new THREE.MeshStandardMaterial({ color: cols[(r * 3 + i) % cols.length], roughness: 0.6, emissive: 0x000000 });
        this.brickMats.push(mat);
        const mid = (a + b) / 2, size = b - a - 0.06;
        const m = along === 'x'
          ? part(GEO.box, mat, size, bh - 0.06, thick, this.x + mid, bh / 2 + r * bh, this.z + thick / 2)
          : part(GEO.box, mat, thick, bh - 0.06, size, this.x + thick / 2, bh / 2 + r * bh, this.z + mid);
        m.receiveShadow = true;
        group.add(m);
      }
    }
    game.scene.add(group);
    this.group = group;
    this.meshes = [group];
  }

  hit(dmg, game) {
    if (!this.breakable || this.dead) return;
    this.hp -= dmg;
    this.flash = 0.08;
    for (const m of this.brickMats) m.emissive.setHex(0xffffff), m.emissiveIntensity = 0.6;
    // bricks fall off the top as the wall gets weaker
    const left = Math.ceil(this.group.children.length * Math.max(0, this.hp) / this.maxHp);
    while (this.group.children.length > Math.max(1, left)) this.group.remove(this.group.children[this.group.children.length - 1]);
    if (this.hp <= 0) {
      this.dead = true;
      const cx = this.x + this.w / 2, cz = this.z + this.d / 2;
      for (let i = 0; i < 3; i++) burst(game, cx + rand(-1, 1), 1, cz + rand(-1, 1), pick([0xff8fab, 0xbde0fe, 0xfdffb6, 0xcaffbf]), 12, 10, 0.7);
      Audio_.explosion();
      game.shake = Math.min(1.2, game.shake + 0.35);
      if (Math.random() < 0.35) game.powerups.push(new PowerUp(game, cx, cz, pick(['health', 'overdrive', 'shield'])));
    }
  }

  tick(dt) {
    if (this.flash > 0) {
      this.flash -= dt;
      if (this.flash <= 0) for (const m of this.brickMats) m.emissiveIntensity = 0;
    }
  }
}

function hitWallsInRadius(game, x, z, radius, dmg) {
  for (const o of game.obstacles) {
    if (!o.breakable || o.dead) continue;
    const nx = clamp(x, o.x, o.x + o.w), nz = clamp(z, o.z, o.z + o.d);
    if (dist(x, z, nx, nz) < radius) o.hit(dmg, game);
  }
}

// ---------- lava pool: glowing, bubbling, burns robots that stand in it ----------
const LAVA_GEO = new THREE.CircleGeometry(1, 40);
class LavaPool {
  constructor(game, x, z, r) {
    this.x = x; this.z = z; this.r = r;
    this.seed = rand(0, 10);
    this.group = new THREE.Group();
    this.group.position.set(x, 0, z);
    this.mat = new THREE.MeshStandardMaterial({ color: 0xff5a00, emissive: 0xff3a00, emissiveIntensity: 1.1, roughness: 0.4 });
    const pool = new THREE.Mesh(LAVA_GEO, this.mat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = 0.03;
    pool.scale.set(r, r, 1);
    this.group.add(pool);
    const core = new THREE.Mesh(LAVA_GEO, new THREE.MeshBasicMaterial({ color: 0xfff36b }));
    core.rotation.x = -Math.PI / 2;
    core.position.y = 0.05;
    core.scale.set(r * 0.45, r * 0.45, 1);
    this.group.add(core);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r, 0.18, 8, 40), metal(0x7a1f1f, 0xff2d2d, 0.5));
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = 0.05;
    this.group.add(rim);
    this.bubbles = [];
    for (let i = 0; i < 6; i++) {
      const b = new THREE.Mesh(GEO.sphere, glowMat(0xffe14d));
      b.userData = { a: rand(0, TAU), d: rand(0.1, 0.7) * r, ph: rand(0, 1) };
      this.group.add(b);
      this.bubbles.push(b);
    }
    game.scene.add(this.group);
    this.meshes = [this.group];
  }
  tick(dt) {
    const t = performance.now() / 1000;
    this.mat.emissiveIntensity = 0.9 + Math.sin(t * 3 + this.seed) * 0.3;
    for (const b of this.bubbles) {
      const u = b.userData;
      u.ph = (u.ph + dt * 0.7) % 1;
      b.position.set(Math.cos(u.a) * u.d, 0.1 + u.ph * 0.6, Math.sin(u.a) * u.d);
      b.scale.setScalar(0.1 + u.ph * 0.25);
    }
  }
}

// ---------- player ----------
// the shared robot table is in 2D pixels; 16 px = 1 world unit
const PX = 1 / 16;
const MODEL_SCALE = { dart: 1.1, arrow: 1.3, block: 1.55 };

class Player {
  constructor(game, robotKey, colorHex, look) {
    const def = ROBOTS[robotKey] || ROBOTS.warrior;
    this.colorHex = colorHex || '#4ff3ff';
    this.hat = (look && look.hat) || 'none';
    this.trail = (look && look.trail) || 'none';
    this.trailTimer = 0;
    this.def = def;
    this.color = parseInt((colorHex || '#4ff3ff').slice(1), 16);
    this.scale = MODEL_SCALE[def.shape] || 1.3;
    this.x = 0; this.z = 0; this.r = def.r * PX;
    this.angle = Math.PI; // face away from the camera
    this.speed = def.speed * PX;
    this.maxHealth = def.hp; this.health = def.hp;
    this.laserDmg = def.laserDmg;
    this.missileCount = 1;
    this.missileCd = ATTACKS.missile.cooldown;
    this.meleeCd = ATTACKS.melee.cooldown;
    this.meleeRange = 3.6; this.meleeDmg = 32;
    this.shockCd = ATTACKS.shock.cooldown;
    this.shockRadius = 10.6;
    this.upgrades = {};
    this.maxHeat = 100; this.heat = 0;
    this.overheated = false;
    this.fireRate = 0.09; this.fireTimer = 0;
    this.heatPerShot = 9;
    this.heatDecay = 38;
    this.overheatDecay = 22;
    this.dashCooldown = def.dashCd; this.dashTimer = 0;
    this.dashDuration = 0.18; this.dashing = 0;
    this.dashSpeed = 45;
    this.dashDx = 0; this.dashDz = -1;
    this.cooldowns = { missile: 0, melee: 0, shock: 0 };
    this.invuln = 0;
    this.hitFlash = 0;
    this.overdriveTimer = 0;
    this.shieldTimer = 0;
    this.slashTimer = 0;
    this.walk = 0;
    this.alive = true;

    const tint = new THREE.Color(0xdff7ff).lerp(new THREE.Color(this.color), 0.5).getHex();
    this.model = makeRobot(tint, this.color, this.scale, def.shape, this.hat);
    game.scene.add(this.model.root);
    this.shieldMesh = new THREE.Mesh(GEO.sphere, new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.18, depthWrite: false }));
    this.shieldMesh.scale.setScalar(1.8 * this.scale / 1.3);
    this.shieldMesh.position.y = 1.4;
    this.model.root.add(this.shieldMesh);
  }

  get effectiveFireRate() { return this.overdriveTimer > 0 ? this.fireRate * 0.45 : this.fireRate; }
  get effectiveHeatPerShot() { return this.overdriveTimer > 0 ? this.heatPerShot * 0.4 : this.heatPerShot; }

  update(dt, game) {
    const K = this.controls || CONTROLS.solo;
    const down = list => list.some(code => Input.down(code));
    // movement: up = away from the camera (-z)
    let mx = 0, mz = 0;
    if (down(K.up)) mz -= 1;
    if (down(K.down)) mz += 1;
    if (down(K.left)) mx -= 1;
    if (down(K.right)) mx += 1;
    const mlen = Math.hypot(mx, mz);
    if (mlen > 0) { mx /= mlen; mz /= mlen; }

    this.dashTimer = Math.max(0, this.dashTimer - dt);
    if (this.dashing > 0) {
      this.dashing -= dt;
      this.invuln = Math.max(this.invuln, 0.05);
    } else if (down(K.dash) && this.dashTimer <= 0 && mlen > 0) {
      this.dashing = this.dashDuration;
      this.dashTimer = this.dashCooldown;
      this.invuln = this.dashDuration + 0.1;
      Audio_.dash();
      burst(game, this.x, 1, this.z, this.color, 14, 10, 0.4);
    }

    if (this.dashing > 0) {
      this.x += this.dashDx * this.dashSpeed * dt;
      this.z += this.dashDz * this.dashSpeed * dt;
    } else {
      if (mlen > 0) { this.dashDx = mx; this.dashDz = mz; }
      this.x += mx * this.speed * dt;
      this.z += mz * this.speed * dt;
    }
    this.x = clamp(this.x, -HALF_W + this.r, HALF_W - this.r);
    this.z = clamp(this.z, -HALF_D + this.r, HALF_D - this.r);
    for (const o of game.obstacles) resolveCircleRect(this, o);

    // facing follows movement; attacks get a gentle aim-assist inside a cone
    if (mlen > 0 && this.dashing <= 0) {
      const diff = angleDiff(this.angle, Math.atan2(mx, mz));
      this.angle += clamp(diff, -12 * dt, 12 * dt);
    }
    this.walk += dt * (mlen > 0 ? 11 : 0);
    const aim = this.aimAngle(game);

    // trail bought in the hangar: little sparks behind the robot while it moves
    this.trailTimer -= dt;
    if (this.trail !== 'none' && mlen > 0 && this.trailTimer <= 0 && game.particles.length < 450) {
      this.trailTimer = 0.035;
      const bx = this.x - Math.sin(this.angle) * this.r, bz = this.z - Math.cos(this.angle) * this.r;
      const hex = Shop.trailColor(this.trail, this.colorHex);
      game.particles.push(new Particle(game, bx + rand(-0.3, 0.3), rand(0.4, 1.2), bz + rand(-0.3, 0.3),
        rand(-1, 1), rand(0.5, 2.5), rand(-1, 1), 0.5, parseInt(hex.slice(1), 16), this.trail === 'fire' ? 1.5 : 1.1));
    }

    // heat
    if (this.overheated) {
      this.heat -= this.overheatDecay * dt;
      if (this.heat <= 0) { this.heat = 0; this.overheated = false; }
    } else {
      this.heat = Math.max(0, this.heat - this.heatDecay * dt * (this.firing ? 0.15 : 1));
    }

    // laser
    this.fireTimer -= dt;
    this.firing = false;
    if (down(K.laser) && !this.overheated && this.fireTimer <= 0) {
      this.fireTimer = this.effectiveFireRate;
      this.firing = true;
      this.heat = Math.min(this.maxHeat, this.heat + this.effectiveHeatPerShot);
      if (this.heat >= this.maxHeat) { this.overheated = true; Audio_.overheat(); }
      const mz0 = this.muzzle();
      game.bullets.push(new Bullet(game, mz0.x, mz0.z, aim + rand(-0.03, 0.03), 39,
        this.laserDmg + (this.overdriveTimer > 0 ? 3 : 0), 'player', this.color, 0.22));
      Audio_.shoot();
    }

    for (const k in this.cooldowns) this.cooldowns[k] = Math.max(0, this.cooldowns[k] - dt);

    if (down(K.missile) && this.cooldowns.missile <= 0) {
      this.cooldowns.missile = this.missileCd;
      for (let i = 0; i < this.missileCount; i++) {
        const a = aim + (i - (this.missileCount - 1) / 2) * 0.35;
        game.bullets.push(new Missile(game, this.x + Math.sin(a) * 1.3, this.z + Math.cos(a) * 1.3, a));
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
    this.slashTimer = Math.max(0, this.slashTimer - dt);
    this.syncModel();
  }

  // gun barrel tip in world space (the cannon sits on the right arm)
  muzzle() {
    const s = Math.sin(this.angle), c = Math.cos(this.angle);
    const k = this.scale / 1.3;
    return { x: this.x + (s * 1.6 + c * 1.0) * k, z: this.z + (c * 1.6 - s * 1.0) * k };
  }

  // snap toward the closest enemy within ~35° of facing, else shoot straight ahead
  aimAngle(game) {
    let best = null, bestD = Infinity;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const a = angleTo(this.x, this.z, e.x, e.z);
      const d = dist(this.x, this.z, e.x, e.z);
      if (Math.abs(angleDiff(this.angle, a)) < 0.6 && d < 38 && d < bestD) { bestD = d; best = a; }
    }
    return best ?? this.angle;
  }

  // plasma blade: wide arc in front of the robot, heavy damage and knockback
  meleeAttack(game) {
    const range = this.r + this.meleeRange, halfArc = 1.15;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const d = dist(this.x, this.z, e.x, e.z);
      if (d > range + e.r) continue;
      const a = angleTo(this.x, this.z, e.x, e.z);
      if (Math.abs(angleDiff(this.angle, a)) > halfArc && d > this.r + e.r) continue;
      e.takeDamage(this.meleeDmg + (this.overdriveTimer > 0 ? 10 : 0), game);
      e.knockX += Math.sin(a) * 32;
      e.knockZ += Math.cos(a) * 32;
    }
    // the blade also cuts enemy bullets out of the air
    for (const b of game.bullets) {
      if (b.owner !== 'enemy') continue;
      const a = angleTo(this.x, this.z, b.x, b.z);
      if (dist(this.x, this.z, b.x, b.z) < range && Math.abs(angleDiff(this.angle, a)) < halfArc) b.dead = true;
    }
    hitWallsInRadius(game, this.x + Math.sin(this.angle) * range * 0.6, this.z + Math.cos(this.angle) * range * 0.6, range * 0.5, this.meleeDmg);
    this.slashTimer = 0.18;
    game.addSlash(this.x, this.z, this.angle, range, halfArc);
    Audio_.slash();
  }

  // shockwave: hits everything around the robot and erases nearby enemy bullets
  shockwave(game) {
    const radius = this.shockRadius;
    for (const e of game.enemies) {
      if (e.dead) continue;
      const d = dist(this.x, this.z, e.x, e.z);
      if (d > radius + e.r) continue;
      e.takeDamage(22, game);
      const a = angleTo(this.x, this.z, e.x, e.z);
      e.knockX += Math.sin(a) * 44;
      e.knockZ += Math.cos(a) * 44;
    }
    hitWallsInRadius(game, this.x, this.z, radius, 30);
    for (const b of game.bullets) {
      if (b.owner === 'enemy' && dist(this.x, this.z, b.x, b.z) < radius) b.dead = true;
    }
    this.invuln = Math.max(this.invuln, 0.3);
    game.addRing(this.x, this.z, this.r, radius, 0.45, this.color);
    game.shake = Math.min(1.4, game.shake + 0.7);
    Audio_.shockwave();
  }

  takeDamage(amount, game) {
    if (this.invuln > 0 || this.shieldTimer > 0 || !this.alive) return;
    this.health -= amount;
    this.hitFlash = 0.25;
    this.invuln = 0.5;
    Audio_.playerHit();
    game.shake = Math.min(1.2, game.shake + amount * 0.04);
    burst(game, this.x, 1.5, this.z, 0xff5b4d, 10, 8, 0.4);
    if (this.health <= 0) { this.health = 0; this.alive = false; }
  }

  syncModel() {
    const m = this.model;
    m.root.position.set(this.x, 0, this.z);
    m.root.rotation.y = this.angle;
    const swing = Math.sin(this.walk) * 0.6;
    m.legs[0].rotation.x = swing;
    m.legs[1].rotation.x = -swing;
    m.rig.position.y = Math.abs(Math.cos(this.walk)) * 0.08;
    m.torso.rotation.x = this.dashing > 0 ? 0.35 : 0;
    m.torso.rotation.y = this.slashTimer > 0 ? lerp(-0.9, 0.9, 1 - this.slashTimer / 0.18) : 0;
    m.blade.visible = this.slashTimer > 0;
    m.armor.emissive.setHex(this.hitFlash > 0 ? 0xff3322 : 0x000000);
    m.armor.emissiveIntensity = this.hitFlash > 0 ? 0.8 : 0;
    m.glow.emissive.setHex(this.overheated ? 0xff5b4d : this.overdriveTimer > 0 ? 0xffd447 : this.color);
    m.root.visible = !(this.invuln > 0 && this.dashing <= 0 && Math.sin(performance.now() / 30) > 0.3);
    this.shieldMesh.visible = this.shieldTimer > 0;
  }
}

// ---------- enemies ----------
const ENEMY_DEFS = {
  scout:    { r: 0.8, hp: 22, speed: 12, color: 0xff5b4d, score: 60, contactDmg: 12, behavior: 'charge', shape: 'dart' },
  gunner:   { r: 0.95, hp: 34, speed: 7, color: 0xff8f3d, score: 90, contactDmg: 8, behavior: 'ranged', shape: 'square',
              fireRate: 1.3, bulletSpeed: 19, bulletDmg: 8 },
  heavy:    { r: 1.5, hp: 90, speed: 4.4, color: 0xc23bff, score: 160, contactDmg: 10, behavior: 'slam', shape: 'hex',
              slamRadius: 5.6, slamDmg: 26, slamCharge: 1.1 },
  wasp:     { r: 0.75, hp: 18, speed: 14.4, color: 0xffe14d, score: 80, contactDmg: 10, behavior: 'zigzag', shape: 'wasp' },
  spreader: { r: 1.0, hp: 40, speed: 5.6, color: 0xff5fa2, score: 110, contactDmg: 8, behavior: 'spread', shape: 'tri',
              fireRate: 1.7, bulletSpeed: 16, bulletDmg: 7 },
  splitter: { r: 1.25, hp: 55, speed: 6.6, color: 0x9dff4d, score: 120, contactDmg: 10, behavior: 'charge', shape: 'circle', splits: true },
  mini:     { r: 0.56, hp: 10, speed: 13.4, color: 0x9dff4d, score: 20, contactDmg: 6, behavior: 'charge', shape: 'dart' },
  crusher:  { r: 2.1, hp: 420, speed: 5.9, color: 0xff8a3d, score: 500, contactDmg: 18, behavior: 'boss', shape: 'hex',
              fireRate: 0.55, bulletSpeed: 15, bulletDmg: 9, summon: 'scout', isBoss: true,
              patterns: ['aim', 'charge', 'summon', 'charge'] },
  twister:  { r: 2.0, hp: 500, speed: 5, color: 0x00e0ff, score: 650, contactDmg: 16, behavior: 'boss', shape: 'star',
              fireRate: 0.5, bulletSpeed: 14, bulletDmg: 8, summon: 'wasp', isBoss: true,
              patterns: ['spiral', 'ring', 'aim', 'spiral', 'summon'] },
  boss:     { r: 2.5, hp: 800, speed: 5.3, color: 0xff2d55, score: 900, contactDmg: 20, behavior: 'boss', shape: 'boss',
              fireRate: 0.5, bulletSpeed: 16, bulletDmg: 10, summon: 'gunner', isBoss: true,
              patterns: ['aim', 'bombs', 'ring', 'charge', 'spiral', 'summon', 'bombs'] },
};

// built-in enemy, or one made in the enemy builder ('c_<id>', stats in 2D pixels → scaled here)
function enemyDef(type) {
  if (ENEMY_DEFS[type]) return ENEMY_DEFS[type];
  const c = CustomEnemies.get(type);
  if (!c) return ENEMY_DEFS.scout;
  const d = CustomEnemies.toDef(c);
  return { ...d, r: d.r * PX, speed: d.speed * PX, bulletSpeed: d.bulletSpeed * PX, slamRadius: d.slamRadius * PX,
           color: parseInt(d.color.slice(1), 16) };
}

// model size each shape was built for; other sizes are scaled from it
const SHAPE_BASE_R = { dart: 0.8, square: 0.95, hex: 1.5, boss: 2.5, wasp: 0.75, tri: 1.0, circle: 1.25, star: 1.0, diamond: 1.0 };

// flat outline (points in enemy units, +x = front) → a slab lying on the ground plane.
// 2D (x front, y side) maps to 3D (z front, -x side); mirrored parts flip x.
function slabGeometry(pts, h, mirror) {
  const sh = new THREE.Shape();
  pts.forEach(([x, y], i) => {
    const px = mirror ? y : -y, pz = x;
    i ? sh.lineTo(px, pz) : sh.moveTo(px, pz);
  });
  const geo = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false });
  geo.rotateX(Math.PI / 2); // shape y → world z, extrude depth → down
  geo.translate(0, h / 2, 0);
  if (mirror) geo.computeVertexNormals();
  return geo;
}

// an enemy designed in the builder: every part becomes a block, ball or slab
function addDesignedParts(body, def, mats) {
  const r = def.r;
  const matFor = hex => {
    const key = hex || 'base';
    if (!mats[key]) {
      const c = hex ? parseInt(hex.slice(1), 16) : def.color;
      mats[key] = metal(c, c, 0.25);
      mats[key].userData.glow = c;
      mats[key].userData.gi = 0.25;
    }
    return mats[key];
  };
  let layer = 0;
  eachPart({ parts: def.parts, mirror: def.mirror }, (p, mirrored) => {
    const sz = p.s * r;
    const h = Math.max(0.25, sz * 0.9);
    const x3 = (mirrored ? p.y : -p.y) * r, z3 = p.x * r;
    const y3 = r * 0.9 + layer * 0.03;
    layer++;
    const rotY = mirrored ? p.rot : -p.rot;
    if (p.t === 'circle' || p.t === 'eye') {
      const ey = p.t === 'eye' ? y3 + r * 0.45 : y3; // eyes sit on top so the body never hides them
      const m = part(GEO.sphere, p.t === 'eye' ? matFor('#ffffff') : matFor(p.col), sz, p.t === 'eye' ? sz : sz * 0.6, sz, x3, ey, z3);
      body.add(m);
      if (p.t === 'eye') {
        // pupil looks the way the part points
        const px = x3 + Math.sin(rotY) * sz * 0.55, pz = z3 + Math.cos(rotY) * sz * 0.55;
        body.add(part(GEO.sphere, metal(0x111111), sz * 0.5, sz * 0.5, sz * 0.5, px, ey + sz * 0.15, pz));
      }
      return;
    }
    const pts = partOutline(p.t).map(([x, y]) => [x * sz, y * sz]);
    const m = new THREE.Mesh(slabGeometry(pts, h, mirrored), matFor(p.col));
    m.position.set(x3, y3, z3);
    m.rotation.y = rotY;
    m.castShadow = true;
    body.add(m);
  });
}



function makeEnemyModel(def) {
  const root = new THREE.Group();
  const body = new THREE.Group(); // scaled to the enemy's size
  root.add(body);
  const armor = metal(new THREE.Color(def.color).lerp(new THREE.Color(0xffffff), 0.45).getHex(), def.color, 0.25);
  const glow = metal(def.color, def.color, 1.2);
  const parts = { root, armor, glow };
  if (def.shape === 'custom' && def.parts && def.parts.length) {
    const mats = {};
    addDesignedParts(body, def, mats);
    parts.mats = Object.values(mats);
    parts.hover = true;
    root.traverse(o => { if (o.isMesh) o.castShadow = true; });
    return parts;
  }
  const shape = SHAPE_BASE_R[def.shape] ? def.shape : def.shape === 'custom' ? 'circle' : 'dart';
  body.scale.setScalar(def.r / SHAPE_BASE_R[shape]);
  if (shape === 'dart') {
    // hovering arrowhead drone
    const cone = part(new THREE.ConeGeometry(0.7, 1.6, 4), armor, 1, 1, 1, 0, 1.0, 0);
    cone.rotation.x = Math.PI / 2;
    body.add(cone);
    body.add(part(GEO.sphere, glow, 0.25, 0.25, 0.25, 0, 1.0, -0.5));
    parts.hover = true;
  } else if (shape === 'square') {
    const r = makeRobot(0x9a5a3a, def.color, 1.05);
    r.armor.emissive.setHex(def.color); r.armor.emissiveIntensity = 0.12;
    body.add(r.root);
    parts.armor = r.armor; parts.robot = r;
  } else if (shape === 'hex') {
    body.add(part(new THREE.CylinderGeometry(1.4, 1.6, 1.6, 6), armor, 1, 1, 1, 0, 0.9, 0));
    body.add(part(new THREE.CylinderGeometry(0.8, 1.1, 0.8, 6), armor, 1, 1, 1, 0, 2.0, 0));
    body.add(part(GEO.box, glow, 0.9, 0.18, 0.1, 0, 2.05, 0.8));
    for (const side of [-1, 1]) body.add(part(GEO.box, armor, 0.6, 1.4, 0.6, side * 1.7, 1.4, 0.2));
  } else if (shape === 'wasp') {
    // striped flying bug with flapping wings and a stinger
    body.add(part(GEO.sphere, armor, 0.38, 0.32, 0.85, 0, 1.3, 0));
    for (const z of [-0.15, -0.45]) body.add(part(GEO.box, glow, 0.62, 0.5, 0.08, 0, 1.3, z));
    body.add(part(GEO.sphere, glow, 0.16, 0.16, 0.16, 0, 1.38, 0.78));
    const sting = part(new THREE.ConeGeometry(0.1, 0.5, 6), glow, 1, 1, 1, 0, 1.3, -1.05);
    sting.rotation.x = -Math.PI / 2;
    body.add(sting);
    const wingMat = new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: 0.45, side: THREE.DoubleSide });
    parts.wings = [];
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.25, 1.55, 0);
      const w = part(GEO.box, wingMat, 0.9, 0.03, 0.45, side * 0.45, 0, 0);
      pivot.add(w);
      body.add(pivot);
      parts.wings.push({ pivot, side });
    }
    parts.hover = true;
  } else if (shape === 'tri') {
    // three-sided turret with a fan of barrels
    const pyr = part(new THREE.ConeGeometry(1.0, 1.5, 3), armor, 1, 1, 1, 0, 0.75, 0);
    body.add(pyr);
    body.add(part(GEO.sphere, glow, 0.22, 0.22, 0.22, 0, 1.55, 0));
    for (const a of [-0.45, 0, 0.45]) {
      const holder = new THREE.Group();
      holder.position.y = 0.8;
      holder.rotation.y = a;
      const barrel = part(new THREE.CylinderGeometry(0.09, 0.11, 0.9, 8), glow, 1, 1, 1, 0, 0, 0.85);
      barrel.rotation.x = Math.PI / 2;
      holder.add(barrel);
      body.add(holder);
    }
  } else if (shape === 'circle') {
    // rolling ball with a glowing crack around the middle
    body.add(part(GEO.sphere, armor, 1.1, 1.1, 1.1, 0, 1.15, 0));
    const ring = part(new THREE.TorusGeometry(1.12, 0.07, 8, 28), glow, 1, 1, 1, 0, 1.15, 0);
    ring.rotation.y = Math.PI / 2;
    body.add(ring);
    body.add(part(GEO.sphere, glow, 0.22, 0.22, 0.22, 0, 1.25, 1.05));
    parts.hover = true;
  } else if (shape === 'star') {
    // spinning-top star with a glowing core
    const pts = starPoints(5, 1.1, 0.5);
    body.add(new THREE.Mesh(slabGeometry(pts, 0.7, false), armor));
    body.children[body.children.length - 1].position.y = 1.0;
    body.add(part(GEO.sphere, glow, 0.35, 0.35, 0.35, 0, 1.25, 0));
    parts.hover = true;
    parts.spin = body.children[body.children.length - 2];
  } else if (shape === 'diamond') {
    const gem = part(new THREE.OctahedronGeometry(1), armor, 0.75, 0.9, 1.1, 0, 1.3, 0);
    body.add(gem);
    body.add(part(GEO.sphere, glow, 0.2, 0.2, 0.2, 0, 1.3, 0.85));
    parts.hover = true;
  } else { // boss
    const r = makeRobot(0x7a2a38, def.color, 2.4);
    r.armor.emissive.setHex(def.color); r.armor.emissiveIntensity = 0.15;
    body.add(r.root);
    r.torso.add(part(GEO.box, glow, 0.2, 0.6, 0.2, 0, 1.75, 0)); // antenna
    parts.armor = r.armor; parts.robot = r;
  }
  root.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return parts;
}

class Enemy {
  constructor(game, x, z, type) {
    const d = enemyDef(type);
    this.type = type; this.def = d;
    this.zig = rand(0, TAU);
    this.x = x; this.z = z; this.r = d.r;
    this.hp = d.hp; this.maxHp = d.hp;
    this.speed = d.speed;
    this.behavior = d.behavior;
    this.angle = 0;
    this.hitFlash = 0;
    this.dead = false;
    this.fireTimer = rand(0.3, d.fireRate || 1);
    this.slamTelegraph = 0;
    this.knockX = 0; this.knockZ = 0;
    this.bossPattern = 0;
    this.bossTimer = 2;
    this.walk = rand(0, TAU);

    this.model = makeEnemyModel(d);
    game.scene.add(this.model.root);

    if (this.behavior === 'slam') {
      this.slamRing = new THREE.Mesh(GEO.ring, new THREE.MeshBasicMaterial({ color: d.color, transparent: true, side: THREE.DoubleSide }));
      this.slamRing.rotation.x = -Math.PI / 2;
      this.slamRing.visible = false;
      game.scene.add(this.slamRing);
    }
    // billboard health bar
    this.hpBar = new THREE.Group();
    const w = Math.max(1.6, this.r * 2);
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.18), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6 }));
    this.hpFill = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.18), new THREE.MeshBasicMaterial({ color: 0x4fe07d }));
    this.hpFill.position.z = 0.01;
    this.hpBar.add(bg, this.hpFill);
    this.hpBarW = w;
    this.hpBar.visible = false;
    game.scene.add(this.hpBar);
  }

  takeDamage(amount, game) {
    this.hp -= amount;
    this.hitFlash = 0.12;
    burst(game, this.x, 1.2, this.z, this.def.color, 5, 6, 0.3);
    if (this.hp <= 0 && !this.dead) {
      this.dead = true;
      Audio_.explosion();
      const big = !!this.def.isBoss;
      burst(game, this.x, 1.2, this.z, this.def.color, big ? 70 : 20, big ? 18 : 11, 0.8);
      burst(game, this.x, 1.2, this.z, 0xffd447, big ? 30 : 8, big ? 14 : 8, 0.5);
      game.addRing(this.x, this.z, 0.5, big ? 9 : 3, 0.35, this.def.color);
      game.shake = Math.min(1.6, game.shake + (big ? 1.2 : 0.3));
      game.onEnemyKilled(this);
      if (this.def.splits) {
        for (const s of [-1, 1]) {
          const m = new Enemy(game, this.x + s * this.r * 0.6, this.z - s * this.r * 0.6, 'mini');
          m.knockX = s * 14; m.knockZ = -s * 14;
          game.enemies.push(m);
        }
      }
    }
  }

  update(dt, game) {
    const p = game.player;
    const a = angleTo(this.x, this.z, p.x, p.z);
    this.angle = a;
    const d = dist(this.x, this.z, p.x, p.z);
    let moving = false;
    const step = (dir, mul) => {
      this.x += Math.sin(a) * dir * this.speed * (mul || 1) * dt;
      this.z += Math.cos(a) * dir * this.speed * (mul || 1) * dt;
      moving = dir !== 0;
    };

    if (this.behavior === 'charge') {
      step(1);
    } else if (this.behavior === 'zigzag') {
      this.zig += dt * 6;
      const za = a + Math.sin(this.zig) * 1.0;
      this.x += Math.sin(za) * this.speed * dt;
      this.z += Math.cos(za) * this.speed * dt;
      this.angle = za;
      moving = true;
    } else if (this.behavior === 'ranged' || this.behavior === 'spread') {
      const desired = 16;
      step(d < desired - 1.2 ? -1 : d > desired + 1.2 ? 1 : 0);
      this.fireTimer -= dt;
      if (this.fireTimer <= 0 && d < 32) {
        this.fireTimer = this.def.fireRate * rand(0.85, 1.15);
        const angles = this.behavior === 'spread' ? [a - 0.28, a, a + 0.28] : [a];
        for (const sa of angles) game.bullets.push(new Bullet(game, this.x, this.z, sa, this.def.bulletSpeed, this.def.bulletDmg, 'enemy', this.def.color, 0.3));
        Audio_.enemyShoot();
      }
    } else if (this.behavior === 'slam') {
      if (this.slamTelegraph > 0) {
        this.slamTelegraph -= dt;
        if (this.slamTelegraph <= 0) {
          if (d < this.def.slamRadius + this.r) p.takeDamage(this.def.slamDmg, game);
          burst(game, this.x, 0.3, this.z, this.def.color, 24, 12, 0.5);
          game.addRing(this.x, this.z, 0.5, this.def.slamRadius, 0.3, this.def.color);
          game.shake = Math.min(1.2, game.shake + 0.5);
        }
      } else if (d < this.def.slamRadius) {
        this.slamTelegraph = this.def.slamCharge;
      } else {
        step(1);
      }
    } else if (this.behavior === 'boss') {
      moving = this.updateBoss(dt, game, a, d, step) || moving;
    }

    // knockback integration
    if (Math.abs(this.knockX) > 0.05 || Math.abs(this.knockZ) > 0.05) {
      this.x += this.knockX * dt;
      this.z += this.knockZ * dt;
      this.knockX *= 0.85; this.knockZ *= 0.85;
    }

    this.x = clamp(this.x, -HALF_W + this.r, HALF_W - this.r);
    this.z = clamp(this.z, -HALF_D + this.r, HALF_D - this.r);
    for (const o of game.obstacles) resolveCircleRect(this, o);

    // contact damage with player
    if (d < this.r + p.r) {
      p.takeDamage(this.contactDmg() * dt * 3, game);
      const push = (this.r + p.r) - d || 0.1;
      this.x += ((this.x - p.x) / (d || 1)) * push * 0.5;
      this.z += ((this.z - p.z) / (d || 1)) * push * 0.5;
    }

    this.hitFlash = Math.max(0, this.hitFlash - dt);
    if (moving) this.walk += dt * 9;
    this.syncModel(game);
  }

  contactDmg() { return this.def.contactDmg; }

  // ---- boss special attacks ----
  // aim: quick shots · ring: bullets all around · spiral: turning spiral of bullets
  // charge: red warning strip, then a super-fast dash · summon: calls helpers
  // bombs: red circles on the floor that explode
  updateBoss(dt, game, a, d, step) {
    const def = this.def;
    const patterns = def.patterns || ['aim', 'ring'];
    const pat = patterns[this.bossPattern % patterns.length];
    this.bossTimer -= dt;
    const enraged = this.hp < this.maxHp * 0.4; // faster when almost beaten
    const shot = (ang, spd, col) => game.bullets.push(new Bullet(game, this.x, this.z, ang, spd, def.bulletDmg, 'enemy', col || def.color, 0.4));
    let moving = false;
    if (pat !== 'charge' || this.chargeState === undefined) {
      const desired = 17;
      const dir = d < desired - 2 ? -1 : d > desired + 2 ? 1 : 0;
      step(dir, 0.6);
      moving = dir !== 0;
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
        for (let i = 0; i < n; i++) shot(off + (TAU / n) * i, def.bulletSpeed * 0.8, FUN_COLORS[i % FUN_COLORS.length]);
        Audio_.enemyShoot();
      }
    } else if (pat === 'spiral') {
      this.spin = (this.spin || 0) + dt * 3.2;
      if (this.fireTimer <= 0) {
        this.fireTimer = enraged ? 0.07 : 0.1;
        const arms = enraged ? 3 : 2;
        this.spinN = (this.spinN || 0) + 1;
        for (let k = 0; k < arms; k++) shot(this.spin + (TAU / arms) * k, def.bulletSpeed * 0.75, FUN_COLORS[(this.spinN + k) % FUN_COLORS.length]);
        if (this.spinN % 4 === 0) Audio_.enemyShoot();
      }
    } else if (pat === 'charge') {
      if (this.chargeState === undefined) {
        this.chargeState = 'aim'; this.chargeT = 0.9;
        this.chargeAngle = a;
        Audio_.tone(180, 0.5, 'sawtooth', 0.08, 420);
        this.showChargeStrip(game, true);
      }
      this.chargeT -= dt;
      if (this.chargeState === 'aim') {
        this.chargeAngle = a; // keeps aiming until the last moment
        if (this.chargeT <= 0.25) this.chargeState = 'lock';
      } else if (this.chargeState === 'lock') {
        if (this.chargeT <= 0) { this.chargeState = 'go'; this.chargeT = 0.75; this.showChargeStrip(game, false); Audio_.dash(); }
      } else if (this.chargeState === 'go') {
        this.x += Math.sin(this.chargeAngle) * this.speed * 7 * dt;
        this.z += Math.cos(this.chargeAngle) * this.speed * 7 * dt;
        this.angle = this.chargeAngle;
        moving = true;
        if (Math.random() < 0.6) burst(game, this.x, 0.8, this.z, def.color, 2, 5, 0.3);
        const hitWall = Math.abs(this.x) >= HALF_W - this.r - 0.05 || Math.abs(this.z) >= HALF_D - this.r - 0.05;
        if (this.chargeT <= 0 || hitWall) {
          if (hitWall) { game.shake = Math.min(1.6, game.shake + 0.8); Audio_.explosion(); burst(game, this.x, 1, this.z, 0xffffff, 20, 12, 0.6); }
          this.chargeState = 'rest'; this.chargeT = 0.6;
        }
      }
      if (this.chargeState === 'rest' && this.chargeT <= 0) { this.chargeState = undefined; this.bossTimer = 0; }
      if (this.chargeStrip && this.chargeStrip.visible) {
        this.chargeStrip.position.set(this.x, 0.07, this.z);
        this.chargeStrip.rotation.y = this.chargeAngle;
        this.chargeStrip.material.opacity = this.chargeState === 'lock' ? 0.85 : 0.4 + 0.2 * Math.sin(performance.now() / 60);
      }
    } else if (pat === 'summon') {
      if (!this.summoned) {
        this.summoned = true;
        const n = enraged ? 4 : 3;
        for (let i = 0; i < n; i++) {
          const ang = (TAU / n) * i;
          const m = new Enemy(game, this.x + Math.sin(ang) * (this.r + 1.5), this.z + Math.cos(ang) * (this.r + 1.5), def.summon || 'scout');
          game.enemies.push(m);
          game.addRing(m.x, m.z, 0.3, 2.5, 0.4, m.def.color);
        }
        Audio_.powerup();
      }
    } else if (pat === 'bombs') {
      if (this.fireTimer <= 0) {
        this.fireTimer = enraged ? 0.35 : 0.5;
        const p = game.player;
        game.addBomb(clamp(p.x + rand(-5.5, 5.5), -HALF_W + 2, HALF_W - 2), clamp(p.z + rand(-5.5, 5.5), -HALF_D + 2, HALF_D - 2), 3.5, 1.1, 16);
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
    return moving;
  }

  // flat red strip on the floor showing where the boss will dash
  showChargeStrip(game, on) {
    if (!this.chargeStrip) {
      const geo = new THREE.PlaneGeometry(1, 1);
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, 0, 0.5); // starts at the boss, points forward (+z)
      this.chargeStrip = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff2850, transparent: true, opacity: 0.5, depthWrite: false }));
      this.chargeStrip.scale.set(this.r * 1.6, 1, 60);
      game.scene.add(this.chargeStrip);
    }
    this.chargeStrip.visible = on;
  }

  syncModel(game) {
    const m = this.model;
    m.root.position.set(this.x, 0, this.z);
    m.root.rotation.y = this.angle;
    if (m.hover) m.root.position.y = Math.sin(this.walk * 0.7) * 0.2;
    if (m.wings) for (const w of m.wings) w.pivot.rotation.z = w.side * Math.sin(performance.now() / 35) * 0.6;
    if (m.robot) {
      const swing = Math.sin(this.walk) * 0.5;
      m.robot.legs[0].rotation.x = swing;
      m.robot.legs[1].rotation.x = -swing;
    }
    if (this.behavior === 'slam') {
      const charging = this.slamTelegraph > 0;
      this.slamRing.visible = charging;
      if (charging) {
        const t = 1 - this.slamTelegraph / this.def.slamCharge;
        this.slamRing.position.set(this.x, 0.06, this.z);
        this.slamRing.scale.setScalar(Math.max(0.01, this.def.slamRadius * t));
        this.slamRing.material.opacity = 0.9 - t * 0.4;
        m.root.position.y = Math.sin(t * Math.PI) * 0.8;
      }
    }
    const flash = this.hitFlash > 0;
    if (m.spin) m.spin.rotation.y += 0.08;
    for (const mat of m.mats || [m.armor]) {
      mat.emissive.setHex(flash ? 0xffffff : (mat.userData.glow ?? this.def.color));
      mat.emissiveIntensity = flash ? 1 : (mat.userData.gi ?? 0.3);
    }

    this.hpBar.visible = this.hp < this.maxHp;
    if (this.hpBar.visible) {
      const t = clamp(this.hp / this.maxHp, 0, 1);
      this.hpBar.position.set(this.x, this.def.isBoss ? this.r * 2.4 + 1 : this.r * 2 + 1.4, this.z);
      this.hpBar.quaternion.copy(game.camera.quaternion);
      this.hpFill.scale.x = Math.max(0.001, t);
      this.hpFill.position.x = -this.hpBarW * (1 - t) / 2;
      this.hpFill.material.color.setHex(t > 0.5 ? 0x4fe07d : t > 0.25 ? 0xffd447 : 0xff5b4d);
    }
  }

  dispose(game) {
    if (this.chargeStrip) game.scene.remove(this.chargeStrip);
    game.scene.remove(this.model.root, this.hpBar);
    if (this.slamRing) game.scene.remove(this.slamRing);
  }
}

// ---------- game ----------
class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 300);
    this.camFocus = new THREE.Vector3(0, 0, 0);
    this.state = 'start'; // start | hangar | playing | upgrade | paused | gameover
    const saved = Loadout.load();
    this.robotKey = saved.robot;
    this.colorHex = saved.color;
    this.hat = saved.hat;
    this.trail = saved.trail;
    this.upgradeLog = [];
    this.levelStartLog = [];
    this.buildScene();
    this.reset();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    Input.init();
    this.bindUI();
    this.lastTime = performance.now();
    this.renderer.setAnimationLoop(() => this.loop());
  }

  buildScene() {
    const scene = this.scene = new THREE.Scene();
    // colorful sky: a soft gradient from pink to blue
    const sky = document.createElement('canvas');
    sky.width = 4; sky.height = 256;
    const sg = sky.getContext('2d');
    const grad = sg.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#7873f5'); grad.addColorStop(0.55, '#ff6ec4'); grad.addColorStop(1, '#ffd6a5');
    sg.fillStyle = grad; sg.fillRect(0, 0, 4, 256);
    const skyTex = new THREE.CanvasTexture(sky);
    if ('colorSpace' in skyTex) skyTex.colorSpace = THREE.SRGBColorSpace;
    scene.background = skyTex;
    scene.fog = new THREE.Fog(0xff9fd5, 70, 130);

    scene.add(new THREE.HemisphereLight(0xffffff, 0xb07cff, 0.75));
    const sun = new THREE.DirectionalLight(0xffffff, 0.85);
    sun.position.set(-18, 40, 22);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -38, right: 38, top: 30, bottom: -30, near: 1, far: 100 });
    scene.add(sun);
    const rim = new THREE.PointLight(0xff5fd2, 0.5, 70);
    rim.position.set(0, 18, 0);
    scene.add(rim);

    // floor + grid
    // pastel checkerboard floor with polka dots
    const fc = document.createElement('canvas');
    fc.width = 1024; fc.height = 683;
    const fg = fc.getContext('2d');
    const tiles = ['#ff8fc7', '#7cc8ff', '#ffd84d', '#8ee67a', '#b98cff', '#ffad66'];
    const tw = fc.width / 24, th = fc.height / 16;
    for (let ty = 0; ty < 16; ty++) for (let tx = 0; tx < 24; tx++) {
      fg.fillStyle = tiles[(tx + ty * 2) % tiles.length];
      fg.fillRect(tx * tw, ty * th, tw, th);
      fg.fillStyle = 'rgba(255,255,255,0.7)';
      fg.beginPath(); fg.arc(tx * tw + tw / 2, ty * th + th / 2, 3.5, 0, TAU); fg.fill();
    }
    const floorTex = new THREE.CanvasTexture(fc);
    if ('colorSpace' in floorTex) floorTex.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(ARENA_W, ARENA_D), new THREE.MeshStandardMaterial({ map: floorTex, metalness: 0, roughness: 0.9 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const pts = [];
    for (let x = -HALF_W; x <= HALF_W; x += 2.5) pts.push(x, 0.01, -HALF_D, x, 0.01, HALF_D);
    for (let z = -HALF_D; z <= HALF_D; z += 2.5) pts.push(-HALF_W, 0.01, z, HALF_W, 0.01, z);
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 })));

    // glowing low walls around the arena
    const walls = [
      [0, -HALF_D - 0.5, ARENA_W + 2, 1], [0, HALF_D + 0.5, ARENA_W + 2, 1],
      [-HALF_W - 0.5, 0, 1, ARENA_D], [HALF_W + 0.5, 0, 1, ARENA_D],
    ];
    walls.forEach(([x, z, w, d], i) => {
      const col = FUN_COLORS[(i * 2) % FUN_COLORS.length];
      const wallMat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.35, roughness: 0.5 });
      const m = part(GEO.box, wallMat, w, 1.2, d, x, 0.6, z);
      m.receiveShadow = true;
      scene.add(m);
    });

    // lots of big floating shapes around the arena
    const starShape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? 0.45 : 1, a = (i / 10) * TAU - Math.PI / 2;
      i ? starShape.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : starShape.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    const heart = new THREE.Shape();
    heart.moveTo(0, -0.9);
    heart.bezierCurveTo(-1.4, 0.1, -0.6, 1.1, 0, 0.4);
    heart.bezierCurveTo(0.6, 1.1, 1.4, 0.1, 0, -0.9);
    const extrude = sh => new THREE.ExtrudeGeometry(sh, { depth: 0.4, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 2 });
    const shapes = [
      new THREE.TorusGeometry(0.8, 0.3, 12, 28), new THREE.ConeGeometry(0.8, 1.6, 4), new THREE.OctahedronGeometry(1),
      new THREE.IcosahedronGeometry(1), new THREE.DodecahedronGeometry(0.9), extrude(starShape), extrude(heart),
      new THREE.TorusKnotGeometry(0.6, 0.2, 60, 8), new THREE.CylinderGeometry(0.7, 0.7, 0.5, 6), new THREE.SphereGeometry(0.85, 16, 12),
    ];
    this.decor = [];
    for (let i = 0; i < 32; i++) {
      const col = FUN_COLORS[i % FUN_COLORS.length];
      const m = new THREE.Mesh(shapes[i % shapes.length], new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.25, roughness: 0.35, metalness: 0.1 }));
      // ring around the arena, some far and high in the sky
      const a = (i / 32) * TAU + rand(-0.05, 0.05);
      const rad = rand(HALF_W + 6, HALF_W + 26);
      m.position.set(Math.cos(a) * rad, rand(2, 16), Math.sin(a) * rad * 0.8);
      m.scale.setScalar(rand(1.2, 3.2));
      m.rotation.set(rand(0, TAU), rand(0, TAU), 0);
      scene.add(m);
      this.decor.push({ m, baseY: m.position.y, spin: rand(-1, 1), bob: rand(0, TAU) });
    }
  }

  animateDecor(dt) {
    const t = performance.now() / 1000;
    for (const d of this.decor || []) {
      d.m.rotation.y += d.spin * dt;
      d.m.rotation.x += d.spin * 0.5 * dt;
      d.m.position.y = d.baseY + Math.sin(t * 1.2 + d.bob) * 0.8;
    }
  }

  reset() {
    for (const list of [this.bullets, this.enemies, this.particles, this.powerups, this.effects]) {
      if (!list) continue;
      for (const o of list) o.dispose ? o.dispose(this) : this.scene.remove(o.mesh);
    }
    this.clearMap();
    this.removePvpPlayers();
    this.makePlayer();
    this.bullets = [];
    this.enemies = [];
    this.particles = [];
    this.powerups = [];
    this.effects = [];
    this.obstacles = this.makeObstacles();
    this.score = 0;
    this.wave = 0;
    this.shake = 0;
    this.spawnQueue = [];
    this.spawnTimer = 0;
    this.waveActive = false;
    this.upgradeTimer = 0;
    this.upgradeChoices = [];
    this.camFocus.set(0, 0, 0);
    this.levels = Campaign.build();
    this.pointsEarned = 0;
    this.player.syncModel();
  }

  // (re)build the player's robot from the current hangar choice
  makePlayer() {
    if (this.player) this.scene.remove(this.player.model.root);
    this.player = new Player(this, this.robotKey, this.colorHex, { hat: this.hat, trail: this.trail });
    this.player.syncModel();
  }

  makeObstacles() {
    const list = [];
    for (const [sx, sz] of [[-15, -8], [15, -8], [-15, 8], [15, 8], [0, -13], [0, 13]]) {
      const w = rand(3, 5.5), d = rand(3, 5.5);
      list.push(new Obstacle(this, sx - w / 2, sz - d / 2, w, d));
    }
    return list;
  }

  // ---------- maps: every level gets its own arena ----------
  // Layouts are written in the old 2D pixel grid (960 x 640) and converted to world units.
  // classic · walls (breakable) · candy (many pillars) · lava · maze · boss · final · mixed · pvp
  buildMap(name) {
    const W = 960, H = 640;
    const obs = [], lava = [];
    const box = (cx, cy, w, h, br) => obs.push(new Obstacle(this, (cx - w / 2) * PX - HALF_W, (cy - h / 2) * PX - HALF_D, w * PX, h * PX, br));
    const block = (cx, cy, w, h) => box(cx, cy, w, h, false);
    const wall = (cx, cy, w, h) => box(cx, cy, w, h, true);
    const pool = (x, y, r) => lava.push(new LavaPool(this, x * PX - HALF_W, y * PX - HALF_D, r * PX));
    if (name === 'walls') {
      for (const fx of [0.3, 0.7]) { wall(W * fx, H * 0.22, 28, 110); wall(W * fx, H * 0.78, 28, 110); }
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

  clearMap() {
    for (const o of this.obstacles || []) this.scene.remove(...o.meshes);
    for (const l of this.lava || []) this.scene.remove(...l.meshes);
    this.obstacles = []; this.lava = [];
  }

  setMap(name) {
    this.clearMap();
    const m = this.buildMap(name);
    this.obstacles = m.obstacles;
    this.lava = m.lava;
    for (const p of this.players || [this.player]) for (const o of this.obstacles) resolveCircleRect(p, o);
  }

  // lava burns any robot standing in it
  lavaBurn(p, dt) {
    if (!this.lava || !p.alive) return;
    for (const pool of this.lava) {
      if (dist(p.x, p.z, pool.x, pool.z) < pool.r * 0.85) {
        p.takeDamage(7, this);
        if (Math.random() < dt * 20) this.particles.push(new Particle(this, p.x + rand(-0.5, 0.5), 0.3, p.z + rand(-0.5, 0.5), rand(-1, 1), rand(3, 6), rand(-1, 1), 0.5, pick([0xff8a00, 0xfff36b, 0xff2d2d]), 1.3));
        break;
      }
    }
  }

  tickMap(dt) {
    for (const o of this.obstacles) if (o.tick) o.tick(dt);
    for (const l of this.lava || []) l.tick(dt);
    if (this.obstacles.some(o => o.dead)) {
      for (const o of this.obstacles) if (o.dead) this.scene.remove(...o.meshes);
      this.obstacles = this.obstacles.filter(o => !o.dead);
    }
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // pull the camera back on narrow screens so the arena still fits
    this.camDist = w / h < 1.2 ? 1.6 : 1;
    this.camera.updateProjectionMatrix();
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
    Loadout.buildHangar(k => this.selectRobot(k), c => this.selectColor(c), false);
    document.getElementById('resumeBtn').onclick = () => this.togglePause(false);
    document.getElementById('pvpBtn').onclick = () => this.openPvp();
    document.getElementById('pvpGoBtn').onclick = () => this.startPvp();
    document.getElementById('pvpBackBtn').onclick = () => this.backToStart();
    document.getElementById('pvpAgainBtn').onclick = () => this.startPvp();
    document.getElementById('pvpMenuBtn').onclick = () => this.backToStart();
    Progress.mount('3d', p => this.startGame(Math.min(p.level, Campaign.build().length), p.log));
    window.addEventListener('keydown', e => {
      if (this.state === 'builder') { if (e.code === 'Escape') Builder.close(); return; }
      if (isTyping(e)) return;
      if (e.code === 'Escape' || e.code === 'KeyP') {
        if (this.state === 'playing') this.togglePause(true);
        else if (this.state === 'paused') this.togglePause(false);
      }
      if (e.code === 'Enter') {
        if (this.state === 'pvpsetup' || this.state === 'pvpover') { this.startPvp(); return; }
        if (this.state === 'start') this.openHangar();
        else if (this.state === 'hangar' || this.state === 'victory') this.startGame();
        else if (this.state === 'gameover') this.retryLevel();
      }
      if (this.state === 'hangar') {
        const pick = Loadout.hangarKey(e.code, this.robotKey, this.colorHex);
        if (pick && pick.robot) this.selectRobot(pick.robot);
        if (pick && pick.color) this.selectColor(pick.color);
      } else if (this.state === 'upgrade') {
        const num = Loadout.numKey(e.code);
        if (num !== undefined && this.upgradeChoices[num]) this.chooseUpgrade(this.upgradeChoices[num]);
      }
    });
  }

  // =================== 2 players: robot vs robot on one keyboard ===================
  removePvpPlayers() {
    for (const p of this.players || []) this.scene.remove(p.model.root, p.label);
    this.players = null;
  }

  backToStart() {
    this.mode = 'solo';
    this.state = 'start';
    this.reset();
    for (const id of ['pvpScreen', 'pvpOverScreen', 'pvpHud', 'hud', 'pauseScreen']) document.getElementById(id).classList.add('hidden');
    document.getElementById('startScreen').classList.remove('hidden');
    Progress.refresh('3d');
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
      const pk = this.pvpPick[i];
      box.querySelector('.pvp-robots').innerHTML = ROBOT_ORDER.map(k =>
        `<button class="chip ${k === pk.robot ? 'selected' : ''}" data-robot="${k}">${ROBOTS[k].name}</button>`).join('');
      box.querySelector('.pvp-colors').innerHTML = COLORS.map(c =>
        `<button class="swatch ${c.hex === pk.color ? 'selected' : ''}" data-color="${c.hex}" style="background:${c.hex};color:${c.hex}" title="${c.name}"></button>`).join('');
      box.querySelector('.pvp-desc').textContent = ROBOTS[pk.robot].desc;
      box.style.setProperty('--enemy', pk.color);
      for (const b of box.querySelectorAll('[data-robot]')) b.onclick = () => { pk.robot = b.dataset.robot; Audio_.powerup(); this.buildPvpPickers(); };
      for (const b of box.querySelectorAll('[data-color]')) b.onclick = () => { pk.color = b.dataset.color; Audio_.tone(700, 0.08, 'triangle', 0.08, 1000); this.buildPvpPickers(); };
    });
  }

  startPvp() {
    this.mode = 'pvp';
    this.reset();
    this.scene.remove(this.player.model.root); // the campaign robot sits this one out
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

  // floating "P1" / "P2" tag above a robot
  makeLabel(text, color) {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = color; g.strokeStyle = '#ffffff'; g.lineWidth = 6;
    g.beginPath(); g.roundRect(8, 8, 112, 48, 20); g.fill(); g.stroke();
    g.fillStyle = '#ffffff'; g.font = 'bold 34px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 64, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    sp.scale.set(2.4, 1.2, 1);
    sp.renderOrder = 10;
    this.scene.add(sp);
    return sp;
  }

  newPvpRound() {
    this.pvpRound++;
    for (const list of [this.bullets, this.powerups, this.effects]) for (const o of list) o.dispose ? o.dispose(this) : this.scene.remove(o.mesh);
    this.bullets = []; this.powerups = []; this.effects = [];
    this.removePvpPlayers();
    const looks = [{ hat: this.hat, trail: this.trail }, { hat: 'none', trail: 'none' }];
    this.players = [0, 1].map(i => {
      const pk = this.pvpPick[i];
      const p = new Player(this, pk.robot, pk.color, looks[i]);
      p.x = i === 0 ? -24 : 24; p.z = 0;
      p.angle = i === 0 ? Math.PI / 2 : -Math.PI / 2;
      p.controls = i === 0 ? CONTROLS.p1 : CONTROLS.p2;
      p.knockX = 0; p.knockZ = 0;
      p.num = i + 1;
      p.label = this.makeLabel('P' + (i + 1), pk.color);
      p.syncModel();
      return p;
    });
    this.player = this.players[0];
    this.setMap(['pvp', 'walls', 'lava', 'candy', 'maze'][(this.pvpRound - 1) % 5]);
    this.pvpViews = [0, 1].map(i => this.pvpView(i));
    this.pvpPowerTimer = 4;
    this.pvpRoundOver = 0;
    this.showPvpBanner(`סיבוב ${this.pvpRound} — קדימה!`);
    this.updatePvpHud();
  }

  showPvpBanner(text) {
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
      get x() { return opp().x; }, get z() { return opp().z; }, get r() { return opp().r; },
      get dead() { return !opp().alive; },
      get knockX() { return opp().knockX; }, set knockX(v) { opp().knockX = v; },
      get knockZ() { return opp().knockZ; }, set knockZ(v) { opp().knockZ = v; },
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
      // pushed by the other robot's blade / shockwave
      if (Math.abs(p.knockX) > 0.05 || Math.abs(p.knockZ) > 0.05) {
        p.x += p.knockX * dt * 0.6; p.z += p.knockZ * dt * 0.6;
        p.knockX *= 0.85; p.knockZ *= 0.85;
        p.x = clamp(p.x, -HALF_W + p.r, HALF_W - p.r); p.z = clamp(p.z, -HALF_D + p.r, HALF_D - p.r);
        for (const o of this.obstacles) resolveCircleRect(p, o);
        p.syncModel();
      }
      this.lavaBurn(p, dt);
      p.label.position.set(p.x, 4.6 * p.scale / 1.3, p.z);
      p.label.visible = p.alive;
    });
    // robots bump into each other
    if (P[0].alive && P[1].alive) {
      const d = dist(P[0].x, P[0].z, P[1].x, P[1].z), min = P[0].r + P[1].r;
      if (d < min && d > 0) {
        const nx = (P[1].x - P[0].x) / d, nz = (P[1].z - P[0].z) / d, push = (min - d) / 2;
        P[0].x -= nx * push; P[0].z -= nz * push; P[1].x += nx * push; P[1].z += nz * push;
      }
    }
    this.tickMap(dt);

    for (const b of this.bullets) if (!b.dead) b.update(dt, b.team != null ? this.pvpViews[b.team] : this);
    for (const b of this.bullets) {
      if (b.dead || b.team == null) continue;
      const opp = P[1 - b.team];
      if (!opp.alive) continue;
      if (dist(b.x, b.z, opp.x, opp.z) < b.r + opp.r) {
        if (b instanceof Missile) { b.explode(this.pvpViews[b.team]); continue; }
        opp.takeDamage(b.dmg, this);
        b.dead = true;
      }
    }

    // power-ups pop up every few seconds
    this.pvpPowerTimer -= dt;
    if (this.pvpPowerTimer <= 0 && this.powerups.length < 3) {
      this.pvpPowerTimer = rand(5, 8);
      for (let tries = 0; tries < 20; tries++) {
        const x = rand(-HALF_W + 3, HALF_W - 3), z = rand(-HALF_D + 3, HALF_D - 3);
        const blocked = this.obstacles.some(o => circleRectCollide(x, z, 1.3, o)) || this.lava.some(l => dist(x, z, l.x, l.z) < l.r + 1.3);
        if (!blocked) { this.powerups.push(new PowerUp(this, x, z, pick(['health', 'overdrive', 'shield']))); break; }
      }
    }
    for (const pu of this.powerups) {
      pu.update(dt);
      if (pu.dead) continue;
      for (const p of P) {
        if (p.alive && dist(pu.x, pu.z, p.x, p.z) < pu.r + p.r) {
          this.player = p; this.applyPowerup(pu.type); this.player = P[0];
          pu.dead = true; break;
        }
      }
    }

    for (const pt of this.particles) pt.update(dt);
    for (const fx of this.effects) {
      fx.life -= dt;
      fx.update(clamp(1 - fx.life / fx.maxLife, 0, 1));
    }
    this.bullets = this.prune(this.bullets, b => b.dead);
    this.powerups = this.prune(this.powerups, p => p.dead);
    this.particles = this.prune(this.particles, p => p.life <= 0);
    this.effects = this.prune(this.effects, fx => fx.life <= 0);
    this.shake = Math.max(0, this.shake - dt * 2.5);

    // round over?
    if (!this.pvpRoundOver && (!P[0].alive || !P[1].alive)) {
      const winner = P[0].alive ? 0 : P[1].alive ? 1 : -1;
      if (winner >= 0) this.pvpWins[winner]++;
      for (const p of P) if (!p.alive) {
        burst(this, p.x, 1.5, p.z, p.color, 60, 16, 1);
        this.scene.remove(p.model.root, p.label);
      }
      Audio_.explosion();
      this.pvpRoundOver = 2.2;
      this.showPvpBanner(winner >= 0 ? `שחקן ${winner + 1} ניצח בסיבוב!` : 'תיקו!');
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
      box.style.setProperty('--pc', p.colorHex);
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
    el.querySelector('.win').style.color = this.players[w].colorHex;
    el.querySelector('.subtitle').textContent = `תוצאה: ${this.pvpWins[0]} - ${this.pvpWins[1]}`;
    el.classList.remove('hidden');
    for (let i = 0; i < 4; i++) burst(this, this.players[w].x + rand(-3, 3), 2, this.players[w].z + rand(-3, 3), pick(FUN_COLORS), 30, 14, 1.2);
    Music.play('victory', 2);
    Audio_.tone(523, 0.18, 'triangle', 0.15, 784);
  }

  // ---------- hangar: the chosen robot turns on the arena floor ----------
  openHangar() {
    this.state = 'hangar';
    for (const id of ['startScreen', 'gameOverScreen', 'victoryScreen']) document.getElementById(id).classList.add('hidden');
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('hangarScreen').classList.remove('hidden');
    Campaign.hideIntro();
    this.reset();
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

  // something from the "design with points" tab was bought or picked
  applyLook(patch) {
    if (patch.color) this.colorHex = patch.color;
    if (patch.hat) this.hat = patch.hat;
    if (patch.trail) this.trail = patch.trail;
    Audio_.powerup();
    this.afterLoadoutChange();
  }

  selectRobot(key) {
    this.robotKey = key;
    Audio_.powerup();
    this.afterLoadoutChange();
  }

  selectColor(hex) {
    this.colorHex = hex;
    Audio_.tone(700, 0.08, 'triangle', 0.08, 1000);
    this.afterLoadoutChange();
  }

  afterLoadoutChange() {
    Loadout.save({ robot: this.robotKey, color: this.colorHex, hat: this.hat, trail: this.trail });
    const angle = this.player.angle;
    this.makePlayer();
    this.player.angle = angle;
    burst(this, 0, 1.5, 0, this.player.color, 18, 8, 0.6);
    this.refreshHangar();
  }

  refreshHangar() { Loadout.refreshHangar(this.robotKey, this.colorHex); Shop.refresh(); }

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
    burst(this, p.x, 1.5, p.z, p.color, 24, 10, 0.6);
    this.state = 'playing';
    this.lastTime = performance.now();
    this.nextWave();
  }

  togglePause(pause) {
    this.state = pause ? 'paused' : 'playing';
    document.getElementById('pauseScreen').classList.toggle('hidden', !pause);
  }

  // fromLevel/log let "try this level again" rebuild the robot with the upgrades it had then
  startGame(fromLevel, log) {
    this.mode = 'solo';
    for (const id of ['pvpHud', 'pvpOverScreen', 'pvpScreen']) document.getElementById(id).classList.add('hidden');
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
    document.getElementById('score').textContent = 0;
    document.getElementById('highscore').textContent = this.loadHighscore();
    Points.refresh();
    this.nextWave();
  }

  retryLevel() { this.startGame(Math.min(this.wave, this.levels.length), this.levelStartLog); }

  loadHighscore() {
    try { return Number(localStorage.getItem('rs3d_highscore') || 0); } catch (e) { return 0; }
  }

  get level() { return this.levels[this.wave - 1]; }

  nextWave() {
    this.wave++;
    this.levelStartLog = this.upgradeLog.slice();
    document.getElementById('wave').textContent = `${this.wave}/${this.levels.length}`;
    Campaign.showIntro(this.wave, this.levels.length, this.level.type, this.level);
    Music.forLevel(this.level, this.wave);
    Progress.save('3d', this.wave, this.levelStartLog, this.score);
    Progress.refresh('3d');
    // new arena for the new level; the robot starts in the middle
    this.player.x = 0; this.player.z = 0;
    for (const b of this.bullets) this.scene.remove(b.mesh);
    this.bullets = [];
    this.setMap(this.level.map || 'classic');
    this.player.syncModel();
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
    document.getElementById('bossBar').classList.add('hidden');
    Progress.clear('3d');
    Progress.refresh('3d');
    Music.play('victory', 1);
    Campaign.hideIntro();
    this.earn(300);
    Audio_.tone(523, 0.18, 'triangle', 0.15, 784);
    setTimeout(() => Audio_.tone(784, 0.3, 'triangle', 0.15, 1046), 180);
    for (let i = 0; i < 4; i++) burst(this, this.player.x + rand(-3, 3), 2, this.player.z + rand(-3, 3), pick([0xffd447, 0x4ff3ff, 0xff78f0, 0x4fe07d]), 30, 14, 1.2);
    const hs = Math.max(this.score, this.loadHighscore());
    try { localStorage.setItem('rs3d_highscore', hs); } catch (e) { /* storage blocked */ }
    document.getElementById('victoryStats').textContent = `ניקוד: ${this.score}   |   הרווחת ${this.pointsEarned} נקודות 💰 (כולל 300 בונוס ניצחון)`;
    document.getElementById('victoryScreen').classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  }

  spawnPos() {
    const pad = 2;
    const side = (Math.random() * 4) | 0;
    if (side === 0) return { x: rand(-HALF_W + pad, HALF_W - pad), z: -HALF_D + pad };
    if (side === 1) return { x: HALF_W - pad, z: rand(-HALF_D + pad, HALF_D - pad) };
    if (side === 2) return { x: rand(-HALF_W + pad, HALF_W - pad), z: HALF_D - pad };
    return { x: -HALF_W + pad, z: rand(-HALF_D + pad, HALF_D - pad) };
  }

  onEnemyKilled(enemy) {
    this.score += enemy.def.score;
    document.getElementById('score').textContent = this.score;
    this.earn(enemy.def.score / 10);
    if (Math.random() < 0.18) {
      this.powerups.push(new PowerUp(this, enemy.x, enemy.z, pick(['health', 'overdrive', 'shield'])));
    }
  }

  // expanding ground ring (shockwave, explosions, slams)
  addRing(x, z, r0, r1, life, color) {
    const mesh = new THREE.Mesh(GEO.ring, new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.08, z);
    this.scene.add(mesh);
    this.effects.push({ mesh, life, maxLife: life, update: t => {
      mesh.scale.setScalar(lerp(r0, r1, t));
      mesh.material.opacity = 1 - t;
    } });
  }

  // boss bomb: a red target circle on the floor that fills up, then explodes
  addBomb(x, z, r, life, dmg) {
    const group = new THREE.Group();
    group.position.set(x, 0.09, z);
    const ring = new THREE.Mesh(GEO.ring, new THREE.MeshBasicMaterial({ color: 0xff2850, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.scale.setScalar(r);
    const fill = new THREE.Mesh(LAVA_GEO, new THREE.MeshBasicMaterial({ color: 0xff2850, transparent: true, opacity: 0.35, depthWrite: false }));
    fill.rotation.x = -Math.PI / 2;
    group.add(ring, fill);
    this.scene.add(group);
    this.effects.push({ mesh: group, life, maxLife: life, update: t => {
      fill.scale.setScalar(Math.max(0.01, r * t));
      ring.material.opacity = 0.5 + 0.5 * Math.sin(t * 30);
    }, onEnd: () => {
      for (const p of this.players || [this.player]) {
        if (p.alive && dist(p.x, p.z, x, z) < r + p.r * 0.5) p.takeDamage(dmg, this);
      }
      hitWallsInRadius(this, x, z, r, 30);
      burst(this, x, 0.5, z, 0xff4d6d, 18, 12, 0.6);
      this.addRing(x, z, 0.5, r, 0.3, 0xff4d6d);
      this.shake = Math.min(1.4, this.shake + 0.3);
      Audio_.explosion();
    } });
  }

  // flat arc in front of the robot for the plasma blade
  addSlash(x, z, angle, range, halfArc) {
    const geo = new THREE.RingGeometry(range * 0.35, range, 24, 1, -halfArc, halfArc * 2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff78f0, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group();
    holder.position.set(x, 1.0, z);
    holder.rotation.y = angle - Math.PI / 2; // ring's 0 rad (+x) → facing direction
    holder.add(mesh);
    this.scene.add(holder);
    this.effects.push({ mesh: holder, life: 0.18, maxLife: 0.18, update: t => {
      mesh.material.opacity = 0.7 * (1 - t);
    }, dispose: () => { this.scene.remove(holder); geo.dispose(); } });
  }

  update(dt) {
    if (this.state !== 'playing') return;
    if (this.mode === 'pvp') { this.updatePvp(dt); return; }

    this.player.update(dt, this);
    this.lavaBurn(this.player, dt);
    this.tickMap(dt);
    if (!this.player.alive) { this.onGameOver(); return; }

    if (this.spawnQueue.length > 0) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this.spawnTimer = 0.55;
        const pos = this.spawnPos();
        const e = new Enemy(this, pos.x, pos.z, this.spawnQueue.shift());
        this.enemies.push(e);
        this.addRing(pos.x, pos.z, 0.3, 2.5, 0.4, e.def.color);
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

    for (const b of this.bullets) if (!b.dead) b.update(dt, this);
    for (const b of this.bullets) {
      if (b.dead) continue;
      if (b.owner === 'player') {
        for (const e of this.enemies) {
          if (e.dead || dist(b.x, b.z, e.x, e.z) >= b.r + e.r) continue;
          if (b instanceof Missile) { b.explode(this); break; }
          e.takeDamage(b.dmg, this);
          const a = angleTo(b.x, b.z, e.x, e.z);
          e.knockX += Math.sin(a) * 5.6;
          e.knockZ += Math.cos(a) * 5.6;
          b.dead = true;
          break;
        }
      } else if (dist(b.x, b.z, this.player.x, this.player.z) < b.r + this.player.r) {
        this.player.takeDamage(b.dmg, this);
        b.dead = true;
      }
    }

    for (const pu of this.powerups) {
      pu.update(dt);
      if (!pu.dead && dist(pu.x, pu.z, this.player.x, this.player.z) < pu.r + this.player.r) {
        this.applyPowerup(pu.type);
        pu.dead = true;
      }
    }

    for (const pt of this.particles) pt.update(dt);
    for (const fx of this.effects) {
      fx.life -= dt;
      fx.update(clamp(1 - fx.life / fx.maxLife, 0, 1));
      if (fx.life <= 0 && fx.onEnd && !fx.ended) { fx.ended = true; fx.onEnd(); }
    }

    this.enemies = this.prune(this.enemies, e => e.dead);
    this.bullets = this.prune(this.bullets, b => b.dead);
    this.powerups = this.prune(this.powerups, p => p.dead);
    this.particles = this.prune(this.particles, p => p.life <= 0);
    this.effects = this.prune(this.effects, fx => fx.life <= 0);

    this.shake = Math.max(0, this.shake - dt * 2.5);
    this.updateHUD();
  }

  // drop finished objects from a list and take their meshes out of the scene
  prune(list, isDone) {
    const keep = [];
    for (const o of list) {
      if (!isDone(o)) { keep.push(o); continue; }
      if (o.dispose) o.dispose(this);
      else this.scene.remove(o.mesh);
    }
    return keep;
  }

  applyPowerup(type) {
    Audio_.powerup();
    const p = this.player;
    if (type === 'health') p.health = Math.min(p.maxHealth, p.health + 34);
    if (type === 'overdrive') p.overdriveTimer = 6;
    if (type === 'shield') p.shieldTimer = 5;
    burst(this, p.x, 1.2, p.z, POWERUP_TYPES[type].color, 16, 8, 0.5);
  }

  updateHUD() {
    const p = this.player;
    document.getElementById('healthFill').style.width = clamp(p.health / p.maxHealth, 0, 1) * 100 + '%';
    document.getElementById('heatFill').style.width = clamp(p.heat / p.maxHeat, 0, 1) * 100 + '%';
    document.getElementById('overheatWarning').classList.toggle('hidden', !p.overheated);
    this.setSlot('slotLaser', p.overheated ? 1 : 0, p.overheated);
    this.setSlot('slotMissile', p.cooldowns.missile / p.missileCd);
    this.setSlot('slotMelee', p.cooldowns.melee / p.meleeCd);
    this.setSlot('slotShock', p.cooldowns.shock / p.shockCd);
    this.setSlot('slotDash', p.dashTimer / p.dashCooldown);
    // big boss health bar at the bottom of the screen
    const boss = this.enemies.find(e => e.def.isBoss && !e.dead);
    const bar = document.getElementById('bossBar');
    bar.classList.toggle('hidden', !boss);
    if (boss) {
      bar.querySelector('.boss-name').textContent = '👑 ' + Campaign.info(boss.type).name;
      bar.querySelector('.bar-fill').style.width = clamp(boss.hp / boss.maxHp, 0, 1) * 100 + '%';
    }
  }

  // fill a HUD attack slot's cooldown shade (0 = ready, 1 = just used)
  setSlot(id, frac, blocked) {
    const el = document.getElementById(id);
    el.querySelector('.cd').style.height = clamp(frac, 0, 1) * 100 + '%';
    el.classList.toggle('ready', frac <= 0 && !blocked);
  }

  onGameOver() {
    this.state = 'gameover';
    document.getElementById('bossBar').classList.add('hidden');
    Music.play('menu', 2);
    Audio_.gameOver();
    burst(this, this.player.x, 1.5, this.player.z, this.player.color, 60, 16, 1);
    this.scene.remove(this.player.model.root);
    const hs = Math.max(this.score, this.loadHighscore());
    try { localStorage.setItem('rs3d_highscore', hs); } catch (e) { /* storage blocked */ }
    Campaign.hideIntro();
    document.getElementById('finalStats').textContent = `הגעת לשלב ${this.wave} מתוך ${this.levels.length}   |   ניקוד: ${this.score}   |   הרווחת ${this.pointsEarned} נקודות 💰`;
    document.getElementById('retryBtn').textContent = `נסה שוב את שלב ${this.wave}`;
    document.getElementById('gameOverScreen').classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  }

  updateCamera(dt) {
    const p = this.player;
    // follow the player loosely, but keep most of the arena in view
    const pvp = this.mode === 'pvp'; // 2 players: keep the whole arena centered
    this.camFocus.x = lerp(this.camFocus.x, pvp ? 0 : p.x * 0.75, clamp(dt * 4, 0, 1));
    this.camFocus.z = lerp(this.camFocus.z, pvp ? 0 : p.z * 0.7, clamp(dt * 4, 0, 1));
    if (this.state === 'start') {
      const t = performance.now() / 6000;
      this.camera.position.set(Math.sin(t) * 40, 26, Math.cos(t) * 40);
      this.camera.lookAt(0, 0, 0);
      return;
    }
    if (this.state === 'hangar') {
      // close-up of the robot, turning slowly in the upper part of the screen
      this.player.angle += dt * 0.8;
      this.player.syncModel();
      const k = this.camDist || 1;
      this.camera.position.set(0, 7.5 * k, 14 * k);
      this.camera.lookAt(0, -2.2, 0);
      return;
    }
    const k = (this.camDist || 1) * (this.mode === 'pvp' ? 1.25 : 1);
    const sx = this.shake > 0.01 ? rand(-this.shake, this.shake) : 0;
    const sz = this.shake > 0.01 ? rand(-this.shake, this.shake) : 0;
    this.camera.position.set(this.camFocus.x + sx, 27 * k, this.camFocus.z + 21 * k + sz);
    this.camera.lookAt(this.camFocus.x + sx, 0, this.camFocus.z + sz);
  }

  loop() {
    const now = performance.now();
    const dt = Math.min(0.033, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.update(dt);
    // keep particles settling and the camera moving on the game-over screen
    if (this.state === 'gameover' || this.state === 'victory' || this.state === 'pvpover') {
      for (const pt of this.particles) pt.update(dt);
      this.particles = this.prune(this.particles, p => p.life <= 0);
    }
    this.updateCamera(dt);
    this.animateDecor(dt);
    this.renderer.render(this.scene, this.camera);
  }
}

window.game = new Game(document.getElementById('game3d'));
