'use strict';
// Vert Pad's icon (apple-touch-icon and favicon.ico): three rising bars and a moon on a lime tile, drawn pixel by pixel.
const { encodePng } = require('./png');

function render(size) {
  const D = [7, 17, 13], px = Buffer.alloc(size * size * 3), bars = [[16, 42, 48], [28, 32, 48], [40, 22, 48]];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) * 64 / size, v = (y + 0.5) * 64 / size;
    const bar = bars.some(([cx, top, bottom]) => Math.hypot(u - cx, v - Math.max(top, Math.min(bottom, v))) <= 4);
    const moon = Math.hypot(u - 52, v - 13) <= 5;
    px.set(bar || moon ? D : [182, 242, 58], (y * size + x) * 3);
  }
  return encodePng(px, size, size);
}
const cache = new Map();
function brandPng(size) { size = size || 180; if (!cache.has(size)) cache.set(size, render(size)); return cache.get(size); }

module.exports = { brandPng };
