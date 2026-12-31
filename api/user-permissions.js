// api/user-permissions.js (26-Oct-2026) – Google sign-in for the desktop PM portal + user list for the Control tab.
// Everything is POST {action, ...}. The Google sign-in is checked on the server, so nobody can fake an email.
//   {action:'login',   credential}            → Google ID token → {ok, token, ...perms} | {pending} | {blocked}
//   {action:'session', token}                 → re-check a saved 7-day sign-in (picks up blocks / tab changes at once)
//   {action:'list',    token}                 → all portal users          (admin only)
//   {action:'save',    token, email, ...}     → add / approve / edit / block (admin only)
//   {action:'delete',  token, email}          → remove a user             (admin only)
//   {action:'targets_save', token, fy, se[], basket[], cp[], regions[]} → Sales Review targets (admin only, 08-Dec-2026)
// The mobile app (Elmeasure Insights) does NOT use this – it keeps its SMS OTP login (/api/app-otp).
// Secrets only from Vercel env vars: SUPABASE_SERVICE_KEY (already set). Optional SESSION_SECRET.
const { sb, body } = require('../lib/appAuth');
const { sign, readToken } = require('../lib/portalSession');

const ADMIN_EMAIL = 'suhas.s@elmeasure.com';
const CLIENT_ID   = '907018546073-cgdqmgd5ubs2o0aig3ioqh28qb2r5rhc.apps.googleusercontent.com';
// 11-Nov-2026 (user): @elmeasure.com and @elmeasure.in accounts may sign in
const DOMAINS     = ['@elmeasure.com', '@elmeasure.in'];
// Outside accounts allowed one by one (user, 11-Nov-2026). More can be added without a code change in
// Vercel → Environment Variables → EXTRA_ALLOWED_EMAILS (comma-separated). They still need the admin's approval.
const EXTRA_EMAILS = ['gvignesh247@gmail.com'];
const extraEmails = () => [...EXTRA_EMAILS, ...String(process.env.EXTRA_ALLOWED_EMAILS || '').split(',')]
  .map(x => x.trim().toLowerCase()).filter(Boolean);
const okDomain    = e => (DOMAINS.some(d => String(e || '').endsWith(d)) && /^[^\s@]+@elmeasure\.(com|in)$/.test(String(e || '')))
                         || extraEmails().includes(String(e || '').trim().toLowerCase());
const TABS        = ['leads','potentials','cpanalytics','pmtracking','products','oemtracking','salestracking','pathtarget','regiontrack','lvs','enquiry','doclib','comp','salesreview','lpv','gmreview','fgstock','incentive'];   // 31-Dec-2026: + Product Incentive   // 28-Dec-2026: + FG Stock   // 18-Dec-2026: + GM Review   // 14-Dec-2026: + Lead-Potential's-Visits Analytics   // 06-Dec-2026: + Sales Review   // 04-Dec-2026: + Competitor Analysis   // 30-Nov-2026: Mock up, Create Lead and ASM Review removed; + Enquiry Decoder
const ADMIN_TABS  = [...TABS, 'control'];   // 17-Nov-2026: + products
const enc = encodeURIComponent;

async function verifyGoogle(credential) {
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + enc(String(credential || '')));
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.aud !== CLIENT_ID) throw Object.assign(new Error('Google sign-in could not be verified. Try again.'), { code: 401 });
  if (!/^(https:\/\/)?accounts\.google\.com$/.test(j.iss || '')) throw Object.assign(new Error('Google sign-in could not be verified.'), { code: 401 });
  if (String(j.email_verified) !== 'true') throw Object.assign(new Error('Your Google email is not verified.'), { code: 401 });
  return { email: String(j.email || '').toLowerCase(), name: j.name || '', picture: j.picture || '' };
}

const arr = v => Array.isArray(v) ? v : (typeof v === 'string' && v ? (() => { try { return JSON.parse(v); } catch (e) { return v.replace(/[{}"]/g, '').split(',').filter(Boolean); } })() : []);
async function getUser(email) { const [u] = await sb(`user_permissions?email=eq.${enc(email)}&select=*`); return u || null; }
function perms(u, email) {
  const admin = email === ADMIN_EMAIL;
  return { ok: true, email, name: (u && u.name) || email, picture: (u && u.picture) || '', is_admin: admin,
           allowed_tabs: admin ? ADMIN_TABS : arr(u && u.allowed_tabs).filter(t => TABS.includes(t)),
           allowed_regions: admin ? [] : arr(u && u.allowed_regions) };
}
function state(u, email) {
  if (email === ADMIN_EMAIL) return 'ok';
  if (!u) return 'none';
  if (u.is_active === false) return 'blocked';
  if (u.status === 'pending') return 'pending';
  return 'ok';
}
const MSG = { blocked: 'Your access has been blocked. Contact suhas.s@elmeasure.com.',
              pending: 'Your request is waiting for approval by the admin (suhas.s@elmeasure.com).',
              none:    'Your account is not on the list. Sign in again to send an access request.' };

// ---- Sales Review targets (admin only) ------------------------------------------------------------
// Each list holds changed rows only. A row with del:true is removed; old_region / old_se move or rename an SE.
// Every change is written to asm_target_log (who, when, old → new).
const clean = (v, n = 80) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = v => { const x = Number(v); if (!isFinite(x) || x < 0 || x > 1e6) throw Object.assign(new Error('Target must be a number between 0 and 10,00,000 (₹ L).'), { code: 400 }); return Math.round(x * 100) / 100; };
async function saveTargets(b, me) {
  const fy = parseInt(b.fy, 10); if (!(fy >= 2020 && fy <= 2100)) throw Object.assign(new Error('Bad FY'), { code: 400 });
  const now = new Date().toISOString(), log = [], q = encodeURIComponent;
  const take = (a, max) => (Array.isArray(a) ? a : []).slice(0, max);
  // check every number first, so a bad value saves nothing
  [...take(b.se, 400), ...take(b.basket, 400), ...take(b.cp, 600)].forEach(r => { if (r && !r.del) num(r.yearly); });
  take(b.regions, 60).forEach(r => { if (r && r.yearly != null && r.yearly !== '') num(r.yearly); });
  let n = 0;
  for (const r of take(b.se, 400)) {
    const region = clean(r.region), se = clean(r.se); if (!region || !se) continue;
    const oldR = clean(r.old_region || region), oldS = clean(r.old_se || se);
    const [old] = await sb(`asm_se_target?fy=eq.${fy}&region=eq.${q(oldR)}&se=eq.${q(oldS)}&select=yearly,visible`);
    if (r.del) { await sb(`asm_se_target?fy=eq.${fy}&region=eq.${q(oldR)}&se=eq.${q(oldS)}`, { method: 'DELETE' });
      log.push({ by_email: me, kind: 'se', fy, region: oldR, name: oldS, old_value: old ? old.yearly : null, new_value: null, note: 'removed' }); n++; continue; }
    const yearly = num(r.yearly), visible = r.visible !== false;
    if (old && (oldR !== region || oldS !== se)) await sb(`asm_se_target?fy=eq.${fy}&region=eq.${q(oldR)}&se=eq.${q(oldS)}`, { method: 'DELETE' });
    await sb('asm_se_target?on_conflict=fy,region,se', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ fy, region, se, yearly, visible, updated_by: me, updated_at: now }) });
    log.push({ by_email: me, kind: 'se', fy, region, name: se, old_value: old ? old.yearly : null, new_value: yearly,
      note: !old ? 'added' : (oldR !== region ? `moved from ${oldR}` : oldS !== se ? `renamed from ${oldS}` : (old.visible !== visible ? (visible ? 'shown' : 'hidden') : 'target')) }); n++;
  }
  for (const r of take(b.basket, 400)) {
    const region = clean(r.region), basket = clean(r.basket); if (!region || !basket) continue;
    const [old] = await sb(`asm_basket_target?fy=eq.${fy}&region=eq.${q(region)}&basket=eq.${q(basket)}&select=yearly`);
    if (r.del) { await sb(`asm_basket_target?fy=eq.${fy}&region=eq.${q(region)}&basket=eq.${q(basket)}`, { method: 'DELETE' }); }
    else await sb('asm_basket_target?on_conflict=fy,region,basket', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ fy, region, basket, yearly: num(r.yearly), updated_by: me, updated_at: now }) });
    log.push({ by_email: me, kind: 'basket', fy, region, name: basket, old_value: old ? old.yearly : null, new_value: r.del ? null : num(r.yearly), note: r.del ? 'removed' : (old ? 'target' : 'added') }); n++;
  }
  for (const r of take(b.cp, 600)) {
    const card = clean(r.card, 120); if (!card) continue;
    const [old] = await sb(`asm_cp_target?fy=eq.${fy}&card=eq.${q(card)}&select=yearly`);
    if (r.del) { await sb(`asm_cp_target?fy=eq.${fy}&card=eq.${q(card)}`, { method: 'DELETE' }); }
    else await sb('asm_cp_target?on_conflict=fy,card', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ fy, card, code: clean(r.code, 20) || null, region: clean(r.region) || null, se: clean(r.se) || null, yearly: num(r.yearly), updated_by: me, updated_at: now }) });
    log.push({ by_email: me, kind: 'cp', fy, region: clean(r.region) || null, name: card, old_value: old ? old.yearly : null, new_value: r.del ? null : num(r.yearly), note: r.del ? 'removed' : (old ? 'target' : 'added') }); n++;
  }
  for (const r of take(b.regions, 60)) {
    const region = clean(r.region); if (!region) continue;
    const [old] = await sb(`asm_region_cfg?fy=eq.${fy}&region=eq.${q(region)}&select=*`);
    const row = { fy, region, visible: r.visible !== false, updated_by: me, updated_at: now };
    if ('yearly' in r && region !== '(VAR)') row.yearly = r.yearly == null || r.yearly === '' ? null : num(r.yearly);   // empty = sum of SE targets
    await sb('asm_region_cfg?on_conflict=fy,region', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(row) });
    const oy = old && old.yearly != null ? +old.yearly : null, ny = 'yearly' in row ? row.yearly : oy;
    if (oy !== ny) log.push({ by_email: me, kind: 'region', fy, region, name: region, old_value: oy, new_value: ny, note: ny == null ? 'region target cleared (= SE total)' : 'region target' });
    if (!old || (old.visible !== false) !== row.visible) log.push({ by_email: me, kind: 'region', fy, region, name: region, note: row.visible ? 'shown' : 'hidden' });
    n++;
  }
  if (log.length) await sb('asm_target_log', { method: 'POST', body: JSON.stringify(log) });
  return { ok: true, saved: n, at: now };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const b = body(req);
  try {
    if (b.action === 'login') {
      const g = await verifyGoogle(b.credential);
      if (!okDomain(g.email)) return res.status(403).json({ error: 'Only @elmeasure.com or @elmeasure.in Google accounts (or accounts the admin has allowed) can sign in.' });
      let u = await getUser(g.email);
      const now = new Date().toISOString();
      if (!u) {
        const row = { email: g.email, name: g.name, picture: g.picture, last_login: now, login_count: 1,
                      status: g.email === ADMIN_EMAIL ? 'approved' : 'pending', requested_at: now, is_active: true,
                      allowed_tabs: [], allowed_regions: [] };
        [u] = await sb('user_permissions', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
      } else {
        await sb(`user_permissions?email=eq.${enc(g.email)}`, { method: 'PATCH',
          body: JSON.stringify({ name: g.name || u.name, picture: g.picture || u.picture, last_login: now, login_count: (u.login_count || 0) + 1 }) });
        u = { ...u, name: g.name || u.name, picture: g.picture || u.picture };
      }
      const st = state(u, g.email);
      if (st === 'blocked') return res.status(403).json({ blocked: true, error: MSG.blocked });
      if (st === 'pending') return res.status(202).json({ pending: true, email: g.email, name: u.name, message: MSG.pending });
      return res.status(200).json({ ...perms(u, g.email), token: sign(g.email) });
    }

    const me = readToken(b.token);
    if (!me) return res.status(401).json({ error: 'Please sign in again.' });

    if (b.action === 'session') {
      const u = await getUser(me), st = state(u, me);
      if (st !== 'ok') return res.status(st === 'blocked' ? 403 : 401).json({ error: MSG[st], [st]: true });
      return res.status(200).json(perms(u, me));
    }

    if (me !== ADMIN_EMAIL) return res.status(403).json({ error: 'Only the admin can manage users and targets.' });

    // 08-Dec-2026: Sales Review → Targets panel. Replaces manual SQL for SE / basket / partner targets.
    if (b.action === 'targets_save') return res.status(200).json(await saveTargets(b, me));

    if (b.action === 'list') {
      const users = await sb('user_permissions?select=*');
      return res.status(200).json({ ok: true, admin: ADMIN_EMAIL, tabs: TABS,
        users: (users || []).map(u => ({ ...u, allowed_tabs: arr(u.allowed_tabs), allowed_regions: arr(u.allowed_regions) })) });
    }

    const email = String(b.email || '').trim().toLowerCase();
    if (!okDomain(email)) return res.status(400).json({ error: 'Enter a valid @elmeasure.com or @elmeasure.in email (other emails must be in the allowed list).' });
    if (email === ADMIN_EMAIL) return res.status(400).json({ error: 'The admin account always has full access.' });

    if (b.action === 'save') {
      const row = { email };
      if (Array.isArray(b.allowed_tabs))    row.allowed_tabs    = b.allowed_tabs.filter(t => TABS.includes(t));
      if (Array.isArray(b.allowed_regions)) row.allowed_regions = b.allowed_regions.map(String).slice(0, 200);
      if (typeof b.is_active === 'boolean') row.is_active = b.is_active;
      if (b.status === 'approved' || b.status === 'pending') row.status = b.status;
      if (typeof b.name === 'string' && b.name.trim()) row.name = b.name.replace(/[<>]/g, '').trim().slice(0, 80);
      const old = await getUser(email);
      if (!old) { row.status = row.status || 'approved'; row.is_active = row.is_active !== false; row.requested_at = new Date().toISOString();
                  row.allowed_tabs = row.allowed_tabs || []; row.allowed_regions = row.allowed_regions || []; }
      await sb('user_permissions?on_conflict=email', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(row) });
      return res.status(200).json({ ok: true });
    }

    if (b.action === 'delete') {
      await sb(`user_permissions?email=eq.${enc(email)}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    return res.status(e.code || 500).json({ error: String(e.message || e).slice(0, 300) });
  }
};
