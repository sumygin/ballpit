(() => {
  'use strict';

  /* ================= palette & helpers ================= */

  // thirty habits at most, each with its own shade of the rainbow. Ten hues, three times over (plain,
  // light, deep), spaced as far apart to the eye as they go while still reading on a dark or light page
  const LIMIT = 30;
  const PALETTE = [
    // the seven rainbow colours, then 23 more shades of them
    '#FF2D2D', '#FF8A00', '#FFD500', '#16B83C', '#0A84FF', '#4B3FE0', '#A93CF0',
    '#BE7F59', '#B1A917', '#06A690', '#6BA4D5', '#9781FF', '#E266F4', '#B778AE', '#FE5A9F',
    '#FEACA6', '#B0D699', '#69EB34', '#20FEE1', '#00D4F9', '#BDE3FF', '#D6AEFF', '#D70F70',
    '#B91C00', '#756600', '#008903', '#00767A', '#6F6ABB', '#A51A9A', '#93516A',
  ];
  const inPalette = (c) => PALETTE.includes(String(c).toUpperCase());

  const VERSION = '1.3.0'; // the one version number; npm run ios copies it to package.json and Xcode
  const KEY = 'ballpit.v1';
  const $ = (s) => document.querySelector(s);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  // a "day" runs from 4am to 4am, so late nights still count as the day before
  const DAY_START_HOUR = 4;
  const logicalNow = () => new Date(Date.now() - DAY_START_HOUR * 3600 * 1000);

  const dayKey = (d = logicalNow()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const shift = (k, n) => {
    const [y, m, d] = k.split('-').map(Number);
    return dayKey(new Date(y, m - 1, d + n));
  };

  const easeOutBack = (t) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  };
  const easeInCubic = (t) => t * t * t;

  /* ================= state ================= */

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.habits)) {
        return { habits: s.habits, balls: Array.isArray(s.balls) ? s.balls : [], deleted: s.deleted || {}, ghosts: s.ghosts || {}, updatedAt: s.updatedAt || 0, ballR: s.ballR };
      }
    } catch (e) { /* ignore */ }
    return { habits: [], balls: [], deleted: {}, ghosts: {}, updatedAt: 0 };
  }

  const state = load();
  const habitById = (id) => state.habits.find((h) => h.id === id);

  // AWAY: what was set aside while signed out. WIPED: when the pit was last emptied, by any tab.
  const AWAY = 'ballpit.away', WIPED = 'ballpit.wiped';
  let wiped = localStorage.getItem(WIPED);

  let erased = false;
  function save() {
    if (erased || catchUp()) return; // leaving the page must not write it all back
    const z = zones.get('') || W;
    const pitW = z.R - z.L || 1;
    const live = balls
      .filter((b) => !b.dying && !b.o) // friends' balls are never saved
      .map((b) => ({ id: b.id, h: b.h, d: b.d, s: b.s, fx: (b.x - z.L) / pitW, fy: W.floor - b.y }));
    // only where this year's balls lie on this device; which balls exist always comes from the history
    state.balls = live;
    state.ballR = R; // a pile saved with smaller balls was lower
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage full / blocked */ }
  }

  // a real change (not just balls moving): bump the timestamp and tell listeners (cloud sync)
  const changeListeners = [];
  function touch() {
    state.updatedAt = Date.now();
    save();
    for (const fn of changeListeners) { try { fn(); } catch (e) { console.error(e); } }
  }

  // remember when each day was changed, so sync can tell a deliberate undo from a day a stale device never saw
  function mark(h, kind, d) {
    if (!h.edits) h.edits = {};
    h.edits[`${kind}:${d}`] = Date.now();
  }

  const hexToRgb = (hex) => {
    const n = parseInt(String(hex).replace('#', '').slice(0, 6), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
    return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  // perceptual-ish colour distance ("redmean")
  function colorDist(a, b) {
    const [r1, g1, b1] = hexToRgb(a), [r2, g2, b2] = hexToRgb(b);
    const rm = (r1 + r2) / 2, dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
  }

  // the first shade nobody has. Past the limit (two devices adding at once) the one furthest from the rest
  function pickColor(habits = state.habits) {
    const used = habits.map((h) => String(h.color).toUpperCase());
    const free = PALETTE.find((c) => !used.includes(c));
    if (free) return free;
    const gap = (c) => Math.min(...used.map((u) => colorDist(c, u)));
    return PALETTE.reduce((a, c) => (gap(c) > gap(a) ? c : a));
  }

  // one-time: give habits from before the current palette new colours, in the order they were added.
  // The choice is kept in `recolor` too, which merging treats as final, so an old copy can't undo it.
  function recolorOld() {
    const done = state.habits.filter((h) => inPalette(h.recolor));
    for (const h of state.habits) {
      if (inPalette(h.recolor)) continue;
      h.before = h.before || h.color; // kept, so the old colours can come back
      h.color = h.recolor = pickColor(done);
      done.push(h);
    }
  }

  /* ================= friends: who is in the pit, and in what colour ================= */

  let view = 'mine';          // 'mine' | 'all' (one shared pit) | 'split' (a pit each)
  let friends = [];           // selected friends: { id, name, slot, balls: [count per habit] }
  const HUES = [4, 210, 135, 42, 275, 320, 180, 90]; // slot 0 is you
  const TONES = [62, 48, 75, 40, 69, 55, 81, 44];
  // one hue per person, one shade of it per habit
  const shade = (slot, i) => hslToHex(HUES[slot % HUES.length], 68, TONES[i % TONES.length]);
  const colorOf = (h) => (view === 'mine' ? h.color : shade(0, state.habits.indexOf(h)));
  // state.ghosts = { habit id: [days] }: what a deleted habit earned stays in the pit, in white
  const GHOST = '#FFFFFF';
  const ghostDays = () => Object.entries(state.ghosts).flatMap(([id, days]) => days.map((d) => [id, d]));
  const zones = new Map();    // split view: owner -> { L, R }; '' is you

  const zoneOf = (b) => zones.get(b.o) || W;
  const apart = (a, b) => view === 'split' && a.o !== b.o;

  function layoutZones() {
    zones.clear();
    if (view !== 'split') return;
    const owners = ['', ...friends.map((f) => f.id)];
    const w = (W.R - W.L) / owners.length;
    owners.forEach((o, i) => zones.set(o, { L: W.L + i * w, R: W.L + (i + 1) * w }));
  }

  /* ================= canvas & world ================= */

  const canvas = $('#pit');
  const ctx = canvas.getContext('2d');
  const side = $('#side');
  let dpr = 1;
  const W = { L: 0, R: 0, top: 0, floor: 0, corner: 0, desktop: true }; // corner: how round the bottom of the pit is

  // the page's size. Not innerWidth and innerHeight: on an iPhone those shrink when the page is zoomed in,
  // which cut the pit off part way
  const vw = () => canvas.clientWidth || window.innerWidth;
  const vh = () => canvas.clientHeight || window.innerHeight;

  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    const cw = Math.round(vw() * dpr), ch = Math.round(vh() * dpr);
    if (canvas.width !== cw) canvas.width = cw; // setting a size clears the canvas, so only when it changed
    if (canvas.height !== ch) canvas.height = ch;
    W.desktop = vw() >= 720;
    W.L = W.desktop ? side.getBoundingClientRect().right : 0;
    W.R = vw();
    // a screen with a home indicator has round corners: the pit goes right to the bottom edge and follows them
    const homeBar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')) || 0;
    const notch = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
    // corner radius in points, told apart by how much room the screen keeps at the top
    const round = notch >= 62 ? 62 : notch >= 55 ? 55 : notch >= 50 ? 44 : notch >= 47 ? 47 : 40;
    W.corner = !W.desktop && homeBar ? round : 0;
    W.floor = vh();
    // on phones the pit is the space under the list, with a lid so balls never go behind it
    W.top = W.desktop ? 0 : Math.min(side.getBoundingClientRect().bottom, W.floor - 60);
    layoutZones();
  }

  /* ================= periods: the pit shows one year, month, week or day ================= */

  const yearOf = (d) => +d.slice(0, 4);
  const SPANS = ['year', 'month', 'week', 'day'];
  let span = 'week';          // how much of the history is in the pit; every visit starts on the week
  let at = dayKey();          // any day inside the period shown

  // days with the same key are in the same period
  const periodKey = (d, s = span) => (s === 'year' ? d.slice(0, 4) : s === 'month' ? d.slice(0, 7) : s === 'week' ? monday(d) : d);
  const inPit = (d) => periodKey(d) === periodKey(at);

  // h.types = [{ from: date, type }], oldest first, once a habit has been switched between keep and quit.
  // Each day is judged by the type it had then, so switching never rewrites earlier results.
  function typeOn(h, d) {
    if (!h.types) return h.type;
    let type = h.types[0].type;
    for (const s of h.types) if (s.from <= d) type = s.type;
    return type;
  }
  const everQuit = (h) => h.type === 'quit' || !!h.types?.some((s) => s.type === 'quit');

  // every day of a habit that has a ball
  function earned(h, t = dayKey()) {
    const out = new Set(Object.keys(h.done).filter((d) => d <= t && typeOn(h, d) === 'keep'));
    if (everQuit(h) && h.settled) {
      for (let d = h.created, g = 0; d <= h.settled && d < t && g < 20000; d = shift(d, 1), g++) if (typeOn(h, d) === 'quit' && !h.slips[d]) out.add(d);
    }
    // a quit day gets its ball as the day starts, and loses it on a slip
    if (typeOn(h, t) === 'quit' && t >= h.created && !h.slips[t]) out.add(t);
    return [...out].sort();
  }

  // call before changing a day, so the pit is already on its period when the ball drops or pops
  function show(d, nextSpan = span) {
    const same = nextSpan === span && periodKey(d) === periodKey(at);
    if (!same) save();
    span = nextSpan;
    at = d;
    if (same) return drawBar();
    balls = balls.filter((b) => b.o);
    queue.length = 0;
    state.balls = [];
    restoreBalls();
    syncFriendBalls();
    R = targetR();
    drawBar();
    save();
  }

  /* ================= physics ================= */

  const H = 1 / 480;          // fixed substep
  const GRAV = 3700;
  const DAMP = 0.99965;
  const REST = 0.31;          // wall/floor restitution
  const FRICTION = 0.985;

  let balls = [];
  let R = 18;                 // global base radius (shrinks as the pit fills)
  const queue = [];           // balls waiting to spawn
  const effects = [];         // spawn rings
  const impacts = [];
  const pointer = { x: -9999, y: -9999, on: false };
  let held = null;            // the ball picked up by a finger or the mouse

  // a level shows as rings inside the ball, not as size
  const bandsOf = (b) => clamp(levelOf(b) - 1, 0, 3);

  const radius = (b) => {
    let k = b.grow < 1 ? easeOutBack(b.grow) : 1;
    if (b.dying) k *= 1 - easeInCubic(b.die);
    if (b.boost) k *= 1 + b.boost;
    return Math.max(0.01, R * b.s * k);
  };
  // sizes only change between frames, so each step uses the size worked out here
  let biggest = 1;
  function measure() {
    biggest = 1;
    for (const b of balls) { b.r = radius(b); if (b.r > biggest) biggest = b.r; }
  }

  function targetR(coming = 0) {
    let n = Math.max(1, balls.filter((b) => !b.dying).length + queue.length + coming);
    let width = W.R - W.L;
    if (view === 'split') { // size for the fullest pit
      const per = new Map([['', queue.length + coming]]);
      for (const b of balls) if (!b.dying) per.set(b.o, (per.get(b.o) || 0) + 1);
      n = Math.max(1, ...per.values());
      width /= zones.size || 1;
    }
    const area = Math.max(1, width * (W.floor - W.top));
    // Few balls are zoomed in on, big enough to feel under a finger or a mouse.
    // As the pit fills they all shrink, like zooming out, so every ball stays on screen
    const maxR = clamp(Math.min(W.R - W.L, W.floor - W.top) / 16, 18, W.desktop ? 56 : 27);
    return clamp(Math.sqrt((0.5 * area) / (n * Math.PI * 1.04)), 2, maxR);
  }

  const AIRBORNE = 24;        // steps without touching anything (50 ms)
  let stepNo = 0;

  function step() {
    stepNo++;
    const g = GRAV * H * H;
    const vmax = 3200 * H;

    for (const b of balls) {
      let vx = (b.x - b.px) * DAMP;
      let vy = (b.y - b.py) * DAMP;
      const v = Math.hypot(vx, vy);
      if (v > vmax) { vx *= vmax / v; vy *= vmax / v; }
      b.sp = v / H;
      b.px = b.x; b.py = b.y;
      if (b === held) { // follows the pointer; what it was doing when let go is the throw
        b.x += (pointer.x - b.x) * 0.08;
        b.y += (Math.max(pointer.y, W.top + b.r) - b.y) * 0.08;
        continue;
      }
      b.x += vx; b.y += vy + g;
    }

    // gentle cursor push
    if (pointer.on && pointer.x > W.L && pointer.y > W.top) {
      const pr = 70;
      for (const b of balls) {
        if (b === held) continue;
        const dx = b.x - pointer.x, dy = b.y - pointer.y;
        const d = Math.hypot(dx, dy), lim = pr + b.r;
        if (d < lim && d > 0.01) {
          const f = ((lim - d) / lim) * 0.9;
          b.x += (dx / d) * f; b.y += (dy / d) * f;
          // a tap as a push takes hold. It must let the ball right go before it can tap again
          if (!b.pushed && d < b.r + 48) {
            b.pushed = true;
            if (stepNo - (b.tapped || -999) > 190) { b.tapped = stepNo; sfx.touch(b.r); haptic(FEEL.push, 50); } // 190 steps is 0.4 s
          }
        } else if (b.pushed && d >= lim) b.pushed = false;
      }
    }

    collide();
    bounds();

    for (const im of impacts) ripple(im);
    impacts.length = 0;
  }

  // synthesised sounds (Web Audio): a soft pop for completing a habit, a tiny tick for ball hits
  const sfx = (() => {
    let ac = null, early = false, lastTick = 0, lastTouch = 0, muted = false;
    try { muted = localStorage.getItem('ballpit.muted') === '1'; } catch (e) { /* ignore */ }
    const AC = window.AudioContext || window.webkitAudioContext;
    // after the computer sleeps, the old context can claim to be running and still play nothing,
    // so a long gap in the clock means: throw it away and start a new one
    let seen = Date.now();
    const dropIfSlept = () => {
      const now = Date.now();
      if (ac && now - seen > 10000) { ac.close().catch(() => {}); ac = null; lastTick = lastTouch = 0; }
      seen = now;
    };
    setInterval(dropIfSlept, 2000);
    const app = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins.BallpitSound : null; // see CapacitorView.swift
    const ready = () => {
      if (muted) return null;
      if (app) return { app, state: 'running', currentTime: performance.now() / 1000 };
      if (!AC) return null;
      dropIfSlept();
      if (!ac) {
        // iPhone Safari otherwise plays nothing while the ringer switch is on silent. The app doesn't either
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
        ac = new AC();
        early = navigator.userActivation?.hasBeenActive === false;
      }
      if (ac.state !== 'running') ac.resume().catch(() => {}); // Safari says 'interrupted', not 'suspended'
      return ac;
    };
    // browsers only allow audio after a tap or key press
    // a finger only counts once it lifts (pointerup), a mouse as soon as it presses
    // the balls refilling after a reload ask for sound before that. Some browsers allow it, but where
    // one doesn't, that early context can stay silent for good, so the first touch replaces it
    const touched = () => {
      if (early && navigator.userActivation.hasBeenActive) {
        early = false;
        if (ac && ac.state !== 'running') { ac.close().catch(() => {}); ac = null; lastTick = lastTouch = 0; }
      }
      ready();
    };
    for (const ev of ['pointerdown', 'pointerup', 'keydown']) addEventListener(ev, touched, { passive: true });

    // each theme colours the same sounds a little. Notes, timing and loudness stay; only the grain of them
    // changes. pitch and len multiply, attack is in seconds, hz and steps crush, grain adds hiss,
    // echo is a faint second print. The classic look has none of it
    const FLAVOURS = {
      pixel: { hz: 8000, steps: 6 },
      sticker: { pitch: 1.05, len: 0.88, attack: 0.002 },
      gumball: { pitch: 1.09, len: 1.08 },
      flat: { len: 0.8 },
      crayon: { grain: 0.22, attack: 0.006 },
      riso: { echo: 0.3 },
      clay: { pitch: 0.91, attack: 0.009, len: 1.1 },
    };

    function blip(a, type, f0, f1, dur, vol) {
      const k = FLAVOURS[document.documentElement.dataset.style] || {};
      const pitch = k.pitch || 1;
      f0 *= pitch; f1 *= pitch; dur *= k.len || 1;
      voice(a, k, type, f0, f1, dur, vol);
      if (k.echo) setTimeout(() => { const b = ready(); if (b) voice(b, k, type, f0 * 1.015, f1 * 1.015, dur, vol * k.echo); }, 16);
    }

    // crushed and grainy sounds can't come from an oscillator, so work them out sample by sample,
    // the same way CapacitorView.swift does
    function grainy(a, k, type, f0, f1, dur, vol) {
      const rate = a.sampleRate, attack = k.attack || 0.004, floor = 0.0001;
      const buf = a.createBuffer(1, Math.max(1, Math.round(dur * rate)), rate), out = buf.getChannelData(0);
      let phase = 0, held = 0, slot = -1;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const freq = f0 * (f1 / f0) ** Math.min(1, t / (dur * 0.8));
        const gain = t < attack ? floor * (vol / floor) ** (t / attack) : vol * (floor / vol) ** ((t - attack) / Math.max(0.001, dur - attack));
        let wave = type === 'square' ? (Math.sin(phase) >= 0 ? 0.6 : -0.6)
          : type === 'triangle' ? (2 / Math.PI) * Math.asin(Math.sin(phase)) : Math.sin(phase);
        if (k.grain) wave += (Math.random() * 2 - 1) * k.grain;
        if (k.hz) { // hold each value a while, and only allow a few of them
          const now = Math.floor(t * k.hz);
          if (now !== slot) { slot = now; held = Math.round(wave * k.steps) / k.steps; }
          wave = held;
        }
        out[i] = wave * gain;
        phase += (2 * Math.PI * freq) / rate;
      }
      const src = a.createBufferSource();
      src.buffer = buf;
      src.connect(a.destination);
      src.start();
    }

    function voice(a, k, type, f0, f1, dur, vol) {
      const attack = k.attack || 0.004;
      if (a.app) return void a.app.play({ type, f0, f1, dur, vol, attack, hz: k.hz || 0, steps: k.steps || 0, grain: k.grain || 0 }).catch(() => {});
      if (k.hz || k.grain) return grainy(a, k, type, f0, f1, dur, vol);
      const t = a.currentTime;
      const o = a.createOscillator(), g = a.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(a.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
    }
    return {
      get muted() { return muted; },
      mute(v) {
        muted = v;
        try { localStorage.setItem('ballpit.muted', v ? '1' : '0'); } catch (e) { /* ignore */ }
      },
      pop(step = 0) { // each step is a whole tone higher
        const a = ready();
        if (!a) return;
        const k = (0.97 + Math.random() * 0.06) * 2 ** (Math.min(step, 6) / 6);
        blip(a, 'sine', 700 * k, 150 * k, 0.16, 0.42);        // the body of the pop
        blip(a, 'triangle', 1500 * k, 380 * k, 0.07, 0.1);    // a little snap on top
      },
      // the mouse meeting a ball: a short, quiet wooden tap, lower for a bigger ball
      touch(r) {
        const a = ready();
        if (!a || a.state !== 'running') return;
        const now = a.currentTime;
        if (now - lastTouch < 0.07) return; // sweeping across the pit patters rather than buzzes
        lastTouch = now;
        const f = clamp(14000 / r, 280, 650) * (0.95 + Math.random() * 0.1);
        blip(a, 'sine', f, f * 0.72, 0.05, 0.06);
      },
      // level up: a boom, then a power-up run climbing to a held top note
      levelUp() {
        const a = ready();
        if (!a) return;
        blip(a, 'sine', 140, 34, 0.6, 0.7);
        [262, 330, 392, 523, 659, 784, 1047, 1319].forEach((f, i) => setTimeout(() => blip(ready() || a, 'square', f, f, 0.09, 0.09), i * 55));
        setTimeout(() => {
          for (const f of [1047, 1319, 1568]) blip(ready() || a, 'square', f, f * 0.99, 0.6, 0.07);
          blip(ready() || a, 'sine', 110, 45, 0.5, 0.6);
        }, 480);
      },
      // a ticked habit's ball hitting the pit
      thump() {
        const a = ready();
        if (!a) return;
        blip(a, 'sine', 150, 42, 0.32, 0.66);
        blip(a, 'triangle', 480, 170, 0.09, 0.18);
      },
      // a quiet crumble for a ball taken back
      burn() {
        const a = ready();
        if (!a) return;
        for (let i = 0; i < 4; i++) setTimeout(() => {
          const f = 900 + Math.random() * 900;
          blip(ready() || a, 'triangle', f, f * 0.4, 0.02, 0.05);
        }, Math.random() * 180);
      },
      click() {
        const a = ready();
        if (a) blip(a, 'triangle', 1100, 700, 0.05, 0.12);
      },
      tick(speed, r) {
        if (speed < 150 || document.hidden) return;
        const a = ready();
        if (!a || a.state !== 'running') return;   // never queue up ticks while the context is still waking
        const now = a.currentTime;
        if (now - lastTick < 0.03) return;
        lastTick = now;
        const f = Math.min(640, (320 * R) / r) * (0.88 + Math.random() * 0.24);
        blip(a, 'sine', f, f * 0.5, 0.07, Math.min(0.11, 0.02 + speed / 11000));
      },
    };
  })();

  // what the phone does in the hand, in the iPhone app only. Each event is [seconds, strength, sharpness]
  // for a knock, plus a length in seconds for a rumble. Low sharpness is a thump, high is a click
  const FEEL = {
    done: [[0, 0.5, 0.2, 0.07], [0.08, 1, 0.5], [0.17, 0.6, 0.9]],               // winds up, snaps home, sparkles
    levelUp: [[0, 0.5, 0.2, 0.1], [0.11, 0.7, 0.4, 0.1], [0.22, 0.85, 0.6, 0.1], [0.34, 1, 0.9], // winds up
      [0.48, 1, 0.2], [0.48, 1, 0.1, 0.4], [0.66, 0.9, 0.6], [0.78, 0.9, 0.8], [0.9, 1, 1]],      // and goes off
    land: [[0, 1, 0.15], [0, 0.85, 0.1, 0.15], [0.13, 0.65, 0.65], [0.23, 0.35, 0.9]], // the ball arriving: the big one
    finish: [[0, 0.6, 0.5], [0.09, 0.75, 0.6], [0.18, 0.9, 0.7], [0.3, 1, 0.3], [0.3, 0.6, 0.2, 0.25]],
    burn: [[0, 0.4, 0.2], [0.07, 0.25, 0.35], [0.14, 0.15, 0.5]],                // losing one is only a small crumble
    grab: [[0, 0.75, 0.5]],
    push: [[0, 0.55, 0.4]],
    throw: [[0, 0.35, 0.2, 0.06], [0.06, 0.6, 0.7]],
    button: [[0, 0.5, 0.75]],
    step: [[0, 0.45, 0.4], [0.05, 0.65, 0.65]],
  };
  // gap: no sooner than this (ms) after the last one, so a full pit patters and never becomes one long buzz
  let knocked = 0;
  function haptic(events, gap = 0) {
    const app = window.Capacitor?.Plugins?.BallpitSound;
    const now = performance.now();
    if (!app?.buzz || now - knocked < gap) return;
    knocked = now;
    app.buzz({ events }).catch(() => {});
  }
  const knock = (strength, sharpness, gap) => haptic([[0, strength, sharpness]], gap);

  // balls are sorted into square cells as wide as the biggest ball, so only neighbouring cells can touch
  let heads = new Int32Array(0), nexts = new Int32Array(0);
  function collide() {
    const cs = Math.max(8, biggest * 2), n = balls.length;
    const cols = Math.max(1, Math.ceil((W.R - W.L) / cs)), y0 = W.top, rowsN = Math.max(1, Math.ceil((W.floor - y0) / cs));
    if (heads.length < cols * rowsN) heads = new Int32Array(cols * rowsN);
    if (nexts.length < n) nexts = new Int32Array(n * 2);
    heads.fill(-1, 0, cols * rowsN);
    for (let i = n - 1; i >= 0; i--) { // anything outside counts as being in the nearest cell
      const b = balls[i];
      const c = clamp(Math.floor((b.y - y0) / cs), 0, rowsN - 1) * cols + clamp(Math.floor((b.x - W.L) / cs), 0, cols - 1);
      nexts[i] = heads[c]; heads[c] = i;
    }
    for (let cy = 0; cy < rowsN; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        const c = cy * cols + cx, right = cx < cols - 1, below = cy < rowsN - 1;
        for (let i = heads[c]; i >= 0; i = nexts[i]) {
          const b = balls[i];
          hitAll(b, nexts[i]);
          if (right) hitAll(b, heads[c + 1]);
          if (below) {
            if (cx > 0) hitAll(b, heads[c + cols - 1]);
            hitAll(b, heads[c + cols]);
            if (right) hitAll(b, heads[c + cols + 1]);
          }
        }
      }
    }
  }

  function hitAll(b, j) {
    for (; j >= 0; j = nexts[j]) {
      const o = balls[j];
      const dx = o.x - b.x, dy = o.y - b.y;
      const rr = b.r + o.r, d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr || d2 < 1e-8 || apart(b, o)) continue;
      const d = Math.sqrt(d2);
      // how fast the two are closing on each other (px/s; one substep is 1/480 s)
      // only a ball that was in the air makes a sound: balls resting on each other jitter against their neighbours all the time
      if (stepNo - b.met > AIRBORNE || stepNo - o.met > AIRBORNE) {
        const speed = (((b.x - b.px) - (o.x - o.px)) * dx + ((b.y - b.py) - (o.y - o.py)) * dy) / d * 480;
        sfx.tick(speed, rr / 2);
        if (speed > 220) knock(clamp(speed / 1200, 0.35, 0.8), 0.55, 70);
      }
      b.met = o.met = stepNo;
      const ov = ((rr - d) / d) * 0.8;
      const mb = b.r * b.r, mo = o.r * o.r, tot = mb + mo;
      const cb = (ov * mo) / tot, co = (ov * mb) / tot;
      b.x -= dx * cb; b.y -= dy * cb;
      o.x += dx * co; o.y += dy * co;
      if (b.fresh) land(b);
      if (o.fresh) land(o);
    }
  }

  function bounds() {
    for (const b of balls) {
      const r = b.r;
      const vx = b.x - b.px, vy = b.y - b.py;
      const z = zoneOf(b);
      if (b.x < z.L + r) { b.x = z.L + r; b.px = b.x + vx * REST; }
      else if (b.x > z.R - r) { b.x = z.R - r; b.px = b.x + vx * REST; }
      if (b.y > W.floor - r) {
        b.met = stepNo;
        if (b.fresh) land(b);
        else if (vy * 480 > 500) knock(clamp((vy * 480) / 2200, 0.3, 0.7), 0.2, 90);
        b.y = W.floor - r;
        b.py = b.y + vy * REST;
        b.px = b.x - vx * FRICTION;
      }
      if (W.corner) roundCorner(b);
      const top = W.top - 3000; // thrown balls fly up out of sight (on phones behind the list, where draw() clips them)
      if (b.y < top) { b.y = top; b.py = b.y; }
    }
  }

  // keep a ball inside the curve of a bottom corner, and let it roll along it
  function roundCorner(b) {
    const cy = W.floor - W.corner;
    if (b.y <= cy) return;
    const cx = b.x < W.corner ? W.corner : b.x > vw() - W.corner ? vw() - W.corner : null;
    if (cx === null) return;
    const dx = b.x - cx, dy = b.y - cy, d = Math.hypot(dx, dy), lim = W.corner - b.r;
    if (d <= lim || d < 0.01) return;
    const nx = dx / d, ny = dy / d, vx = b.x - b.px, vy = b.y - b.py;
    const out = Math.max(0, vx * nx + vy * ny); // only the speed into the wall bounces back
    b.met = stepNo;
    if (b.fresh) land(b);
    b.x = cx + nx * lim; b.y = cy + ny * lim;
    b.px = b.x - (vx - out * (1 + REST) * nx) * FRICTION;
    b.py = b.y - (vy - out * (1 + REST) * ny) * FRICTION;
  }

  function land(b) {
    b.fresh = false;
    knock(0.7, 0.25, 60);
    if (b.boost) burst(b);
    if (b.won) { b.won = false; arrive(b); }
    if (b.sp > 160) impacts.push({ x: b.x, y: b.y, sp: b.sp, src: b });
  }

  // a ticked habit's ball arrives: sparks in its colour, the pit jumps, the screen gives
  function arrive(b) {
    sfx.thump();
    haptic(FEEL.land);
    impacts.push({ x: b.x, y: b.y, sp: 1100, src: b });
    if (calm()) return;
    burst(b);
    shake();
  }
  function shake(hard = 1) {
    if (calm()) return;
    const at = ['0 0', '-7px 4px', '6px -3px', '-3px 2px', '0 0'];
    for (const el of [canvas, side]) el.animate(at.map((p) => ({ translate: p.split(' ').map((v) => `${parseFloat(v) * hard}px`).join(' ') })), { duration: 340 * Math.sqrt(hard) });
  }

  // a landing ball nudges its neighbours, so the pit hops a little
  function ripple({ x, y, sp, src }) {
    const k = Math.min(1, sp / 1100);
    const reach = R * 9;
    for (const o of balls) {
      if (o === src || apart(o, src)) continue;
      const dx = o.x - x, dy = o.y - y;
      const d = Math.hypot(dx, dy);
      if (d > reach || d < 0.01) continue;
      const f = Math.pow(1 - d / reach, 1.4) * 520 * k;
      const dvx = (dx / d) * f * 0.55;
      const dvy = ((dy / d) * 0.25 - 0.85) * f;
      o.px -= dvx * H; o.py -= dvy * H;
    }
  }

  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // the very first ball lands with a little spray of dots
  function burst(b) {
    for (let i = 0; i < 14; i++) {
      const a = Math.PI * (1 + (i + 0.5) / 14), v = 120 + Math.random() * 130;
      effects.push({ x: b.x, y: b.y, c: b.c, t: -Math.random() * 0.15, dot: 2 + Math.random() * 3, vx: Math.cos(a) * v, vy: Math.sin(a) * v });
    }
    effects.push({ x: b.x, y: b.y, c: b.c, t: 0, r0: b.r });
  }

  // a wave of hops across the whole pit, left to right
  function wave() {
    const now = performance.now(), pitW = W.R - W.L || 1;
    for (const b of balls) b.kickAt = now + ((b.x - W.L) / pitW) * 420 + Math.random() * 60;
  }

  /* ================= spawning ================= */

  function makeBall(h, d, s, x, y, vx = 0, vy = 0) {
    const habit = habitById(h);
    return {
      id: uid(), h, d, s, c: habit ? colorOf(habit) : GHOST, o: '',
      x, y, px: x - vx * H, py: y - vy * H,
      grow: 0, dying: false, die: 0, fresh: true, sp: 0, kickAt: 0, met: 0,
    };
  }

  function enqueue(h, d, delay = 0) {
    if (!inPit(d)) return; // it will be there when its period is shown
    const first = !queue.length && !balls.some((b) => !b.o) && state.habits.reduce((n, x) => n + earned(x).length, ghostDays().length) <= 1;
    queue.push({ h, d, first, s: 0.86 + Math.random() * 0.28, at: performance.now() + delay });
  }

  const dropping = () => queue.some((q) => q.drop !== undefined);

  function processQueue(now) {
    let dropped = 0;
    for (let i = 0; i < queue.length;) {
      const q = queue[i];
      // a few per frame: after a spell in the background they are all due at once
      if (q.at > now || (q.drop !== undefined && dropped >= 8)) { i++; continue; }
      queue.splice(i, 1);
      if (q.drop !== undefined) dropped++;
      if (habitById(q.h) || state.ghosts[q.h]) spawn(q);
    }
  }

  function spawn(q) {
    const row = rows.get(q.h);
    const r = R * q.s;
    let x, y, vx, vy;
    if (q.drop !== undefined) { // refilling the pit: just fall in from above, no fanfare
      const z = zones.get('') || W;
      const b = makeBall(q.h, q.d, q.s, z.L + r + Math.random() * Math.max(0, z.R - z.L - 2 * r), W.top - r, (Math.random() - 0.5) * 120, 200);
      b.grow = 1; b.fresh = false;
      balls.push(b);
      return;
    }
    if (row) {
      const rc = row.label.getBoundingClientRect();
      if (W.desktop) {
        x = W.L + r + 1;
        y = rc.top + rc.height / 2;
        vx = 420 + Math.random() * 260;
        vy = -(240 + Math.random() * 200);
      } else {
        x = W.L + r + Math.random() * Math.max(0, W.R - W.L - 2 * r); // anywhere along the top
        y = W.top + r; // in through the top of the pit
        vx = (Math.random() - 0.5) * 240;
        vy = 60;
      }
    } else {
      x = W.L + r + Math.random() * (W.R - W.L - 2 * r);
      y = W.desktop ? -r * 2 : W.top + r; vx = 0; vy = 0;
    }
    const z = zones.get('') || W;
    x = clamp(x, z.L + r, z.R - r);
    if (q.first) { x = W.desktop ? (z.L + z.R) / 2 : x; y = W.top + r * (W.desktop ? -3 : 2.5); vx = 0; vy = 0; }
    const b = makeBall(q.h, q.d, q.s, x, y, vx, vy);
    b.won = !!q.won;
    balls.push(b);
    effects.push({ x, y, c: b.c, t: 0, r0: r });
    if (row) {
      row.el.classList.remove('pop');
      void row.el.offsetWidth;
      row.el.classList.add('pop');
    }
    saveSoon();
  }

  function removeBall(h, d) {
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      if (b.h === h && b.d === d && !b.dying) { b.dying = true; return; }
    }
    const qi = queue.findIndex((q) => q.h === h && q.d === d);
    if (qi >= 0) queue.splice(qi, 1);
  }

  // a day taken back, or a slip: the ball crumbles to red ash and the screen flashes red, once
  const ASH = ['#FF6B5E', '#E5484D', '#B3261E', '#7A1F18', '#6B6662'];
  const flash = document.body.appendChild(document.createElement('div'));
  flash.id = 'flash';
  function burn(h, d) {
    const b = balls.find((x) => x.h === h && x.d === d && !x.dying);
    removeBall(h, d);
    sfx.burn();
    haptic(FEEL.burn);
    if (calm()) return; // no flying bits or flashing for those who ask for less motion
    flash.animate([{ opacity: 0 }, { opacity: 0.4, offset: 0.25 }, { opacity: 0 }], { duration: 400, easing: 'ease-out' });
    if (!b) return;
    balls.splice(balls.indexOf(b), 1); // the ash takes its place
    if (held === b) held = null;
    effects.push({ soot: true, life: 4, t: 0, x: b.x, y: b.y, r0: b.r });
    for (let i = 0; i < 10; i++) {
      effects.push({
        smoke: true, life: 1.2 + Math.random() * 0.9, t: -Math.random() * 0.2,
        x: b.x + (Math.random() - 0.5) * b.r, y: b.y + (Math.random() - 0.5) * b.r,
        vx: (Math.random() - 0.5) * 30, vy: -35 - Math.random() * 55, r0: b.r * (0.18 + Math.random() * 0.2),
      });
    }
    for (let i = 0; i < 50; i++) {
      const a = Math.random() * Math.PI * 2, far = Math.sqrt(Math.random()) * b.r;
      effects.push({
        ash: true, life: 0.7 + Math.random() * 0.8, t: -Math.random() * 0.12,
        x: b.x + Math.cos(a) * far, y: b.y + Math.sin(a) * far,
        vx: Math.cos(a) * 60 + (Math.random() - 0.5) * 80, vy: Math.sin(a) * 60 - 60 - Math.random() * 110,
        dot: 1.5 + Math.random() * b.r * 0.09, c: ASH[i % ASH.length],
      });
    }
  }

  // fill the pit with the shown period: known balls go back where they were, the rest drop in
  // drop: let them fall in one after another, oldest first, instead of putting them back where they lay
  function restoreBalls(drop = false) {
    const known = new Map(state.balls.map((b) => [`${b.h}|${b.d}`, b]));
    const todo = state.habits.flatMap((h) => earned(h).map((d) => [h.id, d])).concat(ghostDays()).filter(([, d]) => inPit(d));
    R = targetR(todo.length);
    const pitW = W.R - W.L, pitH = W.floor - W.top;
    const was = state.ballR || clamp(Math.sqrt((0.5 * pitW * (W.floor - W.top)) / (Math.max(1, known.size) * Math.PI * 1.04)), 4, R);
    const grew = (R / was) ** 2; // same balls, other size: the pile is this much taller
    if (drop) {
      todo.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      const now = performance.now(), gap = Math.min(60, 3000 / todo.length);
      todo.forEach(([h, d], i) => queue.push({ h, d, first: false, s: known.get(`${h}|${d}`)?.s || 0.86 + Math.random() * 0.28, at: now + i * gap, drop: i / todo.length }));
      return;
    }
    for (const [id, d] of todo) {
      const k = known.get(`${id}|${d}`);
      const x = W.L + (k?.fx ?? Math.random()) * pitW;
      let y = k ? W.floor - (k.fy ?? 0) * grew : W.top + (Math.random() - (W.desktop ? 1 : 0)) * pitH;
      if (y < W.top && (k || !W.desktop)) y = W.top + Math.random() * pitH; // saved in a taller pit
      const b = makeBall(id, d, k?.s || 0.86 + Math.random() * 0.28, clamp(x, W.L, W.R), y);
      b.id = k?.id || b.id;
      b.grow = k ? 1 : 0; b.fresh = false;
      balls.push(b);
    }
  }

  const hasBall = (h, d) =>
    balls.some((b) => b.h === h && b.d === d && !b.dying) || queue.some((q) => q.h === h && q.d === d);

  // what stays behind when a habit is deleted: a quit day that isn't over hasn't been earned yet
  const kept = (h, t = dayKey()) => earned(h, t).filter((d) => d !== t || typeOn(h, d) !== 'quit' || !!h.done[d]);

  // make the pit agree with whether a day has a ball
  function matchBall(h, d) {
    if (!earned(h).includes(d)) removeBall(h.id, d);
    else if (!hasBall(h.id, d)) enqueue(h.id, d, 120);
  }

  // quit habits: a ball for today already, and for every day without a tap since the last visit
  function settle() {
    const t = dayKey();
    // days earned since last time are the newest: they come after any still falling in
    let delay = Math.max(500, ...queue.map((q) => q.at - performance.now() + 160)), added = 0;
    for (const h of state.habits) {
      if (h.type !== 'quit') continue;
      let d = shift(h.settled || shift(h.created, -1), 1);
      let guard = 0;
      while (d < t && guard++ < 1000) {
        if (!h.slips[d] && !hasBall(h.id, d)) { enqueue(h.id, d, delay); delay += 160; added++; }
        h.settled = d;
        d = shift(d, 1);
      }
      if (!h.slips[t] && t >= h.created && !hasBall(h.id, t)) { enqueue(h.id, t, delay); delay += 160; }
    }
    save(); // handing out balls is automatic, not an edit, so it never makes old data look new
  }

  // add or remove friends' balls so the pit matches what they have now
  function syncFriendBalls() {
    const want = new Map();
    if (view !== 'mine') {
      for (const f of friends) (f.years ? f.years[yearOf(at)] || [] : f.balls).forEach((n, i) => want.set(`${f.id}#${i}`, { f, n: Math.min(n, 1500), i }));
    }
    const have = new Map();
    balls = balls.filter((b) => !b.o || want.has(b.h));
    for (const b of balls) if (b.o && !b.dying) have.set(b.h, [...(have.get(b.h) || []), b]);
    for (const [key, { f, n, i }] of want) {
      const mine = have.get(key) || [];
      for (let k = n; k < mine.length; k++) mine[k].dying = true;
      for (let k = mine.length; k < n; k++) {
        const z = zones.get(f.id) || W;
        const b = makeBall(key, k, 0.86 + Math.random() * 0.28, z.L + Math.random() * (z.R - z.L), W.desktop ? -Math.random() * W.floor : W.top + Math.random() * (W.floor - W.top));
        b.o = f.id; b.c = shade(f.slot, i); b.fresh = false;
        balls.push(b);
      }
    }
  }

  function setPit(nextView, nextFriends) {
    const before = `${view} ${friends.map((f) => f.id)}`;
    view = nextFriends.length ? nextView : 'mine';
    friends = nextFriends;
    if (view !== 'mine' && span !== 'year') show(at, 'year'); // friends only share yearly counts
    else drawBar();
    layoutZones();
    syncFriendBalls();
    for (const b of balls) {
      if (b.o) { const f = friends.find((x) => x.id === b.o); if (f) b.c = shade(f.slot, +b.h.split('#').pop()); }
      else { const h = habitById(b.h); b.c = h ? colorOf(h) : GHOST; }
    }
    for (const [id, r] of rows) { const h = habitById(id); if (h) r.el.style.setProperty('--c', colorOf(h)); }
    if (before === `${view} ${friends.map((f) => f.id)}`) return;
    R = targetR();
    for (const b of balls) { // walls moved: drop everything into its new place
      const z = zoneOf(b), r = radius(b);
      b.x = b.px = z.L + r + Math.random() * Math.max(0, z.R - z.L - 2 * r);
      b.y = b.py = W.floor - r - Math.random() * (W.floor - W.top) * 0.7;
    }
  }

  // split view: a hairline between pits and a name over each
  function drawZones() {
    if (view !== 'split') return;
    const top = W.top + (W.desktop ? 32 : 16);
    const soft = getComputedStyle(side).getPropertyValue('--soft');
    ctx.fillStyle = ctx.strokeStyle = soft;
    ctx.font = `13px ${getComputedStyle(side).fontFamily}`;
    ctx.textAlign = 'center';
    for (const [o, z] of zones) {
      const f = friends.find((x) => x.id === o);
      ctx.fillText(f ? f.name : 'you', (z.L + z.R) / 2, top, z.R - z.L - 8);
      if (!o) continue;
      ctx.globalAlpha = 0.25;
      ctx.beginPath(); ctx.moveTo(z.L, top - 12); ctx.lineTo(z.L, W.floor); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  /* ================= loop ================= */

  let last = performance.now(), acc = 0;

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    processQueue(now);
    R += (targetR() - R) * Math.min(1, dt * 2.5);

    for (const b of balls) {
      if (b.grow < 1) b.grow = Math.min(1, b.grow + dt / 0.38);
      if (b.boost && !b.fresh) b.boost = Math.max(0, b.boost - dt * 0.9); // back to normal size once it has landed
      if (b.dying) b.die = Math.min(1, b.die + dt / 0.4);
      if (b.kickAt && now >= b.kickAt) {
        b.kickAt = 0;
        b.py += (220 + Math.random() * 240) * H;
        b.px += (Math.random() - 0.5) * 80 * H;
      }
    }
    balls = balls.filter((b) => !(b.dying && b.die >= 1));
    measure();

    acc += dt;
    let n = 0;
    while (acc >= H && n < 40) { step(); acc -= H; n++; }
    if (n >= 40) acc = 0;

    for (const e of effects) e.t += dt / (e.life || 0.6);
    for (let i = effects.length - 1; i >= 0; i--) if (effects[i].t >= 1) effects.splice(i, 1);

    draw();
    requestAnimationFrame(frame);
  }

  const levelOf = (b) => {
    const pr = progCache.get(b.h);
    return pr ? pr.dayLevel[b.d] || 0 : 0;
  };

  // the pixel theme's effects are made of square blocks this many CSS pixels wide
  const PX = 3;
  const snap = (v) => Math.round(v / PX) * PX;
  // one of the same few numbers for the same ball every time, so it keeps its look
  const seedOf = (b) => [...String(b.d)].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 9973, 0);

  // a round shape out of blocks: filled, or just its outline
  function disc(g, x, y, r, hollow) {
    for (let py = snap(y - r); py < y + r; py += PX) {
      const dy = py + PX / 2 - y;
      if (Math.abs(dy) > r) continue;
      const w = Math.sqrt(r * r - dy * dy), from = snap(x - w), to = snap(x + w);
      if (!hollow || Math.abs(dy) > r - PX) g.fillRect(from, py, to - from, PX);
      else { g.fillRect(from, py, PX, PX); g.fillRect(to - PX, py, PX, PX); }
    }
  }
  const block = (g, x, y, size) => { const n = Math.max(PX, snap(size)); g.fillRect(snap(x - n / 2), snap(y - n / 2), n, n); };
  const round = (g, x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw(), vh());
    ctx.save();
    if (!W.desktop) { ctx.beginPath(); ctx.rect(0, W.top, vw(), vh() - W.top); ctx.clip(); }
    drawZones();
    const seen = (b, r) => b.y > W.top - r * 3 && b.y < vh() + r * 3;

    const pixel = Looks.pixel();
    for (const e of effects) {
      if (e.soot) { // a mark where the ball was, slowly gone
        if (pixel) continue;
        const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r0 * 1.25);
        g.addColorStop(0, 'rgba(110,78,70,.75)');
        g.addColorStop(0.65, 'rgba(110,78,70,.45)');
        g.addColorStop(1, 'rgba(110,78,70,0)');
        ctx.globalAlpha = 1 - Math.max(0, e.t) ** 2;
        ctx.fillStyle = g;
        round(ctx, e.x, e.y, e.r0 * 1.25);
        continue;
      }
      if (e.smoke) {
        if (e.t < 0) continue;
        const s = e.t * e.life;
        ctx.globalAlpha = 0.3 * (1 - e.t);
        ctx.fillStyle = '#8f8a86';
        if (pixel) block(ctx, e.x + e.vx * s, e.y + e.vy * s, e.r0 * (1.6 + e.t * 3));
        else round(ctx, e.x + e.vx * s, e.y + e.vy * s, e.r0 * (1 + e.t * 2));
        continue;
      }
      if (e.ash) { // still where it started until its moment comes, then up, and down again
        const s = Math.max(0, e.t) * e.life;
        ctx.globalAlpha = 1 - Math.max(0, e.t) ** 2;
        ctx.fillStyle = e.c;
        const x = e.x + e.vx * s, y = e.y + e.vy * s + 170 * s * s, half = e.dot * (1 - Math.max(0, e.t) * 0.7);
        if (pixel) block(ctx, x, y, e.dot * 2);
        else ctx.fillRect(x - half, y - half, half * 2, half * 2);
        continue;
      }
      if (e.t < 0) continue;
      const k = 1 - Math.pow(1 - e.t, 3);
      if (e.dot) {
        ctx.globalAlpha = 1 - e.t;
        ctx.fillStyle = e.c;
        const x = e.x + e.vx * k * 0.5, y = e.y + e.vy * k * 0.5 + 50 * e.t * e.t;
        if (pixel) block(ctx, x, y, e.dot * 2);
        else round(ctx, x, y, e.dot);
        continue;
      }
      ctx.globalAlpha = (1 - e.t) * 0.7;
      ctx.fillStyle = e.c;
      if (pixel) { disc(ctx, e.x, e.y, e.r0 + k * 26, true); continue; }
      ctx.strokeStyle = e.c;
      ctx.lineWidth = 2 * (1 - e.t) + 0.5;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r0 + k * 26, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const b of balls) {
      const r = radius(b);
      if (r < 0.3 || !seen(b, r)) continue;
      ctx.globalAlpha = b.dying ? 1 - b.die * 0.6 : 1;
      Looks.ball(ctx, b.c, bandsOf(b), r, b.x, b.y, seedOf(b));
    }
    ctx.restore();
  }

  /* ================= daily or weekly ================= */
  // h.sched = [{ from: date, per: times a week }], oldest first; 7 or nothing means every day.
  // Each entry only counts from its date on, so changing it never rewrites earlier results.

  const ALWAYS = '2000-01-01';
  const weekday = (k) => { const [y, m, d] = k.split('-').map(Number); return (new Date(y, m - 1, d).getDay() + 6) % 7; }; // Monday = 0
  const monday = (k) => shift(k, -weekday(k));
  function perOf(h, d) {
    let per = 7;
    if (typeOn(h, d) === 'keep' && Array.isArray(h.sched)) for (const s of h.sched) if (s.from <= d) per = s.per;
    return per;
  }

  // call the result once per day, in order from `first`: was the week won on this day, or lost at its end?
  function weekWalker(h, first) {
    if (!Array.isArray(h.sched) || !h.sched.length) return () => ({ weekly: false, won: false, lost: false });
    const now = dayKey(), born = monday(h.created);
    let mon = monday(first), wd = 0, count = 0, done = false;
    const next = (d) => {
      if (wd === 0) { mon = d; count = 0; done = false; }
      if (h.done[d]) count++;
      const per = perOf(h, d), weekly = per < 7;
      const won = weekly && !done && count >= per;
      if (won) done = true;
      // the week it was added, a week the schedule changed in, and a week that isn't over can't be lost
      const lost = weekly && wd === 6 && !done && d < now && mon !== born && ![...h.sched, ...(h.types || [])].some((s) => s.from > mon && s.from <= d);
      wd = (wd + 1) % 7;
      return { weekly, won, lost };
    };
    for (let d = mon; d < first; d = shift(d, 1)) next(d);
    return next;
  }

  function changeSched(h, per) {
    const t = dayKey();
    if (h.type !== 'keep' || per === perOf(h, t)) return;
    const before = (h.sched || []).filter((s) => s.from < t && s.from !== ALWAYS);
    const base = (h.sched || []).find((s) => s.from === ALWAYS);
    if (Object.keys(h.done).some((d) => d < t)) {
      h.sched = [...(base ? [base] : []), ...before];
      if (perOf(h, t) !== per) h.sched.push({ from: t, per });
    } else h.sched = [{ from: ALWAYS, per }]; // nothing earlier to protect
    mark(h, 'meta', 'sched');
    syncRows();
    refreshCal();
    buildLevels();
    touch();
  }

  function changeType(h, type) {
    if (type === h.type) return;
    settle(); // hand out what the old type has earned first
    const t = dayKey();
    const past = h.created < t || Object.keys(h.done).some((d) => d < t);
    const list = past ? (h.types || [{ from: ALWAYS, type: h.type }]).filter((s) => s.from < t) : [];
    if (list.length && list[list.length - 1].type !== type) list.push({ from: t, type });
    h.type = type;
    if (list.length > 1) h.types = list; else delete h.types;
    h.settled = everQuit(h) ? shift(t, -1) : null;
    mark(h, 'meta', 'type');
    matchBall(h, t);
    syncRows();
    refreshCal();
    buildLevels();
    touch();
  }

  // was this day a success? a quit day is earned once it's over
  const succeeded = (h, d) => (typeOn(h, d) === 'keep' ? !!h.done[d] : d >= h.created && !h.slips[d] && (d < dayKey() || !!h.done[d]));

  /* ================= levels ================= */
  // h.prog = { levels: [names], n: days in a row to level up, nw: the same in weeks, anchors: [{ from: date, level }] }
  // The level is worked out from the day history every time, so undo, calendar edits and sync
  // all stay consistent. Anchors mark when levels were set up or a level was picked by hand.

  const DROPS_FROM = '2026-12-24'; // misses before this rule existed never cost a level

  function progress(h, t = dayKey()) {
    const p = h.prog;
    if (!p || !Array.isArray(p.levels) || !p.levels.length || !p.anchors || !p.anchors.length) return null;
    const n = Math.max(1, Math.floor(p.n) || 7), nw = Math.max(1, Math.floor(p.nw) || 4);
    const last = p.levels.length - 1;
    const anchors = [...p.anchors].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    const dayLevel = {};
    let level = 0, run = 0, ai = 0, weekly = false;
    const week = weekWalker(h, anchors[0].from);
    for (let d = anchors[0].from, g = 0; d <= t && g < 20000; d = shift(d, 1), g++) {
      while (ai < anchors.length && anchors[ai].from <= d) {
        level = clamp(anchors[ai].level | 0, 0, last); run = 0; ai++;
      }
      const w = week(d);
      if (w.weekly !== weekly) { weekly = w.weekly; run = 0; } // days and weeks don't add up
      const ok = succeeded(h, d);
      // a quit day has its ball from the start, so it wears the level now, before the day counts
      if (d === dayKey() && d >= h.created && typeOn(h, d) === 'quit' && !h.slips[d]) dayLevel[d] = level + 1;
      if (weekly) {
        if (ok) dayLevel[d] = level + 1;
        if (w.won) { run++; if (run >= nw && level < last) { level++; run = 0; } }
        else if (w.lost) run = Math.max(0, run - 1); // a missed week costs one week, never a level
        continue;
      }
      // today isn't over yet: an unticked keep day or an unslipped quit day can't break anything
      const pending = !ok && d === t && t === dayKey() && !(typeOn(h, d) === 'quit' && h.slips[d]);
      if (ok) {
        dayLevel[d] = level + 1;
        run++;
        if (run >= n && level < last) { level++; run = 0; }
      } else if (!pending) {
        // a miss costs one day; with none left to lose, that is the last day of the level before
        if (run > 0) run--;
        else if (level > 0 && d >= DROPS_FROM) { level--; run = n - 1; }
      }
    }
    return { level, run, n: weekly ? nw : n, last, dayLevel, count: p.levels.length };
  }

  const progCache = new Map();
  function refreshProgress() {
    progCache.clear();
    const t = dayKey();
    for (const h of state.habits) {
      const pr = progress(h, t);
      if (pr) progCache.set(h.id, pr);
    }
  }

  /* ================= habit list UI ================= */

  const list = $('#list');
  const rows = new Map();

  // days (or won weeks) in a row: a miss resets the streak (level progress only drops by one, see progress())
  function streaks(h, t) {
    let cur = 0, best = 0, wk = 0, bestWk = 0, weekly = false;
    let d = Object.keys(h.done).reduce((min, k) => (k < min ? k : min), h.created);
    const week = weekWalker(h, d);
    for (let g = 0; d <= t && g < 20000; d = shift(d, 1), g++) {
      const w = week(d);
      if (w.weekly && !weekly) { wk = Math.floor(cur / 7); bestWk = Math.max(bestWk, Math.floor(best / 7)); } // a daily streak carries over
      weekly = w.weekly;
      if (w.won) wk++;
      else if (w.lost) wk = 0;
      bestWk = Math.max(bestWk, wk);
      const quit = typeOn(h, d) === 'quit';
      const ok = quit ? d >= h.created && !h.slips[d] : !!h.done[d];
      if (ok) cur++;
      else if (quit || d < t || t < dayKey()) cur = 0; // only an unticked today can still be done
      best = Math.max(best, cur);
    }
    return weekly ? { cur: wk, best: bestWk, weekly } : { cur, best, weekly, bestWk };
  }

  function metaText(h, t) {
    if (typeOn(h, t) === 'keep') {
      const s = streaks(h, t).cur, per = perOf(h, t);
      if (per < 7) {
        const mon = monday(t);
        let n = 0;
        for (let i = 0; i < 7; i++) { const d = shift(mon, i); if (d <= t && h.done[d]) n++; }
        return `${n}/${per} ${mon === monday(dayKey()) ? 'this' : 'that'} week${s > 0 ? ` · ${s} week streak` : ''}`;
      }
      return s > 0 ? `${s} day streak` : '';
    }
    if (t < h.created) return '';
    if (h.slips[t]) return 'slipped';
    const c = streaks(h, t).cur;
    return `${c} day${c === 1 ? '' : 's'} clean`;
  }

  function makeRow(h) {
    const el = document.createElement('div');
    el.className = 'habit';
    el.style.setProperty('--c', h.color);

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'name';
    const label = document.createElement('span');
    label.textContent = h.name;
    name.appendChild(label);

    const lvname = document.createElement('div');
    lvname.className = 'lvline';
    lvname.innerHTML = '<span class="lvtag"></span><span class="lvtext"></span><span class="lvprog"></span>';

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = '<span class="type"></span><span class="txt"></span>';

    const acts = document.createElement('div');
    acts.className = 'acts';
    const calBtn = document.createElement('button');
    calBtn.type = 'button';
    calBtn.className = 'calbtn';
    calBtn.title = 'Calendar';
    calBtn.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><g fill="currentColor"><rect x="1" y="1" width="4" height="4" rx="1"/><rect x="6" y="1" width="4" height="4" rx="1"/><rect x="11" y="1" width="4" height="4" rx="1" opacity=".4"/><rect x="1" y="6" width="4" height="4" rx="1" opacity=".4"/><rect x="6" y="6" width="4" height="4" rx="1"/><rect x="11" y="6" width="4" height="4" rx="1"/><rect x="1" y="11" width="4" height="4" rx="1"/><rect x="6" y="11" width="4" height="4" rx="1" opacity=".4"/><rect x="11" y="11" width="4" height="4" rx="1"/></g></svg>';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '✕';
    del.title = 'Delete habit';
    acts.append(calBtn, del);

    el.append(name, lvname, meta, acts);

    name.addEventListener('click', () => toggle(h.id));
    lvname.addEventListener('click', () => toggle(h.id));
    calBtn.addEventListener('click', () => openCalendar(h.id));
    let timer = 0;
    del.addEventListener('click', () => {
      if (el.classList.contains('confirm')) { clearTimeout(timer); deleteHabit(h.id); return; }
      el.classList.add('confirm');
      del.textContent = 'delete?';
      timer = setTimeout(() => { el.classList.remove('confirm'); del.textContent = '✕'; }, 2600);
    });

    return {
      el, name, label, lvname,
      lvtag: lvname.querySelector('.lvtag'), lvtext: lvname.querySelector('.lvtext'), lvprog: lvname.querySelector('.lvprog'),
      txt: meta.querySelector('.txt'), type: meta.querySelector('.type'), level: null,
    };
  }

  // the day the list shows; null means today. Earlier days can be viewed and edited.
  let viewDay = null;
  const shownDay = () => viewDay || dayKey();

  // the line under a name. A streak slides in, bumps as it counts up and fades away, rather than blinking
  function setMeta(r, text) {
    if (r.said === text) return;
    const first = r.said === undefined, had = r.txt.classList.contains('streak');
    r.said = text;
    const has = /^[1-9]/.test(text); // not "slipped" or "0 days clean"
    const show = () => { r.txt.textContent = text; r.txt.classList.toggle('streak', has); };
    r.anim?.cancel();
    if (first || calm()) return show();
    const smooth = 'cubic-bezier(.2, .8, .3, 1)';
    const gone = { opacity: 0, translate: '-8px 0', scale: 0.85 }, there = { opacity: 1, translate: '0 0', scale: 1 };
    if (had && !has) {
      r.anim = r.txt.animate([there, gone], { duration: 180, easing: 'ease-in' });
      r.anim.onfinish = () => { show(); r.anim = r.txt.animate([{ opacity: 0 }, { opacity: 1 }], 200); };
      return;
    }
    show();
    r.anim = has && had
      ? r.txt.animate([{ scale: 1 }, { scale: 1.12 }, { scale: 1 }], { duration: 320, easing: smooth })
      : r.txt.animate([has ? gone : { opacity: 0 }, there], { duration: 380, easing: smooth });
  }

  function syncRows() {
    const t = shownDay();
    refreshProgress();
    for (const h of state.habits) {
      let r = rows.get(h.id);
      if (!r) { r = makeRow(h); rows.set(h.id, r); list.insertBefore(r.el, $('#ideas')); } // above new habit, which ends the list
      r.type.textContent = typeOn(h, t);
      const filled = typeOn(h, t) === 'keep' ? !!h.done[t] : t >= h.created && !h.slips[t];
      r.el.classList.toggle('filled', filled);
      r.el.style.setProperty('--c', colorOf(h));
      if (r.label.textContent !== h.name) r.label.textContent = h.name;
      const pr = progCache.get(h.id);
      r.el.classList.toggle('leveled', !!pr);
      if (pr) {
        const lvText = (h.prog.levels[pr.level] || '').trim() || `Level ${pr.level + 1}`;
        if (r.lvtext.textContent !== lvText) r.lvtext.textContent = lvText;
        r.lvtag.textContent = `lv ${pr.level + 1}`;
        r.lvprog.textContent = pr.level < pr.last ? `${pr.run}/${pr.n}` : '';
      }
      const text = metaText(h, t);
      setMeta(r, text);
      const lv = pr ? pr.level : -1;
      if (r.level !== null && lv > r.level) levelUp(r, h.id);
      r.level = lv;
    }
    for (const [id, r] of rows) {
      if (habitById(id)) continue;
      rows.delete(id);
      r.el.classList.add('out');
      setTimeout(() => r.el.remove(), 400);
    }
    const add = $('#addBtn'), full = state.habits.length >= LIMIT;
    add.disabled = full;
    add.textContent = full ? `${LIMIT} habits is the limit` : '+ new habit';
    drawBar();
    drawIdeas();
  }

  /* ---------- first use: a few habits to tap ---------- */

  const IDEAS = [['Read 10 minutes', 'keep'], ['Go for a walk', 'keep'], ['No scrolling in bed', 'quit']];
  let picking = false; // stays open after a tap, so more than one can be picked

  function drawIdeas() {
    const el = $('#ideas');
    el.hidden = !!state.habits.length && !picking;
    el.textContent = '';
    if (el.hidden) return;
    for (const [name, type] of IDEAS) {
      if (state.habits.some((h) => h.name === name)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `+ ${name}`;
      b.addEventListener('click', () => { picking = true; addHabit(name, type); });
      el.appendChild(b);
    }
  }

  /* ---------- the period bar: year, month, week, day ---------- */

  const spanEl = $('#span'), spanThumb = $('#spanThumb');
  const spanBtns = [...spanEl.querySelectorAll('button[data-s]')];
  const arrows = [...spanEl.querySelectorAll('.arrow')]; // computers only, see style.css
  const date = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };

  // what the chosen pill says: which year, month, week or day is in the pit
  function periodName() {
    const t = dayKey(), d = date(at), thisYear = at.slice(0, 4) === t.slice(0, 4);
    const short = (k) => `${k.slice(8)}/${k.slice(5, 7)}${k.slice(0, 4) === t.slice(0, 4) ? '' : `/${k.slice(2, 4)}`}`;
    if (span === 'year') return at.slice(0, 4);
    if (span === 'month') return d.toLocaleDateString(undefined, thisYear ? { month: 'long' } : { month: 'short', year: 'numeric' });
    if (span === 'week') {
      const m = monday(at);
      return m === monday(t) ? 'this week' : m === shift(monday(t), -7) ? 'last week' : short(m);
    }
    if (at === t) return 'today';
    if (at === shift(t, -1)) return 'yesterday';
    return at > shift(t, -7) && at < t ? d.toLocaleDateString(undefined, { weekday: 'long' }) : short(at);
  }

  // the oldest day with anything to show
  function firstDay() {
    let first = dayKey();
    const see = (d) => { if (d < first) first = d; };
    for (const h of state.habits) {
      if (everQuit(h)) see(h.created);
      for (const d in h.done) see(d);
    }
    for (const [, d] of ghostDays()) see(d);
    return first;
  }

  function drawBar() {
    spanEl.hidden = !state.habits.length && !ghostDays().length;
    for (const b of spanBtns) {
      const on = b.dataset.s === span, text = on ? periodName() : b.dataset.s;
      if (b.textContent !== text) b.textContent = text;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
      b.hidden = !on && view !== 'mine';
    }
    for (const a of arrows) a.disabled = !stepTo(+a.dataset.n);
    if (spanEl.hidden) return;
    const on = spanBtns[SPANS.indexOf(span)];
    spanThumb.style.width = `${on.offsetWidth}px`;
    spanThumb.style.translate = `${on.offsetLeft}px 0`;
  }

  // the day to show for one period back (-1) or forward (1); null when there is nothing that way
  function stepTo(n) {
    const d = date(at);
    const to = span === 'year' ? `${d.getFullYear() + n}-01-01`
      : span === 'month' ? dayKey(new Date(d.getFullYear(), d.getMonth() + n, 1))
      : shift(periodKey(at), span === 'week' ? 7 * n : n);
    const key = periodKey(to), now = periodKey(dayKey());
    if (key > now || key < periodKey(firstDay())) return null;
    return key === now ? dayKey() : to;
  }

  function stepSpan(n) {
    const to = stepTo(n);
    if (!to) {
      if (!calm()) spanThumb.animate([{ transform: 'none' }, { transform: `translateX(${-n * 5}px)` }, { transform: 'none' }], 260);
      return;
    }
    show(to);
    sfx.click();
    haptic(FEEL.step, 60);
    if (!calm()) spanBtns[SPANS.indexOf(span)].animate([{ translate: `${n * 10}px 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }], 260);
  }

  // tapping a pill shows the period around the day in the list; tapping the chosen one brings you back to it
  let barDrag = null, barSwiped = false;
  spanEl.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || barSwiped) return;
    if (b.dataset.n) return stepSpan(+b.dataset.n);
    show(shownDay(), b.dataset.s);
    sfx.click();
  });
  spanEl.addEventListener('pointerdown', (e) => { barDrag = e.clientX; barSwiped = false; });
  addEventListener('pointerup', (e) => {
    if (barDrag === null) return;
    const dx = e.clientX - barDrag;
    barDrag = null;
    if (Math.abs(dx) < 30) return;
    barSwiped = true;
    stepSpan(dx > 0 ? -1 : 1);
  });
  spanEl.addEventListener('keydown', (e) => {
    const n = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!n) return;
    e.stopPropagation(); // the arrows change the day everywhere else
    e.preventDefault();
    stepSpan(n);
  });
  // two fingers sideways on a trackpad: one step per swipe
  let wheelSum = 0, wheelDone = false, wheelRest = 0;
  for (const el of [$('#pit'), spanEl]) {
    el.addEventListener('wheel', (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      clearTimeout(wheelRest);
      wheelRest = setTimeout(() => { wheelSum = 0; wheelDone = false; }, 180);
      wheelSum += e.deltaX;
      if (wheelDone || Math.abs(wheelSum) < 60) return;
      wheelDone = true;
      stepSpan(wheelSum > 0 ? 1 : -1);
    }, { passive: false });
  }

  const banner = document.body.appendChild(document.createElement('div'));
  banner.id = 'banner';
  banner.setAttribute('role', 'status');
  const glow = document.body.appendChild(document.createElement('div'));
  glow.id = 'glow';

  let bannerFree = 0; // when a level-up banner will be out of the way
  const POP = [
    { opacity: 0, scale: 2.4 }, { opacity: 1, scale: 1, offset: 0.12 }, { scale: 1.12, offset: 0.18 },
    { scale: 1, offset: 0.24 }, { opacity: 1, scale: 1, offset: 0.85 }, { opacity: 0, scale: 0.9 },
  ];
  function announce(title, sub, color, kind = '') {
    const big = document.createElement('b'), small = document.createElement('small');
    big.textContent = title;
    small.textContent = sub;
    banner.className = kind;
    banner.style.top = `${(Math.max(W.top, $('#span').getBoundingClientRect().bottom) + W.floor) / 2}px`; // the middle of the pit
    banner.replaceChildren(big, ...(sub ? [small] : []));
    banner.style.setProperty('--c', color);
    glow.style.setProperty('--c', color);
    banner.animate(POP, 2100);
  }

  // the biggest moment in the game: a banner, the screen lit in the habit's colour, a fountain of pixels
  // and the whole pit thrown in the air, just after the new ball has landed
  function levelUp(r, id) {
    r.el.classList.remove('lvlup');
    void r.el.offsetWidth;
    r.el.classList.add('lvlup');
    setTimeout(() => r.el.classList.remove('lvlup'), 1000);
    const h = habitById(id), level = r.level === null ? 0 : progCache.get(id)?.level;
    bannerFree = performance.now() + 750 + 2100;
    setTimeout(() => {
      if (!h) return;
      sfx.levelUp();
      haptic(FEEL.levelUp);
      announce('LEVEL UP!', level === undefined ? h.name : `${h.name} · lv ${level + 1}`, h.color);
      if (calm()) return;
      glow.animate([{ opacity: 0 }, { opacity: 0.75 }, { opacity: 0.1 }, { opacity: 0.55 }, { opacity: 0 }], 900);
      shake(2);
      wave();
      setTimeout(() => { wave(); shake(1.4); }, 480);
    }, 750);
  }

  // clicking a habit in the list edits the day the list is showing
  function toggle(id) {
    const h = habitById(id);
    if (!h) return;
    picking = false;
    if (viewDay) {
      // a quit habit wasn't tracked before it was added, so there's nothing to tick
      if (typeOn(h, viewDay) === 'quit' && viewDay < h.created) return;
      return setDay(h, viewDay);
    }
    toggleToday(h);
  }

  function toggleToday(h) {
    const t = dayKey();
    show(t);
    if (h.type === 'keep') {
      if (h.done[t]) { delete h.done[t]; burn(h.id, t); }
      else {
        h.done[t] = true;
        enqueue(h.id, t, 120);
        const coming = queue.find((q) => q.h === h.id && q.d === t);
        if (coming) coming.won = true;
        cheer(h, t);
      }
      mark(h, 'done', t);
    } else {
      if (h.slips[t]) delete h.slips[t];
      else {
        burn(h.id, t);
        h.slips[t] = true;
        if (h.done[t]) { delete h.done[t]; mark(h, 'done', t); }
      }
      mark(h, 'slips', t);
      matchBall(h, t);
    }
    syncRows();
    refreshCal();
    touch();
  }

  // still to do today: an unticked habit (unless its week is already won), or a slipped quit one
  function due(h, t) {
    if (typeOn(h, t) === 'quit') return !!h.slips[t];
    if (h.done[t]) return false;
    const per = perOf(h, t);
    if (per === 7) return true;
    let n = 0;
    for (let d = monday(t); d < t; d = shift(d, 1)) if (h.done[d]) n++;
    return n < per;
  }

  // the pop climbs with each habit ticked today; the last one sets the whole pit hopping, once a day
  let cheered = '';
  function cheer(last, t) {
    const keep = state.habits.filter((h) => typeOn(h, t) === 'keep');
    const ticked = keep.filter((h) => h.done[t]).length;
    sfx.pop(ticked - 1);
    haptic(FEEL.done);
    if (cheered === t || state.habits.some((h) => due(h, t))) return;
    const finish = () => {
      if (state.habits.some((h) => due(h, t)) || cheered === t) return; // unticked again while waiting
      const wait = bannerFree - performance.now(); // a level-up goes first
      if (wait > 0) return void setTimeout(finish, wait);
      cheered = t;
      announce('DAY COMPLETE!', '', colorOf(last), 'day');
      haptic(FEEL.finish);
      [2, 4, 6].forEach((step, i) => setTimeout(() => sfx.pop(step), i * 90));
      if (calm()) return;
      glow.animate([{ opacity: 0 }, { opacity: 0.6 }, { opacity: 0 }], 900);
      wave();
    };
    setTimeout(finish, 700); // after the last ball has dropped in
  }

  function addHabit(name, type, per = 7) {
    if (state.habits.length >= LIMIT) return;
    const t = dayKey();
    const h = {
      id: uid(), name, type, color: pickColor(), created: t,
      done: {}, slips: {}, settled: type === 'quit' ? shift(t, -1) : null,
    };
    h.recolor = h.color;
    if (type === 'keep' && per < 7) { h.sched = [{ from: ALWAYS, per }]; mark(h, 'meta', 'sched'); }
    state.habits.push(h);
    matchBall(h, t);
    syncRows();
    rows.get(h.id).el.scrollIntoView({ block: 'nearest' }); // it may be below the end of a long list
    wave();
    touch();
  }

  function deleteHabit(id) {
    const gone = habitById(id);
    if (gone && kept(gone).length) state.ghosts[id] = kept(gone);
    if (gone && !kept(gone).includes(dayKey())) removeBall(id, dayKey());
    state.habits = state.habits.filter((h) => h.id !== id);
    state.deleted[id] = Date.now();
    for (const b of balls) if (b.h === id) b.c = GHOST;
    if (calHabit === id) closeCalendar();
    syncRows();
    touch();
  }

  // swap in a whole new dataset (file import or cloud sync) without reloading
  function replaceAll(obj) {
    if (!obj || !Array.isArray(obj.habits)) throw new Error('Not ballpit data');
    obj = JSON.parse(JSON.stringify(obj)); // never share objects with the caller (e.g. sync's copy of the cloud)
    catchUp();
    closeCalendar(true);
    picking = false;
    try { localStorage.setItem(KEY + '.backup', JSON.stringify(copy())); } catch (e) { /* ignore */ }
    state.habits = obj.habits;
    if (Array.isArray(obj.balls)) state.balls = obj.balls; // cloud copies have none: keep this device's
    state.deleted = obj.deleted || {};
    state.ghosts = obj.ghosts || {};
    recolorOld();
    state.updatedAt = obj.updatedAt || Date.now();
    const refill = dropping() || !balls.some((b) => !b.o); // nothing on screen yet, or still falling in
    balls = [];
    queue.length = 0;
    for (const r of rows.values()) r.el.remove();
    rows.clear();
    syncRows();
    layout(); // a longer or shorter list changes the pit
    restoreBalls(refill);
    syncFriendBalls();
    R = targetR();
    settle();
    save();
  }

  /* ---------- signed out ---------- */

  // Signed out, the pit is empty, so it gets noticed. What may not be in the cloud yet is set aside
  // under AWAY until the next sign-in; only what the cloud confirmed is deleted.
  const nothing = () => ({ habits: [], balls: [], deleted: {}, ghosts: {} });
  const readAway = () => { try { return JSON.parse(localStorage.getItem(AWAY)); } catch (e) { return null; } };

  function emptyPit() {
    replaceAll(nothing());
    localStorage.removeItem(KEY + '.backup'); // replaceAll just copied everything there
  }
  const holding = () => state.habits.length > 0 || Object.keys(state.ghosts).length > 0;
  function setAside() {
    if (!holding()) return true;
    const mine = copy(), old = readAway();
    try { localStorage.setItem(AWAY, JSON.stringify(old ? mergeData(mine, old) : mine)); return true; } catch (e) { return false; }
  }
  function markWiped() {
    wiped = String(Date.now());
    localStorage.setItem(WIPED, wiped);
  }
  // another tab emptied the pit: this one must follow, not write its copy back
  function catchUp() {
    const now = localStorage.getItem(WIPED);
    if (now === wiped) return false;
    wiped = now;
    if (localStorage.getItem(AWAY) && !setAside()) return false;
    emptyPit();
    return true;
  }
  function stash() {
    if (!holding() || !setAside()) return; // no room to set it aside: keep showing it
    markWiped();
    emptyPit();
  }
  function unstash() {
    catchUp();
    const old = readAway();
    if (!old) return;
    replaceAll(mergeData(copy(), old));
    localStorage.removeItem(AWAY);
  }
  function forget() {
    localStorage.removeItem(AWAY);
    markWiped();
    emptyPit();
  }

  /* ================= calendar ================= */

  const cal = $('#cal'), calGrid = $('#calGrid');
  let calHabit = null, calYear = 0;

  function dayState(h, d, t) {
    if (d > t) return 'future';
    if (typeOn(h, d) === 'keep') return h.done[d] ? 'on' : 'off';
    if (d < h.created) return 'pre';
    return h.slips[d] ? 'off' : 'on';
  }

  function openCalendar(id) {
    calHabit = id;
    calYear = logicalNow().getFullYear();
    cal.hidden = false;
    buildCal();
    requestAnimationFrame(() => requestAnimationFrame(() => cal.classList.add('open')));
  }

  function closeCalendar(instant) {
    if (cal.hidden) return;
    calHabit = null;
    cal.classList.remove('open');
    if (instant === true) { cal.hidden = true; return; }
    setTimeout(() => { if (!calHabit) cal.hidden = true; }, 280);
  }

  function buildCal() {
    const h = habitById(calHabit);
    if (!h) return closeCalendar();
    cal.style.setProperty('--c', h.color);
    $('#calName').value = h.name;
    buildLevels();
    $('#calYear').textContent = calYear;
    $('#calNext').disabled = calYear >= logicalNow().getFullYear();

    calGrid.textContent = '';
    const months = $('#calMonths');
    months.textContent = '';
    const offset = (new Date(calYear, 0, 1).getDay() + 6) % 7; // weeks start on Monday
    for (let i = 0; i < offset; i++) {
      const e = document.createElement('i');
      e.className = 'c empty';
      calGrid.appendChild(e);
    }
    const d = new Date(calYear, 0, 1);
    for (let n = 0; d.getFullYear() === calYear; n++, d.setDate(d.getDate() + 1)) {
      const e = document.createElement('button');
      e.type = 'button';
      e.dataset.d = dayKey(d);
      e.title = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      calGrid.appendChild(e);
      if (d.getDate() === 1) {
        const m = document.createElement('span');
        m.textContent = d.toLocaleDateString(undefined, { month: 'short' });
        m.style.setProperty('--col', Math.floor((offset + n) / 7));
        months.appendChild(m);
      }
    }
    refreshCal();
  }

  function refreshCal() {
    const h = habitById(calHabit);
    if (!h || cal.hidden) return;
    const t = dayKey();
    let count = 0;
    for (const e of calGrid.querySelectorAll('button')) {
      const st = dayState(h, e.dataset.d, t);
      if (st === 'on') count++;
      e.className = `c ${st}${e.dataset.d === t ? ' today' : ''}`;
      e.disabled = st === 'future';
    }
    const { cur, best, weekly, bestWk } = streaks(h, t);
    const noun = h.type === 'keep' ? 'done' : 'clean';
    $('#calStats').textContent =
      `${count} day${count === 1 ? '' : 's'} ${noun} in ${calYear} · current streak ${cur} · best ${best}${weekly ? ' weeks' : ''}${h.types && bestWk ? ` · best ${bestWk} weeks` : ''}`; // weeks won before a switch still show
    refreshLevels();
  }

  /* ---------- rename & levels editor ---------- */

  const calName = $('#calName'), levelsEl = $('#levels'), advN = $('#advN');

  function commitName() {
    const h = habitById(calHabit);
    if (!h) return;
    const v = calName.value.trim();
    if (!v) { calName.value = h.name; return; }
    if (v === h.name) return;
    h.name = v; // colour is a separate field, so it never changes
    mark(h, 'meta', 'name');
    syncRows();
    touch();
  }
  calName.addEventListener('change', commitName);
  calName.addEventListener('keydown', (e) => { if (e.key === 'Enter') calName.blur(); });

  function changeProg(h, fn) {
    if (!h.prog) h.prog = { levels: [], n: 7, anchors: [] };
    fn(h.prog);
    if (!h.prog.anchors.length && h.prog.levels.length) h.prog.anchors.push({ from: dayKey(), level: 0 });
    mark(h, 'meta', 'prog');
    syncRows();
    refreshLevels();
    touch();
  }

  function buildLevels() {
    const h = habitById(calHabit);
    if (!h) return;
    levelsEl.textContent = '';
    const levels = (h.prog && h.prog.levels) || [];
    levels.forEach((name, i) => {
      const li = document.createElement('li');
      li.className = 'lv';
      li.style.animationDelay = `${i * 30}ms`;
      li.innerHTML = '<button type="button" class="badge" title="Make this the current level"></button><input maxlength="40" spellcheck="false"><button type="button" class="rm" title="Remove level">✕</button>';
      li.querySelector('.badge').textContent = i + 1;
      const inp = li.querySelector('input');
      inp.value = name;
      inp.placeholder = `Level ${i + 1}`;
      inp.addEventListener('change', () => changeProg(h, (p) => { p.levels[i] = inp.value.trim(); }));
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
      li.querySelector('.badge').addEventListener('click', () => changeProg(h, (p) => {
        const t = dayKey();
        p.anchors = p.anchors.filter((a) => a.from !== t);
        p.anchors.push({ from: t, level: i });
      }));
      li.querySelector('.rm').addEventListener('click', () => {
        changeProg(h, (p) => {
          p.levels.splice(i, 1);
          for (const a of p.anchors) if (a.level > i) a.level--;
          if (!p.levels.length) p.anchors = [];
        });
        buildLevels();
      });
      levelsEl.appendChild(li);
    });
    const weekly = perOf(h, dayKey()) < 7;
    advN.value = (h.prog && (weekly ? h.prog.nw : h.prog.n)) || (weekly ? 4 : 7);
    $('#advUnit').textContent = weekly ? 'weeks in a row' : 'days in a row';
    $('#calType').value = h.type;
    $('#freqRow').hidden = h.type !== 'keep';
    $('#calFreq').value = perOf(h, dayKey());
    refreshLevels();
  }

  function refreshLevels() {
    const h = habitById(calHabit);
    if (!h) return;
    const pr = progCache.get(h.id) || progress(h);
    levelsEl.querySelectorAll('.lv').forEach((li, i) => {
      li.classList.toggle('cur', !!pr && i === pr.level);
      li.classList.toggle('past', !!pr && i < pr.level);
    });
    $('#advRow').hidden = !(h.prog && h.prog.levels && h.prog.levels.length > 1);
    const info = $('#progInfo');
    if (!pr) info.textContent = '';
    else if (pr.level < pr.last) info.innerHTML = `<b>Level ${pr.level + 1}</b> of ${pr.count} · ${pr.run}/${pr.n}`;
    else info.innerHTML = `<b>Level ${pr.level + 1}</b> of ${pr.count}`;
  }

  $('#addLevel').addEventListener('click', () => {
    const h = habitById(calHabit);
    if (!h) return;
    changeProg(h, (p) => p.levels.push(''));
    buildLevels();
    const inputs = levelsEl.querySelectorAll('input');
    inputs[inputs.length - 1].focus();
  });
  advN.addEventListener('change', () => {
    const h = habitById(calHabit);
    if (!h) return;
    const weekly = perOf(h, dayKey()) < 7;
    const v = clamp(Math.floor(+advN.value) || (weekly ? 4 : 7), 1, 365);
    advN.value = v;
    changeProg(h, (p) => { p[weekly ? 'nw' : 'n'] = v; });
  });
  $('#calType').addEventListener('change', (e) => { const h = habitById(calHabit); if (h) changeType(h, e.target.value); });
  $('#calFreq').addEventListener('change', (e) => { const h = habitById(calHabit); if (h) changeSched(h, +e.target.value); });

  // edit any past day from the calendar; balls appear/disappear to match
  function setDay(h, d) {
    const t = dayKey();
    if (d > t) return;
    if (d === t) return toggleToday(h);
    show(d);
    if (typeOn(h, d) === 'keep') {
      if (h.done[d]) { delete h.done[d]; burn(h.id, d); }
      else { h.done[d] = true; sfx.pop(); if (!hasBall(h.id, d)) enqueue(h.id, d, 0); }
      mark(h, 'done', d);
      if (d < h.created) h.created = d;
    } else if (d < h.created) {
      // start tracking earlier: every day from here is counted clean
      h.created = d;
      h.settled = shift(d, -1);
      settle();
    } else if (h.slips[d]) {
      delete h.slips[d];
      mark(h, 'slips', d);
      if (!hasBall(h.id, d)) enqueue(h.id, d, 0);
    } else {
      h.slips[d] = true;
      mark(h, 'slips', d);
      burn(h.id, d);
    }
    syncRows();
    refreshCal();
    touch();
  }

  calGrid.addEventListener('click', (e) => {
    const c = e.target.closest('button.c');
    const h = habitById(calHabit);
    if (c && h) setDay(h, c.dataset.d);
  });
  $('#calPrev').addEventListener('click', () => { calYear--; buildCal(); });
  $('#calNext').addEventListener('click', () => { calYear++; buildCal(); });
  $('#calClose').addEventListener('click', closeCalendar);
  cal.addEventListener('pointerdown', (e) => { if (e.target === cal) closeCalendar(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCalendar(); });

  /* ================= a copy of everything ================= */

  const copy = () => JSON.parse(JSON.stringify({ habits: state.habits, balls: state.balls, deleted: state.deleted, ghosts: state.ghosts, updatedAt: state.updatedAt }));
  function snapshot() {
    save();
    return copy();
  }

  /* ================= merging two copies (sync) ================= */
  // Nothing a device never saw can be removed by it: days are combined, and a day is only
  // cleared when someone explicitly un-ticked it later than it was ticked elsewhere.

  const lastEdit = (h) => Math.max(0, ...Object.values(h.edits || {}));

  function mergeKind(a, b, kind) {
    const out = {};
    const keys = new Set([
      ...Object.keys(a[kind] || {}), ...Object.keys(b[kind] || {}),
      ...Object.keys(a.edits || {}).concat(Object.keys(b.edits || {}))
        .filter((k) => k.startsWith(kind + ':')).map((k) => k.slice(kind.length + 1)),
    ]);
    for (const d of keys) {
      const ea = (a.edits || {})[`${kind}:${d}`] || 0;
      const eb = (b.edits || {})[`${kind}:${d}`] || 0;
      let v;
      if (ea || eb) v = ea >= eb ? !!(a[kind] || {})[d] : !!(b[kind] || {})[d];
      else v = !!(a[kind] || {})[d] || !!(b[kind] || {})[d];
      if (v) out[d] = true;
    }
    return out;
  }

  function mergeHabit(a, b) {
    const edits = { ...(a.edits || {}) };
    for (const [k, t] of Object.entries(b.edits || {})) edits[k] = Math.max(edits[k] || 0, t);
    const created = [a.created, b.created].filter(Boolean).sort()[0];
    const settled = [a.settled, b.settled].filter(Boolean).sort().pop() || null;
    const newer = (key) => (((a.edits || {})[`meta:${key}`] || 0) >= ((b.edits || {})[`meta:${key}`] || 0) ? a : b);
    const typed = newer('type'); // unswitched: this device's copy
    const recolor = [b.recolor, a.recolor].find(inPalette) || b.recolor || a.recolor; // the cloud's (b) wins, so devices agree
    return {
      ...b, ...a,
      type: typed.type,
      types: typed.types,
      ...(recolor && { color: recolor, recolor }),
      name: newer('name').name,
      prog: newer('prog').prog,
      sched: newer('sched').sched,
      created,
      settled: everQuit(typed) ? settled : null,
      done: mergeKind(a, b, 'done'),
      slips: mergeKind(a, b, 'slips'),
      edits,
    };
  }

  function mergeData(local, remote) {
    if (!remote || !Array.isArray(remote.habits)) return local;
    const deleted = { ...(remote.deleted || {}) };
    for (const [id, t] of Object.entries(local.deleted || {})) deleted[id] = Math.max(deleted[id] || 0, t);

    const byId = (list) => new Map(list.map((h) => [h.id, h]));
    const L = byId(local.habits), Rm = byId(remote.habits);
    const order = [...L.keys(), ...[...Rm.keys()].filter((id) => !L.has(id))];
    const habits = [];
    const ghosts = {};
    const addGhosts = (id, days) => { if (days.length) ghosts[id] = [...new Set([...(ghosts[id] || []), ...days])].sort(); };
    for (const from of [local, remote]) for (const [id, days] of Object.entries(from.ghosts || {})) addGhosts(id, days);
    for (const id of order) {
      const a = L.get(id), b = Rm.get(id);
      const h = a && b ? mergeHabit(a, b) : JSON.parse(JSON.stringify(a || b));
      if (deleted[id] && deleted[id] >= lastEdit(h)) { addGhosts(id, kept(h)); continue; } // deleted after its last edit
      delete ghosts[id];
      habits.push(h);
    }

    // ball positions belong to this device; the balls themselves are rebuilt from the history
    return { habits, balls: local.balls, deleted, ghosts, updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0) };
  }

  // compare only what matters (not ball positions), independent of key order
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort()
        .map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
  }
  const norm = (data) => ({
    h: (data.habits || []).map((h) => {
      const x = { ...h, done: h.done || {}, slips: h.slips || {}, settled: h.settled || null };
      if (!x.edits || !Object.keys(x.edits).length) delete x.edits;
      return x;
    }),
    d: data.deleted || {},
    g: data.ghosts || {},
  });
  const sameData = (a, b) => canon(norm(a)) === canon(norm(b));

  /* ---------- add form ---------- */

  const addBtn = $('#addBtn'), form = $('#form'), inp = $('#inp'), freq = $('#freq');
  let newType = 'keep';

  function openForm() {
    addBtn.hidden = true; form.hidden = false;
    inp.value = ''; freq.value = 7; inp.focus();
    form.scrollIntoView({ block: 'nearest' }); // it sits at the end of the list
  }
  function closeForm() {
    form.hidden = true; addBtn.hidden = false;
  }

  addBtn.addEventListener('click', openForm);
  form.querySelectorAll('.seg button').forEach((b) =>
    b.addEventListener('click', () => {
      newType = b.dataset.t;
      freq.hidden = newType === 'quit';
      form.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
      inp.focus();
    })
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = inp.value.trim();
    if (!name) return;
    picking = false;
    addHabit(name, newType, +freq.value);
    inp.value = '';
    closeForm();
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeForm(); });
  document.addEventListener('pointerdown', (e) => {
    if (!form.hidden && !form.contains(e.target) && !inp.value.trim()) closeForm();
  });

  /* ---------- date & day rollover ---------- */

  let today = dayKey();
  function showDate() {
    const t = dayKey(), d = shownDay();
    const [y, m, dd] = d.split('-').map(Number);
    const opts = { weekday: 'long', day: 'numeric', month: 'long' };
    if (y !== new Date().getFullYear()) opts.year = 'numeric';
    $('#date').textContent = new Date(y, m - 1, dd).toLocaleDateString(undefined, opts);
    $('#day').classList.toggle('past', d < t);
    $('#nextDay').disabled = d >= t;
  }
  function goDay(n) {
    const t = dayKey();
    const d = n === 0 ? t : shift(shownDay(), n);
    viewDay = d < t ? d : null;
    show(d);
    showDate();
    syncRows();
  }
  $('#prevDay').addEventListener('click', () => goDay(-1));
  $('#nextDay').addEventListener('click', () => goDay(1));
  $('#date').addEventListener('click', () => goDay(0));
  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea') || !cal.hidden || document.querySelector('#fr:not([hidden])') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowLeft') goDay(-1);
    else if (e.key === 'ArrowRight') goDay(1);
  });
  function checkDay() {
    if (dayKey() === today) return;
    if (periodKey(at) === periodKey(today)) show(dayKey()); // a new day, week, month or year
    today = dayKey();
    if (viewDay && viewDay >= today) viewDay = null;
    showDate(); settle(); syncRows(); drawBar();
  }

  /* ---------- events ---------- */

  let saveTimer = 0;
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 2500); }

  addEventListener('resize', layout);
  // no zooming the page: once in, the list and the pit take every pinch, so there was no way back out
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  // iPhone Safari can leave the page pushed aside after the keyboard closes
  document.addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches('input, select, textarea')) scrollTo(0, 0); }, 100));
  new ResizeObserver(layout).observe(side); // the list or the add form grew or shrank
  // a mouse pushes balls just by hovering; a finger only while it is down, and only if it started in the pit
  let finger = null, drag = null;
  const point = (e) => { pointer.x = e.clientX; pointer.y = e.clientY; pointer.on = true; };
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') return point(e);
    if (e.pointerId === finger) point(e);
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button || finger !== null) return;
    finger = e.pointerId;
    drag = { x: e.clientX, y: e.clientY, t0: e.timeStamp };
    point(e);
    held = [...balls].reverse().find((b) => !b.dying && Math.hypot(b.x - e.clientX, b.y - e.clientY) < Math.max(b.r, 18)) || null;
    if (held) haptic(FEEL.grab);
  });
  for (const ev of ['pointerup', 'pointercancel']) {
    addEventListener(ev, (e) => { 
      if (e.pointerId !== finger) return;
      finger = null; pointer.on = e.pointerType === 'mouse';
      if (held) { held = null; haptic(FEEL.throw); return; } // a throw is not a flick to another period
      // a quick sideways flick goes back or forward a period; a slower drag only pushes the balls around
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (e.type === 'pointerup' && e.timeStamp - drag.t0 < 350 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        stepSpan(dx > 0 ? -1 : 1);
      }
    });
  }
  document.addEventListener('pointerleave', () => { pointer.on = false; });
  addEventListener('pagehide', save);
  // another tab saved: take in what it has, or this tab's next save would erase it
  addEventListener('storage', (e) => {
    if (erased || catchUp() || e.key !== KEY || !e.newValue) return;
    let other;
    try { other = JSON.parse(e.newValue); } catch (err) { return; }
    const mine = copy(); // not snapshot(): that saves, and the tabs would answer each other forever
    const merged = mergeData(mine, other);
    if (!sameData(merged, mine)) replaceAll(merged);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); else checkDay(); });
  setInterval(save, 5000);
  setInterval(checkDay, 30000);


  // a light knock for any button. Ticking a habit has its own, stronger one
  addEventListener('click', (e) => {
    const b = e.target.closest?.('button, input[type=checkbox], .lvline');
    if (b && !b.matches('.name, .lvline, #cal .c')) haptic(FEEL.button, 60);
  }, true);

  /* ---------- sound & reminder ---------- */

  // picking a theme lets you hear it
  $('#looks').addEventListener('click', (e) => { if (e.target.closest('button')) sfx.pop(); });

  const soundBtn = $('#soundBtn');
  const drawSound = () => { soundBtn.textContent = sfx.muted ? 'sound off' : 'sound on'; };
  soundBtn.addEventListener('click', () => { sfx.mute(!sfx.muted); drawSound(); sfx.pop(); });
  drawSound();

  // light or dark by hand, or "auto" to follow the device. style.css has its dark colours in
  // prefers-color-scheme rules, so choosing one here switches those rules on or off
  const THEMES = ['auto', 'light', 'dark'];
  const themeBtn = $('#themeBtn');
  const darkRules = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch (e) { return []; } })
    .filter((r) => r.media?.mediaText.includes('prefers-color-scheme'));
  let theme = 'auto';
  try { theme = THEMES.find((x) => x === localStorage.getItem('ballpit.theme')) || 'auto'; } catch (e) { /* ignore */ }
  const drawTheme = () => {
    for (const r of darkRules) r.media.mediaText = { auto: '(prefers-color-scheme: dark)', light: 'not all', dark: 'all' }[theme];
    document.documentElement.style.colorScheme = theme === 'auto' ? 'light dark' : theme; // form fields and scrollbars
    themeBtn.textContent = `appearance ${theme}`;
    Looks.refresh();
  };
  themeBtn.addEventListener('click', () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    try { localStorage.setItem('ballpit.theme', theme); } catch (e) { /* ignore */ }
    drawTheme();
  });
  drawTheme();

  // another theme: other fonts, so other widths for the list and the period bar
  const refit = () => { layout(); drawBar(); };
  Looks.onChange(() => { refit(); document.fonts.ready.then(refit); });
  document.fonts.addEventListener('loadingdone', refit);

  // one daily notification, in the iPhone app only. Kept per device, off until switched on.
  const notes = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.LocalNotifications;
  if (notes) {
    const btn = $('#remindBtn'), box = $('#remind'), onEl = $('#remindOn'), timeEl = $('#remindTime'), msg = $('#remindMsg');
    const REFUSED = 'Notifications are turned off for ballpit. Allow them in iPhone Settings → Notifications → ballpit, then try again.';
    let pref = { on: false, time: '20:00' };
    try { pref = { ...pref, ...JSON.parse(localStorage.getItem('ballpit.reminder')) }; } catch (e) { /* ignore */ }

    const draw = (text = '') => {
      btn.textContent = pref.on ? `reminder ${pref.time}` : 'reminder off';
      onEl.checked = pref.on;
      timeEl.value = pref.time;
      msg.textContent = text;
      try { localStorage.setItem('ballpit.reminder', JSON.stringify(pref)); } catch (e) { /* ignore */ }
    };
    const apply = async (ask) => {
      let text = '';
      try {
        await notes.cancel({ notifications: [{ id: 1 }] });
        if (pref.on) {
          const { display } = ask ? await notes.requestPermissions() : await notes.checkPermissions();
          if (display === 'granted') {
            const [hour, minute] = pref.time.split(':').map(Number);
            await notes.schedule({ notifications: [{ id: 1, title: 'ballpit', body: 'Anything to drop in today?', schedule: { on: { hour, minute } } }] });
          } else { pref.on = false; text = REFUSED; }
        }
      } catch (e) { pref.on = false; text = `The reminder could not be set: ${e.message}`; }
      draw(text);
    };
    onEl.addEventListener('change', () => { pref.on = onEl.checked; apply(true); });
    timeEl.addEventListener('change', () => { if (timeEl.value) pref.time = timeEl.value; draw(); if (pref.on) apply(true); });
    const close = () => { box.classList.remove('open'); box.hidden = true; };
    btn.hidden = false;
    btn.addEventListener('click', () => { draw(); box.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('open'))); });
    $('#remindClose').addEventListener('click', close);
    box.addEventListener('pointerdown', (e) => { if (e.target === box) close(); });
    draw();
    if (pref.on) apply(false); // permission may have been taken away in Settings since
  }

  /* ---------- phones: swipe the list to change day ---------- */

  const phone = matchMedia('(max-width: 719px)');
  const slid = [list];
  const slide = (frames, ms) => { if (!calm()) for (const el of slid) el.animate(frames, { duration: ms, easing: 'cubic-bezier(.2, .8, .3, 1)' }); };
  const drift = (px) => { for (const el of slid) el.style.translate = px ? `${px}px 0` : ''; };
  let swipe = null, swallow = false;
  side.addEventListener('pointerdown', (e) => {
    swallow = false;
    if (!phone.matches || e.pointerType === 'mouse' || !e.isPrimary || e.target.closest('#span, #form, input, select')) return;
    swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, dx: 0 };
  });
  addEventListener('pointermove', (e) => {
    if (swipe?.id !== e.pointerId) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) swipe.on = true;
    if (!swipe.on) return;
    swipe.dx = dx;
    // there is nothing after today, so that way only gives a little
    drift(dx * (dx < 0 && !viewDay ? 0.12 : 0.45));
  });
  for (const ev of ['pointerup', 'pointercancel']) {
    addEventListener(ev, (e) => {
      if (swipe?.id !== e.pointerId) return;
      const { on, dx } = swipe;
      swipe = null;
      if (!on) return;
      swallow = true; // the swipe started on a habit: don't tick it too
      const from = parseFloat(list.style.translate) || 0;
      drift(0);
      const n = dx > 0 ? -1 : 1;
      if (e.type !== 'pointerup' || Math.abs(dx) < 50 || (n > 0 && !viewDay)) return slide([{ translate: `${from}px 0` }, { translate: '0 0' }], 280);
      goDay(n);
      sfx.click();
      haptic(FEEL.step, 60);
      slide([{ translate: `${n * 56}px 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }], 340);
    });
  }
  side.addEventListener('click', (e) => { if (swallow) { swallow = false; e.stopPropagation(); e.preventDefault(); } }, true);

  /* ---------- phones: settings window and first-run tutorial ---------- */

  const openOverlay = (el) => { el.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open'))); };
  const closeOverlay = (el) => { el.classList.remove('open'); el.hidden = true; };

  // the buttons live in the settings window, opened by the gear at the top right
  const tools = $('#tools'), settings = $('#settings');
  settings.querySelector('.card').appendChild(tools);
  $('#gear').addEventListener('click', () => openOverlay(settings));
  $('#settingsClose').addEventListener('click', () => closeOverlay(settings));
  settings.addEventListener('pointerdown', (e) => { if (e.target === settings) closeOverlay(settings); });
  // friends, reminder and account open windows of their own; sound just flips in place
  tools.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && b !== soundBtn && b.id !== 'themeBtn') closeOverlay(settings); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOverlay(settings); });

  // six things to do on the real screen. The rest dims, a ring marks the spot, and each step moves on by itself
  // once it is done. What you add and tick here is real
  const tour = $('#tour'), ring = $('#ring'), dots = [...tour.querySelectorAll('.dots i')];
  const keeps = () => state.habits.filter((h) => h.type === 'keep');
  const ticks = () => keeps().filter((h) => h.done[dayKey()]).length;
  const LESSONS = [
    { title: 'Add a habit', text: () => 'Something you want to do. Tap a suggestion or make your own.', at: () => [$('#ideas'), $('#add')], done: () => keeps().length > 0 },
    { title: 'Tick it off', text: () => 'Tap your habit and its ball drops into the pit.', at: () => [list], done: () => { const n = ticks(); base = Math.min(base, n); return n > base; } },
    { title: 'Look back', text: () => (phone.matches ? 'Swipe your list to the right to see yesterday.' : 'Press the left arrow to see yesterday.'), at: () => (phone.matches ? [$('#day'), list] : [$('#day')]), done: () => !!viewDay },
    { title: 'See your year', text: () => 'Tap the little grid next to a habit to open its calendar.', at: () => [list.querySelector('.calbtn')], done: () => !cal.hidden },
    { title: 'Level up', text: () => 'Add levels to make a habit harder as you keep it up. Each one puts a ring on its balls. Close when done.', at: () => [$('#cal .prog')], done: () => cal.hidden, over: true },
    { title: 'Make it yours', text: () => 'Open the gear for themes, sound and more.', at: () => [$('#gear')], done: () => !settings.hidden },
  ];
  let page = 0, base = 0, frames = 0, wait = 0, toured = null;

  // the box around the step's elements
  function spotOf(els) {
    const boxes = els.map((el) => el.getBoundingClientRect()).filter((b) => b.width && b.height);
    if (!boxes.length) return null;
    const pad = 10;
    // the ring stays just inside the sides of the screen
    return { l: Math.max(4, Math.min(...boxes.map((b) => b.left)) - pad), t: Math.min(...boxes.map((b) => b.top)) - pad, r: Math.min(vw() - 4, Math.max(...boxes.map((b) => b.right)) + pad), b: Math.max(...boxes.map((b) => b.bottom)) + pad };
  }

  // beside the spot on a computer, under or over it on a phone, and never off the screen
  function place(s) {
    const w = tour.offsetWidth, h = tour.offsetHeight, gap = 14;
    let x = (vw() - w) / 2, y;
    if (W.desktop) {
      x = s.r + gap + w < vw() ? s.r + gap : s.l - gap - w; // the gear sits at the far right
      y = s.t;
    } else {
      y = s.b + gap + h < vh() ? s.b + gap : s.t - h - gap;
      if (y < gap) y = vh() - h - gap;
    }
    tour.style.translate = `${Math.round(clamp(x, gap, Math.max(gap, vw() - w - gap)))}px ${Math.round(clamp(y, gap, Math.max(gap, vh() - h - gap)))}px`;
  }

  function showPage(i) {
    page = i;
    base = ticks();
    wait = 0;
    const l = LESSONS[page];
    tour.classList.toggle('over', !!l.over); // this one is about a window, so it sits on top of it
    ring.classList.toggle('over', !!l.over);
    if (l.over) l.at()[0].scrollIntoView({ block: 'center' }); // it can be below the fold of the card
    $('#tourTitle').textContent = l.title;
    dots.forEach((d, j) => d.classList.toggle('on', j === page));
  }

  function tourFrame() {
    const l = LESSONS[page], els = l.at(), s = spotOf(els);
    const text = l.text();
    if ($('#tourText').textContent !== text) $('#tourText').textContent = text;
    if (s) {
      Object.assign(ring.style, { left: `${s.l}px`, top: `${s.t}px`, width: `${s.r - s.l}px`, height: `${s.b - s.t}px` });
      place(s);
    }
    if (!wait && l.done()) {
      if (page === LESSONS.length - 1) return endTour();
      // a moment to watch what just happened
      wait = setTimeout(() => showPage(page + 1), 1100);
    }
    frames = requestAnimationFrame(tourFrame);
  }

  function openTour() {
    endTour(true);
    goDay(0);
    tour.hidden = ring.hidden = false;
    showPage(keeps().length ? 1 : 0); // someone replaying it has habits already
    // appear in place, then glide between steps
    ring.style.transition = tour.style.transition = 'none';
    tourFrame();
    requestAnimationFrame(() => requestAnimationFrame(() => { ring.style.transition = tour.style.transition = ''; }));
    try { localStorage.setItem('ballpit.tour', 'going'); } catch (e) { /* ignore */ }
  }

  function endTour(restarting) {
    cancelAnimationFrame(frames);
    clearTimeout(wait);
    if (tour.hidden) return;
    tour.hidden = ring.hidden = true;
    if (restarting === true) return;
    goDay(0);
    try { localStorage.setItem('ballpit.tour', '1'); } catch (e) { /* ignore */ }
    // sign-in is offered after this; let an open settings window be closed first
    const later = () => { if (!settings.hidden) return setTimeout(later, 300); toured?.(); };
    later();
  }
  $('#tourSkip').addEventListener('click', () => endTour());
  $('#helpBtn').addEventListener('click', openTour);

  /* ---------- console helpers: ballpit.export() / .import() / .backfill() ---------- */

  window.ballpit = {
    // copy this string to move everything to another browser
    export() {
      return JSON.stringify(snapshot());
    },
    // paste a string (or object) from export()
    import(data) {
      replaceAll(typeof data === 'string' ? JSON.parse(data) : data);
      touch();
      return 'imported';
    },
    // used by sync.js
    getData: () => ({ ...snapshot(), balls: undefined }),
    // forget everything on this device (after deleting the account)
    async erase() {
      erased = true;
      if (notes) await notes.cancel({ notifications: [{ id: 1 }] }).catch(() => {});
      for (const k of Object.keys(localStorage)) if (k.startsWith('ballpit.')) localStorage.removeItem(k);
      location.reload();
    },
    // balls per habit for each year, for friends
    counts() {
      const years = {};
      state.habits.forEach((h, i) => {
        for (const d of earned(h)) (years[yearOf(d)] ||= state.habits.map(() => 0))[i]++;
      });
      return years;
    },
    pit: setPit,
    shade,
    replace: replaceAll,
    stash,
    unstash,
    forget,
    merge: mergeData,
    same: sameData,
    onChange(fn) { changeListeners.push(fn); },
    // give a habit an existing streak of `days` days before today; the earned balls drop in
    backfill(name, days) {
      const h = state.habits.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
      if (!h) throw new Error(`No habit named "${name}". Habits: ${state.habits.map((x) => x.name).join(', ')}`);
      days = Math.max(0, Math.floor(days));
      const t = dayKey();
      const start = shift(t, -days);
      if (h.type === 'keep') {
        let delay = 200;
        for (let n = days; n >= 1; n--) {
          const d = shift(t, -n);
          if (h.done[d]) continue;
          h.done[d] = true;
          mark(h, 'done', d);
          enqueue(h.id, d, delay);
          delay += 140;
        }
        if (start < h.created) h.created = start;
      } else {
        for (const d of Object.keys(h.slips)) if (d >= start && d < t) { delete h.slips[d]; mark(h, 'slips', d); }
        h.created = start;
        h.settled = shift(start, -1);
        settle();
      }
      syncRows();
      refreshCal();
      touch();
      return `${h.name}: ${days} day${days === 1 ? '' : 's'} added`;
    },
  };

  /* ---------- boot ---------- */

  $('#version').textContent = `v${VERSION}`;
  showDate();
  recolorOld();
  syncRows();
  layout(); // the list is filled now, so the pit under it has its real size
  restoreBalls(true);
  save();
  R = targetR();
  settle();
  requestAnimationFrame((t) => { last = t; frame(t); });
  // the very first visit starts it by itself, and a reload part way through starts it again.
  // sync.js offers sign-in once it is over
  try {
    const seen = localStorage.getItem('ballpit.tour');
    if (seen === 'going' || (!seen && !localStorage.getItem(AWAY) && !holding())) {
      window.ballpit.firstRun = new Promise((done) => { toured = done; });
      openTour();
    }
  } catch (e) { /* ignore */ }
})();
