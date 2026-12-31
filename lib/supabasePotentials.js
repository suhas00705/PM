// Reuses the same Supabase project already used by Leads and Friday Review.
const SUPABASE_URL = 'https://xfdfbrfudsaxqgpsdboa.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhmZGZicmZ1ZHNheHFncHNkYm9hIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE3OTA1MzgsImV4cCI6MjA5NzM2NjUzOH0.sfUC5Mn_d7-FGkvQHyD01kdGM81TjG4VWzXoFv43n94';
// 31-Dec-2026: the server key is used for reading / writing, so the public key can be made read-only.
const DB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY;
const POTENTIALS_CACHE_URL = `${SUPABASE_URL}/rest/v1/potentials_cache`;

const headers = {
  apikey: DB_KEY,
  Authorization: `Bearer ${DB_KEY}`,
  'Content-Type': 'application/json'
};

function toRow(zohoPotential) {
  return {
    id: zohoPotential.id,
    deal_name: zohoPotential.Deal_Name || null,
    account_name: zohoPotential.Account_Name?.name || null,
    owner_name: zohoPotential.Owner?.name || null,
    region: zohoPotential.Region || null,
    amount: zohoPotential.Amount ?? null,
    probability: zohoPotential.Probability ?? null,
    stage: zohoPotential.Stage || null,
    // Closing date was never written before (8 Oct 2026 fix): new / re-dated deals had a blank
    // or stale closing date, so they were missing from the Closing Month tabs.
    closing_date: zohoPotential.Closing_Date || null,
    product_solution_type: zohoPotential.Product_Solution_Type_Multi_Select || [],
    created_time: zohoPotential.Created_Time || null,
    modified_time: zohoPotential.Modified_Time || null,
    last_activity_time: zohoPotential.Last_Activity_Time || null,
    lead_source: zohoPotential.Lead_Source || null,
    project_name: zohoPotential.Project_Name || null
  };
}

// 16-Oct-2026: modified_time / last_activity_time / lead_source were added for the Path to Target lead analytics;
// 30-Oct-2026: project_name for Region Tracking. If one of these columns is not in Supabase yet, only THAT column
// is left out (the rest of the row is still written) instead of failing the whole sync.
const NEW_COLS = ['modified_time', 'last_activity_time', 'lead_source', 'project_name'];
const __missing = new Set();
function stripNew(rows) { if (!__missing.size) return rows; return rows.map(r => { const o = { ...r }; __missing.forEach(k => delete o[k]); return o; }); }
async function postBatch(url, batch) {
  const send = rows => fetch(url, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows)
  });
  for (let i = 0; i <= NEW_COLS.length; i++) {
    const res = await send(stripNew(batch));
    if (res.ok) return res;
    const t = await res.text();
    const col = NEW_COLS.find(c => !__missing.has(c) && t.includes(c));
    if (res.status === 400 && col) { __missing.add(col); continue; }
    return { ok: false, status: res.status, text: async () => t };
  }
  return { ok: false, status: 400, text: async () => 'potentials upsert: columns missing' };
}

// Upserts potentials into Supabase in batches, same pattern as leads.
async function upsertPotentials(zohoPotentials) {
  // Zoho paging can hand back the same deal twice (e.g. full mode); Postgres refuses a batch that
  // touches one id twice ("ON CONFLICT DO UPDATE command cannot affect row a second time"), so keep
  // only the last copy of each id.
  const byId = new Map();
  zohoPotentials.forEach(p => { if (p && p.id) byId.set(String(p.id), p); });
  const rows = [...byId.values()].map(toRow);
  const BATCH_SIZE = 500;
  let written = 0;

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const res = await postBatch(`${POTENTIALS_CACHE_URL}?on_conflict=id`, batch);
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Supabase potentials upsert failed (batch ${i}): ${res.status} ${errText}`);
    }
    written += batch.length;
  }
  return written;
}

// Reads cached potentials, filtered by region if allowedRegions is non-empty.
//
// FIX: Previously the filter used template-literal string concat like
//   `&region=in.("Karnataka")` which embeds raw double-quotes in the URL.
// Node.js 18+ fetch (WHATWG URL parser) percent-encodes " → %22, turning the
// query into region=in.(%22Karnataka%22). PostgREST may not decode those
// inner quotes and fails with 400, which bubbles up as 500.
// Using encodeURIComponent for the region value encodes spaces as %20 (not +),
// which PostgREST correctly decodes inside in.() values. Each region name is
// wrapped in double-quotes so PostgREST handles multi-word names and special
// characters like & in J&K.

// ── 10-minute in-memory copy (14-Oct-2026, saves Supabase egress) ──────────────
// A warm Vercel function re-uses this copy for repeat portal opens instead of re-reading every row.
// Concurrent requests share one read. Any error is never cached.
const __mem = new Map();
const MEM_TTL_MS = 2 * 60 * 60 * 1000;   // 08-Dec-2026: 2 h, matches the sync; browsers fetch only changed rows on top (fmt=c&since=)
function memo(key, loader) {
  const hit = __mem.get(key);
  if (hit && Date.now() - hit.at < MEM_TTL_MS) return hit.p;
  const p = loader().catch(err => { __mem.delete(key); throw err; });
  __mem.set(key, { at: Date.now(), p });
  return p;
}

// Only the columns the Potentials pages use (falls back to all columns, e.g. if qty does not exist).
const POT_COLS = 'id,deal_name,account_name,owner_name,region,amount,probability,stage,closing_date,qty,product_solution_type,created_time';
async function getCachedPotentials(allowedRegions = []) {
  return memo('pots|' + allowedRegions.join('|'), async () => {
    try { return await readPotentials(allowedRegions, POT_COLS); }
    catch (e) { if (/\b400\b/.test(e.message)) return readPotentials(allowedRegions, '*'); throw e; }
  });
}
async function readPotentials(allowedRegions, selectCols, extra = '') {
  const REQUEST_SIZE = 1000;
  let allRows = [];
  let from = 0;
  let total = null;

  while (true) {
    const baseParams = new URLSearchParams({
      select: selectCols,
      order: 'created_time.desc,id.desc'
    });

    // Build the region filter manually with encodeURIComponent so spaces become
    // %20 (not +). URLSearchParams.append uses application/x-www-form-urlencoded
    // which encodes spaces as +, but PostgREST only decodes %20 as space inside
    // in.() values, causing multi-word regions like "Himachal Pradesh" to not match.
    // Each region is double-quoted so PostgREST handles spaces and & in names.
    let queryStr = baseParams.toString();
    if (allowedRegions.length > 0) {
      const regionVal = `in.(${allowedRegions.map(r => `"${r}"`).join(',')})`;
      queryStr += `&region=${encodeURIComponent(regionVal)}`;
    }
    queryStr += extra;

    const to = from + REQUEST_SIZE - 1;
    const res = await fetch(`${POTENTIALS_CACHE_URL}?${queryStr}`, {
      headers: { ...headers, Range: `${from}-${to}` }
    });
    if (!res.ok && res.status !== 206) {
      const errText = await res.text();
      throw new Error(`Supabase potentials read failed: ${res.status} ${errText}`);
    }
    const rows = await res.json();
    if (!rows.length) break;
    allRows = allRows.concat(rows);

    const contentRange = res.headers.get('content-range');
    if (contentRange) {
      const [, totalStr] = contentRange.split('/');
      if (totalStr && totalStr !== '*') total = parseInt(totalStr, 10);
    }
    from += rows.length;
    if (total !== null && from >= total) break;
    if (total === null && rows.length < REQUEST_SIZE) break;
  }

  return allRows.map(r => ({
    id: r.id,
    Deal_Name: r.deal_name,
    AccountName: r.account_name,
    OwnerName: r.owner_name,
    Region: r.region,
    Amount: r.amount,
    Probability: r.probability,
    Stage: r.stage,
    Closing_Date: r.closing_date,
    Qty: r.qty,
    Product_Solution_Type_Multi_Select: r.product_solution_type || [],
    Created_Time: r.created_time,
    ...(r.modified_time !== undefined ? { _m: r.modified_time } : {})
  }));
}


// 19-Oct-2026: deletes go through the SECURITY DEFINER function cache_remove (supabase/cache_remove.sql),
// because the anon key may not DELETE directly (Supabase then silently removes 0 rows).
// Falls back to a plain DELETE if the function is not installed yet.
async function removeIds(table, tableUrl, ids) {
  let removed = 0;
  const clean = [...new Set(ids.map(String).filter(x => /^\d+$/.test(x)))];
  for (let i = 0; i < clean.length; i += 100) {
    const batch = clean.slice(i, i + 100);
    let res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/cache_remove`, {
      method: 'POST', headers, body: JSON.stringify({ p_table: table, p_ids: batch })
    });
    if (res.ok) { const n = await res.json().catch(() => 0); removed += Number(n) || 0; continue; }
    if (res.status !== 404) throw new Error(`Supabase cache_remove failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    res = await fetch(`${tableUrl}?id=in.(${batch.join(',')})`, { method: 'DELETE', headers: { ...headers, Prefer: 'return=representation' } });
    if (!res.ok) throw new Error(`Supabase delete failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const rows = await res.json().catch(() => []);
    removed += Array.isArray(rows) ? rows.length : 0;
  }
  return removed;
}

// Removes deals that were deleted in Zoho, so they stop showing on the dashboards.
async function deletePotentials(ids) {
  const removed = await removeIds('potentials_cache', POTENTIALS_CACHE_URL, ids);
  if (removed) __mem.clear();
  return removed;
}

// 08-Dec-2026 (egress): compact + changed-rows-only reads for the browser cache (see index.html __pmData).
// full: every row (2 h server copy) · since: only rows modified at/after that time (never cached) · total: row count for the region set.
async function getPotentialsCompact(allowedRegions = [], since = null, fresh = false) {
  const sel = POT_COLS + ',modified_time';
  const rows = since
    ? await readPotentials(allowedRegions, sel, '&modified_time=gte.' + encodeURIComponent(since))
    : fresh ? await readPotentials(allowedRegions, sel)   // after deletions: skip the 2 h server copy
    : await memo('PotentialsC|' + allowedRegions.join('|'), () => readPotentials(allowedRegions, sel));
  return rows;
}
async function countPotentials(allowedRegions = []) {
  let q = 'select=id';
  if (allowedRegions.length > 0) q += '&region=' + encodeURIComponent(`in.(${allowedRegions.map(r => `"${r}"`).join(',')})`);
  const res = await fetch(`${POTENTIALS_CACHE_URL}?${q}`, { headers: { ...headers, Prefer: 'count=exact', Range: '0-0' } });
  if (!res.ok && res.status !== 206) throw new Error(`Supabase count failed: ${res.status}`);
  const cr = res.headers.get('content-range') || ''; const t = parseInt(cr.split('/')[1], 10);
  return Number.isFinite(t) ? t : null;
}

module.exports = { getPotentialsCompact, countPotentials, upsertPotentials, getCachedPotentials, deletePotentials };
