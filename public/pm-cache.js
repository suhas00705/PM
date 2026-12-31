// pm-cache.js · 08-Dec-2026 (saves Supabase egress)
// Keeps each tab's Supabase report data (POST /rest/v1/rpc/…) in this browser and re-uses it while the database
// has not changed. "Has it changed?" is one tiny call (pm_ver_all) per minute. ⟳ / ↻ Refresh always downloads fresh.
// If the server is busy it shows the last good copy (up to 2 days old) instead of an error.
// Writes (save / put / set / delete …) are never cached. If anything fails, the page simply downloads as before.
(function(){
  if (window.__pmCacheOn || !window.fetch || !window.indexedDB) return; window.__pmCacheOn = true;
  const SKIP = /(save|put|set|del|upd|ins|commit|remove|learn|log|otp|version|ver_all|file|push|sync)/i;
  const MAX_AGE = 6 * 36e5, FRESH_MS = 20000, DB = 'pm-rpc', ST = 'r';
  const realFetch = window.fetch.bind(window);
  let freshAt = 0, verP = null, verAt = 0;
  try { const f = +sessionStorage.getItem('pmFresh'); if (f && Date.now() - f < 15000) { freshAt = Date.now(); sessionStorage.removeItem('pmFresh'); } } catch (e) {}   // Refresh buttons that reload the page
  document.addEventListener('click', e => { const b = e.target && e.target.closest && e.target.closest('button,a');
    if (b && (/refresh/i.test(b.id || '') || /refresh|↻|⟳/i.test(b.textContent || ''))) freshAt = Date.now(); }, true);
  const idb = () => new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(ST); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  let dbP = null; const db = () => dbP || (dbP = idb().catch(() => null));
  async function get(k){ const d = await db(); if (!d) return null; return new Promise(r => { try { const q = d.transaction(ST).objectStore(ST).get(k); q.onsuccess = () => r(q.result || null); q.onerror = () => r(null); } catch (e) { r(null); } }); }
  async function put(k, v){ const d = await db(); if (!d) return; try { d.transaction(ST, 'readwrite').objectStore(ST).put(v, k); } catch (e) {} }
  function version(base, headers){
    if (!verP || Date.now() - verAt > 60000) { verAt = Date.now();
      verP = realFetch(base + '/rpc/pm_ver_all', { method:'POST', headers, body:'{}', cache:'no-store' }).then(r => r.ok ? r.text() : null).catch(() => null); }
    return verP;
  }
  window.fetch = async function(input, init){
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const m = url.match(/^(https:\/\/[^/]+\.supabase\.co\/rest\/v1)\/rpc\/([a-z0-9_]+)$/i);
      const meth = String((init && init.method) || 'GET').toUpperCase();
      if (!m || meth !== 'POST' || typeof init.body !== 'string' || SKIP.test(m[2])) {
        if (meth !== 'GET' && meth !== 'HEAD' && !(m && /version|ver_all/i.test(m[2]))) {   // a save of any kind: the next reads go to the network
          const r = await realFetch(input, init); freshAt = Date.now(); verP = null; return r; }
        return realFetch(input, init);
      }
      const key = m[2] + '|' + init.body, fresh = Date.now() - freshAt < FRESH_MS;
      const v = await version(m[1], init.headers);
      if (!v) return realFetch(input, init);
      if (!fresh) { const c = await get(key);
        if (c && c.v === v && Date.now() - c.at < MAX_AGE) return new Response(c.t, { status:200, headers:{ 'Content-Type':'application/json', 'X-PM-Cache':'hit' } }); }
      // 31-Dec-2026: server busy / timeout → try once more, then show the last good copy instead of an error
      let r = await realFetch(input, init).catch(() => null);
      if (!r || r.status >= 500) {
        const old = await get(key), usable = old && Date.now() - old.at < 2 * 864e5;
        const again = usable ? null : await new Promise(ok => setTimeout(ok, 2500)).then(() => realFetch(input, init)).catch(() => null);
        if (again && again.ok) r = again;
        else if (usable) return new Response(old.t, { status:200, headers:{ 'Content-Type':'application/json', 'X-PM-Cache':'last-good' } });
        else if ([again, r].some(x => x && x.status >= 500)) return new Response('The server is busy just now. Please refresh in a minute.', { status:503 });
        else return again || r || new Response(JSON.stringify({ message:'The server is busy or you are offline. Please try again in a minute.' }), { status:503 });
      }
      if (r.ok) r.clone().text().then(t => { if (t.length < 15e6) put(key, { v, t, at:Date.now() }); }).catch(() => {});
      return r;
    } catch (e) { return realFetch(input, init); }
  };
  // drop entries older than 2 days, once per page load
  setTimeout(async () => { const d = await db(); if (!d) return; try { const s = d.transaction(ST, 'readwrite').objectStore(ST); const q = s.openCursor();
    q.onsuccess = () => { const c = q.result; if (!c) return; if (!c.value || Date.now() - c.value.at > 2 * 864e5) c.delete(); c.continue(); }; } catch (e) {} }, 8000);
})();
