/* pm-theme.js (30-Nov-2026) – companion of pm-theme.css: page-title hero band, KPI count-up and bar grow-in.
 * Only touches looks: never changes data, filters or what the dashboard code reads. Safe to load twice.
 */
(function () {
  'use strict';
  var D = document;
  if (window.__pmTheme) return;
  window.__pmTheme = true;
  D.documentElement.classList.add('pmx');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Leads / Potentials: put the page title + its sub-line into an Ocean hero band
  function hero() {
    var w = D.querySelector('body > .wrap'); if (!w || w.querySelector('.pmx-hero')) return;
    var h = w.querySelector(':scope > h1'); if (!h) return;
    var s = h.nextElementSibling, box = D.createElement('div');
    box.className = 'pmx-hero'; w.insertBefore(box, h); box.appendChild(h);
    if (s && s.classList.contains('sub')) box.appendChild(s);
  }

  // KPI numbers count up the first time they show a value
  function countUp(el) {
    if (reduce || el.__pmxDone) return;
    var t = el.textContent, m = t.match(/\d[\d,]*(\.\d+)?/);
    if (!m) return;
    el.__pmxDone = true;
    var n = parseFloat(m[0].replace(/,/g, '')); if (!isFinite(n) || n === 0) return;
    var dec = (m[1] || '').length ? m[1].length - 1 : 0, comma = m[0].indexOf(',') >= 0;
    var pre = t.slice(0, m.index), suf = t.slice(m.index + m[0].length), start = null, last = null;
    function fmt(v) { return comma ? v.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : v.toFixed(dec); }
    function step(ts) {
      if (last !== null && el.textContent !== last) return;          // dashboard re-rendered it: stop, keep theirs
      start = start || ts;
      var p = Math.min(1, (ts - start) / 1000), e = 1 - Math.pow(1 - p, 3);
      last = p < 1 ? pre + fmt(n * e) + suf : t;
      el.textContent = last;
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // chart bars grow in (vertical bars in .chart SVGs only)
  function bars() {
    Array.prototype.forEach.call(D.querySelectorAll('.chart svg rect:not(.pmx-seen)'), function (r) {
      r.classList.add('pmx-seen');
      var h = +r.getAttribute('height'), w = +r.getAttribute('width');
      if (h > 0 && w > 0 && w < 80 && h > w * 0.6 && r.getAttribute('fill') !== 'transparent') r.classList.add('pmx-bar');
    });
  }

  function run() {
    hero();
    Array.prototype.forEach.call(D.querySelectorAll('.kpi .v, .kpi .val'), countUp);
    bars();
  }
  var timer = null;
  function later() { clearTimeout(timer); timer = setTimeout(run, 60); }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', run); else run();
  new MutationObserver(later).observe(D.body || D.documentElement, { childList: true, subtree: true });
})();
