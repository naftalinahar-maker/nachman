// Colorful look: bright themes per level, a library of fun shapes,
// floating decorations in the arena and on every menu screen.
// Shared by the 2D game (root) and the 3D game (/3d).

const Fun = (() => {
  const TAU = Math.PI * 2;

  // rainbow-ish candy palette used for decorations, obstacles and confetti
  const PALETTE = ['#ff4d6d', '#ff8a3d', '#ffd23f', '#7bdc4f', '#2ec4b6', '#3da5ff', '#8f5cff', '#ff5fd2', '#00e0ff', '#b6ff3b'];

  // one theme per level (loops after the last); top/bottom = background gradient
  const THEMES = [
    { name: 'שקיעה', top: '#ff9a8b', bottom: '#ff6a88', dots: '#ffffff' },
    { name: 'ים', top: '#4facfe', bottom: '#00f2fe', dots: '#ffffff' },
    { name: 'גן', top: '#96e6a1', bottom: '#38c172', dots: '#fff7a8' },
    { name: 'סוכריות', top: '#f9a8ff', bottom: '#a18cd1', dots: '#ffffff' },
    { name: 'לימון', top: '#ffe259', bottom: '#ffa751', dots: '#ffffff' },
    { name: 'חלל', top: '#5b247a', bottom: '#1bcedf', dots: '#ffe259' },
    { name: 'קשת', top: '#ff6ec4', bottom: '#7873f5', dots: '#ffffff' },
    { name: 'בוס', top: '#f83600', bottom: '#8e2de2', dots: '#ffd23f' },
  ];
  function theme(level) { return THEMES[Math.max(0, (level || 1) - 1) % THEMES.length]; }

  function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }
  function rand(a, b) { return a + Math.random() * (b - a); }

  // mix a hex color toward white (amt 0..1)
  function tint(hex, amt) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    if (isNaN(n)) return hex;
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    r = Math.round(r + (255 - r) * amt); g = Math.round(g + (255 - g) * amt); b = Math.round(b + (255 - b) * amt);
    return `rgb(${r},${g},${b})`;
  }
  // mix a hex color toward black (amt 0..1)
  function shade(hex, amt) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    if (isNaN(n)) return hex;
    const k = 1 - amt;
    return `rgb(${Math.round(((n >> 16) & 255) * k)},${Math.round(((n >> 8) & 255) * k)},${Math.round((n & 255) * k)})`;
  }

  // ---------- shape library (all drawn centered at 0,0 with "radius" s) ----------
  function starPath(ctx, s, points, inner) {
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const rr = i % 2 ? s * inner : s;
      const a = -Math.PI / 2 + (i * Math.PI) / points;
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
  }
  function polyPath(ctx, s, sides, rot) {
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (rot || -Math.PI / 2) + (i * TAU) / sides;
      ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
    }
    ctx.closePath();
  }

  const SHAPES = {
    star(ctx, s) { starPath(ctx, s, 5, 0.45); ctx.fill(); },
    bigstar(ctx, s) { starPath(ctx, s, 8, 0.55); ctx.fill(); },
    heart(ctx, s) {
      ctx.beginPath();
      ctx.moveTo(0, s * 0.85);
      ctx.bezierCurveTo(-s * 1.3, -s * 0.1, -s * 0.55, -s * 1.05, 0, -s * 0.35);
      ctx.bezierCurveTo(s * 0.55, -s * 1.05, s * 1.3, -s * 0.1, 0, s * 0.85);
      ctx.fill();
    },
    flower(ctx, s, color) {
      for (let i = 0; i < 6; i++) {
        const a = (i * TAU) / 6;
        ctx.beginPath(); ctx.arc(Math.cos(a) * s * 0.55, Math.sin(a) * s * 0.55, s * 0.42, 0, TAU); ctx.fill();
      }
      ctx.fillStyle = '#fff36b';
      ctx.beginPath(); ctx.arc(0, 0, s * 0.38, 0, TAU); ctx.fill();
    },
    moon(ctx, s) {
      ctx.beginPath();
      ctx.arc(0, 0, s, Math.PI * 0.3, Math.PI * 1.7);
      ctx.arc(s * 0.45, 0, s * 0.8, Math.PI * 1.45, Math.PI * 0.55, true);
      ctx.closePath(); ctx.fill();
    },
    cloud(ctx, s) {
      ctx.beginPath();
      ctx.arc(-s * 0.5, s * 0.1, s * 0.45, 0, TAU);
      ctx.arc(0, -s * 0.2, s * 0.6, 0, TAU);
      ctx.arc(s * 0.55, s * 0.1, s * 0.45, 0, TAU);
      ctx.rect(-s * 0.5, s * 0.1, s * 1.05, s * 0.45);
      ctx.fill();
    },
    diamond(ctx, s) { ctx.beginPath(); ctx.moveTo(0, -s); ctx.lineTo(s * 0.65, 0); ctx.lineTo(0, s); ctx.lineTo(-s * 0.65, 0); ctx.closePath(); ctx.fill(); },
    triangle(ctx, s) { polyPath(ctx, s, 3); ctx.fill(); },
    hexagon(ctx, s) { polyPath(ctx, s, 6, 0); ctx.fill(); },
    pentagon(ctx, s) { polyPath(ctx, s, 5); ctx.fill(); },
    ring(ctx, s) { ctx.lineWidth = s * 0.3; ctx.strokeStyle = ctx.fillStyle; ctx.beginPath(); ctx.arc(0, 0, s * 0.8, 0, TAU); ctx.stroke(); },
    donut(ctx, s) {
      ctx.lineWidth = s * 0.55; ctx.strokeStyle = ctx.fillStyle;
      ctx.beginPath(); ctx.arc(0, 0, s * 0.65, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < 7; i++) { const a = i * 0.9; ctx.fillRect(Math.cos(a) * s * 0.65 - 2, Math.sin(a) * s * 0.65 - 1, 4, 2); }
    },
    plus(ctx, s) { const w = s * 0.38; ctx.fillRect(-w, -s, w * 2, s * 2); ctx.fillRect(-s, -w, s * 2, w * 2); },
    bolt(ctx, s) {
      ctx.beginPath();
      ctx.moveTo(s * 0.2, -s); ctx.lineTo(-s * 0.55, s * 0.1); ctx.lineTo(-s * 0.05, s * 0.1);
      ctx.lineTo(-s * 0.25, s); ctx.lineTo(s * 0.55, -s * 0.15); ctx.lineTo(s * 0.05, -s * 0.15);
      ctx.closePath(); ctx.fill();
    },
    spiral(ctx, s) {
      ctx.lineWidth = Math.max(2, s * 0.16); ctx.strokeStyle = ctx.fillStyle; ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i <= 60; i++) { const a = i * 0.28, rr = (i / 60) * s; ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
      ctx.stroke();
    },
    smiley(ctx, s) {
      ctx.beginPath(); ctx.arc(0, 0, s, 0, TAU); ctx.fill();
      ctx.fillStyle = '#2b1b3d';
      ctx.beginPath(); ctx.arc(-s * 0.35, -s * 0.25, s * 0.13, 0, TAU); ctx.arc(s * 0.35, -s * 0.25, s * 0.13, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#2b1b3d'; ctx.lineWidth = Math.max(1.5, s * 0.12); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(0, s * 0.05, s * 0.5, 0.2 * Math.PI, 0.8 * Math.PI); ctx.stroke();
    },
    planet(ctx, s, color) {
      ctx.beginPath(); ctx.arc(0, 0, s * 0.6, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(2, s * 0.12);
      ctx.beginPath(); ctx.ellipse(0, 0, s, s * 0.3, -0.4, 0, TAU); ctx.stroke();
    },
    rainbow(ctx, s) {
      const cols = ['#ff4d6d', '#ff8a3d', '#ffd23f', '#7bdc4f', '#3da5ff', '#8f5cff'];
      ctx.lineWidth = s * 0.14;
      cols.forEach((c, i) => { ctx.strokeStyle = c; ctx.beginPath(); ctx.arc(0, s * 0.4, s - i * s * 0.14, Math.PI, TAU); ctx.stroke(); });
    },
    crown(ctx, s) {
      ctx.beginPath();
      ctx.moveTo(-s, s * 0.6); ctx.lineTo(-s, -s * 0.4); ctx.lineTo(-s * 0.5, s * 0.1); ctx.lineTo(0, -s * 0.7);
      ctx.lineTo(s * 0.5, s * 0.1); ctx.lineTo(s, -s * 0.4); ctx.lineTo(s, s * 0.6); ctx.closePath(); ctx.fill();
    },
    note(ctx, s) {
      ctx.beginPath(); ctx.ellipse(-s * 0.3, s * 0.55, s * 0.35, s * 0.26, -0.4, 0, TAU); ctx.fill();
      ctx.fillRect(-s * 0.02, -s * 0.9, s * 0.14, s * 1.45);
      ctx.beginPath(); ctx.moveTo(s * 0.12, -s * 0.9); ctx.quadraticCurveTo(s * 0.8, -s * 0.6, s * 0.5, -s * 0.1); ctx.quadraticCurveTo(s * 0.55, -s * 0.5, s * 0.12, -s * 0.55); ctx.fill();
    },
    candy(ctx, s) {
      ctx.beginPath(); ctx.moveTo(-s, -s * 0.45); ctx.lineTo(-s * 0.45, 0); ctx.lineTo(-s, s * 0.45); ctx.fill();
      ctx.beginPath(); ctx.moveTo(s, -s * 0.45); ctx.lineTo(s * 0.45, 0); ctx.lineTo(s, s * 0.45); ctx.fill();
      ctx.beginPath(); ctx.arc(0, 0, s * 0.5, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = s * 0.12;
      ctx.beginPath(); ctx.arc(0, 0, s * 0.3, 0, Math.PI * 1.4); ctx.stroke();
    },
  };
  const SHAPE_NAMES = Object.keys(SHAPES);

  function drawShape(ctx, kind, x, y, size, color, rot, alpha) {
    const fn = SHAPES[kind] || SHAPES.star;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot || 0);
    if (alpha != null) ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    fn(ctx, size, color);
    ctx.restore();
  }

  // ---------- 2D arena ----------
  function makeDecor(W, H, n) {
    const list = [];
    for (let i = 0; i < n; i++) {
      list.push({
        kind: pick(SHAPE_NAMES), x: rand(0, W), y: rand(0, H),
        size: rand(10, 26), color: pick(PALETTE), rot: rand(0, TAU),
        spin: rand(-0.6, 0.6), vx: rand(-10, 10), vy: rand(-8, 8), bob: rand(0, TAU),
      });
    }
    return list;
  }

  const bgCache = new Map();
  // gradient + polka dots, cached per theme (cheap to blit every frame)
  function background(W, H, level) {
    const key = `${W}x${H}:${(Math.max(1, level || 1) - 1) % THEMES.length}`;
    if (bgCache.has(key)) return bgCache.get(key);
    const th = theme(level);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, th.top); grad.addColorStop(1, th.bottom);
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    // big soft blobs
    for (let i = 0; i < 9; i++) {
      g.globalAlpha = 0.18;
      g.fillStyle = PALETTE[i % PALETTE.length];
      g.beginPath(); g.arc(rand(0, W), rand(0, H), rand(60, 150), 0, TAU); g.fill();
    }
    // polka dots
    g.globalAlpha = 0.16;
    g.fillStyle = th.dots;
    for (let y = 20, row = 0; y < H; y += 40, row++) {
      for (let x = row % 2 ? 40 : 20; x < W; x += 40) { g.beginPath(); g.arc(x, y, 3.5, 0, TAU); g.fill(); }
    }
    g.globalAlpha = 1;
    bgCache.set(key, c);
    return c;
  }

  function drawArena(ctx, W, H, level, decor, dt) {
    ctx.drawImage(background(W, H, level), 0, 0);
    const t = performance.now() / 1000;
    for (const d of decor) {
      d.x += d.vx * dt; d.y += d.vy * dt; d.rot += d.spin * dt;
      if (d.x < -30) d.x = W + 30; if (d.x > W + 30) d.x = -30;
      if (d.y < -30) d.y = H + 30; if (d.y > H + 30) d.y = -30;
      drawShape(ctx, d.kind, d.x, d.y + Math.sin(t * 1.5 + d.bob) * 4, d.size, d.color, d.rot, 0.38);
    }
    // rainbow border
    const g = ctx.createLinearGradient(0, 0, W, 0);
    PALETTE.slice(0, 8).forEach((c, i) => g.addColorStop(i / 7, c));
    ctx.strokeStyle = g;
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, W - 8, H - 8);
  }

  // candy-colored block with stripes, polka dots and a big shape on top
  function drawObstacle(ctx, o) {
    if (!o.fun) o.fun = { color: pick(PALETTE), kind: pick(['star', 'heart', 'flower', 'diamond', 'smiley', 'bolt', 'moon', 'crown']), pattern: (Math.random() * 3) | 0 };
    const f = o.fun, r = 12;
    ctx.save();
    ctx.shadowColor = 'rgba(40,10,60,0.35)'; ctx.shadowOffsetY = 6; ctx.shadowBlur = 8;
    ctx.fillStyle = f.color;
    ctx.beginPath(); ctx.roundRect(o.x, o.y, o.w, o.h, r); ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.save();
    ctx.beginPath(); ctx.roundRect(o.x, o.y, o.w, o.h, r); ctx.clip();
    ctx.fillStyle = tint(f.color, 0.35);
    if (f.pattern === 0) { for (let s = -o.h; s < o.w; s += 16) { ctx.beginPath(); ctx.moveTo(o.x + s, o.y + o.h); ctx.lineTo(o.x + s + 8, o.y + o.h); ctx.lineTo(o.x + s + 8 + o.h, o.y); ctx.lineTo(o.x + s + o.h, o.y); ctx.fill(); } }
    else if (f.pattern === 1) { for (let y = o.y + 8; y < o.y + o.h; y += 14) for (let x = o.x + 8; x < o.x + o.w; x += 14) { ctx.beginPath(); ctx.arc(x, y, 3, 0, TAU); ctx.fill(); } }
    else { for (let y = o.y; y < o.y + o.h; y += 14) ctx.fillRect(o.x, y, o.w, 6); }
    ctx.restore();
    ctx.lineWidth = 3; ctx.strokeStyle = '#ffffff';
    ctx.beginPath(); ctx.roundRect(o.x, o.y, o.w, o.h, r); ctx.stroke();
    drawShape(ctx, f.kind, o.x + o.w / 2, o.y + o.h / 2, Math.min(o.w, o.h) * 0.28, '#ffffff', 0, 0.95);
    ctx.restore();
  }

  // confetti particle in a random fun shape
  function confettiShape() { return pick(['star', 'heart', 'diamond', 'triangle', 'plus', 'circle']); }

  // ---------- menu screens: floating shapes behind every panel ----------
  const SVG = {
    star: '<polygon points="50,5 61,38 95,38 67,58 78,92 50,72 22,92 33,58 5,38 39,38"/>',
    heart: '<path d="M50 88 C10 60 5 30 27 18 C40 11 50 22 50 30 C50 22 60 11 73 18 C95 30 90 60 50 88Z"/>',
    circle: '<circle cx="50" cy="50" r="42"/>',
    triangle: '<polygon points="50,8 94,88 6,88"/>',
    diamond: '<polygon points="50,4 84,50 50,96 16,50"/>',
    hexagon: '<polygon points="27,8 73,8 96,50 73,92 27,92 4,50"/>',
    plus: '<path d="M38 6h24v32h32v24H62v32H38V62H6V38h32z"/>',
    ring: '<circle cx="50" cy="50" r="36" fill="none" stroke-width="14"/>',
    moon: '<path d="M62 8 A42 42 0 1 0 92 70 A34 34 0 1 1 62 8Z"/>',
    flower: '<g><circle cx="50" cy="22" r="18"/><circle cx="76" cy="40" r="18"/><circle cx="66" cy="72" r="18"/><circle cx="34" cy="72" r="18"/><circle cx="24" cy="40" r="18"/><circle cx="50" cy="50" r="14" fill="#fff36b"/></g>',
    bolt: '<polygon points="58,4 18,56 46,56 38,96 82,40 54,40"/>',
    cloud: '<path d="M25 75 A18 18 0 0 1 22 40 A24 24 0 0 1 68 32 A20 20 0 0 1 80 75Z"/>',
  };
  function decorateScreens() {
    const screens = document.querySelectorAll('.overlay');
    const kinds = Object.keys(SVG);
    screens.forEach(ov => {
      if (ov.querySelector('.fun-shapes')) return;
      const box = document.createElement('div');
      box.className = 'fun-shapes';
      box.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 22; i++) {
        const k = kinds[i % kinds.length];
        const c = PALETTE[(i * 3) % PALETTE.length];
        const size = Math.round(rand(26, 70));
        const el = document.createElement('span');
        el.className = 'fun-shape';
        el.style.cssText = `left:${rand(0, 96).toFixed(1)}%;top:${rand(0, 92).toFixed(1)}%;width:${size}px;height:${size}px;` +
          `animation-duration:${rand(6, 14).toFixed(1)}s;animation-delay:-${rand(0, 10).toFixed(1)}s;--spin:${pick([-1, 1]) * Math.round(rand(90, 360))}deg`;
        const fill = k === 'ring' ? `stroke="${c}"` : `fill="${c}"`;
        el.innerHTML = `<svg viewBox="0 0 100 100" ${fill}>${SVG[k]}</svg>`;
        box.appendChild(el);
      }
      ov.prepend(box);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', decorateScreens);
  else decorateScreens();

  return { PALETTE, THEMES, theme, tint, shade, SHAPES, SHAPE_NAMES, drawShape, makeDecor, drawArena, drawObstacle, confettiShape, decorateScreens, pick };
})();
