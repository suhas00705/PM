/* pm-theme.js (v2, 30-Nov-2026) – companion of pm-theme.css: hero band, Products-style module header bands,
 * Deep Ocean chart panels (chart colours re-tinted for the dark panel), KPI count-up and bar grow-in.
 * Looks only: never changes data, filters or anything the dashboard code reads. Skips the mobile app. Safe to load twice.
 */
(function () {
  'use strict';
  var D = document, H = D.documentElement;
  if (window.__pmTheme) return;
  window.__pmTheme = true;
  function isApp() { return H.classList.contains('app-mode'); }
  if (isApp()) return;
  H.classList.add('pmx');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var each = function (sel, fn, root) { Array.prototype.forEach.call((root || D).querySelectorAll(sel), fn); };

  // 1. page title -> Ocean hero band
  function hero() {
    var w = D.querySelector('body > .wrap'); if (!w || w.__pmxHero) return;
    var h = w.querySelector(':scope > h1');
    if (h) {                                             // Leads-style pages: <h1> + .sub straight inside .wrap
      var s = h.nextElementSibling, box = D.createElement('div');
      box.className = 'pmx-hero'; w.insertBefore(box, h); box.appendChild(h);
      if (s && s.classList.contains('sub')) box.appendChild(s);
      w.__pmxHero = true; return;
    }
    var b = w.querySelector(':scope > .hdr, :scope > .head, :scope > .bar');
    if (b && b.querySelector('h1')) { b.classList.add('pmx-hero'); w.__pmxHero = true; }
  }

  // 2. every module gets the Ocean header band: line the band up with the card's own padding,
  //    and give cards that start with a bare <h2> (+ sub line) a header row
  function cards() {
    each('.card:not(.tile):not(.hero)', function (c) {
      var f = c.firstElementChild;
      if (!c.__pmxH && f && /^H[23]$/.test(f.tagName)) {
        var s = f.nextElementSibling, h = D.createElement('div');
        h.className = 'card-h pmx-made'; c.insertBefore(h, f);
        var t = D.createElement('div'); h.appendChild(t); t.appendChild(f);
        if (s && /(^| )(sub|card-sub)( |$)/.test(s.className)) t.appendChild(s);
      }
      c.__pmxH = true;
      if (!c.__pmxP && c.firstElementChild && c.firstElementChild.classList.contains('card-h')) {
        var cs = getComputedStyle(c);
        c.style.setProperty('--pmx-pt', cs.paddingTop); c.style.setProperty('--pmx-pl', cs.paddingLeft); c.style.setProperty('--pmx-pr', cs.paddingRight);
        c.__pmxP = true;
      }
    });
  }

  // 3. charts -> Deep Ocean panel; colours that would vanish on dark get re-tinted
  function rgb(c) {
    if (!c || c === 'none' || c.indexOf('url(') === 0) return null;
    var m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null; var a = m[4] === undefined ? 1 : +m[4]; if (a < 0.05) return null;
    return [+m[1], +m[2], +m[3], a];
  }
  function lum(c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }
  function isBlue(c) { return c[2] > c[0] + 40 && c[2] >= c[1] && c[0] < 90; }
  function isGreen(c) { return c[1] > c[0] + 30 && c[1] > c[2] - 10; }
  function isRed(c) { return c[0] > c[1] + 50 && c[0] > c[2] + 30; }
  // each chart gets its own gradient id: a shared id breaks when the first chart holding it is hidden (bars vanish)
  var mintN = 0;
  // Products palette: this year = teal->mint gradient (#0a9f9a -> #2ee6c9), last year = soft steel blue
  var LY_FILL = 'rgba(159,208,255,.45)', LY_LINE = 'rgba(159,208,255,.75)', UP = '#8ff0b2', DN = '#ffb0b0';
  function mint(svg) {
    if (svg.__pmxMint && svg.querySelector('#' + svg.__pmxMint + 'v')) return svg.__pmxMint;
    var NS = 'http://www.w3.org/2000/svg', defs = D.createElementNS(NS, 'defs'), id = 'pmxMint' + (++mintN);
    [['v', '0', '1', '0', '0'], ['h', '0', '0', '1', '0']].forEach(function (o) {      // v: bottom->top, h: left->right
      var g = D.createElementNS(NS, 'linearGradient'); g.id = id + o[0];
      g.setAttribute('x1', o[1]); g.setAttribute('y1', o[2]); g.setAttribute('x2', o[3]); g.setAttribute('y2', o[4]);
      [['0', '#0a9f9a'], ['1', '#2ee6c9']].forEach(function (s) { var st = D.createElementNS(NS, 'stop'); st.setAttribute('offset', s[0]); st.setAttribute('stop-color', s[1]); g.appendChild(st); });
      defs.appendChild(g); });
    svg.insertBefore(defs, svg.firstChild);
    return (svg.__pmxMint = id);
  }
  function isGrey(c) { return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) <= 45 && lum(c) > 0.5 && lum(c) <= 0.9; }
  function tint(svg) {
    var gid = mint(svg);
    each('text, tspan', function (t) {
      if (t.__pmx) return; t.__pmx = true;
      var ts = getComputedStyle(t), k = rgb(ts.stroke);
      if (k && lum(k) > 0.8) { t.style.stroke = 'rgba(6,65,110,.9)'; t.style.strokeWidth = '2.5px'; }   // white halo -> dark halo (white halo blurs light text)
      var c = rgb(ts.fill); if (!c || lum(c) > 0.7) return;                       // already light
      t.style.fill = isGreen(c) ? UP : isRed(c) ? DN : '#e6f6ff';
      if (!ts.fontWeight || +ts.fontWeight < 600) t.style.fontWeight = '600';
      var fs = parseFloat(ts.fontSize); if (fs && fs < 9) t.style.fontSize = '9px';   // tiny labels are hard to read on dark (kept small enough not to collide)
    }, svg);
    each('rect, path, circle, polygon, polyline, line, ellipse', function (e) {
      if (e.__pmx || e.closest('defs')) return; e.__pmx = true;
      var st = getComputedStyle(e), f = rgb(st.fill), k = rgb(st.stroke), tag = e.tagName.toLowerCase();
      var bb = null; try { bb = e.getBBox(); } catch (x) {}
      var bw = bb ? bb.width : +e.getAttribute('width') || 0, bh = bb ? bb.height : +e.getAttribute('height') || 0;
      var shape = (tag === 'rect' || (tag === 'path' && !/[Aa]/.test(e.getAttribute('d') || ''))) && bw > 2 && bh > 2;
      var barish = shape && ((bh > bw * 0.6 && bw < 80) || (bw > bh * 2 && bh < 40));
      if (f) {
        var L = lum(f);
        if (L > 0.9) e.style.fill = 'rgba(255,255,255,.06)';                       // white / very light backgrounds and tracks
        else if (isBlue(f) && L < 0.55) e.style.fill = f[3] < 0.6 ? 'rgba(46,230,201,' + f[3] + ')' : shape ? 'url(#' + gid + (bh >= bw ? 'v' : 'h') + ')' : '#2ee6c9';   // this year -> teal/mint (see-through hover bands stay see-through)
        else if (isGrey(f)) e.style.fill = LY_FILL;                                 // last year (grey) -> soft steel blue
        else if (L < 0.18) e.style.fill = '#e6f6ff';                               // navy markers
      }
      if (k) {
        var LK = lum(k);
        if (LK > 0.8) e.style.stroke = 'rgba(255,255,255,.14)';                    // grid lines, white rims
        else if (isBlue(k) && LK < 0.55) e.style.stroke = k[3] < 0.6 ? 'rgba(46,230,201,' + k[3] + ')' : '#2ee6c9';
        else if (isGrey(k)) e.style.stroke = LY_LINE;
        else if (LK < 0.18) e.style.stroke = '#e6f6ff';
      }
      if (barish && !reduce && f && e.style.fill.indexOf('rgba(255,255,255') < 0) e.classList.add(bh >= bw ? 'pmx-bar' : 'pmx-barx');   // bar grow-in
    }, svg);
  }
  // HTML text / legend swatches inside a dark panel or KPI tile: dark colours -> light, brand blue -> mint
  function lighten(root, swatchOnly) {
    each('*', function (el) {
      if (el.__pmxT || el.closest('svg, table, .ms-pop, .tip, select, input, button, .toggle')) return; el.__pmxT = true;
      var st = getComputedStyle(el), c = rgb(st.color), bg0 = rgb(st.backgroundColor);
      if (!swatchOnly && bg0 && bg0[3] > 0.5 && lum(bg0) > 0.75 && /\S/.test(el.textContent)) {          // light pill (growth %, badges) -> glass pill
        var rr = el.getBoundingClientRect();
        if (rr.width <= 200 && rr.height <= 40) {
          var tc = c && isGreen(c) ? 'g' : c && isRed(c) ? 'r' : bg0 && isGreen(bg0) ? 'g' : bg0 && isRed(bg0) ? 'r' : bg0 && bg0[0] > 220 && bg0[2] < 200 ? 'a' : 'n';
          el.style.setProperty('background', { g: 'rgba(95,245,220,.18)', r: 'rgba(255,154,168,.18)', a: 'rgba(255,210,122,.18)', n: 'rgba(255,255,255,.14)' }[tc], 'important');
          el.style.setProperty('color', { g: '#8ff7e6', r: '#ffb3bf', a: '#ffd98f', n: '#e6f6ff' }[tc], 'important');
          el.style.setProperty('border-color', 'transparent', 'important');
          each('*', function (x) { x.__pmxT = true; x.style.setProperty('color', 'inherit', 'important'); }, el);
          return;
        }
      }
      if (!swatchOnly && c && lum(c) < 0.5 && el.childNodes.length && /\S/.test(el.textContent)) el.style.setProperty('color', isGreen(c) ? UP : isRed(c) ? DN : isBlue(c) ? '#9fe8ff' : '#e6f6ff', 'important');
      var b = rgb(st.backgroundColor), r = el.getBoundingClientRect();
      if (b && r.width <= 40 && r.height <= 40 && isBlue(b) && lum(b) < 0.55) el.style.setProperty('background', 'linear-gradient(90deg,#0a9f9a,#2ee6c9)', 'important');
      else if (b && r.width <= 40 && r.height <= 40 && isGrey(b) && !/\S/.test(el.textContent)) el.style.setProperty('background', '#8fbbe8', 'important');   // last-year swatch
      var bt = rgb(st.borderTopColor);
      if (bt && r.height <= 6 && isBlue(bt) && lum(bt) < 0.55 && parseFloat(st.borderTopWidth) > 0) el.style.setProperty('border-top-color', '#2ee6c9', 'important');
    }, root);
  }
  function charts() {
    each('svg', function (s) {
      if (s.__pmxSeen) { if (s.__pmxDark) tint(s); return; }
      s.__pmxSeen = true;
      if (s.closest('.pmx-hero, .hero, .kpi, .tile, table, button, .gauge, .ms-pop, .modal-overlay, .dd-ov, .tip, .geo-zoom-controls, .geo-tooltip')) return;
      var geo = s.closest('.geo-map-wrap');
      if (geo) { (s.closest('.geo-map-viewport') || geo).classList.add('pmx-dark', 'pmx-geo'); return; }   // map: dark sea, state colours kept as they are
      var vb = s.viewBox && s.viewBox.baseVal, r = s.getBoundingClientRect();
      var big = (vb && vb.width >= 200) || r.width >= 260;
      if (!big || s.classList.contains('ring') || s.classList.contains('gring')) return;
      var host = s.closest('.gbox, .cbox, .chart') || s, p = host.parentElement;
      if (host.classList.contains('chart') && p && !p.classList.contains('card') && Array.prototype.every.call(p.children, function (x) {
        return x === host || /^H[2-5]$/.test(x.tagName) || /(^| )(legend|glegend|sub|hint)( |$)/.test(x.className); })) host = p;   // chart box = title + legend + chart
      host.classList.add('pmx-dark'); s.__pmxDark = true; tint(s);
      var box = host.closest('.card') || host.parentElement;                      // legends of this chart outside the dark panel: swatches -> mint
      if (box) each('.legend, .glegend', function (q) { if (!host.contains(q)) lighten(q, true); }, box);
    });
    each('.chart-row', function (r) {                         // Cumulative tabs: HTML bar charts -> dark panel
      var c = r.parentElement; if (c && c.classList.contains('card')) c = null;
      c = c || r.closest('.card'); if (c && !c.classList.contains('pmx-dark')) c.classList.add('pmx-dark');
    });
    each('.pmx-dark:not(svg), .kpi, .tile', function (r) { lighten(r, false); });
  }

  // 4. KPI numbers count up the first time they show a value
  function countUp(el) {
    if (reduce || el.__pmxDone) return;
    var t = el.textContent, m = t.match(/\d[\d,]*(\.\d+)?/);
    if (!m) return;
    el.__pmxDone = true;
    if (el.children.length) return;                           // has inner markup: leave it as is
    var n = parseFloat(m[0].replace(/,/g, '')); if (!isFinite(n) || n === 0) return;
    var dec = m[1] ? m[1].length - 1 : 0, comma = m[0].indexOf(',') >= 0;
    var pre = t.slice(0, m.index), suf = t.slice(m.index + m[0].length), start = null, last = null;
    function fmt(v) { return comma ? v.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : v.toFixed(dec); }
    function step(ts) {
      if (last !== null && el.textContent !== last) return;  // dashboard re-rendered it: stop, keep theirs
      start = start || ts;
      var p = Math.min(1, (ts - start) / 1000), e = 1 - Math.pow(1 - p, 3);
      last = p < 1 ? pre + fmt(n * e) + suf : t;
      el.textContent = last;
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // 5. hover tooltips: series colours in the details follow the new chart colours (runs straight away, no flicker)
  function tips() {
    each('.tip, #tip, .geo-tooltip', function (t) {
      each('*', function (el) {
        if (el.__pmxT) return; el.__pmxT = true;
        var st = getComputedStyle(el), b = rgb(st.backgroundColor), c = rgb(st.color), bt = rgb(st.borderTopColor);
        if (b && isBlue(b) && lum(b) < 0.55) el.style.setProperty('background', 'linear-gradient(90deg,#0a9f9a,#2ee6c9)', 'important');
        else if (b && isGrey(b) && !/\S/.test(el.textContent)) el.style.setProperty('background', 'rgba(159,208,255,.6)', 'important');
        if (c && isBlue(c) && lum(c) < 0.55) el.style.setProperty('color', '#5ff5dc', 'important');
        if (bt && isBlue(bt) && lum(bt) < 0.55 && parseFloat(st.borderTopWidth) > 0) el.style.setProperty('border-top-color', '#2ee6c9', 'important');
      }, t);
    });
  }
  function run() {
    if (isApp()) return;
    try { hero(); } catch (e) {}
    try { cards(); } catch (e) {}
    try { charts(); } catch (e) {}
    try { each('.kpi .v, .kpi .val, .tile .val', countUp); } catch (e) {}
  }
  var timer = null;
  function later() { if (!isApp()) { try { tips(); } catch (e) {} } clearTimeout(timer); timer = setTimeout(run, 80); }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', run); else run();
  new MutationObserver(later).observe(D.body || H, { childList: true, subtree: true });
})();
