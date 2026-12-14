// api/send-email.js
// Sends an email notification when a user's PM Portal permissions are added or updated.
// Uses Resend (https://resend.com) — no SMTP needed.
// Required Vercel env var:
//   RESEND_API_KEY  - API key from resend.com dashboard

const ADMIN_EMAIL = 'suhas.s@elmeasure.com';

// 14-Dec-2026: Lead-Potential's-Visits Analytics – clean-up mails to engineers (?mode=hygiene) and the PM "From" list (?mode=senders).
// Only signed-in portal users who have the tab (or the admin). Vercel env vars:
//   RESEND_API_KEY   Resend API key (already set)
//   RESEND_DOMAIN    e.g. elmeasure.com, once that domain is verified in Resend → mails go FROM the chosen PM's address.
//                    Not set → from RESEND_FROM (default onboarding@resend.dev) with the PM as reply-to.
const { readToken } = require('../lib/portalSession');
const { sb, body: readBody } = require('../lib/appAuth');
const okEmail = e => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(String(e || ''));
async function canUse(token) {
  const me = readToken(token); if (!me) return null;
  if (me === ADMIN_EMAIL) return { me, admin: true };
  const [u] = await sb(`user_permissions?email=eq.${encodeURIComponent(me)}&select=allowed_tabs,status,is_active`);
  const tabs = Array.isArray(u && u.allowed_tabs) ? u.allowed_tabs : [];
  return u && u.is_active !== false && tabs.includes('lpv') ? { me, admin: false } : null;
}
async function hygiene(req, res) {
  const b = readBody(req), who = await canUse(b.token);
  if (!who) return res.status(401).json({ error: 'Please sign in again (this tab is for the PM team).' });
  if (req.query.mode === 'senders') {
    const list = (Array.isArray(b.senders) ? b.senders : []).filter(x => okEmail(x.email)).slice(0, 30)
      .map(x => ({ email: String(x.email).toLowerCase().trim(), name: String(x.name || '').slice(0, 60), basket: x.basket ? String(x.basket).slice(0, 60) : null, active: x.active !== false, updated_at: new Date().toISOString() }));
    if (!list.length) return res.status(400).json({ error: 'Add at least one valid email.' });
    await sb('hy_senders?on_conflict=email', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(list) });
    return res.status(200).json({ ok: true, saved: list.length });
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Mail is not set up: add RESEND_API_KEY in Vercel.' });
  const to = String(b.to_email || '').trim(), from = String(b.from_email || '').trim().toLowerCase();
  const cc = (Array.isArray(b.cc) ? b.cc : []).map(x => String(x).trim()).filter(okEmail).slice(0, 10);
  if (!okEmail(to)) return res.status(400).json({ error: 'The engineer has no valid email address.' });
  const [snd] = await sb(`hy_senders?email=eq.${encodeURIComponent(from)}&active=eq.true&select=email,name`);
  if (!snd) return res.status(400).json({ error: 'Choose a sender from the PM list.' });
  const html = String(b.html || ''), subject = String(b.subject || '').slice(0, 200);
  if (!html || html.length > 400000 || !subject) return res.status(400).json({ error: 'Mail text missing or too long.' });
  const dom = (process.env.RESEND_DOMAIN || '').toLowerCase().trim();
  const fromHdr = dom && snd.email.endsWith('@' + dom) ? `${snd.name || snd.email} <${snd.email}>` : `${snd.name || 'PM team'} via PM Portal <${process.env.RESEND_FROM || 'onboarding@resend.dev'}>`;
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromHdr, to: [to], cc: [...new Set([snd.email, ...cc])], reply_to: snd.email, subject, html }) });
  const d = await r.json().catch(() => ({}));
  const ids = a => (Array.isArray(a) ? a : []).map(String).slice(0, 2000);
  const row = { by_email: who.me, from_name: snd.name, from_email: snd.email, to_email: to, cc: cc.join(', '), engineer: String(b.engineer || '').slice(0, 120),
    region: b.region ? String(b.region).slice(0, 60) : null, kind: String(b.kind || 'both').slice(0, 10), round: Math.max(1, Math.min(20, +b.round || 1)),
    lead_ids: ids(b.lead_ids), pot_ids: ids(b.pot_ids), n_leads: ids(b.lead_ids).length, n_pots: ids(b.pot_ids).length,
    status: r.ok ? 'sent' : 'failed', resend_id: d.id || null, note: r.ok ? null : String(d.message || r.status).slice(0, 300) };
  try { await sb('hy_mail_log', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(row) }); } catch (e) {}
  if (!r.ok) return res.status(502).json({ error: 'Mail not sent — ' + (d.message || r.status) });
  return res.status(200).json({ ok: true, id: d.id || null });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.query && (req.query.mode === 'hygiene' || req.query.mode === 'senders')) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST required' });
    try { return await hygiene(req, res); } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { toEmail, tabs, regions, isNew, changedBy } = req.body || {};

  if (!toEmail) return res.status(400).json({ error: 'toEmail is required' });

  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    console.error('RESEND_API_KEY env var not set');
    return res.status(200).json({ skipped: true, reason: 'Email credentials not configured' });
  }

  const regionList = (regions && regions.length) ? regions.join(', ') : 'All Regions';
  const tabList    = (tabs    && tabs.length)    ? tabs.join(', ')    : 'None';
  const action     = isNew ? 'has been granted access to' : 'permissions have been updated on';

  const html = `
    <div style="font-family:Calibri,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #d8dce6;border-radius:10px;">
      <div style="background:#0073C8;padding:16px 20px;border-radius:8px 8px 0 0;margin:-24px -24px 20px;">
        <span style="color:#fff;font-size:16px;font-weight:700;">ELMEASURE — PM Portal</span>
      </div>
      <p style="color:#16264d;font-size:14px;margin:0 0 14px;">Hello,</p>
      <p style="color:#16264d;font-size:14px;margin:0 0 16px;">
        Your account (<strong>${toEmail}</strong>) ${action} the <strong>PM Portal</strong>.
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px;">
        <tr style="background:#f4f6fa;">
          <td style="padding:10px 14px;font-weight:700;color:#3b5384;border:1px solid #d8dce6;width:140px;">Tabs Accessible</td>
          <td style="padding:10px 14px;color:#16264d;border:1px solid #d8dce6;">${tabList}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:700;color:#3b5384;border:1px solid #d8dce6;">Regions</td>
          <td style="padding:10px 14px;color:#16264d;border:1px solid #d8dce6;">${regionList}</td>
        </tr>
      </table>
      <div style="text-align:center;margin-bottom:20px;">
        <a href="https://pm-portal-rouge.vercel.app"
           style="display:inline-block;background:#0073C8;color:#fff;text-decoration:none;
                  padding:11px 28px;border-radius:7px;font-size:13px;font-weight:700;">
          🔗 Open PM Portal
        </a>
      </div>
      <p style="color:#7a8fb8;font-size:12px;margin:0 0 6px;">
        If you have any questions, contact <a href="mailto:${ADMIN_EMAIL}" style="color:#0073C8;">${ADMIN_EMAIL}</a>.
      </p>
      <p style="color:#7a8fb8;font-size:11px;margin:0;">This is an automated notification from PM Portal.</p>
    </div>
  `;

  const subject = isNew
    ? `PM Portal Access Granted — ${toEmail}`
    : `PM Portal Permissions Updated — ${toEmail}`;

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'PM Portal <onboarding@resend.dev>',
        to: [toEmail],
        cc: [ADMIN_EMAIL],
        subject,
        html
      })
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Resend error:', JSON.stringify(data));
      return res.status(200).json({ skipped: true, reason: data.message || 'Send failed' });
    }

    return res.status(200).json({ sent: true, id: data.id });
  } catch (err) {
    console.error('Email send error:', err.message);
    return res.status(200).json({ skipped: true, reason: err.message });
  }
};
