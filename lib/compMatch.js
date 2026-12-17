// lib/compMatch.js (17-Dec-2026) – consultant check for field uploads (Competitor Analysis → Field intelligence).
// After the AI reads a competitor datasheet / comparison sheet, every competitor model is checked here with fixed rules:
//  1. our model named in the document or by the engineer  → its Elmeasure family (PN 87xx → PN 8700 family, …)
//  2. otherwise, for multifunction / power meters, the smallest Elmeasure family that meets or beats the competitor on
//     harmonics order, Ethernet / logging and Class A power quality (LG 6400 → EN 8400 → PN 8700 → PQ 8800X)
//  3. the closest variant of that family (accuracy class, Ethernet) and the reasons, parameter by parameter.
// When the named model and the check disagree, a warning is kept for the PM – the PM's choice is saved as given.
const CAT = require('../comp.json');
const nk = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const MFM = ['pm_mfm', 'pm_adv', 'pm_pn', 'pm_pq'];   // ladder, lowest first

// model codes in each family's "ours" name: "PN 8700 power analyser" → PN8700, "LG 6435 / LG 6400" → LG6435, LG6400
const CODES = [];
CAT.families.forEach(f => { const o = f.ranges.find(r => r.ours); if (!o) return;
  (o.name.match(/\b[A-Zµ]{1,5}\s?-?\s?\d{2,4}[A-Z]{0,2}\b/gi) || []).forEach(c => CODES.push({ c: nk(c.replace(/µ/g, 'U')), f: f.id })); });
function famOfModel(m) {
  const k = nk(String(m || '').replace(/µ/g, 'U')); if (k.length < 3) return null;
  let best = null;
  CODES.forEach(x => { let sc = 0;
    if (k === x.c) sc = 100; else if (k.startsWith(x.c)) sc = 80 + x.c.length; else if (x.c.length >= 5 && k.slice(0, x.c.length - 2) === x.c.slice(0, -2)) sc = 40 + x.c.length;   // PN 8710 → PN 87xx series
    if (sc && (!best || sc > best.sc)) best = { sc, f: x.f }; });
  return best ? best.f : null;
}
const fam = id => CAT.families.find(f => f.id === id) || null;
const oursOf = id => { const f = fam(id); return f ? f.ranges.find(r => r.ours) : null; };
function oval(id, key, vi) {   // our value of a parameter at a variant
  const o = oursOf(id), v = o && o.v && o.v[key]; if (!v) return null;
  if (v.bands) { const b = v.bands.find(b => vi >= b[0] && vi <= b[1]) || v.bands[v.bands.length - 1]; return b ? b[2] : null; }
  return v;
}
const all = m => [m.desc, m.extra, ...Object.values(m.specs || {})].join(' · ');
function facts(m) {
  const s = m.specs || {}, t = all(m);
  const hs = String(s.m_harm || '').match(/\d{1,3}/g), harm = hs ? Math.max(...hs.map(Number).filter(n => n <= 255)) : null;
  const ethTxt = [s.m_comm, m.extra].join(' ').replace(/(ethernet|tcp)[^,;]{0,12}?\b(NA|N\/A|no|not\s+(available|offered))\b/ig, '');
  const eth = /ethernet|tcp|61850|bacnet\s*ip|web\s*server/i.test(ethTxt) ? (/option/i.test(ethTxt) && !/standard|built.?in/i.test(ethTxt) ? 'optional' : 'yes') : null;
  const log = /\d+\s*(MB|GB|KB|kbyte)|data\s*log|logging/i.test([s.m_log, s.m_mem, m.extra].join(' '));
  const classA = /class\s*A\b|61000-4-30|EN\s*50160|IEEE\s*1159/i.test(t);
  const acc = /0\.2\s*S?/i.test(String(s.m_acc || '')) ? 0.2 : /0\.5/i.test(String(s.m_acc || '')) ? 0.5 : /\b1(\.0)?\b/.test(String(s.m_acc || '')) ? 1 : null;
  const samp = +(String(s.m_samp || '').match(/\d{2,4}/) || [])[0] || null;
  return { harm, eth, log, classA, acc, samp };
}
// smallest family on the ladder that meets the competitor
function ladder(F) {
  if (F.classA) return { f: 'pm_pq', why: 'Class A / EN 50160 power quality → PQ 8800X family' };
  if (F.harm > 31) return { f: 'pm_pn', why: `individual harmonics to ${F.harm}th need PN 8700 (63rd); EN 8400 stops at 31st, LG 6400 at 15th` };
  if (F.harm > 15 || F.eth || F.log) return { f: 'pm_adv', why: [F.harm > 15 ? `harmonics to ${F.harm}th (LG 6400 only 15th)` : '', F.eth ? 'Ethernet' : '', F.log ? 'data logging' : ''].filter(Boolean).join(', ') + ' → EN 8400 / EN 7500 family' };
  return { f: 'pm_mfm', why: 'basic MFM (harmonics ≤ 15th, RS485) → LG 6400 family' };
}
function pickVariant(id, F) {
  const o = oursOf(id); const vs = (o && o.variants) || []; if (!vs.length) return null;
  let best = null;
  vs.forEach(v => { const l = String(v[1]); let sc = 0;
    if (F.acc === 0.2 && /0\.2/.test(l)) sc += 3; else if (F.acc === 0.5 && /0\.5/.test(l)) sc += 3; else if (F.acc === 1 && /1\.0/.test(l)) sc += 3;
    const want = F.eth || F.log;   // Ethernet or logging offered by them (even as an option) → our Ethernet + logging variant
    if (want && /ethernet/i.test(l)) sc += 2; if (!want && !/ethernet/i.test(l)) sc += 1;
    if (!best || sc > best.sc) best = { sc, v }; });
  return best.v;
}
function reasons(id, vi, F) {
  const out = [], h = oval(id, 'm_harm', vi), sm = oval(id, 'm_samp', vi), ac = oval(id, 'm_acc', vi), cm = oval(id, 'm_comm', vi), lg = oval(id, 'm_log', vi);
  if (h && h.n && F.harm) out.push(h.n >= F.harm ? `harmonics ${h.n} vs their ${F.harm}` : `⚠ harmonics ours ${h.n} < their ${F.harm}`);
  if (sm && sm.n && F.samp) out.push(sm.n >= F.samp ? `${sm.n} vs ${F.samp} samples/cycle` : `⚠ sampling ours ${sm.n} < their ${F.samp}`);
  if (ac && ac.n && F.acc) out.push(ac.n <= F.acc ? `Class ${ac.t.replace(/^Class\s*/i, '')}` : `⚠ accuracy ours ${ac.t} vs their ${F.acc}`);
  if (F.eth) { const has = /ethernet/i.test(String((cm && cm.t) || '') + ' ' + String(((oursOf(id) || {}).variants || []).map(v => v[1]).join(' ')));
    out.push(has ? `Ethernet ${F.eth === 'optional' ? '(they: optional)' : ''}`.trim() : '⚠ no Ethernet in this family'); }
  if (F.log && lg && lg.t) out.push(`logging: ${lg.t}`);
  return out;
}
// m: one model from the AI; given: our model typed by the engineer for the whole upload (optional)
function check(m, given) {
  const F = facts(m), named = String(m.our_model || given || '').trim();
  const ai = m.family_id || null, isMeter = MFM.includes(ai) || (!ai && /meter|analy[sz]er|MFM/i.test(all(m)));
  const L = isMeter ? ladder(F) : null;
  const nf = named ? famOfModel(named) : null;
  const f = nf || (L ? L.f : ai);
  const o = oursOf(f), v = f ? pickVariant(f, F) : null;
  const res = { family_id: f, family_ai: ai, our_model: named || null, our_by: m.our_model ? 'document' : given ? 'engineer' : null,
    our_suggest: o ? (v && /\b[A-Z]{2}\s?\d{4}/.test(v[1]) ? v[1].replace(/^.*?–\s*/, '') + ' (' + v[1].replace(/\s*–.*$/, '') + ')' : o.name.replace(/\s*\(.*$/, '') + (v ? ' – ' + v[1] : '')) : null, check_family: L ? L.f : null, check_why: L ? L.why : '',
    why: f ? reasons(f, v ? +v[0] : 1, F) : [], warn: '' };
  if (named && !nf) res.warn = `"${named}" is not in our comparison families – please check the model name`;
  else if (L && f !== L.f) res.warn = `Our check suggests the ${(fam(L.f) || {}).name} family: ${L.why}`;
  if (res.why.some(x => x.startsWith('⚠')) && !res.warn) res.warn = 'Our product is behind on: ' + res.why.filter(x => x.startsWith('⚠')).map(x => x.slice(2)).join('; ');
  return res;
}
module.exports = { check, famOfModel, facts };
