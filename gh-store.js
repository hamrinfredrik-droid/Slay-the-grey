/* Slay-the-grey: storage through a private GitHub repository.
   The app talks to window.GH:
     GH.ready                      -> Promise<boolean> (false = not connected yet; a sign-in screen is shown)
     GH.json(path)                 -> Promise of a parsed JSON file from the data repo (catalog.json)
     GH.thumb(sheet)               -> URL for thumbs/<sheet>.jpg (a blob: URL once loaded, '' until then)
     GH.db()                       -> a small database with the same shape the app used on claude.ai:
                                      db.collection(kind).onSnapshot(cb, err), .doc(id).set(body), .doc(id).delete()
   Each collection is one file, data/<kind>.json, an object keyed by id. Changes are queued in this browser
   (so nothing is lost offline), sent as one commit per collection, and merged by id if another device saved first. */
(function () {
  'use strict';
  const API = 'https://api.github.com';
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch (e) { return d } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) {} },
    del(k) { try { localStorage.removeItem(k) } catch (e) {} }
  };
  const DEFAULT_REPO = 'hamrinfredrik-droid/slay-the-grey-data';
  const KINDS = ['paints', 'schemes', 'presets', 'triads', 'triadset', 'barcodes'];
  let cfg = LS.get('stg.gh', null); // {token, repo, branch}
  let tree = LS.get('stg.tree', {}); // path -> blob sha (last known)
  let head = LS.get('stg.head', ''); // last known commit sha of the branch
  let etag = '';
  const remote = {}; // kind -> {map, sha}
  for (const k of KINDS) remote[k] = LS.get('stg.data.' + k, { map: {}, sha: '' });
  let pending = LS.get('stg.pending', {}); // kind -> {id: body|null}
  const subs = {}; // kind -> [cb]
  let online = true, syncing = false, flushT = 0, lastErr = '';

  function b64(str) { // utf-8 safe, chunked
    const bytes = new TextEncoder().encode(str); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function gh(path, opt = {}) {
    const h = { Authorization: 'Bearer ' + cfg.token, 'X-GitHub-Api-Version': '2022-11-28', Accept: opt.accept || 'application/vnd.github+json' };
    if (opt.etag) h['If-None-Match'] = opt.etag;
    if (opt.body) h['Content-Type'] = 'application/json';
    const r = await fetch(API + path, { method: opt.method || 'GET', headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined, cache: 'no-store' });
    return r;
  }
  const repoPath = () => '/repos/' + cfg.repo;

  // ---------- files by blob sha, cached in the browser (Cache Storage) ----------
  const CACHE = 'stg-blobs-v1';
  async function blob(path) {
    const sha = tree[path]; if (!sha) throw new Error('Not in the data repo: ' + path);
    const key = 'https://stg.cache/' + sha;
    let c = null; try { c = await caches.open(CACHE) } catch (e) {}
    if (c) { const hit = await c.match(key); if (hit) return hit.blob() }
    const r = await gh(repoPath() + '/git/blobs/' + sha, { accept: 'application/vnd.github.raw+json' });
    if (!r.ok) throw new Error('GitHub ' + r.status + ' for ' + path);
    const b = await r.blob();
    if (c) { try { await c.put(key, new Response(b)) } catch (e) {} }
    return b;
  }

  async function loadTree() {
    const r = await gh(repoPath() + '/git/trees/' + encodeURIComponent(cfg.branch || 'main') + '?recursive=1');
    if (!r.ok) throw Object.assign(new Error('GitHub ' + r.status), { status: r.status });
    const j = await r.json(); const t = {};
    for (const e of j.tree) if (e.type === 'blob') t[e.path] = e.sha;
    tree = t; LS.set('stg.tree', tree);
  }
  async function loadKind(kind) {
    const path = 'data/' + kind + '.json', sha = tree[path] || '';
    if (sha && sha === remote[kind].sha) return false;
    let map = {};
    if (sha) { try { map = JSON.parse(await (await blob(path)).text()) || {} } catch (e) { map = {} } }
    remote[kind] = { map, sha }; LS.set('stg.data.' + kind, remote[kind]);
    return true;
  }

  // ---------- snapshots ----------
  function view(kind) {
    const m = { ...remote[kind].map }, p = pending[kind] || {};
    for (const id in p) { if (p[id] === null) delete m[id]; else m[id] = p[id] }
    return m;
  }
  function emit(kind) {
    const m = view(kind);
    const snap = { docs: Object.keys(m).map(id => ({ id, data: () => ({ ...m[id] }) })), metadata: { fromCache: !online } };
    for (const cb of subs[kind] || []) { try { cb(snap) } catch (e) { console.error(e) } }
  }

  // ---------- writes ----------
  function queue(kind, id, body) {
    pending[kind] = { ...(pending[kind] || {}), [id]: body === null ? null : JSON.parse(JSON.stringify(body)) };
    LS.set('stg.pending', pending); status();
    clearTimeout(flushT); flushT = setTimeout(flush, 700);
  }
  async function putKind(kind) {
    const ops = pending[kind]; if (!ops || !Object.keys(ops).length) return;
    const path = 'data/' + kind + '.json';
    for (let attempt = 0; attempt < 4; attempt++) {
      const m = { ...remote[kind].map };
      for (const id in ops) { if (ops[id] === null) delete m[id]; else m[id] = ops[id] }
      const sorted = {}; for (const k of Object.keys(m).sort()) sorted[k] = m[k];
      const body = { message: 'Update ' + kind, content: b64(JSON.stringify(sorted, null, 1) + '\n'), branch: cfg.branch || 'main' };
      if (remote[kind].sha) body.sha = remote[kind].sha;
      const r = await gh(repoPath() + '/contents/' + path, { method: 'PUT', body });
      if (r.ok) {
        const j = await r.json();
        remote[kind] = { map: sorted, sha: j.content.sha }; LS.set('stg.data.' + kind, remote[kind]);
        tree[path] = j.content.sha; LS.set('stg.tree', tree);
        if (j.commit && j.commit.sha) { head = j.commit.sha; LS.set('stg.head', head) }
        // drop only the ops that were sent (newer edits made meanwhile stay queued)
        const now = pending[kind] || {};
        for (const id in ops) if (now[id] === ops[id]) delete now[id];
        pending[kind] = now; LS.set('stg.pending', pending);
        return;
      }
      if (r.status === 409 || r.status === 422) { // someone else saved first: read their version and merge by id
        const g = await gh(repoPath() + '/contents/' + path + '?ref=' + encodeURIComponent(cfg.branch || 'main'));
        if (g.ok) {
          const j = await g.json(); let map = {};
          try { map = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(j.content.replace(/\n/g, '')), c => c.charCodeAt(0)))) || {} } catch (e) {}
          remote[kind] = { map, sha: j.sha };
        } else if (g.status === 404) remote[kind] = { map: {}, sha: '' };
        continue;
      }
      throw Object.assign(new Error('GitHub ' + r.status), { status: r.status });
    }
    throw new Error('Could not save ' + kind + ' after several tries');
  }
  async function flush() {
    if (syncing || !cfg) return; syncing = true;
    try {
      for (const k of KINDS) if (pending[k] && Object.keys(pending[k]).length) await putKind(k);
      online = true; lastErr = '';
    } catch (e) {
      online = !(e instanceof TypeError); lastErr = e.status === 401 ? 'token' : e.message || String(e);
      clearTimeout(flushT); flushT = setTimeout(flush, 30000);
    } finally { syncing = false; status() }
  }

  // ---------- pulling changes from other devices ----------
  async function poll() {
    if (!cfg || syncing || document.hidden) return;
    try {
      const r = await gh(repoPath() + '/commits/' + encodeURIComponent(cfg.branch || 'main'), { etag, accept: 'application/vnd.github.sha' });
      if (r.status === 304) { online = true; return }
      if (!r.ok) return;
      etag = r.headers.get('ETag') || ''; const sha = (await r.text()).trim(); online = true;
      if (sha === head) return;
      await loadTree(); head = sha; LS.set('stg.head', head);
      for (const k of KINDS) if (await loadKind(k)) emit(k);
    } catch (e) { online = false } finally { status() }
  }

  // ---------- status line and sign-in ----------
  function status() {
    const el = document.getElementById('mode'); if (!el || !cfg) return;
    const n = KINDS.reduce((s, k) => s + Object.keys(pending[k] || {}).length, 0);
    el.textContent = lastErr === 'token' ? 'GitHub refused the token — open GitHub settings.' :
      n ? (online ? 'Saving ' + n + ' change' + (n > 1 ? 's' : '') + ' to GitHub…' : n + ' change' + (n > 1 ? 's' : '') + ' waiting — offline, will sync.') :
      'Saved to GitHub (' + cfg.repo.split('/')[1] + '), synced across devices.';
    if (!document.getElementById('ghset')) {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'ghset'; b.className = 'link'; b.textContent = 'GitHub settings';
      b.onclick = () => signIn(true); el.after(b);
    }
  }

  function signIn(isSettings) {
    const d = document.createElement('div'); d.id = 'ghlogin';
    d.innerHTML = `<style>#ghlogin{position:fixed;inset:0;z-index:50;background:var(--bg,#f6f4f1);color:var(--ink,#1d1a20);overflow:auto;font:16px/1.5 Barlow,system-ui,sans-serif}
#ghlogin .in{max-width:460px;margin:0 auto;padding:40px 20px}#ghlogin h2{font:700 32px/1.05 'Barlow Condensed',sans-serif;margin:0 0 8px}
#ghlogin label{display:block;font-weight:600;margin:18px 0 6px}#ghlogin input{width:100%;font:16px Barlow,system-ui;padding:12px;border:1px solid var(--line,#ccc);border-radius:10px;background:var(--card,#fff);color:inherit}
#ghlogin button{min-height:44px;padding:0 18px;border-radius:10px;border:0;font:600 16px Barlow,system-ui;cursor:pointer}#ghlogin .go{background:var(--acc,#e0472c);color:#fff;margin-top:20px;width:100%}
#ghlogin .sec{background:transparent;color:inherit;border:1px solid var(--line,#ccc);margin-top:10px;width:100%}#ghlogin .err{color:#c13a20;min-height:1.5em;margin-top:10px}#ghlogin .mute{color:var(--mute,#6a6370);font-size:14px}</style>
<div class="in"><h2>${isSettings ? 'GitHub settings' : 'Connect to your paint rack'}</h2>
<p class="mute">Your paints, schemes and photos are kept in a private GitHub repository. Paste a fine-grained token that can read and write that repository. It is stored only in this browser.</p>
<form><label for="ghrepo">Data repository</label><input id="ghrepo" autocomplete="off" spellcheck="false" value="${(cfg && cfg.repo) || DEFAULT_REPO}">
<label for="ghtok">Token</label><input id="ghtok" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…">
<div class="err" role="alert"></div><button class="go" type="submit">${isSettings ? 'Save' : 'Connect'}</button>
${isSettings ? '<button class="sec" type="button" data-x>Close</button><button class="sec" type="button" data-out>Disconnect this device</button>' : ''}</form></div>`;
    document.body.appendChild(d);
    const f = d.querySelector('form'), err = d.querySelector('.err');
    if (isSettings) {
      d.querySelector('[data-x]').onclick = () => d.remove();
      d.querySelector('[data-out]').onclick = () => {
        const n = KINDS.reduce((s, k) => s + Object.keys(pending[k] || {}).length, 0);
        if (n) { err.textContent = n + ' unsaved change(s) are still waiting to sync. Connect to the internet first.'; return }
        for (const k of Object.keys(localStorage)) if (k.startsWith('stg.')) LS.del(k);
        location.reload();
      };
    }
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = 'Checking…';
      const repo = d.querySelector('#ghrepo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
      const token = d.querySelector('#ghtok').value.trim() || (cfg && cfg.token) || '';
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { err.textContent = 'Write the repository as owner/name.'; return }
      if (!token) { err.textContent = 'Paste your token.'; return }
      try {
        const r = await fetch(API + '/repos/' + repo, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' } });
        if (r.status === 401) { err.textContent = 'GitHub did not accept that token.'; return }
        if (r.status === 404) { err.textContent = 'The token cannot see that repository. Check the repository name and that the token includes it.'; return }
        if (!r.ok) { err.textContent = 'GitHub answered ' + r.status + '. Try again.'; return }
        const j = await r.json();
        if (j.permissions && !j.permissions.push) { err.textContent = 'The token can read but not write. Give it Contents: Read and write.'; return }
        const changed = !cfg || cfg.repo !== repo;
        LS.set('stg.gh', { token, repo, branch: j.default_branch || 'main' });
        if (changed) for (const k of Object.keys(localStorage)) if (k.startsWith('stg.') && k !== 'stg.gh') LS.del(k);
        location.reload();
      } catch (e2) { err.textContent = 'No connection to GitHub. Check the internet and try again.' }
    };
    setTimeout(() => d.querySelector(cfg ? '#ghtok' : '#ghtok').focus(), 50);
  }

  // ---------- public API ----------
  const ready = (async () => {
    if (!cfg || !cfg.token) {
      if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
      signIn(false); return false;
    }
    try { await loadTree(); online = true }
    catch (e) {
      online = false;
      if (e.status === 401) { lastErr = 'token' }
      if (!Object.keys(tree).length) throw e;
    }
    await Promise.all(KINDS.map(k => loadKind(k).catch(() => false)));
    return true;
  })();

  const thumbs = {}, thumbWait = {};
  const GH = {
    ready,
    async json(path) { await ready; return JSON.parse(await (await blob(path)).text()) },
    thumb(sheet) {
      if (thumbs[sheet]) return thumbs[sheet];
      if (!thumbWait[sheet]) thumbWait[sheet] = ready.then(() => blob('thumbs/' + sheet + '.jpg')).then(b => {
        const u = URL.createObjectURL(b); thumbs[sheet] = u;
        document.querySelectorAll('[data-sheet="' + sheet + '"]').forEach(el => { el.style.backgroundImage = 'url(' + u + ')' });
      }).catch(() => { delete thumbWait[sheet] });
      return '';
    },
    db() {
      return {
        collection(kind) {
          return {
            onSnapshot(cb, onErr) {
              (subs[kind] = subs[kind] || []).push(cb);
              ready.then(() => emit(kind), e => onErr && onErr(e));
              return () => { subs[kind] = (subs[kind] || []).filter(x => x !== cb) };
            },
            doc(id) {
              return {
                async set(body) { queue(kind, String(id), body); emit(kind) },
                async delete() { queue(kind, String(id), null); emit(kind) }
              };
            }
          };
        }
      };
    },
    flush, status
  };
  window.GH = GH;

  ready.then(ok => {
    if (!ok) return;
    status(); flush();
    setInterval(poll, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); flush() } });
    window.addEventListener('online', () => { online = true; flush(); poll() });
    window.addEventListener('pagehide', () => { if (KINDS.some(k => pending[k] && Object.keys(pending[k]).length)) flush() });
  }, () => status());
})();
