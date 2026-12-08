// Vert Pad's platformer. A coin bounces up an endless stack of platforms, a little like Doodle Jump.
// Most of the time it plays itself behind the page. On the Play tab it is a real game: steer with the arrow keys or
// A and D, or press the left or right side of the screen on a phone. It pauses when the browser tab is hidden and the
// background stays still for people who ask their system for reduced motion. Plain script, no libraries.
(function () {
  'use strict';
  var canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;opacity:1';
  document.body.insertBefore(canvas, document.body.firstChild);
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var LIME = '182,242,58', A2 = '#d4ff7a', MOON = '#eaffe0', INK = '#0a1a08', W = 0, H = 0, L = 0, dpr = 1;
  var G = 0.42, JUMP = -11.6, R = 21;            // gravity, jump speed and coin radius, in px per 60th of a second
  var meters = 0, best = 0, plats = [], stars = [], coin, topY, lastT = 0, running = false, raf = 0, squash = 0;
  var mode = 'attract';                          // attract (plays itself), ready, play, over
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  try { best = +localStorage.getItem('vertpad-best') || 0; } catch (e) {}

  // Colors come from the page's theme (CSS variables), and are read again whenever the theme changes.
  function colors() {
    var cs = getComputedStyle(document.documentElement), v = function (n, d) { return (cs.getPropertyValue(n) || '').trim() || d; };
    LIME = v('--acc-rgb', LIME); A2 = v('--accent2', A2); MOON = v('--moon', MOON); INK = v('--onaccent', INK);
  }
  colors();
  window.addEventListener('vertpad-theme', function () { colors(); if (!running) draw(); });
  var $ = function (id) { return document.getElementById(id); };
  var hud = $('alt'), hudText = '';
  var rnd = function (a, b) { return a + Math.random() * (b - a); };
  var playing = function () { return mode === 'play'; };

  // ---- the world --------------------------------------------------------------------------------------------------
  // Every level gets a still platform within the coin's sideways reach of the one below. In the background some levels
  // also get a sliding platform as decoration. In the game, the higher you get the narrower and further apart they are,
  // and some are springs (a big bounce) or crumble after one landing.
  var chain = null;
  function level() { return playing() ? Math.min(1, meters / 1500) : 0; }
  function addPlatform(y, x) {
    var lv = level(), w = rnd(90, 140) - lv * 40;
    var lo = L + 8, hi = Math.max(lo + 1, W - w - 8);
    var reach = 170 + lv * 60;
    var near = chain ? chain.x + chain.w / 2 + rnd(-reach, reach) - w / 2 : rnd(lo, hi);
    var p = { x: x == null ? Math.max(lo, Math.min(near, hi)) : x, y: y, w: w, v: 0 };
    if (playing() && x == null) {
      var r = Math.random();
      if (r < 0.07) p.type = 'spring';
      else if (meters > 120 && !(chain && chain.type === 'break') && r < 0.07 + 0.08 + lv * 0.14) p.type = 'break';
    }
    plats.push(p); chain = p;
    if (Math.random() < 0.3 + lv * 0.25) {
      var mw = rnd(80, 120), mx = rnd(lo, Math.max(lo + 1, W - mw - 8));
      plats.push({ x: mx, ox: mx, r: rnd(60, 130), y: y + rnd(-22, 22), w: mw, v: (Math.random() < 0.5 ? -1 : 1) * rnd(0.6, 1.3) });
    }
  }
  function fill() {
    var lv = level();
    while (topY > -160) { topY -= rnd(62, 118 + lv * 34); addPlatform(topY); }
  }
  function reset() {
    plats = []; stars = []; chain = null; meters = 0;
    var base = H - 60;
    addPlatform(base, (L + W) / 2 - 50);
    topY = base; fill();
    coin = { x: (L + W) / 2, y: base - R - 1, vx: 0, vy: playing() ? JUMP : mode === 'attract' ? JUMP : 0 };
    for (var i = 0; i < 70; i++) stars.push({ x: rnd(0, W), y: rnd(0, H), s: rnd(0.6, 1.8), p: rnd(0.15, 0.5) });
  }
  // The play area leaves the sidebar alone: the coin and platforms live to its right.
  function fieldLeft() {
    if (mode === 'attract') return 0;
    var s = document.querySelector('.side');
    return s && getComputedStyle(s).position === 'fixed' ? s.offsetWidth : 0;
  }
  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = window.innerWidth, h = window.innerHeight, l = fieldLeft();
    if (w === W && h === H && l === L) return;
    var first = !W;
    W = w; H = h; L = l;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (first || !coin) reset();
    else { plats.forEach(function (p) { p.x = Math.max(L, Math.min(p.x, Math.max(L, W - p.w))); }); coin.x = Math.max(L, Math.min(coin.x, W)); }
  }

  // ---- the coin plays itself (background mode) ------------------------------------------------------------------------
  // It plans its landing: of every platform it can still reach before it comes down, it aims for the highest one (so it
  // keeps climbing) and steers toward the nearest point on it, wrapping around the screen edges.
  function steer() {
    var foot = coin.y + R, best = null, bt = 1, top = 1e9;
    for (var i = 0; i < plats.length; i++) {
      var p = plats[i], disc = coin.vy * coin.vy + 2 * G * (p.y - foot);
      if (disc < 0) continue;                                   // too high for this jump
      var t = (-coin.vy + Math.sqrt(disc)) / G;                 // frames until its feet reach the platform's top, on the way down
      if (t < 3 || p.y > H + 20) continue;
      var lo = p.x + p.v * t + 10, hi = p.x + p.v * t + p.w - 10;
      var aim = Math.max(lo, Math.min(hi, coin.x)), dx = aim - coin.x;
      if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
      if (Math.abs(dx) > 4.3 * t) continue;                     // cannot get there in time
      if (p.y < top) { top = p.y; best = dx; bt = t; }
    }
    // Nothing higher is within reach (a platform slid away, or the start was awkward): one grows in nearby.
    if (best == null || top > foot - 24) {
      if (coin.vy < -8) {
        var w = rnd(90, 130), py = foot - rnd(70, 100);
        var np = { x: Math.max(8, Math.min(W - w - 8, coin.x + rnd(-110, 110) - w / 2)), y: py, w: w, v: 0, born: 0 };
        plats.push(np); chain = np;
      }
    }
    var want = best == null ? 0 : Math.max(-4.4, Math.min(4.4, best / bt));
    coin.vx += (want - coin.vx) * 0.2;
  }

  // ---- the player's controls (game mode) ------------------------------------------------------------------------------
  var keyL = 0, keyR = 0, touchDir = 0, touching = false;
  function control() {
    var dir = (keyR - keyL) || touchDir;
    coin.vx += (dir * 5 - coin.vx) * 0.24;
  }
  function setTouch(e) { touchDir = e.clientX < (L + W) / 2 ? -1 : 1; }
  document.addEventListener('keydown', function (e) {
    if (mode === 'attract' || e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key, used = true;
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') keyL = 1;
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') keyR = 1;
    else if (k === ' ' || k === 'Enter') { if (mode === 'play') return; if (document.activeElement && document.activeElement.id === 'pstart') return; }
    else used = false;
    if (!used) return;
    e.preventDefault();
    if (mode !== 'play') begin();
  });
  document.addEventListener('keyup', function (e) {
    var k = e.key;
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') keyL = 0;
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') keyR = 0;
  });
  document.addEventListener('pointerdown', function (e) {
    if (mode === 'attract' || (e.target.closest && e.target.closest('a,button,input,select,textarea,.side'))) return;
    touching = true; setTouch(e);
    if (mode === 'ready') begin();
  });
  document.addEventListener('pointermove', function (e) { if (touching && mode !== 'attract') setTouch(e); });
  var release = function () { touching = false; touchDir = 0; };
  document.addEventListener('pointerup', release); document.addEventListener('pointercancel', release);
  window.addEventListener('blur', function () { release(); keyL = keyR = 0; });

  // ---- one step of the simulation -------------------------------------------------------------------------------------
  function step(k) {
    plats.forEach(function (p) {
      if (p.fall) { p.y += p.fv * k; p.fv += 0.5 * k; return; }
      if (p.v) { p.x += p.v * k; if (Math.abs(p.x - p.ox) > p.r || p.x < L || p.x + p.w > W) p.v = -p.v; }
    });
    if (playing()) control(); else steer();
    var prev = coin.y;
    coin.vy += G * k; coin.y += coin.vy * k; coin.x += coin.vx * k;
    if (coin.x < L - R) coin.x = W + R; else if (coin.x > W + R) coin.x = L - R;
    if (coin.vy > 0) {
      for (var i = 0; i < plats.length; i++) {
        var p = plats[i];
        if (p.fall) continue;
        if (prev + R <= p.y + 2 && coin.y + R >= p.y && coin.x > p.x - R * 0.4 && coin.x < p.x + p.w + R * 0.4) {
          coin.y = p.y - R; coin.vy = p.type === 'spring' ? JUMP * 1.55 : JUMP; squash = 1; p.hit = 1;
          if (p.type === 'break') { p.fall = true; p.fv = 1; }
          break;
        }
      }
    }
    // The camera follows the coin upward, so the whole stack slides down.
    var line = H * 0.42;
    if (coin.y < line) {
      var dy = line - coin.y;
      coin.y = line; topY += dy; meters += dy / 9;
      plats.forEach(function (p) { p.y += dy; });
      stars.forEach(function (s) { s.y += dy * s.p; if (s.y > H) { s.y -= H; s.x = rnd(0, W); } });
    }
    plats = plats.filter(function (p) { return p.y < H + 40; });
    fill();
    if (playing()) { if (coin.y > H + 30) gameOver(); }
    // Background mode: if the coin fell past everything (a hidden tab, a resize), start again from the lowest platform.
    else if (coin.y > H + 80) { var low = null; plats.forEach(function (p) { if (!p.fall && (!low || p.y > low.y)) low = p; }); if (low) { coin.x = low.x + low.w / 2; coin.y = low.y - R; coin.vy = JUMP; } else reset(); }
    squash *= 0.86;
    for (var j = 0; j < plats.length; j++) if (plats[j].hit) plats[j].hit *= 0.9;
  }

  // ---- drawing --------------------------------------------------------------------------------------------------------
  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  var trail = [];
  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = MOON;
    stars.forEach(function (s) { ctx.globalAlpha = 0.3 + s.p; ctx.fillRect(s.x, s.y, s.s * 1.6, s.s * 1.6); });
    ctx.globalAlpha = 1;
    plats.forEach(function (p) {
      var g = ctx.createLinearGradient(0, p.y, 0, p.y + 14), spring = p.type === 'spring', crumble = p.type === 'break';
      g.addColorStop(0, p.v || spring ? MOON : A2); g.addColorStop(1, 'rgba(' + LIME + ',' + (crumble ? 0.35 : p.v ? 0.45 : 0.6) + ')');
      ctx.shadowColor = 'rgba(' + LIME + ',' + (0.55 + (p.hit || 0) * 0.45) + ')'; ctx.shadowBlur = 20 + (p.hit || 0) * 22;
      ctx.globalAlpha = (p.born == null ? 1 : Math.min(1, p.born += 0.05)) * (crumble ? 0.75 : 1);
      ctx.fillStyle = g; roundRect(p.x, p.y, p.w, 14, 7); ctx.fill(); ctx.globalAlpha = 1; ctx.shadowBlur = 0;
      if (spring) { ctx.fillStyle = 'rgb(' + LIME + ')'; roundRect(p.x + p.w / 2 - 13, p.y - 9, 26, 10, 4); ctx.fill(); }
      if (crumble) {
        ctx.strokeStyle = INK; ctx.globalAlpha = 0.55; ctx.lineWidth = 2; ctx.beginPath();
        for (var c = 1; c < 4; c++) { var cx = p.x + p.w * c / 4; ctx.moveTo(cx, p.y + 1); ctx.lineTo(cx - 4, p.y + 7); ctx.lineTo(cx + 3, p.y + 13); }
        ctx.stroke(); ctx.globalAlpha = 1;
      }
    });
    ctx.shadowBlur = 0;
    // a short fading trail under the coin while it climbs
    trail.push({ x: coin.x, y: coin.y }); if (trail.length > 20) trail.shift();
    for (var i = 0; i < trail.length; i++) {
      var t = trail[i], a = i / trail.length;
      ctx.fillStyle = 'rgba(' + LIME + ',' + (a * 0.32) + ')'; ctx.beginPath(); ctx.arc(t.x, t.y, R * (0.3 + a * 0.6), 0, 6.3); ctx.fill();
    }
    var sy = 1 - squash * 0.22, sx = 1 + squash * 0.2;
    ctx.save(); ctx.translate(coin.x, coin.y + R * (1 - sy)); ctx.scale(sx, sy);
    ctx.shadowColor = 'rgba(' + LIME + ',.95)'; ctx.shadowBlur = 34;
    ctx.fillStyle = 'rgb(' + LIME + ')'; ctx.beginPath(); ctx.arc(0, 0, R, 0, 6.3); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = INK; ctx.globalAlpha = 0.6; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(0, 0, R * 0.7, 0, 6.3); ctx.stroke();
    ctx.globalAlpha = 0.85; ctx.fillStyle = INK; ctx.beginPath(); ctx.moveTo(-7, -5); ctx.lineTo(0, 8); ctx.lineTo(7, -5); ctx.lineTo(4, -5); ctx.lineTo(0, 2); ctx.lineTo(-4, -5); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1; // a "V"
    ctx.restore();
    var txt = Math.round(meters).toLocaleString() + ' m';
    if (hud) { if (txt !== hudText) { hudText = txt; hud.textContent = txt; } }
    else { ctx.font = '600 13px ui-monospace,Menlo,monospace'; ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(' + LIME + ',.8)'; ctx.fillText('▲ ' + txt, W - 18, H - 18); }
    if (mode !== 'attract') ui(txt);
  }

  // ---- the game's own screen (the Play tab) ---------------------------------------------------------------------------
  var shown = '';
  function ui(txt) {
    var s = $('pscore'), b = $('pbest');
    if (s && shown !== txt) { s.textContent = txt; shown = txt; }
    if (b) b.textContent = Math.round(best).toLocaleString() + ' m';
  }
  function card(show, title, msg, btn) {
    var c = $('pcard'); if (!c) return;
    c.hidden = !show;
    if (title != null) $('ptitle').textContent = title;
    if (msg != null) $('pmsg').textContent = msg;
    if (btn != null) $('pstart').textContent = btn;
  }
  function begin() {                                   // start a run
    if (mode === 'play') return;
    mode = 'play'; size(); reset(); coin.vy = JUMP;
    card(false); document.body.classList.add('playing');
    start();
  }
  function gameOver() {
    mode = 'over';
    var got = Math.round(meters), record = got > best;
    if (record) { best = got; try { localStorage.setItem('vertpad-best', String(got)); } catch (e) {} }
    document.body.classList.remove('playing'); release(); keyL = keyR = 0;
    card(true, record && got > 0 ? 'New best!' : 'Game over', 'You climbed ' + got.toLocaleString() + ' m.' + (record ? '' : ' Your best is ' + Math.round(best).toLocaleString() + ' m.'), 'Play again');
    ui(Math.round(meters).toLocaleString() + ' m');
  }
  function enter() {                                   // the Play tab opened
    mode = 'ready'; size(); L = -1; size(); reset(); coin.vy = 0;
    card(true, 'Climb to the moon', 'Hop up the platforms and do not fall. Steer with the arrow keys or A and D, or press the left or right side of the screen. Springs fling you high and cracked platforms crumble.', 'Start');
    shown = ''; start(); draw();
  }
  function leave() {
    if (mode === 'attract') return;
    mode = 'attract'; document.body.classList.remove('playing'); release(); keyL = keyR = 0;
    L = -1; size(); reset();
    if (still) { stop(); draw(); }
  }
  window.VertPadGame = { enter: enter, leave: leave };
  var pb = $('pstart'); if (pb) pb.addEventListener('click', begin);

  // ---- the loop -------------------------------------------------------------------------------------------------------
  function frame(t) {
    if (!running) return;
    var k = lastT ? Math.min((t - lastT) / 16.667, 3) : 1; lastT = t;
    if (mode === 'attract' || mode === 'play') step(k);
    draw();
    raf = requestAnimationFrame(frame);
  }
  function start() { if (running || (still && mode === 'attract')) return; running = true; lastT = 0; raf = requestAnimationFrame(frame); }
  function stop() { running = false; cancelAnimationFrame(raf); }

  size(); draw();
  start();
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });
  window.addEventListener('resize', function () { size(); if (!running) draw(); });
  if (window.matchMedia) {
    var mq = matchMedia('(prefers-reduced-motion: reduce)');
    var on = function () { still = mq.matches; if (still && mode === 'attract') { stop(); draw(); } else start(); };
    if (mq.addEventListener) mq.addEventListener('change', on);
  }
  // The page may already be on the Play tab when this script loads.
  var tab = $('tab-play'); if (tab && !tab.hidden) enter();
})();
