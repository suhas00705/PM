// lib/oemPending.js (15-Dec-2026) – OEM Tracking → "OEM pending orders vs FG stock".
// Reads the Drive file "Pending_Orders_…xlsx" (tabs PendingOrders-ELM&CBE&AHD and PendingOrders-ADIGA), every 2 hours
// from /api/cron-2h → /api/lvs-stock?pending=1, and saves a copy in Supabase (oem_pending_snap, supabase/oem_pending.sql).
// The file must be shared "Anyone with the link – Viewer". Columns are found by header name, so column moves do not break it.
// No npm package: the xlsx (a zip of XML files) is read with Node's zlib.
const zlib = require('zlib');
const { sb } = require('./appAuth');
const FILE_ID = process.env.OEM_PENDING_FILE_ID || '1cNVKcOcds9deA8mHXZKBDv-7ClINrL3v';
const ADIGA_CUSTOMER = 'Schneider Electric India Private Limited';   // ADIGA tab = Schneider (L&T WC / WL) OEM orders

function unzip(buf) {   // { name: Buffer } for every file in the zip
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not an xlsx file (zip end not found) – is the Drive file shared "Anyone with the link"?');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = {};
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8'); p += 46 + nl + xl + cl;
    const ln = buf.readUInt16LE(off + 26), lx = buf.readUInt16LE(off + 28), data = buf.slice(off + 30 + ln + lx, off + 30 + ln + lx + csize);
    out[name] = method === 8 ? zlib.inflateRawSync(data) : data;
  }
  return out;
}
const xmlText = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function readXlsx(buf, wanted) {   // { sheetName: [[cell, …], …] } for the wanted sheets
  const z = unzip(buf), str = k => z[k] ? z[k].toString('utf8') : '';
  const ss = [...str('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => xmlText(m[1]));
  const rels = {}; [...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].forEach(m => { const id = /Id="([^"]+)"/.exec(m[0]), t = /Target="([^"]+)"/.exec(m[0]); if (id && t) rels[id[1]] = t[1]; });
  const out = {};
  [...str('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)].forEach(m => {
    const name = xmlText((/name="([^"]+)"/.exec(m[0]) || [])[1] || ''), rid = (/r:id="([^"]+)"/.exec(m[0]) || [])[1];
    if (!wanted.includes(name) || !rels[rid]) return;
    const path = 'xl/' + rels[rid].replace(/^\/?xl\//, ''), xml = str(path), rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const at = cm[1], ref = (/r="([A-Z]+)\d+"/.exec(at) || [])[1], t = (/t="([^"]+)"/.exec(at) || [])[1], body = cm[2] || '';
        let v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
        if (t === 's') v = ss[+v]; else if (t === 'inlineStr') v = xmlText((/<is>([\s\S]*?)<\/is>/.exec(body) || [])[1] || ''); else if (t === 'str' || t === 'e') v = v != null ? xmlText(v) : v; else if (v != null && t !== 'b') v = +v;
        let ci = 0; for (const ch of ref || '') ci = ci * 26 + ch.charCodeAt(0) - 64; row[ci - 1] = v;
      }
      rows.push(row);
    }
    out[name] = rows;
  });
  return out;
}
const num = v => typeof v === 'number' ? v : (m => m ? +m[0].replace(/,/g, '') : 0)(/-?[\d,]*\.?\d+/.exec(String(v == null ? '' : v)));
const idOf = v => { const m = /\d+/.exec(String(v == null ? '' : v).replace(/\.0+$/, '')); return m ? m[0] : String(v || ''); };
function dateOf(v) {
  if (v == null || v === '') return null;
  let d = null;
  if (typeof v === 'number') { if (v < 20000 || v > 80000) return null; d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5); }
  else { const m = /(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/.exec(String(v)); if (!m) return null; let y = +m[3]; if (y < 2000 || y > 2100) { const yy = y % 100; if (yy < 20 || yy > 35) return null; y = 2000 + yy; } d = new Date(Date.UTC(y, +m[2] - 1, +m[1])); }
  const y = d.getUTCFullYear(); return y < 2020 || y > 2035 || isNaN(d) ? null : d.toISOString().slice(0, 10);
}
const keyOf = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const unblocked = s => /^unblock/i.test(String(s || '').trim());

async function fetchFile() {
  const r = await fetch(`https://drive.google.com/uc?export=download&id=${FILE_ID}`, { redirect: 'follow' });
  const buf = Buffer.from(await r.arrayBuffer());
  if (!r.ok) throw new Error('Google Drive returned ' + r.status);
  if (buf.slice(0, 2).toString() !== 'PK') throw new Error('The Pending Orders file cannot be read. In Drive: Share → General access → "Anyone with the link" → Viewer.');
  const name = decodeURIComponent((/filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(r.headers.get('content-disposition') || '') || [])[1] || 'Pending_Orders.xlsx');
  return { buf, name };
}
async function build() {
  const { buf, name } = await fetchFile();
  const S = readXlsx(buf, ['PendingOrders-ELM&CBE&AHD', 'PendingOrders-ADIGA']);
  let acc = [], excl = [];
  try { acc = await sb('pm_oem_accounts?select=card_key,only_baskets'); } catch (e) {}
  try { excl = (await sb('pm_oem_excluded?select=card_key')).map(x => x.card_key); } catch (e) { excl = ['ELMEASUREINDIAPRIVATELIMITED', 'UNIPOWERUKLTD']; }
  const ACC = Object.fromEntries((acc || []).map(a => [a.card_key, a.only_baskets])), EX = new Set(excl);
  const rows = [];
  const tab = (rowsIn) => { const h = (rowsIn[0] || []).map(x => String(x || '').trim()); return rowsIn.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]]))); };
  tab(S['PendingOrders-ELM&CBE&AHD'] || []).forEach(x => {
    if (!x['OA No.']) return; const bal = num(x['Bal Qty']); if (bal <= 0) return;
    const amt = num(x['Balance Amount']) || num(x['Balance Amount With Tax']) / 1.18, ck = keyOf(x['Customer']), bk = String(x['Product Basket'] || '').trim();
    const oem = (bk === 'OEM' && !EX.has(ck)) || (ck in ACC && (!ACC[ck] || ACC[ck].includes(bk)));
    rows.push([x['Company'] || '', idOf(x['OA No.']), dateOf(x['OA Date']), String(x['Customer'] || '').trim(), x['Region'] || '', bk, String(x['CatCode'] || '').trim(), String(x['Model Name'] || '').trim(), x['Sub Model Description'] || '',
      bal, bal ? Math.round(amt / bal * 100) / 100 : 0, num(x['FG Qty']), num(x['Billable Qty']), unblocked(x['OA FINANCE STATUS (BLOCKED/UNBLOCKED)']) ? 0 : 1,
      dateOf(x['Customer Delivery Date']), dateOf(x['Delivery Date']), dateOf(x['Initial Delivery Date']), x['Delivery Date Status'] || null, x['Pdn Remarks'] || x['Dispatch Remarks'] || null,
      /^yes$/i.test(String(x['Today_Billable_OAs'] || '')) ? 1 : 0, num(x['FG Production']), x['OA FINANCE STATUS (BLOCKED/UNBLOCKED)'] || null, oem ? 1 : 0]);
  });
  tab(S['PendingOrders-ADIGA'] || []).forEach(x => {
    if (!x['OA No.']) return; const bal = num(x['Bal Qty']); if (bal <= 0) return;
    const amt = num(x['Balance Amount With Tax']) / 1.18, dl = dateOf(x['Delivery Date']), rev = dateOf(x['Revised Dates']);
    rows.push(['ADIGA', idOf(x['OA No.']), dateOf(x['OA Date']), ADIGA_CUSTOMER, 'OEM', 'OEM', String(x['CAT Code'] || '').trim(), String(x['Model Name'] || '').trim(), x['Sub Model Description'] || '',
      bal, bal ? Math.round(amt / bal * 100) / 100 : 0, num(x['FG Qty']), num(x['Billable Qty']), unblocked(x['OA FINANCE STATUS (BLOCKED/UNBLOCKED)']) ? 0 : 1,
      dl, rev || dl, dl, rev && rev !== dl ? 'Revised' : null, x['PO No'] ? 'PO ' + idOf(x['PO No']) : null, num(x['Billable Qty']) > 0 ? 1 : 0, 0, x['OA FINANCE STATUS (BLOCKED/UNBLOCKED)'] || null, 1]);
  });
  if (!rows.length) throw new Error('No rows found in PendingOrders-ELM&CBE&AHD / PendingOrders-ADIGA – were the tabs renamed?');
  return { file: name, rows };
}
async function syncPending() {
  const { file, rows } = await build();
  await sb('oem_pending_snap?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 1, synced_at: new Date().toISOString(), file, rows }) });
  return { saved: true, file, rows: rows.length, oem: rows.filter(r => r[22]).length };
}
module.exports = { syncPending, readXlsx, build };
