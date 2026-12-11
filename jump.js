// Background animation: a coin that bounces up an endless stack of platforms, a little like Doodle Jump.
// It plays itself, sits behind the page, ignores the mouse, pauses when the tab is hidden and stays still
// for people who ask their system for reduced motion. Plain script, no libraries.
(function () {
  'use strict';
  var canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;opacity:1';
  document.body.insertBefore(canvas, document.body.firstChild);
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var LIME = '182,242,58', A2 = '#d4ff7a', MOON = '#eaffe0', INK = '#0a1a08', W = 0, H = 0, dpr = 1;
  var G = 0.42, JUMP = -11.6, R = 21;            // gravity, jump speed and coin radius, in px per 60th of a second
  var meters = 0, plats = [], stars = [], coin, topY, lastT = 0, running = false, raf = 0, squash = 0;
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Colors come from the page's theme (CSS variables), and are read again whenever the theme changes.
  function colors() {
    var cs = getComputedStyle(document.documentElement), v = function (n, d) { return (cs.getPropertyValue(n) || '').trim() || d; };
    LIME = v('--acc-rgb', LIME); A2 = v('--accent2', A2); MOON = v('--moon', MOON); INK = v('--onaccent', INK);
  }
  colors();
  window.addEventListener('vertpad-theme', function () { colors(); if (!running) draw(); });
  var hud = document.getElementById('alt'), hudText = '';
  var rnd = function (a, b) { return a + Math.random() * (b - a); };

  // Every level gets a still platform within the coin's sideways reach of the one below. Some levels also get a
  // sliding platform as decoration; it swings around its starting point and is never the only way up.
  var chain = null;
  function addPlatform(y, x) {
    var w = rnd(90, 140);
    var near = chain ? chain.x + chain.w / 2 + rnd(-170, 170) - w / 2 : rnd(10, W - w - 10);
    var p = { x: x == null ? Math.max(10, Math.min(near, Math.max(11, W - w - 10))) : x, y: y, w: w, v: 0 };
    plats.push(p); chain = p;
    if (Math.random() < 0.3) {
      var mw = rnd(80, 120), mx = rnd(10, Math.max(11, W - mw - 10));
      plats.push({ x: mx, ox: mx, r: rnd(60, 130), y: y + rnd(-22, 22), w: mw, v: (Math.random() < 0.5 ? -1 : 1) * rnd(0.6, 1.3) });
    }
  }
  function fill() {
    while (topY > -160) { topY -= rnd(62, 118); addPlatform(topY); }
  }
  function reset() {
    plats = []; stars = []; chain = null;
    var base = H - 60;
    addPlatform(base, W / 2 - 50);
    topY = base; fill();
    coin = { x: W / 2, y: base - R - 1, vx: 0, vy: JUMP };
    for (var i = 0; i < 70; i++) stars.push({ x: rnd(0, W), y: rnd(0, H), s: rnd(0.6, 1.8), p: rnd(0.15, 0.5) });
  }
  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = window.innerWidth, h = window.innerHeight;
    if (w === W && h === H) return;
    var first = !W;
    W = w; H = h;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (first || !coin) reset();
    else { plats.forEach(function (p) { p.x = Math.min(p.x, Math.max(0, W - p.w)); }); coin.x = Math.min(coin.x, W); }
  }

  // The coin plans its landing: of every platform it can still reach before it comes down, it aims for the
  // highest one (so it keeps climbing) and steers toward the nearest point on it, wrapping around the screen edges.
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

  function step(k) {
    plats.forEach(function (p) { if (p.v) { p.x += p.v * k; if (Math.abs(p.x - p.ox) > p.r || p.x < 0 || p.x + p.w > W) p.v = -p.v; } });
    steer();
    var prev = coin.y;
    coin.vy += G * k; coin.y += coin.vy * k; coin.x += coin.vx * k;
    if (coin.x < -R) coin.x = W + R; else if (coin.x > W + R) coin.x = -R;
    if (coin.vy > 0) {
      for (var i = 0; i < plats.length; i++) {
        var p = plats[i];
        if (prev + R <= p.y + 2 && coin.y + R >= p.y && coin.x > p.x - R * 0.4 && coin.x < p.x + p.w + R * 0.4) {
          coin.y = p.y - R; coin.vy = JUMP; squash = 1; p.hit = 1; break;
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
    // Fell past everything (a hidden tab, a resize): start again from the lowest platform.
    if (coin.y > H + 80) { var low = null; plats.forEach(function (p) { if (!low || p.y > low.y) low = p; }); if (low) { coin.x = low.x + low.w / 2; coin.y = low.y - R; coin.vy = JUMP; } else reset(); }
    squash *= 0.86;
    for (var j = 0; j < plats.length; j++) if (plats[j].hit) plats[j].hit *= 0.9;
  }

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
      var g = ctx.createLinearGradient(0, p.y, 0, p.y + 14);
      g.addColorStop(0, p.v ? MOON : A2); g.addColorStop(1, 'rgba(' + LIME + ',' + (p.v ? 0.45 : 0.6) + ')');
      ctx.shadowColor = 'rgba(' + LIME + ',' + (0.55 + (p.hit || 0) * 0.45) + ')'; ctx.shadowBlur = 20 + (p.hit || 0) * 22;
      ctx.globalAlpha = p.born == null ? 1 : Math.min(1, p.born += 0.05); ctx.fillStyle = g; roundRect(p.x, p.y, p.w, 14, 7); ctx.fill(); ctx.globalAlpha = 1;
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
    else { ctx.font = '600 13px ui-monospace,Menlo,monospace'; ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(' + LIME + ',.8)'; ctx.fillText('\u25B2 ' + Math.round(meters).toLocaleString() + ' m', W - 18, H - 18); }
  }

  function frame(t) {
    if (!running) return;
    var k = lastT ? Math.min((t - lastT) / 16.667, 3) : 1; lastT = t;
    step(k); draw();
    raf = requestAnimationFrame(frame);
  }
  function start() { if (running || still) return; running = true; lastT = 0; raf = requestAnimationFrame(frame); }
  function stop() { running = false; cancelAnimationFrame(raf); }

  size(); draw();
  if (!still) {
    start();
    document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });
  }
  window.addEventListener('resize', function () { size(); if (!running) draw(); });
  if (window.matchMedia) {
    var mq = matchMedia('(prefers-reduced-motion: reduce)');
    var on = function () { still = mq.matches; if (still) { stop(); draw(); } else start(); };
    if (mq.addEventListener) mq.addEventListener('change', on);
  }
})();
