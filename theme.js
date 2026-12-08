// Theme switcher: a row of swatches in the sidebar. The choice is kept in localStorage and applied before the page paints
// (see the small script in each page's head). The background animation reads the colors again on every change.
(function () {
  'use strict';
  var THEMES = [
    { id: '', name: 'Verdant', sw: '#b6f23a', sw2: '#06100b' },
    { id: 'violet', name: 'Violet night', sw: '#4dffb0', sw2: '#0b0817' },
    { id: 'teal', name: 'Deep space', sw: '#5eead4', sw2: '#060d1c' },
    { id: 'gold', name: 'Black and gold', sw: '#ffc53d', sw2: '#0d0b08' },
    { id: 'light', name: 'Daybreak', sw: '#1f9d5c', sw2: '#f5f7f0' }
  ];
  var root = document.documentElement, foot = document.querySelector('.sidefoot');
  if (!foot) return;
  var box = document.createElement('div'), label = document.createElement('small'), buttons = [];
  box.className = 'themes'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Color theme');
  function current() { return root.getAttribute('data-theme') || ''; }
  function mark() {
    var cur = current();
    buttons.forEach(function (b) { b.el.setAttribute('aria-pressed', b.t.id === cur ? 'true' : 'false'); if (b.t.id === cur) label.textContent = b.t.name; });
    var meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', getComputedStyle(root).getPropertyValue('--page').trim() || '#060d0a');
  }
  function set(id) {
    if (id) root.setAttribute('data-theme', id); else root.removeAttribute('data-theme');
    try { if (id) localStorage.setItem('vertpad-theme', id); else localStorage.removeItem('vertpad-theme'); } catch (e) {}
    mark(); window.dispatchEvent(new Event('vertpad-theme'));
  }
  THEMES.forEach(function (t) {
    var b = document.createElement('button');
    b.type = 'button'; b.title = t.name; b.setAttribute('aria-label', t.name + ' theme');
    b.style.setProperty('--sw', t.sw); b.style.setProperty('--sw2', t.sw2);
    b.addEventListener('click', function () { set(t.id); });
    box.appendChild(b); buttons.push({ el: b, t: t });
  });
  box.appendChild(label);
  foot.insertBefore(box, foot.firstChild);
  mark();
})();
