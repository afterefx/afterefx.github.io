// The door to the private games. This page is public; the games are not: Supabase hands out their files only to someone who
// signed in with Google and is on that game's list. The rules for that are supabase/private_sites.sql in the Shufflish
// repository, so nothing here keeps anyone out, and changing it lets nobody in.
//
//   <script src="/play/gate.js" data-site="shufflish" data-run="shufflish.js" defer></script>
//
// data-site is the folder of the game's files, data-run the one that starts it. The page needs #says for a line of text and
// #door for the buttons. The sign-in counts for every game here.
(() => {
  const { site, run } = document.currentScript.dataset;
  const API = 'https://qqgazjwdasuzrnenvryx.supabase.co';
  // Both of these are public: they're in every copy of the apps.
  const KEY = 'sb_publishable_Gfh4YpvrqHIw0TEYoYvR0Q_OqPb8Sky';
  const GOOGLE = '7984240358-mliikug6obrfpp69taendhsof4mmoqna.apps.googleusercontent.com';
  const SESSION = 'play.session';

  const says = document.getElementById('says'), door = document.getElementById('door');
  const say = (text, ...buttons) => { says.textContent = text; door.replaceChildren(...buttons); };
  const button = (text, act) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = act; return b; };
  const again = () => button('Try again', () => location.reload());
  const offline = () => say('That didn’t load. Check your connection.', again());

  // The session: {email, access, refresh, until}.
  const kept = () => { try { return JSON.parse(localStorage.getItem(SESSION)); } catch { return null; } };
  let session = kept();
  const keep = s => { session = s; try { s ? localStorage.setItem(SESSION, JSON.stringify(s)) : localStorage.removeItem(SESSION); } catch { } };

  async function auth(path, body, access) {
    const r = await fetch(`${API}/auth/v1/${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { apikey: KEY, 'Content-Type': 'application/json', ...(access && { Authorization: `Bearer ${access}` }) },
    });
    if (r.status >= 500 || r.status === 429) throw new Error(`auth ${r.status}`);
    return r.ok ? r : null;
  }
  async function start(grant, body) {
    const r = await auth(`token?grant_type=${grant}`, body);
    if (!r) return keep(null);
    const s = await r.json();
    keep({ email: s.user.email, access: s.access_token, refresh: s.refresh_token, until: Date.now() + s.expires_in * 1000 });
  }
  /** Makes sure the session is good for a while yet. Each refresh token works once, so two tabs mustn't use the same one. */
  const renew = () => {
    const work = async () => { session = kept() ?? session; if (session && session.until < Date.now() + 120_000) await start('refresh_token', { refresh_token: session.refresh }); };
    return navigator.locks ? navigator.locks.request(SESSION, work) : work();
  };
  async function leave() {
    if (session) try { await auth('logout?scope=local', {}, session.access); } catch { }
    keep(null);
    try { await caches.delete(`play-${site}`); } catch { }
  }

  // Signing in, with Google's own button.
  const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  async function signIn(text) {
    say('One moment…');
    await new Promise((done, failed) => {
      if (window.google?.accounts) return done();
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.onload = done; s.onerror = failed;
      document.head.append(s);
    });
    // Google puts the hash in its answer, and Supabase checks that we know what it's the hash of. So a stolen answer is no use.
    const nonce = crypto.randomUUID();
    google.accounts.id.initialize({
      client_id: GOOGLE, nonce: hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))), auto_select: false,
      callback: async answer => {
        say('Signing you in…');
        try {
          await start('id_token', { provider: 'google', id_token: answer.credential, nonce });
          await (session ? open() : signIn('That didn’t work. Try signing in again.'));
        } catch { offline(); }
      },
    });
    const place = document.createElement('div'); say(text, place);
    google.accounts.id.renderButton(place, { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with' });
  }
  const other = () => button('Use another account', async () => { await leave(); signIn('Sign in with the Google account you were invited with.').catch(offline); });

  // The game's files.
  const ask = (name, cache) => fetch(`${API}/storage/v1/object/authenticated/sites/${site}/${name}`, { cache, headers: { apikey: KEY, Authorization: `Bearer ${session.access}` } });
  /** One file, unpacked. Its name comes from what's in it, so a copy that's here already is never out of date. */
  async function file({ name, type }, store) {
    let r = await store?.match(`/play/${site}/${name}`);
    if (!r) {
      r = await ask(name, 'no-store');
      if (!r.ok) throw new Error(`${name}: ${r.status}`);
      try { await store?.put(`/play/${site}/${name}`, r.clone()); } catch { }   // no room, or not allowed: it's fetched again next time
    }
    return new Response(r.body.pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': type } }).blob();
  }

  async function open() {
    say('Getting everything ready…');
    let r = await ask('site.json', 'no-store');
    if (r.status >= 500 || r.status === 429) throw new Error(`site ${r.status}`);
    if (r.status === 401) { keep(null); return signIn('Sign in again to play.'); }
    // Storage answers "not found" for what you may not see, so that's all there is to go by.
    if (!r.ok) return say(`${session.email} isn’t on the list for this game. Ask whoever sent you here to add it.`, again(), other());
    const { files } = await r.json();
    const store = await caches.open(`play-${site}`).catch(() => null);
    const got = Object.fromEntries(Object.entries(files).map(([path, f]) => [path, file(f, store)]));
    let done = 0; const all = Object.values(got);
    all.forEach(p => p.then(() => { if (++done < all.length) says.textContent = `Getting everything ready… ${done} of ${all.length}`; }, () => { }));
    await Promise.all(all);

    // The game asks for its files as if they were next to this page.
    const real = window.fetch;
    window.fetch = (what, how) => {
      const { href, origin, pathname } = new URL(what?.url ?? what, location.href);
      const path = origin === location.origin || href.startsWith('blob:') ? Object.keys(got).find(p => decodeURI(pathname).endsWith(`/${p}`)) : null;
      return path ? got[path].then(b => new Response(b, { headers: { 'Content-Type': b.type } })) : real.call(window, what, how);
    };
    const s = document.createElement('script');
    s.src = URL.createObjectURL(await got[run]); s.onerror = offline;
    addEventListener('unhandledrejection', () => { if (document.getElementById('says')) say('Something went wrong while starting the game.', again()); });
    say('Starting…'); document.body.append(s);

    const now = new Set(Object.values(files).map(f => `/play/${site}/${f.name}`));
    for (const q of await store?.keys() ?? []) if (!now.has(new URL(q.url).pathname)) store.delete(q);
  }

  (async () => {
    // The smallest module that uses WebAssembly's garbage collection, which Kotlin needs.
    if (typeof WebAssembly !== 'object' || !WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 95, 1, 120, 0])))
      return say('This browser is too old for the game. Update it, or try the newest Chrome, Edge, Firefox or Safari.');
    // The address with ?signout signs you out on this device.
    if (new URLSearchParams(location.search).has('signout')) { await leave(); history.replaceState(null, '', location.pathname); }
    if (session) await renew();
    await (session ? open() : signIn('This one is for friends. Sign in with the Google account you were invited with.'));
  })().catch(offline);
})();
