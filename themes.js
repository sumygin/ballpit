// The looks ballpit can wear. A theme changes how balls, text, controls and the logo are drawn, never
// where anything is. style.css is the original look; themes.css has what each other one changes.
window.Looks = (() => {
  const LIST = [['og', 'classic'], ['pixel', 'pixel'], ['sticker', 'sticker'], ['gumball', 'gumball'],
    ['flat', 'flat'], ['crayon', 'crayon'], ['riso', 'riso'], ['clay', 'clay']];
  const GHOST = '#FFFFFF';
  // the pixel theme's block, in CSS pixels. Chunkier on the website, where there is more room than in the app
  const PX = window.Capacitor?.isNativePlatform?.() ? 1.5 : 4;
  const TAU = Math.PI * 2;
  const root = document.documentElement;
  const listeners = [];
  const sprites = new Map();
  let style = LIST.some(([id]) => id === root.dataset.style) ? root.dataset.style : 'og';
  let ink = '#1c1c1e', bg = '#f6f4ef', dark = false;

  const shade = (hex, k) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k)).join(',')})`;

  function circle(g, x, y, r, fill, line, width) {
    g.beginPath();
    g.arc(x, y, Math.max(0, r), 0, TAU);
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (line) { g.strokeStyle = line; g.lineWidth = width; g.stroke(); }
  }

  // the same numbers every time for the same seed, so a ball keeps its scribble
  const random = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  function wobble(g, r, turns, rnd, jitter) {
    g.beginPath();
    const from = rnd() * TAU;
    for (let i = 0; i <= 22 * turns; i++) {
      const a = from + (i / 22) * TAU, rr = r + (rnd() - 0.5) * jitter;
      g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * rr, Math.sin(a) * rr);
    }
  }

  // each draws one ball round (0, 0). bands is how many levels the habit had; v is 0 to 3, for variety.
  // Sizes are for a ball of radius 25 and scale with it
  const PAINT = {
    og(g, c, bands, r) {
      // a plain ball is its colour inside a border. Each level adds both again, further in
      for (let i = 0; i <= bands; i++) {
        const edge = r * (1 - 0.22 * i);
        circle(g, 0, 0, edge, shade(c, 0.76), c === GHOST && 'rgba(0,0,0,.18)', 1);
        circle(g, 0, 0, edge - r * (i ? 0.11 : 0.14), c);
      }
    },
    sticker(g, c, bands, r) {
      const s = r / 25;
      circle(g, 2 * s, 3 * s, r - s, dark ? '#000' : '#1c1c1e');
      if (dark) circle(g, 0, 0, r - 1.5 * s, shade(c, 0.84), '#000', 2.5 * s); // no white edge, softer colour: less glare
      else {
        circle(g, 0, 0, r - 1.5 * s, '#fff', '#1c1c1e', 2.5 * s);
        circle(g, 0, 0, r - 6 * s, c);
      }
      for (let i = 1; i <= bands; i++) circle(g, 0, 0, r - (6 + i * 6) * s, null, dark ? '#000' : '#fff', 2.5 * s);
      g.beginPath();
      g.arc(0, 0, r * 0.6, 3.5, 4.6);
      g.strokeStyle = dark ? 'rgba(255,255,255,.28)' : '#fff'; g.lineWidth = 3 * s; g.lineCap = 'round'; g.stroke();
    },
    gumball(g, c, bands, r) {
      const base = dark ? shade(c, 0.86) : c;
      const gr = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.04, 0, 0, r * 1.15);
      gr.addColorStop(0, c);
      gr.addColorStop(0.4, base);
      gr.addColorStop(0.72, base);
      gr.addColorStop(1, shade(c, 0.62));
      circle(g, 0, 0, r, gr);
      for (let i = 1; i <= bands; i++) circle(g, 0, 0, r * (1 - 0.2 * i), null, 'rgba(255,255,255,.3)', r * 0.1);
      g.beginPath();
      g.ellipse(-r * 0.36, -r * 0.48, r * 0.2, r * 0.11, -0.6, 0, TAU);
      g.fillStyle = `rgba(255,255,255,${dark ? 0.35 : 0.55})`; g.fill();
    },
    flat(g, c, bands, r) {
      circle(g, 0, 0, r - 0.5, c);
      for (let i = 1; i <= bands; i++) circle(g, 0, 0, r * (1 - 0.22 * i), null, bg, r * 0.11);
    },
    crayon(g, c, bands, r, v) {
      const s = r / 25, rnd = random(11 + v * 97);
      g.save();
      wobble(g, r - 3 * s, 1, rnd, 3 * s);
      g.clip();
      g.strokeStyle = c; g.lineWidth = 5 * s;
      for (let k = -r * 2; k < r * 2; k += 7 * s) {
        g.beginPath(); g.moveTo(k - r, r); g.lineTo(k + r, -r); g.stroke();
      }
      g.restore();
      g.strokeStyle = c; g.lineWidth = 2.6 * s; g.lineCap = 'round';
      wobble(g, r - 2 * s, 1.2, rnd, 3 * s);
      g.stroke();
      g.strokeStyle = ink;
      for (let i = 1; i <= bands; i++) { wobble(g, r * (1 - 0.22 * i), 1.1, rnd, 2 * s); g.stroke(); }
    },
    riso(g, c, bands, r, v) {
      const s = r / 25, blend = dark ? 'screen' : 'multiply';
      g.globalCompositeOperation = blend;
      if (v === 1) { // one in four is printed as dots
        const step = 6 * s;
        for (let y = -r; y < r; y += step) {
          for (let x = -r; x < r; x += step) if (Math.hypot(x + step / 3, y + step / 3) < r - 2 * s) circle(g, x + step / 3, y + step / 3, 2.2 * s, c);
        }
        circle(g, 0, 0, r - s, null, c, 2 * s);
      } else circle(g, 0, 0, r - s, c);
      if (v === 0 || bands) circle(g, 4 * s, -3 * s, r - 2 * s, null, c, 2 * s);
      for (let i = 1; i <= bands; i++) circle(g, 3 * s, -2 * s, r * (1 - 0.22 * i), null, bg, 2.5 * s);
      g.globalCompositeOperation = 'source-over';
    },
    clay(g, c, bands, r) {
      // a soft shadow underneath, then light from the top left, all with gradients (Safari has no canvas blur)
      const below = g.createRadialGradient(0, r * 0.4, r * 0.5, 0, r * 0.4, r * 1.2);
      below.addColorStop(0, `rgba(0,0,0,${dark ? 0.5 : 0.22})`);
      below.addColorStop(1, 'rgba(0,0,0,0)');
      circle(g, 0, r * 0.4, r * 1.2, below);
      circle(g, 0, 0, r - 0.5, c);
      const light = g.createRadialGradient(-r * 0.3, -r * 0.4, 0, -r * 0.1, -r * 0.15, r * 1.15);
      light.addColorStop(0, 'rgba(255,255,255,.4)');
      light.addColorStop(0.5, 'rgba(255,255,255,0)');
      light.addColorStop(0.75, 'rgba(0,0,0,0)');
      light.addColorStop(1, 'rgba(0,0,0,.2)');
      circle(g, 0, 0, r - 0.5, light);
      for (let i = 1; i <= bands; i++) circle(g, 0, 0, r * (1 - 0.25 * i), 'rgba(0,0,0,.12)');
    },
  };

  // the pixel ball is a little picture with one canvas pixel per block
  function blocks(c, bands, cells) {
    const s = document.createElement('canvas');
    s.width = s.height = cells;
    const g = s.getContext('2d'), R = cells / 2;
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const far = Math.hypot(x + 0.5 - R, y + 0.5 - R);
        if (far > R) continue;
        const deep = Math.floor((R - far) / Math.max(1, Math.round(R * 0.11)));
        g.fillStyle = deep % 2 === 0 && deep <= bands * 2 ? shade(c, 0.76) : c;
        g.fillRect(x, y, 1, 1);
      }
    }
    return s;
  }

  // draw a ball at (x, y). Every kind of ball is painted once and then stamped
  function ball(target, color, bands, r, x, y, seed = 0) {
    const pixel = style === 'pixel';
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const size = pixel ? Math.max(2, Math.round((r * 2) / PX)) : Math.max(1, Math.round(r * 2) / 2);
    const v = style === 'riso' || style === 'crayon' ? seed % 4 : 0;
    const key = `${color} ${bands} ${size} ${v} ${dpr}`;
    let s = sprites.get(key);
    if (!s) {
      if (sprites.size > 600) sprites.clear(); // balls change size as they grow and as the pit fills
      if (pixel) s = blocks(color, bands, size);
      else {
        s = document.createElement('canvas');
        s.width = s.height = Math.ceil(size * 3.2 * dpr) + 4; // size is a radius; the rest is room for shadows
        const g = s.getContext('2d');
        g.translate(s.width / 2, s.height / 2);
        g.scale(dpr, dpr);
        PAINT[style](g, color, bands, size, v);
      }
      sprites.set(key, s);
    }
    if (pixel) {
      const w = size * PX, snap = (n) => Math.round(n / PX) * PX;
      target.imageSmoothingEnabled = false;
      target.drawImage(s, snap(x - w / 2), snap(y - w / 2), w, w);
      return;
    }
    const w = s.width / dpr, under = target.globalCompositeOperation;
    if (style === 'riso') target.globalCompositeOperation = dark ? 'screen' : 'multiply';
    target.imageSmoothingEnabled = true;
    target.drawImage(s, x - w / 2, y - w / 2, w, w);
    target.globalCompositeOperation = under;
  }

  // the ring at the top of the page and in the browser tab. The original is the app's own icon
  const drawn = new Map();
  function logo(id = style) {
    if (id === 'og') return 'ballpit_icon.png';
    const key = `${id} ${dark}`;
    if (drawn.has(key)) return drawn.get(key);
    const RED = '#E03333', ORANGE = '#F88907';
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    g.translate(64, 64);
    // the middle is see-through in every theme, like the app's own icon
    const hole = () => {
      g.globalCompositeOperation = 'destination-out';
      circle(g, 0, 0, 33, '#000');
      g.globalCompositeOperation = 'source-over';
    };
    if (id === 'pixel') {
      for (let y = 0; y < 18; y++) {
        for (let x = 0; x < 18; x++) {
          const far = Math.hypot(x - 8.5, y - 8.5);
          if (far > 9.1 || far <= 5.2) continue;
          g.fillStyle = far > 7.1 ? RED : ORANGE;
          g.fillRect(x * 7 - 63, y * 7 - 63, 7, 7);
        }
      }
    } else if (id === 'sticker') {
      circle(g, 3, 5, 56, '#1c1c1e');
      circle(g, 0, 0, 55, RED, '#1c1c1e', 6);
      circle(g, 0, 0, 40, ORANGE);
      hole();
      circle(g, 0, 0, 33, null, '#1c1c1e', 5);
      g.beginPath(); g.arc(0, 0, 46, 3.5, 4.5); g.strokeStyle = dark ? 'rgba(255,255,255,.35)' : '#fff'; g.lineWidth = 7; g.lineCap = 'round'; g.stroke();
    } else if (id === 'gumball' || id === 'clay') {
      circle(g, 0, 0, 58, RED);
      circle(g, 0, 0, 44, ORANGE);
      const gr = g.createRadialGradient(-20, -24, 2, 0, 0, 66);
      gr.addColorStop(0, `rgba(255,255,255,.45)`);
      gr.addColorStop(0.35, 'rgba(255,255,255,0)');
      gr.addColorStop(0.72, 'rgba(0,0,0,0)');
      gr.addColorStop(1, 'rgba(0,0,0,.35)');
      circle(g, 0, 0, 58, gr);
      hole();
    } else if (id === 'flat') {
      circle(g, 0, 0, 47, null, RED, 26);
      circle(g, 0, 0, 22, ORANGE);
    } else if (id === 'crayon') {
      const rnd = random(5);
      g.lineCap = 'round';
      for (const [r, color] of [[54, RED], [50, RED], [46, RED], [36, ORANGE], [32, ORANGE]]) {
        g.strokeStyle = color; g.lineWidth = 7;
        wobble(g, r, 1.15, rnd, 6); g.stroke();
      }
    } else if (id === 'riso') {
      g.globalCompositeOperation = dark ? 'screen' : 'multiply';
      circle(g, -5, 3, 46, null, RED, 22);
      circle(g, 7, -5, 33, null, ORANGE, 18);
    }
    const url = c.toDataURL();
    drawn.set(key, url);
    return url;
  }

  // forget what was drawn, and read the colours again: the theme or light and dark changed
  function refresh() {
    const css = getComputedStyle(root);
    ink = css.getPropertyValue('--ink').trim() || ink;
    bg = css.getPropertyValue('--bg').trim() || bg;
    dark = parseInt(bg.slice(1, 3), 16) < 128;
    sprites.clear();
    const src = logo();
    for (const img of document.querySelectorAll('img.logo')) img.src = src;
    const fav = document.querySelector('#fav');
    if (fav) fav.href = src;
    for (const b of document.querySelectorAll('#looks button')) {
      b.setAttribute('aria-checked', String(b.dataset.look === style));
      b.querySelector('img').src = logo(b.dataset.look);
    }
    for (const fn of listeners) fn();
  }

  function set(id) {
    style = id;
    root.dataset.style = id;
    try { localStorage.setItem('ballpit.style', id); } catch (e) { /* ignore */ }
    refresh();
  }

  const picker = document.querySelector('#looks');
  for (const [id, name] of LIST) {
    const b = document.createElement('button');
    b.type = 'button';
    b.role = 'radio';
    b.dataset.look = id;
    b.innerHTML = '<img alt="" width="22" height="22">';
    b.append(name);
    b.addEventListener('click', () => set(id));
    picker?.append(b);
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => requestAnimationFrame(refresh));

  return {
    ball, refresh, set,
    pixel: () => style === 'pixel',
    onChange: (fn) => listeners.push(fn),
  };
})();
