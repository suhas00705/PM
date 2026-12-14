// lib/compWeb.js (09-Dec-2026) – Competitor Analysis: "Search the web" for a competitor model that is not in comp.json.
// Uses Google Gemini with Google Search grounding (free Google AI Studio key). Secrets only in Vercel env vars:
//   GEMINI_API_KEY   Google AI Studio → Get API key
//   GEMINI_MODEL     optional; otherwise the first working model of MODELS below is used
// Answers are saved in Supabase table comp_web (supabase/comp_web.sql) so the same model is looked up only once.
const { sb } = require('./appAuth');
const CAT = require('../comp.json');

// 11-Dec-2026: Google retires model names for new keys ("no longer available to new users"), so try a list in order
// and remember the first one that answers. Add a newer name at the front when Google announces one.
const MODELS = () => [...new Set([process.env.GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'].filter(Boolean))];
let GOOD = null;
const MODEL = () => GOOD || MODELS()[0];
const KEEP_DAYS = 90;
const qkey = q => String(q || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

async function gemini(prompt, opt = {}) {   // opt.parts: extra parts (e.g. a PDF); opt.search === false: no Google Search
  const key = process.env.GEMINI_API_KEY || process.env.Gemini_key;   // Vercel variable name: GEMINI_API_KEY (or Gemini_key)
  if (!key) throw Object.assign(new Error('Web search is not set up yet: add GEMINI_API_KEY in Vercel → Settings → Environment Variables, then redeploy.'), { code: 503 });
  const call = async (model, plain) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), opt.timeout || 45000);
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }].concat(opt.parts || []) }], ...(opt.search === false ? {} : { tools: [{ google_search: {} }] }), ...(plain ? {} : { generationConfig: { temperature: 0.1 } }) })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error((j.error && j.error.message) || `Gemini ${r.status}`), { code: r.status });
      const c = (j.candidates || [])[0] || {};
      const text = ((c.content || {}).parts || []).map(p => p.text || '').join('');
      const src = (((c.groundingMetadata || {}).groundingChunks) || []).map(g => g.web).filter(Boolean).map(w => ({ t: w.title || '', u: w.uri || '' }));
      return { text, src };
    } finally { clearTimeout(t); }
  };
  const list = GOOD ? [GOOD, ...MODELS().filter(m => m !== GOOD)] : MODELS(); let last = null; const errs = [];
  for (const m of list) {
    try { let r; try { r = await call(m); } catch (e1) { if (e1.code === 400 && !/no longer available|not found/i.test(e1.message || '')) r = await call(m, true); else throw e1; }   // 400 → retry once without generationConfig
      GOOD = m; return r; }
    catch (e) { last = e; errs.push(m + ': ' + String(e.message || e).slice(0, 160));
      // try the next model when this one is retired, unknown, busy or out of quota; stop on any other error (bad key etc.)
      const next = [404, 429, 500, 503].includes(e.code) || /no longer available|not found|not supported|deprecated|quota|overloaded/i.test(e.message || '');
      if (!next) break; } }
  // 11-Dec-2026: show what every model answered, so a retired name or a quota problem is easy to spot
  throw Object.assign(new Error('Google Gemini refused every model tried — ' + errs.join(' | ')), { code: (last && last.code) || 502 });
}
function json(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/); if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { try { return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); } catch (x) { return null; } }
}
const clip = (s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').slice(0, n);

async function lookup(q) {
  const fams = CAT.families.map(f => { const o = f.ranges.find(r => r.ours) || {};
    return `${f.id} | ${f.name} | Elmeasure ${o.name || ''} | options: ${(o.variants || []).map(v => v[1]).join(', ')}`; }).join('\n');
  // step 1: what is it, and which of our families / options matches
  const a = await gemini(`You help an Indian electrical-products company (Elmeasure) compare competitor products.
Search the web for the competitor product "${q}" (datasheet, catalogue or price list; Indian market first).
Then choose the closest Elmeasure product family from this list (id | family | our model | our options):
${fams}

Reply with ONLY one JSON object, no other text:
{"found":true|false,"brand":"","model":"exact model / series name","type":"what the product is, max 12 words","summary":"key specs in one line, max 30 words","family_id":"id from the list or null","our_option":"the closest option label from that family's options or null","why":"why this is our equivalent, max 25 words"}
If you cannot find the product on the web, set found to false.`);
  const A = json(a.text) || { found: false };
  const fam = CAT.families.find(f => f.id === A.family_id) || null;
  const out = { q: clip(q, 80), found: !!A.found, brand: clip(A.brand, 60), model: clip(A.model, 120), type: clip(A.type, 120), summary: clip(A.summary, 300),
    family_id: fam ? fam.id : null, our_option: clip(A.our_option, 60), why: clip(A.why, 240), values: {}, src: a.src.slice(0, 6), model_used: MODEL(), at: new Date().toISOString() };
  // step 2: the competitor's value for each parameter we compare in that family
  if (out.found && fam) {
    const ps = fam.params.map(p => `${p[0]} | ${p[1]}`).join('\n');
    const b = await gemini(`Find the published specifications of the ${out.brand} ${out.model} (${out.type}) from its datasheet or catalogue${out.our_option ? ', for the rating/variant closest to ' + out.our_option : ''}.
For each parameter below (id | parameter), give the value as short text. Use "not published" when you cannot find it. For "price" give the Indian list price (MRP) in ₹ if published.
${ps}

Reply with ONLY one JSON object mapping parameter id to value text, e.g. {"range":"40 – 1600 A","poles":"3P, 4P"}`);
    const B = json(b.text) || {};
    fam.params.forEach(p => { if (B[p[0]] != null && String(B[p[0]]).trim()) out.values[p[0]] = clip(B[p[0]], 160); });
    const seen = new Set(out.src.map(s => s.u)); b.src.forEach(s => { if (!seen.has(s.u) && out.src.length < 8) { seen.add(s.u); out.src.push(s); } });
  }
  return out;
}

async function compWeb(q) {
  q = String(q || '').trim(); const k = qkey(q);
  if (k.length < 3 || q.length > 80) throw Object.assign(new Error('Type at least 3 letters of the model (max 80).'), { code: 400 });
  try { const [c] = await sb(`comp_web?qkey=eq.${k}&select=result,created_at`);
    if (c && Date.now() - Date.parse(c.created_at) < KEEP_DAYS * 864e5) return { ...c.result, cached: true }; } catch (e) { /* table missing → just look it up */ }
  // 14-Dec-2026: field uploads approved by a PM (comp_uploads) are checked before the web
  try { const kb = await require('./compKb').kbFind(q); if (kb) return kb; } catch (e) { /* table missing → web */ }
  const r = await lookup(q);
  if (r.found) { try { await sb('comp_web?on_conflict=qkey', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ qkey: k, q: r.q, result: r, created_at: new Date().toISOString() }) }); } catch (e) {} }
  return { ...r, cached: false };
}
module.exports = { compWeb, gemini, json, CAT };
