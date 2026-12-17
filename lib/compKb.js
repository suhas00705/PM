// lib/compKb.js (14-Dec-2026) – Competitor Analysis → "Field intelligence": sales engineers upload a competitor
// datasheet / price list / photo / note. Gemini reads it into brand, models, specs and prices; a PM approves it, and
// approved items become part of the competitor knowledge (search, field-intel card, web-search shortcut).
// Files: Supabase Storage bucket "comp-uploads" (private). Rows: table comp_uploads (supabase/comp_kb.sql).
// Secrets only in Vercel: SUPABASE_SERVICE_KEY, GEMINI_API_KEY.
const { sb } = require('./appAuth');
const { readToken, ADMIN_EMAIL } = require('./portalSession');
const SUPA = 'https://xfdfbrfudsaxqgpsdboa.supabase.co';
const BUCKET = 'comp-uploads';
const MAX = 15 * 1024 * 1024;
const clip = (s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, n);
const key = () => process.env.SUPABASE_SERVICE_KEY;
const hdr = () => { const k = key(); const h = { apikey: k }; if (!/^sb_/.test(k)) h.Authorization = `Bearer ${k}`; return h; };
const qk = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function who(token) {
  const me = readToken(token); if (!me) return null;
  let pm = me === ADMIN_EMAIL;
  if (!pm) try { pm = !!(await sb(`hy_senders?email=eq.${encodeURIComponent(me)}&active=eq.true&select=email`) || []).length; } catch (e) {}
  return { me, pm };
}
async function sign(b) {   // signed upload URL: the browser sends the file straight to Supabase Storage (no 4.5 MB Vercel limit)
  const name = clip(b.name, 120).replace(/[^\w.\- ]/g, '_') || 'file', size = +b.size || 0;
  if (size > MAX) throw Object.assign(new Error('File is larger than 15 MB – please send a smaller PDF or a photo.'), { code: 400 });
  const d = new Date(), path = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`;
  const r = await fetch(`${SUPA}/storage/v1/object/upload/sign/${BUCKET}/${encodeURI(path)}`, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Storage: ' + (j.message || j.error || r.status));
  return { path, url: `${SUPA}/storage/v1${j.url}` };
}
async function fileBase64(path) {
  const r = await fetch(`${SUPA}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, { headers: hdr() });
  if (!r.ok) throw new Error('Could not read the uploaded file (' + r.status + ')');
  const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > MAX) throw new Error('File too large to read');
  return buf.toString('base64');
}
async function extract(b) {
  const { gemini, json, CAT } = require('./compWeb');
  const fams = CAT.families.map(f => `${f.id} | ${f.name} | params: ${f.params.map(p => p[0] + '=' + p[1]).join('; ')}`).join('\n');
  const parts = [];
  if (b.path && /^(application\/pdf|image\/(png|jpe?g|webp))$/.test(b.mime || '')) parts.push({ inline_data: { mime_type: b.mime, data: await fileBase64(b.path) } });
  const text = clip(b.text, 120000), cut = String(b.text || '').length > 120000;
  const prompt = `You help Elmeasure (Indian maker of panel meters, transfer switches/ATS, ACCL, switchgear) keep competitor intelligence.
A sales engineer shared ${b.kind || 'information'} about a competitor${b.brand ? ' (brand: ' + clip(b.brand, 60) + ')' : ''}${b.model ? ' (model: ' + clip(b.model, 80) + ')' : ''}.
Engineer's note: ${clip(b.note, 1500) || '-'}
${b.ours ? 'The engineer wants it compared with our model: ' + clip(b.ours, 80) + '\n' : ''}${b.sheets && b.sheets.length ? 'The Excel file has these sheets: ' + b.sheets.map(x => clip(x, 40)).join(' | ') + ' (read every sheet).\n' : ''}
${text ? 'Text of the file (price list / sheet):\n' + text + '\n' : ''}${parts.length ? 'The file is attached.\n' : ''}
Read the COMPLETE document (every page / every sheet). Map every competitor product to the closest Elmeasure product family below (id | family | params id=label).
"brand" is the competitor's brand only, never Elmeasure. If the document itself compares a competitor model with an Elmeasure model (e.g. a column "Elmeasure: PN 8700"), put that Elmeasure model in "our_model" exactly as written; otherwise leave it empty.
Fill specs with every value the document gives for that model (harmonics order, sampling, accuracy, communication incl. optional ports, logging/memory, display, I/O, aux, IP, temperature); write "optional" when the document says optional.
${fams}

Reply with ONLY one JSON object, no other text:
{"brand":"","doc_type":"datasheet|price list|catalogue|photo|note|other","summary":"what this is and why it matters, max 40 words",
 "models":[{"model":"","sheet":"sheet / page it came from","our_model":"Elmeasure model named against it in the document, or empty","family_id":"id or null","desc":"max 15 words","specs":{"<param id>":"value"},"price":"list price / quoted price with currency, or empty","price_note":"e.g. MRP, net to dealer, quoted at site X, date","extra":"other useful specs not in the params, max 30 words"}],
 "market":"site / customer / quoted price details from the note, if any, max 40 words",
 "coverage":{"read":["each page / sheet / section you read and what it held, max 12 words each"],"not_read":["anything you could not read: unreadable scan, image-only page, cut-off text, max 15 words each"],"not_needed":["content you read but did not use because it is not needed for competitor comparison (company info, ordering codes, wiring diagrams, Elmeasure-only rows), max 15 words each"],"issues":["mistakes or contradictions in the document, e.g. a sheet whose header names a different model than its tab, max 25 words each"]}}
Use only facts present in the file or note. Max 40 models; for long price lists keep the models closest to Elmeasure families.`;
  const r = await gemini(prompt, { parts, search: false, timeout: 50000 });
  const A = json(r.text) || {};
  const ids = new Set(CAT.families.map(f => f.id)), { check } = require('./compMatch');
  const L = a => (Array.isArray(a) ? a : []).slice(0, 30).map(x => clip(x, 200)).filter(Boolean);
  const C = A.coverage || {}, cov = { read: L(C.read), not_read: L(C.not_read), not_needed: L(C.not_needed), issues: L(C.issues) };
  if (cut) cov.not_read.unshift('Text after the first 120,000 characters was cut – split the file if more models are below');
  const models = (Array.isArray(A.models) ? A.models : []).slice(0, 40).map(m => ({ model: clip(m.model, 80), family_id: ids.has(m.family_id) ? m.family_id : null, desc: clip(m.desc, 160),
      specs: Object.fromEntries(Object.entries(m.specs || {}).slice(0, 40).filter(([k, v]) => clip(v, 5)).map(([k, v]) => [clip(k, 30), clip(v, 160)])), price: clip(m.price, 80), price_note: clip(m.price_note, 160), extra: clip(m.extra, 300),
      sheet: clip(m.sheet, 60), our_model: clip(m.our_model, 80) })).filter(m => m.model);
  // 17-Dec-2026: consultant check – our model named in the document / by the engineer, else the smallest family that meets the competitor
  const one = models.length === 1;
  models.forEach(m => { m.our_model = m.our_model.replace(/elmeasure\s*/i, '').replace(/^(na|-|none)$/i, '').trim(); Object.assign(m, check(m, one ? b.ours : '')); });
  if (b.sheets && b.sheets.length) b.sheets.forEach(n => { if (!models.some(m => qk(m.sheet) === qk(n) || qk(m.model) === qk(n))) cov.not_read.push(`Sheet "${clip(n, 40)}": no competitor model taken from it – check`); });
  return { brand: clip(String(A.brand || '').replace(/\s*[\/&,+]?\s*elmeasure\s*[\/&,+]?\s*/ig, ' ').trim(), 60), doc_type: clip(A.doc_type, 30), summary: clip(A.summary, 400), market: clip(A.market, 400), coverage: cov, ours: clip(b.ours, 80), models };
}
async function ingest(b, u) {
  if (!b.path && !clip(b.note, 10) && !clip(b.text, 10)) throw Object.assign(new Error('Add a file or a note.'), { code: 400 });
  let ai = null, err = null; try { ai = await extract(b); } catch (e) { err = String(e.message || e).slice(0, 300); }
  const row = { by_email: u.me, by_name: clip(b.by, 60) || null, kind: clip(b.kind, 20) || 'note', brand: clip((ai && ai.brand) || b.brand, 60) || null,
    model: clip(b.model || (ai && ai.models[0] && ai.models[0].model), 80) || null, family_id: (ai && ai.models.find(m => m.family_id) || {}).family_id || null,
    note: clip(b.note, 2000) || null, file_path: b.path || null, file_name: clip(b.name, 120) || null, mime: clip(b.mime, 60) || null, size: +b.size || null,
    status: 'pending', ai: ai || { error: err } };
  const [saved] = await sb('comp_uploads', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
  return { item: saved, aiError: err };
}
// 17-Dec-2026: PM can read an upload again with the newer rules (the browser sends the Excel text again)
async function reread(b, u) {
  if (!u.pm) throw Object.assign(new Error('Only the PM team can re-read uploads.'), { code: 403 });
  const [r] = await sb(`comp_uploads?id=eq.${+b.id}&select=id,kind,brand,model,note,file_path,mime,ai`); if (!r) throw Object.assign(new Error('Not found'), { code: 404 });
  const old = r.ai || {}, ai = await extract({ path: r.file_path, mime: r.mime, kind: r.kind, brand: '', model: '', note: r.note, text: b.text, sheets: b.sheets, ours: clip(b.ours, 80) || old.ours || '' });
  const patch = { ai, brand: ai.brand || r.brand, model: (ai.models[0] || {}).model || r.model, family_id: (ai.models.find(m => m.family_id) || {}).family_id || null };
  await sb(`comp_uploads?id=eq.${+b.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
  return { ok: true, ai };
}
async function list(u) {
  const rows = await sb(`comp_uploads?select=id,at,by_email,by_name,kind,brand,model,family_id,note,file_name,mime,size,status,ai,reviewed_by,reviewed_at,review_note&order=at.desc&limit=300`);
  return { pm: u.pm, me: u.me, items: (rows || []).filter(r => r.status === 'approved' || u.pm || r.by_email === u.me) };
}
async function fileUrl(b, u) {
  const [r] = await sb(`comp_uploads?id=eq.${+b.id}&select=file_path,by_email,status`); if (!r || !r.file_path) throw Object.assign(new Error('No file'), { code: 404 });
  if (!(u.pm || r.status === 'approved' || r.by_email === u.me)) throw Object.assign(new Error('Not allowed'), { code: 403 });
  const s = await fetch(`${SUPA}/storage/v1/object/sign/${BUCKET}/${encodeURI(r.file_path)}`, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 600 }) });
  const j = await s.json(); if (!s.ok) throw new Error('Storage: ' + (j.message || s.status));
  return { url: `${SUPA}/storage/v1${j.signedURL || j.signedUrl}` };
}
async function review(b, u) {
  if (!u.pm) throw Object.assign(new Error('Only the PM team can approve.'), { code: 403 });
  if (b.decision === 'save') { const patch = { review_note: clip(b.note, 500) || null }; if (b.ai && typeof b.ai === 'object') patch.ai = b.ai; if (b.family_id !== undefined) patch.family_id = clip(b.family_id, 40) || null;
    await sb(`comp_uploads?id=eq.${+b.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) }); return { ok: true, status: 'saved' }; }
  const st = b.decision === 'approve' ? 'approved' : b.decision === 'reject' ? 'rejected' : null; if (!st) throw Object.assign(new Error('Bad action'), { code: 400 });
  const patch = { status: st, reviewed_by: u.me, reviewed_at: new Date().toISOString(), review_note: clip(b.note, 500) || null };
  if (b.ai && typeof b.ai === 'object') patch.ai = b.ai;   // PM may correct the extracted data before approving
  if (b.family_id !== undefined) patch.family_id = clip(b.family_id, 40) || null;
  await sb(`comp_uploads?id=eq.${+b.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
  return { ok: true, status: st };
}
// used by compWeb: an approved field upload that names this model answers the search without going to the web
async function kbFind(q) {
  const k = qk(q); if (k.length < 3) return null;
  const rows = await sb(`comp_uploads?status=eq.approved&select=id,at,by_name,by_email,brand,kind,ai&order=at.desc&limit=500`);
  for (const r of rows || []) for (const m of ((r.ai || {}).models || [])) {
    const mk = qk(m.model); if (!mk || !(mk === k || (k.length >= 4 && (mk.includes(k) || k.includes(mk))))) continue;
    return { q: clip(q, 80), found: true, brand: r.brand || '', model: m.model, type: m.desc || '', summary: [m.price ? 'Price: ' + m.price + (m.price_note ? ' (' + m.price_note + ')' : '') : '', m.extra].filter(Boolean).join(' · '),
      family_id: m.family_id, our_option: m.our_model || m.our_suggest || null, why: [(m.why || []).join(' · '), `from a field upload (${r.kind || 'info'}) by ${r.by_name || r.by_email}, approved by PM`].filter(Boolean).join(' — '), values: m.specs || {}, src: [], kb: r.id, at: r.at, cached: true };
  }
  return null;
}
async function handle(b) {
  const u = await who(b.token); if (!u) throw Object.assign(new Error('Please sign in to the portal again.'), { code: 401 });
  if (b.action === 'sign') return sign(b);
  if (b.action === 'ingest') return ingest(b, u);
  if (b.action === 'list') return list(u);
  if (b.action === 'file') return fileUrl(b, u);
  if (b.action === 'review') return review(b, u);
  if (b.action === 'reread') return reread(b, u);
  throw Object.assign(new Error('Unknown action'), { code: 400 });
}
module.exports = { handle, kbFind };
