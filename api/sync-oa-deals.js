// Sync Zoho Sales Orders (OAs) with the deal they belong to -> Supabase table oa_deal_link.
// Used by Path to Target "Lead proactiveness": how long the deal existed in Zoho before the OA.
//   ?mode=incremental (default) : OAs modified in the last ?window hours (default 72)
//   ?mode=full                  : every OA dated from 1-Apr-2025, walked by Created_Time
//                                 (resume with ?mode=full&since_created=... while hasMore is true)
//   ?part=meetings / ?part=quotes (Dec 2026): Zoho Meetings (Events) and Quotes -> Supabase zoho_meetings /
//                                 zoho_quotes for the Sales Review "SE activity" block (supabase/asm_activity.sql).
//                                 Incremental = modified in the last ?window hours (default 6) + recent deletions;
//                                 ?mode=full walks every record from 1-Apr-2025 by id (resume with ?cursor=... while hasMore).
//                                 Writes need SUPABASE_SERVICE_KEY (already set in Vercel). Called from /api/cron-2h.
const zohoAuth = require('../lib/zohoAuth');
const { sb } = require('../lib/appAuth');

const SUPABASE_URL = 'https://xfdfbrfudsaxqgpsdboa.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhmZGZicmZ1ZHNheHFncHNkYm9hIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE3OTA1MzgsImV4cCI6MjA5NzM2NjUzOH0.sfUC5Mn_d7-FGkvQHyD01kdGM81TjG4VWzXoFv43n94';
// 31-Dec-2026: the server key is used for reading / writing, so the public key can be made read-only.
const DB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY;
const FY_START_DATE = '2025-04-01';
const FY_START = '2025-04-01T00:00:00+05:30';
const FIELDS = 'id, SAP_OA_No, OA_Date, Status, Subject, Region, Grand_Total, Modified_Time, Created_Time, '
  + 'Owner.first_name, Owner.last_name, Account_Name.Account_Name, Deal_Name, Deal_Name.Created_Time, '
  + 'Deal_Name.Closing_Date, Deal_Name.Lead_Source';

async function coql(token, query) {
  const api = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.com';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${api}/crm/v8/coql`, {
      method: 'POST',
      headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ select_query: query })
    });
    if (res.status === 204) return { data: [], more: false };
    const body = await res.json().catch(() => ({}));
    if (res.ok) return { data: body.data || [], more: !!body.info?.more_records };
    if (attempt === 3 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`Zoho COQL ${res.status}: ${JSON.stringify(body).slice(0, 400)}`);
    }
    await new Promise(r => setTimeout(r, 1500 * attempt));
  }
}
const istIso = ms => new Date(ms + 19800000).toISOString().substring(0, 19) + '+05:30';
function nextSecond(ts) { return istIso(new Date(ts).getTime() + 1000); }

function toRow(r) {
  const owner = [r['Owner.first_name'], r['Owner.last_name']].filter(Boolean).join(' ') || null;
  return {
    so_id: String(r.id),
    sap_oa_no: r.SAP_OA_No ? String(r.SAP_OA_No).trim() : null,
    oa_date: r.OA_Date || null,
    status: r.Status || null,
    subject: r.Subject || null,
    account: r['Account_Name.Account_Name'] || null,
    region: r.Region || null,
    owner,
    grand_total: r.Grand_Total ?? null,
    deal_id: r.Deal_Name?.id ? String(r.Deal_Name.id) : null,
    deal_name: r.Deal_Name?.name || null,
    deal_created: r['Deal_Name.Created_Time'] || null,
    deal_closing: r['Deal_Name.Closing_Date'] || null,
    deal_source: r['Deal_Name.Lead_Source'] || null,
    modified_time: r.Modified_Time || null,
    synced_at: new Date().toISOString()
  };
}

async function upsert(rows) {
  const byId = new Map(rows.map(r => [r.so_id, r]));
  const all = [...byId.values()];
  let written = 0;
  for (let i = 0; i < all.length; i += 500) {
    const batch = all.slice(i, i + 500);
    const res = await fetch(`${SUPABASE_URL}/rest/v1/oa_deal_link?on_conflict=so_id`, {
      method: 'POST',
      headers: { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}`, 'Content-Type': 'application/json',
                 Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(batch)
    });
    if (!res.ok) throw new Error(`Supabase oa_deal_link upsert failed (batch ${i}): ${res.status} ${(await res.text()).slice(0, 300)}`);
    written += batch.length;
  }
  return written;
}

// ---- part=leads: converted leads (lead -> deal), so the timeline can start at lead creation ----
// Converted leads are hidden from COQL, so this uses /Leads?converted=true (200 per page, page_token).
async function syncLeadConv(req, res, token) {
  const api = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.com';
  const mode = req.query?.mode || 'incremental';
  const deadline = Date.now() + 50000;
  const sortBy = mode === 'full' ? 'Created_Time' : 'Modified_Time';
  const stopAt = mode === 'full' ? new Date(FY_START).getTime()
    : Date.now() - parseInt(req.query?.window || '72', 10) * 3600 * 1000;
  let pageToken = req.query?.page_token || null, more = true, rows = [], stopped = false;
  while (more && Date.now() < deadline) {
    let url = `${api}/crm/v8/Leads?converted=true&fields=Created_Time,Modified_Time,Converted_Date_Time,Converted_Deal,Lead_Source,Owner`
      + `&per_page=200&sort_by=${sortBy}&sort_order=desc`;
    if (pageToken) url += `&page_token=${encodeURIComponent(pageToken)}`;
    const r = await fetch(url, { headers: { Authorization: `Zoho-oauthtoken ${token}` } });
    if (r.status === 204) break;
    if (!r.ok) throw new Error(`Zoho converted leads ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const body = await r.json();
    const data = body.data || [];
    for (const l of data) {
      const t = new Date(l[sortBy]).getTime();
      if (t < stopAt) { stopped = true; continue; }
      rows.push({ lead_id: String(l.id), deal_id: l.Converted_Deal?.id ? String(l.Converted_Deal.id) : null,
        lead_created: l.Created_Time || null, converted_at: l.Converted_Date_Time || null,
        lead_source: l.Lead_Source || null, owner: l.Owner?.name || null,
        modified_time: l.Modified_Time || null, synced_at: new Date().toISOString() });
    }
    if (stopped) { more = false; break; }
    more = !!body.info?.more_records;
    pageToken = body.info?.next_page_token || null;
    if (!pageToken) more = false;
  }
  const byId = new Map(rows.map(r => [r.lead_id, r])); const all = [...byId.values()];
  for (let i = 0; i < all.length; i += 500) {
    const res2 = await fetch(`${SUPABASE_URL}/rest/v1/lead_conv?on_conflict=lead_id`, {
      method: 'POST',
      headers: { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}`, 'Content-Type': 'application/json',
                 Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(all.slice(i, i + 500))
    });
    if (!res2.ok) throw new Error(`Supabase lead_conv upsert failed: ${res2.status} ${(await res2.text()).slice(0, 300)}`);
  }
  const out = { part: 'leads', mode, synced: all.length, syncedAt: new Date().toISOString(), hasMore: more && !!pageToken };
  if (out.hasMore) out.resumeWith = `?part=leads&mode=${mode}&page_token=${encodeURIComponent(pageToken)}`;
  return res.status(200).json(out);
}

// ---- part=meetings / part=quotes: SE activity for Sales Review ----
const ACT_FROM = '2025-04-01T00:00:00+05:30';
const fullName = r => [r['Owner.first_name'], r['Owner.last_name']].filter(Boolean).join(' ') || r.Owner?.name || null;
const ACT = {
  meetings: { module: 'Events', table: 'zoho_meetings', date: 'Start_DateTime',
    fields: 'id, Event_Title, Start_DateTime, Owner, Owner.first_name, Owner.last_name, What_Id, Created_Time, Modified_Time',
    row: r => ({ id: String(r.id), owner: fullName(r), owner_id: r.Owner?.id ? String(r.Owner.id) : null,
      start_at: r.Start_DateTime || null, title: r.Event_Title || null, what_name: r.What_Id?.name || null,
      created_at: r.Created_Time || null, modified_at: r.Modified_Time || null, synced_at: new Date().toISOString() }) },
  quotes: { module: 'Quotes', table: 'zoho_quotes', date: 'Created_Time',
    fields: 'id, Quote_No, Version_No, Owner, Owner.first_name, Owner.last_name, Created_Time, Region, Grand_Total, Quote_Stage, Modified_Time',
    row: r => ({ id: String(r.id), quote_no: r.Quote_No ? String(r.Quote_No).trim() : null, version_no: r.Version_No ?? null,
      owner: fullName(r), owner_id: r.Owner?.id ? String(r.Owner.id) : null, created_at: r.Created_Time || null,
      region: r.Region || null, grand_total: r.Grand_Total ?? null, stage: r.Quote_Stage || null,
      modified_at: r.Modified_Time || null, synced_at: new Date().toISOString() }) }
};
async function actUpsert(table, rows) {
  const all = [...new Map(rows.map(r => [r.id, r])).values()];
  for (let i = 0; i < all.length; i += 500)
    await sb(`${table}?on_conflict=id`, { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(all.slice(i, i + 500)) });
  return all.length;
}
async function syncActivity(req, res, token, part) {
  const C = ACT[part], api = process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.com';
  const mode = req.query?.mode || 'incremental', deadline = Date.now() + 40000;
  let rows = [], fetched = 0, more = false, cursor = req.query?.cursor || null, deleted = 0;
  if (mode === 'full') {
    more = true;
    while (Date.now() < deadline) {
      const q = `select ${C.fields} from ${C.module} where ${C.date} >= '${ACT_FROM}' and ${cursor ? `id > ${cursor}` : 'id is not null'} order by id asc limit 2000`;
      const { data, more: zMore } = await coql(token, q);
      fetched += data.length; rows = rows.concat(data.map(C.row));
      if (data.length) cursor = String(data[data.length - 1].id);
      if (!zMore || data.length < 2000) { more = false; break; }
    }
  } else {
    const since = istIso(Date.now() - parseInt(req.query?.window || '6', 10) * 3600 * 1000);
    for (let off = 0; off < 10000 && Date.now() < deadline; off += 2000) {
      const q = `select ${C.fields} from ${C.module} where Modified_Time >= '${since}' and ${C.date} >= '${ACT_FROM}' order by Modified_Time asc limit ${off}, 2000`;
      const { data, more: zMore } = await coql(token, q);
      fetched += data.length; rows = rows.concat(data.map(C.row));
      if (!zMore || data.length < 2000) break;
    }
    // records deleted in Zoho (most recent 200) -> remove here too
    const r = await fetch(`${api}/crm/v8/${C.module}/deleted?type=all&per_page=200`, { headers: { Authorization: `Zoho-oauthtoken ${token}` } });
    if (r.ok && r.status !== 204) {
      const ids = ((await r.json()).data || []).map(d => String(d.id)).filter(x => /^\d+$/.test(x));
      for (let i = 0; i < ids.length; i += 100) {
        const got = await sb(`${C.table}?id=in.(${ids.slice(i, i + 100).join(',')})`, { method: 'DELETE', headers: { Prefer: 'return=representation' } });
        deleted += (got || []).length;
      }
    }
  }
  const upserted = await actUpsert(C.table, rows);
  const out = { part, mode, fetched, upserted, deleted, syncedAt: new Date().toISOString() };
  if (mode === 'full') { out.hasMore = more; out.resumeWith = more ? `?part=${part}&mode=full&cursor=${cursor}` : null; }
  return res.status(200).json(out);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const token = await zohoAuth.getZohoAccessToken();
    if (req.query?.part === 'leads') return await syncLeadConv(req, res, token);
    if (ACT[req.query?.part]) return await syncActivity(req, res, token, req.query.part);
    const mode = req.query?.mode || 'incremental';
    const deadline = Date.now() + 50000;
    let rows = [], more = false, lastCreatedAt = null;

    if (mode === 'full') {
      let cursor = req.query?.since_created || '2015-01-01T00:00:00+05:30';
      const seen = new Set(); more = true;
      while (Date.now() < deadline) {
        const q = `select ${FIELDS} from Sales_Orders where OA_Date >= '${FY_START_DATE}' and Created_Time >= '${cursor}' order by Created_Time asc limit 2000`;
        const { data, more: zMore } = await coql(token, q);
        const fresh = data.filter(r => !seen.has(r.id));
        fresh.forEach(r => seen.add(r.id));
        rows = rows.concat(fresh.map(toRow));
        if (data.length) lastCreatedAt = data[data.length - 1].Created_Time;
        if (!zMore || data.length < 2000) { more = false; break; }
        cursor = (!fresh.length || lastCreatedAt === cursor) ? nextSecond(cursor) : lastCreatedAt;
      }
    } else {
      const windowHours = parseInt(req.query?.window || '72', 10);
      const since = istIso(Date.now() - windowHours * 3600 * 1000);
      for (let off = 0; off < 10000 && Date.now() < deadline; off += 2000) {
        const q = `select ${FIELDS} from Sales_Orders where Modified_Time >= '${since}' and OA_Date >= '${FY_START_DATE}' order by Modified_Time asc limit ${off}, 2000`;
        const { data, more: zMore } = await coql(token, q);
        rows = rows.concat(data.map(toRow));
        if (!zMore || data.length < 2000) break;
      }
    }

    const written = await upsert(rows);
    const out = { synced: written, fetched: rows.length, mode, syncedAt: new Date().toISOString() };
    if (mode === 'full') {
      out.lastCreatedAt = lastCreatedAt;
      out.hasMore = more;
      out.resumeWith = more && lastCreatedAt ? `?mode=full&since_created=${encodeURIComponent(lastCreatedAt)}` : null;
    } else out.windowHours = parseInt(req.query?.window || '72', 10);
    res.status(200).json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
