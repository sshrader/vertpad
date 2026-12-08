// Background animation: a coin that bounces up an endless stack of platforms, a little like Doodle Jump.
// It plays itself, sits behind the page, ignores the mouse, pauses when the tab is hidden and stays still
// for people who ask their system for reduced motion. Plain script, no libraries.
(function () {
  'use strict';
  var canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;opacity:.42';
  document.body.insertBefore(canvas, document.body.firstChild);
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var LIME = '182,242,58', W = 0, H = 0, dpr = 1;
  var G = 0.42, JUMP = -11.6, R = 15;            // gravity, jump speed and coin radius, in px per 60th of a second
  var plats = [], stars = [], coin, topY, lastT = 0, running = false, raf = 0, squash = 0;
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rnd = function (a, b) { return a + Math.random() * (b - a); };

  function addPlatform(y, x) {
    var w = rnd(70, 110), prev = plats[plats.length - 1];
    // Each platform stays within the coin's sideways reach of the one below it.
    var near = prev ? prev.x + prev.w / 2 + rnd(-170, 170) - w / 2 : rnd(10, W - w - 10);
    plats.push({ x: x == null ? Math.max(10, Math.min(near, Math.max(11, W - w - 10))) : x, y: y, w: w, v: Math.random() < 0.18 ? (Math.random() < 0.5 ? -1 : 1) * rnd(0.6, 1.3) : 0 });
  }
  function fill() {
    while (topY > -160) { topY -= rnd(62, 118); addPlatform(topY); }
  }
  function reset() {
    plats = []; stars = [];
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

  // The coin steers itself toward the nearest platform above it, wrapping around the screen edges.
  function steer() {
    var best = null, bd = 1e9, falling = coin.vy > 0, foot = coin.y + R;
    for (var i = 0; i < plats.length; i++) {
      var p = plats[i], rise = foot - p.y;      // positive: the platform is above the coin's feet
      if (falling ? (rise > 0 || rise < -170) : (rise < 8 || rise > 150)) continue;
      var cx = p.x + p.w / 2, dx = cx - coin.x;
      if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
      var d = Math.abs(dx) + Math.abs(rise) * 0.6;
      if (d < bd) { bd = d; best = dx; }
    }
    var want = best == null ? 0 : Math.max(-4.2, Math.min(4.2, best * 0.07));
    coin.vx += (want - coin.vx) * 0.12;
  }

  function step(k) {
    plats.forEach(function (p) { if (p.v) { p.x += p.v * k; if (p.x < 0 || p.x + p.w > W) p.v = -p.v; } });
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
      coin.y = line; topY += dy;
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
    ctx.fillStyle = 'rgba(234,255,224,.5)';
    stars.forEach(function (s) { ctx.globalAlpha = 0.25 + s.p; ctx.fillRect(s.x, s.y, s.s, s.s); });
    ctx.globalAlpha = 1;
    plats.forEach(function (p) {
      var g = ctx.createLinearGradient(0, p.y, 0, p.y + 12);
      g.addColorStop(0, 'rgba(' + LIME + ',' + (0.9 + (p.hit || 0) * 0.1) + ')'); g.addColorStop(1, 'rgba(' + LIME + ',.25)');
      ctx.shadowColor = 'rgba(' + LIME + ',' + (0.25 + (p.hit || 0) * 0.5) + ')'; ctx.shadowBlur = 14 + (p.hit || 0) * 14;
      ctx.fillStyle = g; roundRect(p.x, p.y, p.w, 10, 5); ctx.fill();
    });
    ctx.shadowBlur = 0;
    // a short fading trail under the coin while it climbs
    trail.push({ x: coin.x, y: coin.y }); if (trail.length > 14) trail.shift();
    for (var i = 0; i < trail.length; i++) {
      var t = trail[i], a = i / trail.length;
      ctx.fillStyle = 'rgba(' + LIME + ',' + (a * 0.14) + ')'; ctx.beginPath(); ctx.arc(t.x, t.y, R * (0.35 + a * 0.5), 0, 6.3); ctx.fill();
    }
    var sy = 1 - squash * 0.22, sx = 1 + squash * 0.2;
    ctx.save(); ctx.translate(coin.x, coin.y + R * (1 - sy)); ctx.scale(sx, sy);
    ctx.shadowColor = 'rgba(' + LIME + ',.7)'; ctx.shadowBlur = 22;
    ctx.fillStyle = '#b6f23a'; ctx.beginPath(); ctx.arc(0, 0, R, 0, 6.3); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(10,26,8,.55)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, R * 0.7, 0, 6.3); ctx.stroke();
    ctx.fillStyle = 'rgba(10,26,8,.75)'; ctx.beginPath(); ctx.moveTo(-5, -4); ctx.lineTo(0, 6); ctx.lineTo(5, -4); ctx.lineTo(3, -4); ctx.lineTo(0, 1.5); ctx.lineTo(-3, -4); ctx.closePath(); ctx.fill(); // a "V"
    ctx.restore();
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
