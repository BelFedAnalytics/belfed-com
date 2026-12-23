// Dashboard feed state: what a member session loaded must not outlive it.
//
// The page script of dashboard.html is run here as is, against a small stand-in
// for the DOM, the auth library, fetch, timers, sessionStorage and page reloads.
// Two set-ups are used:
//   - "page only": the test calls the page's auth callbacks itself;
//   - "real scripts": the repository's belfed-auth.js and member-trade-history.js
//     run in the same page, on top of a stand-in for the auth library, so the
//     callbacks are fired by the real code (sign-out button, auth events).
// Rows are synthetic.
//
// Covered:
//   - a dashboard document belongs to one identity (nobody, or one user id).
//     When a member's page gets "nobody" or another member it is left at once,
//     in the auth event itself: hidden, wiped (rows, prices, the price note,
//     the totals copy, the history card and its window, answers still on the
//     way) and reloaded; a second time within a minute, or without
//     sessionStorage, it goes to the sign-in page instead. It is never cleaned
//     in place for the next visitor;
//   - the same member losing access after it was granted on this page: left;
//   - no reload loop: fresh pages without a session, with a session without
//     access, with a session with access, and a page that disagrees with the
//     server about access never reload on their own;
//   - the same member again (token refresh, repeated sign-in) drops nothing;
//   - signing in on a page that had no session loads the feed and the history
//     card, also after a long wait;
//   - a page restored from the back/forward cache is reloaded;
//   - shared-link and Telegram-cookie visitors get the feed again without a
//     session (closed trades + sign-in hint);
//   - retries and the attempt counter belong to one load; three failures show
//     the error alone; a session lookup or a request that never answers is cut
//     off after 15 s; message links never hold the table back;
//   - a late price answer or price error after sign-out writes nothing; with no
//     open rows prices are not requested.
//
// Run: node tests/dashboard-feed-state.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
const SCRIPT = (HTML.match(/<script>((?:(?!<\/script>)[\s\S])*async function init\((?:(?!<\/script>)[\s\S])*)<\/script>/) || [])[1];
const SHARED = (HTML.match(/ACCESS_TOKEN\s*=\s*'([^']+)'/) || [])[1];
const AUTH_JS = fs.readFileSync(path.join(ROOT, 'belfed-auth.js'), 'utf8');
const HISTORY_JS = fs.readFileSync(path.join(ROOT, 'member-trade-history.js'), 'utf8');

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('  ok   - ' + msg);
  else { console.error('  FAIL - ' + msg); failures++; }
}
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

const MEMBER = { access_token: 'member-session', user: { id: 'u1', user_metadata: {} } };
const OTHER = { access_token: 'other-session', user: { id: 'u2', user_metadata: {} } };
const OPEN = ['OPENAA', 'OPENBB'];          // open rows of member u1
const OPEN_OTHER = ['OTHRAA'];              // open rows of member u2
const SECRET = OPEN.concat(OPEN_OTHER, ['TAO']);
function csv(mode, tab, uid, extra) {
  const p = tab === 'crypto' ? 'C' : '';
  const ms = tab === 'crypto' ? 14 : 19;
  const today = new Date(); const dd = (n) => String(n).padStart(2, '0');
  const day = dd(today.getDate()) + '.' + dd(today.getMonth() + 1) + '.' + today.getFullYear();
  const mk = (n, t, st) => { const r = [String(n), t, 'Long', st, day, st === 'Closed' ? day : '', '100', '90', st === 'Closed' ? '110' : '', st === 'Closed' ? '1' : '', '']; while (r.length <= ms) r.push(''); r[ms] = 'Yes'; while (r.length < 27) r.push(''); return r; };
  const open = uid === 'u2' ? OPEN_OTHER : OPEN;
  const rows = [['Synthetic'], [], ['Number', 'Ticker', 'Direction', 'Status', 'Entry Date', 'Exit Date', 'Entry', 'Risk', 'Exit', 'Result', 'TVlink'],
    mk(1, p + 'DONEAA', 'Closed')].concat(open.map((t, i) => mk(2 + i, p + t, i ? 'Partially closed' : 'Open')), (extra || []).map((t, i) => mk(9 + i, t, 'Open')));
  const out = mode === 'full' ? rows : rows.filter((r, i) => i < 3 || r[3] === 'Closed');
  return out.map((r) => { const x = r.slice(); while (x.length < 27) x.push(''); return x.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(','); }).join('\n');
}
const POSITION = { id: 1, ticker: OPEN[0], direction: 'long', status: 'open', asset_class: 'stock', opened_at: '2026-09-01',
  events: [{ event_type: 'opened', triggered_at: '2026-09-01', message_id_ru: 2, message_id_en: 3 }], partial_closes: [] };

// One browser tab: its sessionStorage, its clock, the account state the auth
// library keeps between page loads, and the number of reloads asked for.
function newTab(session, status) {
  return { storage: new Map(), clock: 0, reloads: 0, replaced: null, acct: { session: session || null, status: status || 'active' }, noStorage: false };
}

function boot({ session, shared, telegram, real, tab, setup }) {
  tab = tab || newTab(session);
  const acct = tab.acct;
  const all = [];
  const mkEl = (id) => {
    const kids = {}; const e = {
      id, style: {}, textContent: '', innerHTML: '', value: '', dataset: {}, href: '', hidden: false, parentNode: null, children: [], cells: [],
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener() {}, insertAdjacentHTML() {}, setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, focus() {},
      appendChild(c) { if (c && typeof c === 'object') { c.parentNode = e; e.children.push(c); } return c; },
      removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) e.children.splice(i, 1); c.parentNode = null; return c; },
      // Elements made by scripts answer querySelector with a stable child, the
      // elements of the page itself keep answering "nothing found".
      querySelector(sel) { return id ? null : (kids[sel] || (kids[sel] = mkEl(''))); },
      querySelectorAll() { return []; }, closest() { return null; },
    };
    all.push(e); return e;
  };
  const els = {};
  const el = (id) => els[id] || (els[id] = mkEl(id));
  const timers = new Map(); let tid = 0; let now = 0;
  const st = { feed: [], held: [], feedMode: 'ok', prices: 'ok', priceCalls: 0, priceHeld: [], rpc: 'ok', rpcHeld: [], rpcCalls: [], links: [],
    history: 'ok', historyHeld: [], getSession: null, sessionCalls: 0, authDelay: 0, serverSays: null, extraOpen: [], docHandlers: {}, winHandlers: {}, authListeners: [] };
  const abortable = (signal, start) => new Promise((resolve, reject) => {
    if (signal) {
      if (signal.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }
    start(resolve);
  });
  if (setup) setup(st);
  const emit = (ev) => st.authListeners.slice().forEach((f) => f(ev, acct.session));
  const answer = (q) => {
    if (q.table === 'subscriptions') return { data: [], error: null };
    if (q.table === 'profiles') return { data: acct.session ? { id: acct.session.user.id, subscription_status: acct.status, telegram_id: '' } : null, error: null };
    return { data: null, error: null };
  };
  const chain = (q) => { const p = new Proxy(function () {}, { get: (_, k) => k === 'then' ? (ok, no) => (st.authDelay ? new Promise((r) => ctx.setTimeout(r, st.authDelay)) : Promise.resolve()).then(() => answer(q)).then(ok, no) : () => p }); return p; };
  const client = {
    auth: {
      getSession: () => { const how = st.getSession ? st.getSession(st.sessionCalls++, now) : 'ok'; return how === 'hang' ? new Promise(() => {}) : how === 'error' ? Promise.resolve({ data: { session: null }, error: { message: 'lookup failed' } }) : Promise.resolve({ data: { session: acct.session }, error: null }); },
      onAuthStateChange: (f) => { st.authListeners.push(f); return { data: { subscription: { unsubscribe() {} } } }; },
      signOut: () => { acct.session = null; emit('SIGNED_OUT'); return Promise.resolve({ error: null }); },
      setSession: () => Promise.resolve({ data: { session: acct.session }, error: null }),
    },
    rpc: (name) => new Promise((resolve) => {
      st.rpcCalls.push(name);
      const member = !!acct.session && acct.status === 'active';
      if (name === 'member_position_history') {
        const send = () => resolve(member ? { data: { positions: [JSON.parse(JSON.stringify(POSITION))] }, error: null } : { data: null, error: { message: 'no access' } });
        if (st.history === 'hold') st.historyHeld.push(send); else send();
        return;
      }
      if (name !== 'get_open_position_links') return resolve({ data: name === 'member_closed_position_index' ? [] : null, error: null });
      const send = () => resolve({ data: st.links, error: null });
      if (st.rpc === 'hang') return; if (st.rpc === 'hold') st.rpcHeld.push(send); else send();
    }),
    from: (t) => chain({ table: t }),
    functions: { invoke: () => Promise.resolve({ data: { urls: {} }, error: null }) },
  };
  class PageDate extends Date { static now() { return Date.now() + tab.clock; } }
  const storage = {
    getItem: (k) => { if (tab.noStorage) throw new Error('denied'); return tab.storage.has(k) ? tab.storage.get(k) : null; },
    setItem: (k, v) => { if (tab.noStorage) throw new Error('denied'); tab.storage.set(k, String(v)); },
    removeItem: (k) => { tab.storage.delete(k); },
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    URL, URLSearchParams, AbortController, Promise, Date: PageDate, JSON, Math, Set, Map, Object, Array, String, Number, Error, encodeURIComponent, decodeURIComponent, isNaN, isFinite, parseFloat, parseInt, Intl,
    navigator: { userAgent: '' }, sessionStorage: storage,
    location: { search: shared ? '?access=' + encodeURIComponent(SHARED) : '', hash: '', hostname: 'example.test', href: 'https://example.test/dashboard.html', reload() { tab.reloads++; st.reloaded = true; }, replace(u) { tab.replaced = u; st.replaced = u; } },
    document: { getElementById: el, querySelectorAll: () => [], querySelector: () => null, createElement: () => mkEl(''), body: el('body'), head: el('head'),
      documentElement: { getAttribute: () => 'en', style: {} }, readyState: 'complete', visibilityState: 'visible', activeElement: null,
      addEventListener(type, fn) { (st.docHandlers[type] = st.docHandlers[type] || []).push(fn); } },
    addEventListener(type, fn) { (st.winHandlers[type] = st.winHandlers[type] || []).push(fn); },
    setTimeout: (fn, ms) => { timers.set(++tid, { fn, at: now + (ms || 0) }); return tid; },
    clearTimeout: (id) => { timers.delete(id); },
    fetch: (url, opts) => {
      opts = opts || {};
      if (String(url).indexOf('/functions/v1/auth-verify') >= 0) {
        return Promise.resolve(telegram
          ? new Response(JSON.stringify({ ok: true, tg_id: 1, lang: 'en' }), { status: 200 })
          : new Response(JSON.stringify({ ok: false }), { status: 401 }));
      }
      if (String(url).indexOf('/functions/v1/trades-feed') >= 0) {
        const auth = (opts.headers || {}).Authorization || '';
        const who = auth === 'Bearer ' + MEMBER.access_token ? 'u1' : auth === 'Bearer ' + OTHER.access_token ? 'u2' : null;
        // The server decides on its own; serverSays overrides it for a scenario.
        const mode = st.serverSays || (who && (acct.status === 'active' || !real) ? 'full' : 'public');
        const tabKey = /gid=1219794768/.test(url) ? 'crypto' : 'equities';
        const call = { tab: tabKey, mode, who, apikey: (opts.headers || {}).apikey || '', signal: opts.signal };
        st.feed.push(call);
        const how = typeof st.feedMode === 'function' ? st.feedMode(call, st.feed.length - 1) : st.feedMode;
        const good = () => new Response(csv(mode, tabKey, who, st.extraOpen), { status: 200, headers: { 'x-trades-feed-mode': mode } });
        return abortable(opts.signal, (resolve) => {
          if (how === 'fail') return resolve(new Response('{"error":"feed_unavailable"}', { status: 502 }));
          if (how === 'hang') return;
          if (how === 'hold') return st.held.push(() => resolve(good()));
          resolve(good());
        });
      }
      // Price services answer only for the tickers they were asked about.
      st.priceCalls++;
      const asked = decodeURIComponent(String(url).split('?')[1] || '').replace(/^[a-z]+=/, '').split(',');
      const quotes = {};
      asked.forEach((t) => { if (t === OPEN[0] || t === 'C' + OPEN[0]) quotes[t] = { price: 123 }; });
      const body = JSON.stringify(quotes);
      return new Promise((resolve, reject) => {
        const send = () => resolve(new Response(body, { status: 200 }));
        if (st.prices === 'hold') st.priceHeld.push({ send, fail: () => reject(new Error('network down')), http500: () => resolve(new Response('{}', { status: 500 })) });
        else send();
      });
    },
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.event = { target: el('tabBtn') };
  vm.createContext(ctx);
  if (real) {
    // Same order as in the page: the auth script, the page script, then the
    // deferred history script.
    ctx.supabase = { createClient: () => client };
    vm.runInContext(AUTH_JS, ctx, { filename: 'belfed-auth.js' });
  } else {
    ctx.SUPABASE_KEY = 'publishable-key'; ctx.currentProfile = null; ctx.supaClient = client;
  }
  vm.runInContext(SCRIPT, ctx, { filename: 'dashboard.html<script>' });
  if (real) vm.runInContext(HISTORY_JS, ctx, { filename: 'member-trade-history.js' });
  const run = (code) => vm.runInContext(code, ctx);
  const has = (e) => SECRET.some((t) => (e.innerHTML + ' ' + e.textContent).indexOf(t) >= 0);
  return {
    ctx, st, el, run, tab, emit,
    // Advance the fake clock and run the timers that became due.
    tick: async (ms) => {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
        if (!next) break;
        now = next.t.at; timers.delete(next.id); next.t.fn(); await flush();
      }
      now = end; await flush();
    },
    fireDoc: (type, ev) => (st.docHandlers[type] || []).forEach((f) => f(ev)),
    fireWin: (type, ev) => (st.winHandlers[type] || []).forEach((f) => f(ev)),
    // The history card window, if a script has put one into the page.
    overlay: () => el('body').children.filter((c) => c.className === 'mth-overlay')[0] || null,
    state: () => ({
      trades: run('allTrades.length'), open: run("allTrades.filter(function(t){return t.status!=='closed';}).length"),
      prices: run('Object.keys(livePrices).length'), member: !!ctx._memberAccess, feedPublic: ctx._feedPublic, retry: !!ctx._feedRetry,
      uid: ctx._pageUid, hidden: ctx.document.documentElement.style.display === 'none', leaving: !!ctx._leaving, totals: ctx._bfdTrades, history: !!(ctx.__BFD_MTH__ && ctx.__BFD_MTH__.hasData()),
      leak: all.filter(has).length,
      openHtml: el('openBody').innerHTML, note: el('priceNote').textContent, errorText: el('errorBox').textContent,
      login: el('loginScreen').style.display, dash: el('dashboardContainer').style.display, expired: el('expiredScreen').style.display,
      main: el('mainContent').style.display, error: el('errorBox').style.display, loading: el('loadingIndicator').style.display,
    }),
  };
}
const HINT = /Open trades are available to members after sign-in\./;
const signIn = async (d) => { d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: true }); await flush(); await d.tick(0); };
// Lets a real-scripts page finish its first load (auth check, feed, history).
const settle = async (d) => { await flush(); await d.tick(0); await flush(); };
// What the browser does after location.reload(): the same tab loads the page
// again. Repeats while pages keep asking for a reload; returns the last page.
// (After location.replace() the tab shows another document: nothing to follow.)
async function follow(d, opts) {
  let pages = 0;
  while (d.st.reloaded && pages < 6) { pages++; d = boot(Object.assign({}, opts, { tab: d.tab })); await settle(d); }
  d.pages = pages; return d;
}
const openHistoryCard = (d) => {
  const btn = { getAttribute: () => '1', focus() {} };
  d.fireDoc('click', { target: { closest: (sel) => (sel === '.mth-btn' ? btn : null) }, preventDefault() {} });
};

(async () => {
  assert(!!SCRIPT && !!SHARED, 'page script found');

  // ------------------------------------------------------------ page only ---
  console.log('member signs out (page only)');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    const a = d.state();
    assert(a.member && a.open === 2 && a.feedPublic === false && a.leak > 0 && a.prices > 0 && a.note !== "", 'member sees open rows (full mode, session and publishable key sent)');
    assert(d.st.feed.length === 1 && d.st.feed[0].mode === 'full' && d.st.feed[0].apikey === 'publishable-key', 'one feed request with the session');
    assert(a.uid === 'u1' && !a.hidden && Array.isArray(a.totals) && a.totals.length === 1 && a.totals.every((t) => t.status === 'closed'), 'the page belongs to the member; the totals copy keeps closed trades only');
    d.tab.acct.session = null; d.ctx.onAuthSignedOut(); d.ctx.onAuthSignedOut();
    const b = d.state();   // read before any await: leaving is synchronous
    assert(b.hidden && b.leaving && !b.member, 'the document is hidden at once, member flag cleared');
    assert(b.trades === 0 && b.prices === 0 && b.note === '' && b.totals === null, 'trades, prices, the price note and the totals copy wiped at once');
    assert(b.leak === 0, 'no open ticker left in any element');
    assert(d.tab.reloads === 1 && d.tab.replaced === null, 'the page is reloaded, once (two sign-out callbacks)');
    await flush(); await d.tick(5000);
    assert(d.st.feed.length === 1 && d.state().trades === 0, 'the old page asks for nothing more');
    const n = await follow(d, {}); n.ctx.onAuthSignedOut(); await settle(n);
    const c = n.state();
    assert(c.login === 'flex' && c.dash === 'none' && !c.hidden && d.tab.reloads === 1 && n.st.feed.length === 0, 'fresh page: login screen, no further reload, feed not requested');
  }

  console.log('the page learns of the change itself (its own auth subscriber, no callback from the auth script)');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = null; d.emit('SIGNED_OUT');
    const b = d.state();
    assert(b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null && d.tab.reloads === 1, 'SIGNED_OUT event: hidden, wiped and reloaded inside the event');
  }
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = OTHER; d.emit('SIGNED_IN');
    const b = d.state();
    assert(b.hidden && b.trades === 0 && b.leak === 0 && d.tab.reloads === 1 && d.st.feed.length === 1, 'SIGNED_IN of another member: left inside the event, nothing loaded into the old page');
  }
  {
    // The session disappears without any event; the next load notices it.
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = null; d.run("switchTab('crypto')"); await flush();
    const b = d.state();
    assert(b.hidden && b.trades === 0 && b.leak === 0 && d.tab.reloads === 1 && d.st.feed.length === 1, 'session gone silently: the next load leaves the page instead of asking for the public feed');
  }

  console.log('shared-link visitor who was signed in signs out (page only)');
  {
    const d = boot({ session: MEMBER, shared: true }); await flush(); await signIn(d);
    assert(d.state().open === 2, 'open rows shown while signed in');
    d.tab.acct.session = null; d.ctx.onAuthSignedOut(); d.ctx.onAuthSignedOut();
    const b = d.state();
    assert(b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null && d.tab.reloads === 1, 'hidden and wiped at once, one reload');
    const n = await follow(d, { shared: true }); n.ctx.onAuthSignedOut(); await settle(n);
    const c = n.state();
    assert(n.st.feed.length === 1 && n.st.feed[0].mode === 'public' && n.st.feed[0].apikey === '', 'fresh page: exactly one request, without session');
    assert(c.dash === 'block' && c.main === 'block' && c.login !== 'flex' && !c.hidden, 'dashboard on screen');
    assert(c.open === 0 && c.leak === 0 && c.prices === 0 && c.feedPublic === true && HINT.test(c.openHtml), 'closed trades only, no prices, sign-in hint in the open block');
    assert(!c.member && c.error === 'none' && d.tab.reloads === 1, 'member flag cleared, no error, no further reload');
  }

  console.log('shared-link visitor without a session');
  {
    const d = boot({ shared: true }); await flush(); d.ctx.onAuthSignedOut(); await flush(); await d.tick(0);
    const b = d.state();
    assert(d.st.feed.length === 1 && d.st.feed[0].mode === 'public', 'a single public request (the signed-out callback does not repeat it)');
    assert(b.main === 'block' && HINT.test(b.openHtml) && b.open === 0, 'hint shown, no open rows');
    assert(d.tab.reloads === 0 && d.tab.replaced === null && b.uid === null && !b.hidden, 'the page stays: nobody was on it');
    assert(d.st.priceCalls === 0 && b.note === '', 'no open rows: prices are not requested, the price note stays empty');
    assert(d.st.rpcCalls.indexOf('get_open_position_links') < 0, 'no open rows: message links are not requested');
  }
  console.log('Telegram-cookie visitor');
  {
    const d = boot({ telegram: true }); await flush(); await d.tick(0);
    const a = d.state();
    assert(d.st.feed.length === 1 && d.st.feed[0].mode === 'public' && a.open === 0 && a.leak === 0 && HINT.test(a.openHtml), 'no session: one public request, hint, no open rows');
    d.ctx.onAuthSignedOut(); await flush(); await d.tick(0);
    assert(d.tab.reloads === 0 && d.tab.replaced === null && d.st.feed.length === 1 && !d.state().hidden, 'the signed-out callback neither leaves the page nor repeats the request');
  }
  {
    const d = boot({ session: MEMBER, telegram: true }); await flush(); await signIn(d);
    assert(d.state().open === 2 && d.state().leak > 0, 'signed in: open rows shown');
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    const b = d.state();
    assert(b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null && d.tab.reloads === 1, 'after sign-out: hidden and wiped at once, one reload');
    const n = await follow(d, { telegram: true }); n.ctx.onAuthSignedOut(); await settle(n);
    const c = n.state();
    assert(n.st.feed.length === 1 && n.st.feed[0].mode === 'public', 'fresh page: one request without session');
    assert(c.dash === 'block' && c.login === 'none' && c.open === 0 && c.leak === 0 && c.prices === 0 && HINT.test(c.openHtml) && d.tab.reloads === 1, 'dashboard stays, closed trades only, hint, no open ticker, no further reload');
  }
  console.log('sign-out while the first member load is still on its way');
  {
    const d = boot({ session: MEMBER }); d.st.feedMode = 'hold';
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: true }); await flush();
    assert(d.st.held.length === 1 && d.st.feed[0].mode === 'full' && d.state().trades === 0, 'the first full-mode request is in flight, nothing on screen yet');
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    assert(d.state().hidden && d.tab.reloads === 1, 'the page is left all the same: it belonged to the member');
    await flush();
    assert(d.st.feed[0].signal && d.st.feed[0].signal.aborted, 'the request is cancelled');
    d.st.held.forEach((f) => f()); await flush(); await d.tick(5000);
    const b = d.state();
    assert(b.trades === 0 && b.leak === 0 && b.error === 'none' && d.tab.reloads === 1 && d.st.feed.length === 1, 'late feed answer ignored');
  }

  console.log('answers that arrive after sign-out');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.st.feedMode = 'hold'; d.run("switchTab('crypto')"); await flush();
    assert(d.st.held.length === 1 && d.st.feed[1].mode === 'full', 'a full-mode request is in flight');
    d.tab.acct.session = null; d.ctx.onAuthSignedOut(); await flush();
    assert(d.st.feed[1].signal && d.st.feed[1].signal.aborted, 'the request is cancelled');
    d.st.held.forEach((f) => f()); await flush(); await d.tick(5000);
    const b = d.state();
    assert(b.trades === 0 && b.leak === 0 && b.totals === null && b.error === 'none' && d.tab.reloads === 1, 'late feed answer ignored');
  }
  for (const [tabName, how, label] of [['equities', 'send', 'late price answer'], ['equities', 'fail', 'late price error'], ['equities', 'http500', 'late price HTTP error'],
    ['crypto', 'send', 'late crypto price answer'], ['crypto', 'fail', 'late crypto price error'], ['crypto', 'http500', 'late crypto price HTTP error']]) {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.st.prices = 'hold';
    if (tabName === 'crypto') { d.run("switchTab('crypto')"); await flush(); await d.tick(0); } else { d.run('init()'); await flush(); await d.tick(0); }
    const waiting = d.st.priceHeld.length;
    d.tab.acct.session = null; d.ctx.onAuthSignedOut(); await flush();
    d.st.priceHeld.forEach((p) => p[how]()); await flush(); await d.tick(0);
    const b = d.state();
    assert(waiting === 1 && b.prices === 0 && b.note === '' && b.leak === 0, label + ' after sign-out ignored (' + tabName + ': no prices, no note, no rows)');
  }
  {
    // Equities: a ticker the first service does not know goes to the second one.
    const d = boot({ session: MEMBER }); d.st.extraOpen = ['TAO']; await signIn(d);
    d.st.prices = 'hold'; d.run('init()'); await flush(); await d.tick(0);
    d.st.priceHeld.splice(0).forEach((p) => p.send()); await flush();
    const second = d.st.priceHeld.length;
    d.tab.acct.session = null; d.ctx.onAuthSignedOut(); await flush();
    d.st.priceHeld.forEach((p) => p.fail()); await flush(); await d.tick(0);
    assert(second === 1 && d.state().note === '' && d.state().prices === 0, 'late error of the second price service after sign-out ignored');
  }

  console.log('message links never hold the table back');
  {
    const d = boot({ session: MEMBER }); d.st.rpc = 'hang';
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: true }); await flush();
    const a = d.state();
    assert(a.main === 'block' && a.open === 2 && a.leak > 0 && a.error === 'none' && a.loading === 'none', 'links never answer: the table is on screen straight away');
    await d.tick(60000);
    assert(d.state().main === 'block' && d.state().error === 'none' && d.st.feed.length === 1, 'and stays there, no error, no repeated request');
  }
  {
    const d = boot({ session: MEMBER }); d.st.rpc = 'hold';
    d.st.links = [{ asset_class: 'stock', ticker: OPEN[0], direction: 'Long', opened_at: new Date().toISOString(), message_id_ru: 77, message_id_en: 78 }];
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: true }); await flush();
    assert(d.st.rpcHeld.length === 1 && d.state().main === 'block' && !/\/7[78]"/.test(d.state().openHtml), 'table drawn while the links are still loading');
    d.st.rpcHeld.forEach((f) => f()); await flush();
    assert(/\/7[78]"/.test(d.state().openHtml), 'when the links arrive the open rows are drawn again with them');
  }
  {
    const d = boot({ session: MEMBER }); d.st.rpc = 'hold';
    d.st.links = [{ asset_class: 'stock', ticker: OPEN[0], direction: 'Long', opened_at: new Date().toISOString(), message_id_ru: 77, message_id_en: 78 }];
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: true }); await flush();
    d.tab.acct.session = null; d.ctx.onAuthSignedOut(); await flush();
    d.st.rpcHeld.forEach((f) => f()); await flush(); await d.tick(5000);
    const b = d.state();
    assert(b.trades === 0 && b.prices === 0 && b.leak === 0 && b.main === 'none' && b.hidden && d.tab.reloads === 1, 'sign-out while the links load: nothing is kept or drawn');
  }

  console.log('access refused');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: false });
    const b = d.state();
    assert(b.hidden && !b.member && b.trades === 0 && b.prices === 0 && b.leak === 0 && b.totals === null && d.tab.reloads === 1, 'access was granted on this page and is gone: hidden, wiped, one reload');
    const n = await follow(d, {}); n.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: false }); await settle(n);
    const c = n.state();
    assert(c.expired === 'flex' && c.dash === 'none' && !c.hidden && d.tab.reloads === 1 && d.tab.replaced === null && n.st.feed.length === 0, 'fresh page: "access ended" screen, the page stays');
  }
  {
    const d = boot({ session: MEMBER }); d.st.serverSays = 'public';
    // The server answers in public mode although the page considers the visitor a member.
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: true }); await flush(); await d.tick(5000);
    const b = d.state();
    assert(d.st.feed.length === 3 && b.error === 'block' && b.main === 'none' && b.trades === 0, 'closed-only answer for a member is an error after 3 attempts, never "no open trades"');
  }
  {
    // "No access" on the shared link, then sign-out: the visitor gets the public view.
    const d = boot({ session: MEMBER, shared: true }); d.st.serverSays = 'public'; await flush(); await d.tick(0);
    d.ctx.onAuthReady({ id: 'u1' }, MEMBER, { access: false }); await flush();
    assert(d.state().expired === 'flex' && d.tab.reloads === 0 && !d.state().hidden, 'first check on a fresh page: "access ended" screen, the page stays');
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    assert(d.state().hidden && d.tab.reloads === 1, 'sign-out: the page is left');
    const n = await follow(d, { shared: true }); n.ctx.onAuthSignedOut(); await settle(n);
    const b = n.state();
    assert(b.expired !== 'flex' && b.dash === 'block' && b.main === 'block' && HINT.test(b.openHtml) && d.tab.reloads === 1, 'fresh page: dashboard in public mode with the hint');
  }

  console.log('another member without a sign-out');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = OTHER; d.ctx.onAuthReady({ id: 'u2' }, OTHER, { access: true });
    const b = d.state();
    assert(b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null && b.prices === 0 && b.note === '', 'rows of the first member are gone at once');
    assert(d.tab.reloads === 1 && d.st.feed.length === 1, 'the page is reloaded instead of loading the second member into it');
    const n = await follow(d, {}); n.ctx.onAuthReady({ id: 'u2' }, OTHER, { access: true }); await settle(n);
    const c = n.state();
    assert(n.st.feed.length === 1 && n.st.feed[0].who === 'u2' && c.open === 1 && new RegExp(OPEN_OTHER[0]).test(c.openHtml) && !new RegExp(OPEN[0]).test(c.openHtml), 'fresh page shows the second member only');
    assert(d.tab.reloads === 1, 'no further reload');
  }

  console.log('the same member again (token refresh, tab focus)');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.st.feedMode = 'hold';
    d.emit('TOKEN_REFRESHED'); d.emit('SIGNED_IN');
    d.ctx.onAuthReady({ id: 'u1' }, Object.assign({}, MEMBER), { access: true }); await flush();
    const b = d.state();
    assert(d.tab.reloads === 0 && d.tab.replaced === null && !b.hidden && b.open === 2 && b.leak > 0 && b.member && Array.isArray(b.totals) && b.main === 'block', 'nothing dropped, the page stays');
  }

  console.log('leaving twice within a minute; no sessionStorage');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    const n = await follow(d, {}); n.tab.acct.session = MEMBER; await signIn(n);
    assert(n.state().open === 2 && n.state().uid === 'u1', 'fresh page, signed in again: member view');
    n.tab.acct.session = null; n.ctx.onAuthSignedOut();
    const b = n.state();
    assert(d.tab.reloads === 1 && d.tab.replaced === '/members.html', 'second change within a minute: no second reload, the tab goes to the sign-in page');
    assert(b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null, 'and the document is hidden and wiped meanwhile');
    await flush(); await n.tick(40000);
    assert(n.st.feed.length === 1 && n.state().hidden && n.state().trades === 0, 'the left document asks for nothing and shows nothing afterwards');
  }
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    const n = await follow(d, {}); n.tab.acct.session = MEMBER; await signIn(n); n.tab.clock += 61000;
    n.tab.acct.session = null; n.ctx.onAuthSignedOut();
    assert(d.tab.reloads === 2 && d.tab.replaced === null && n.state().hidden && n.state().trades === 0, 'a minute later a sign-out reloads the page again');
  }
  {
    const tab = newTab(MEMBER); tab.noStorage = true;
    const d = boot({ session: MEMBER, tab }); await signIn(d);
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    const b = d.state();
    assert(tab.reloads === 0 && tab.replaced === '/members.html' && b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null, 'sessionStorage unavailable: the tab goes to the sign-in page, the document is not kept');
  }

  console.log('page restored from the back/forward cache');
  {
    const d = boot({ session: MEMBER }); await signIn(d);
    d.fireWin('pageshow', { persisted: false });
    assert(d.tab.reloads === 0 && d.state().open === 2 && !d.state().hidden, 'ordinary page show: nothing happens');
    d.fireWin('pageshow', { persisted: true });
    const b = d.state();
    assert(d.tab.reloads === 1 && b.hidden && b.trades === 0 && b.leak === 0 && b.totals === null, 'restored member page: hidden, wiped and reloaded');
  }
  {
    // No limiter here: a reload a moment ago does not stop this one.
    const d = boot({ session: MEMBER }); await signIn(d);
    d.tab.acct.session = null; d.ctx.onAuthSignedOut();
    const n = await follow(d, { shared: true });
    n.fireWin('pageshow', { persisted: true });
    assert(d.tab.reloads === 2 && d.tab.replaced === null && n.state().hidden, 'restored page right after a reload: reloaded again, whatever it showed');
  }

  console.log('retries belong to one load');
  {
    const d = boot({ shared: true }); await flush(); await d.tick(0);
    d.st.feedMode = (c) => c.tab === 'equities' ? 'fail' : 'ok';
    d.run("switchTab('crypto')"); await flush();
    d.run("switchTab('equities')"); await flush();
    assert(d.state().retry && d.state().error === 'none', 'failed load schedules a retry and shows no error yet');
    const n = d.st.feed.length;
    d.run("switchTab('crypto')"); await flush(); await d.tick(10000);
    const after = d.st.feed.slice(n); const b = d.state();
    assert(after.length === 1 && after[0].tab === 'crypto', 'the old retry does not fire after the new tab loaded');
    assert(b.main === 'block' && b.error === 'none' && !b.retry && b.trades === 1, 'new tab on screen, no error');
  }
  {
    const d = boot({ shared: true }); await flush(); await d.tick(0);
    assert(d.state().main === 'block' && Array.isArray(d.state().totals), 'first load ok');
    d.st.feedMode = 'fail'; let n = d.st.feed.length;
    d.run('init()'); await flush(); await d.tick(1500);
    assert(d.state().error === 'none', 'no error while retrying');
    await d.tick(10000);
    let b = d.state();
    assert(d.st.feed.length - n === 3, 'three attempts, then stop');
    assert(b.error === 'block' && b.main === 'none' && b.loading === 'none' && b.trades === 0 && b.totals === null, 'error shown alone, rows and totals of the earlier load dropped');
    let left = 2; d.st.feedMode = () => (left-- > 0 ? 'fail' : 'ok'); n = d.st.feed.length;
    d.run("switchTab('crypto')"); await flush(); await d.tick(10000);
    b = d.state();
    assert(d.st.feed.length - n === 3 && b.main === 'block' && b.error === 'none', 'the next load has its own three attempts and recovers');
  }

  console.log('request timeout');
  {
    const d = boot({ shared: true }); d.st.feedMode = (c, i) => i === 0 ? 'hang' : 'ok'; await flush();
    await d.tick(14000);
    assert(d.st.feed.length === 1 && !d.st.feed[0].signal.aborted, 'still waiting at 14 s');
    await d.tick(1000);
    assert(d.st.feed[0].signal.aborted, 'cut off at 15 s');
    await d.tick(1500);
    assert(d.st.feed.length === 2 && d.state().main === 'block' && d.state().error === 'none', 'retried and recovered');
  }
  {
    // The session lookup itself never answers (every lookup made in the first second).
    const d = boot({ shared: true, setup: (st) => { st.getSession = (n, t) => t < 1000 ? 'hang' : 'ok'; } }); await flush();
    await d.tick(14999);
    assert(d.st.feed.length === 0 && d.state().error !== 'block' && !d.state().retry, 'session lookup hangs: still waiting just before 15 s');
    await d.tick(1);
    assert(d.state().retry && d.st.feed.length === 0, 'cut off at 15 s, a retry is scheduled');
    await d.tick(1500);
    assert(d.st.feed.length === 1 && d.state().main === 'block' && d.state().error === 'none', 'retried and recovered: table on screen 16.5 s after the start');
  }
  {
    const d = boot({ shared: true, setup: (st) => { st.getSession = () => 'hang'; } }); await flush();
    await d.tick(47999);
    assert(d.state().error !== 'block' && d.state().loading !== 'none', 'session lookup never answers: third attempt still running just before 48 s');
    await d.tick(1);
    const b = d.state();
    assert(b.error === 'block' && /timeout/.test(b.errorText) && b.main === 'none' && b.loading === 'none' && d.st.feed.length === 0 && !b.retry, 'error shown after three attempts (48 s), nothing left pending');
  }

  // --------------------------------------------------------- real scripts ---
  const historyAsked = (d) => d.st.rpcCalls.filter((n) => n === 'member_position_history').length;

  console.log('real belfed-auth.js and member-trade-history.js: member signs out');
  {
    const d = boot({ real: true, session: MEMBER }); await settle(d);
    const a = d.state();
    assert(a.member && a.open === 2 && a.uid === 'u1' && a.history && a.dash === 'block', 'member page loaded by the real auth script; the history card has its data');
    assert(Array.isArray(a.totals) && a.totals.length === 1 && a.totals.every((t) => t.status === 'closed'), 'the totals copy keeps closed trades only');
    openHistoryCard(d);
    const ov = d.overlay();
    assert(!!ov && ov.hidden === false && ov.parentNode === d.el('body') && d.el('body').style.overflow === 'hidden' && d.state().leak > a.leak, 'history card window is open with the position in it');
    const asked = historyAsked(d);
    const done = d.ctx.handleLogout(); await flush(); await done;
    const b = d.state();
    assert(d.tab.reloads === 1 && d.tab.replaced === null && b.hidden, 'sign-out button: hidden, one reload (the auth event and the button both report it)');
    assert(b.trades === 0 && b.prices === 0 && b.note === '' && b.totals === null && !b.member, 'rows, prices, note, totals copy and flags wiped');
    assert(d.overlay() === null && ov.parentNode === null && ov.hidden === true && d.el('body').style.overflow === '' && !b.history && b.leak === 0, 'history window closed and taken out of the page, its content and data gone');
    openHistoryCard(d); await flush();
    assert(d.state().leak === 0, 'a click on a leftover button shows nothing of the old session');
    await d.tick(40000);
    assert(historyAsked(d) === asked && d.st.feed.length === 1, 'the left document asks for neither the history nor the feed again');
    const n = await follow(d, { real: true }); await n.tick(40000);
    const c = n.state();
    assert(n.pages === 1 && d.tab.reloads === 1 && c.login === 'flex' && c.dash === 'none' && !c.hidden && n.st.feed.length === 0 && !c.history && c.leak === 0, 'fresh page: login screen, nothing requested, no further reload');
  }

  console.log('real scripts: history and feed answers that arrive after sign-out');
  {
    const d = boot({ real: true, session: MEMBER }); d.st.history = 'hold'; d.st.feedMode = 'hold'; await settle(d);
    assert(d.st.historyHeld.length === 1 && d.st.held.length === 1 && !d.state().history && d.state().trades === 0, 'history and feed requests are in flight, nothing shown yet');
    const done = d.ctx.handleLogout(); await flush(); await done;
    assert(d.state().hidden && d.tab.reloads === 1, 'the page is left');
    d.st.historyHeld.forEach((f) => f()); d.st.held.forEach((f) => f()); await flush(); await d.tick(40000);
    const b = d.state();
    assert(!b.history && b.trades === 0 && b.leak === 0 && d.tab.reloads === 1, 'late answers dropped');
  }
  {
    // Shared link: the feed is on screen, the history request still on its way.
    const d = boot({ real: true, shared: true, session: MEMBER }); d.st.history = 'hold'; await settle(d);
    assert(d.st.historyHeld.length === 1 && d.state().open === 2 && !d.state().history, 'shared link, signed in: open rows on screen, history request in flight');
    const fed = d.st.feed.length;
    const done = d.ctx.handleLogout(); await flush(); await done;
    assert(d.state().hidden && d.tab.reloads === 1 && d.state().leak === 0, 'sign-out: the document is left, not turned into the public view');
    d.st.historyHeld.forEach((f) => f()); await flush(); await d.tick(40000);
    const b = d.state();
    assert(!b.history && b.leak === 0 && d.st.feed.length === fed && d.st.feed.every((c) => c.who === 'u1') && historyAsked(d) === 1, 'the late history answer is not accepted, the left document asks for nothing');
    const n = await follow(d, { real: true, shared: true }); await n.tick(40000);
    const c = n.state();
    assert(n.pages === 1 && c.main === 'block' && HINT.test(c.openHtml) && c.open === 0 && !c.history && c.leak === 0 && n.st.feed.length === 1 && n.st.feed[0].mode === 'public', 'fresh page: public view with the hint, one request without session');
  }

  console.log('real scripts: session lost, access ended, another member');
  {
    const d = boot({ real: true, session: MEMBER }); await settle(d);
    d.tab.acct.session = null; d.emit('SIGNED_OUT');
    const b = d.state();
    assert(d.tab.reloads === 1 && b.hidden && b.trades === 0 && b.totals === null && !b.history && b.leak === 0, 'session lost (auth event): hidden and wiped inside the event, one reload');
  }
  {
    const d = boot({ real: true, session: MEMBER }); await settle(d);
    d.tab.acct.status = 'expired'; d.emit('SIGNED_IN'); await flush();
    const b = d.state();
    assert(d.tab.reloads === 1 && b.hidden && b.trades === 0 && b.totals === null && !b.history && b.leak === 0, 'the same member loses access after it was granted here: the document is left');
    const n = await follow(d, { real: true }); await n.tick(40000);
    const c = n.state();
    assert(n.pages === 1 && d.tab.reloads === 1 && d.tab.replaced === null && c.expired === 'flex' && c.dash === 'none' && !c.hidden && !c.history && c.leak === 0 && n.st.feed.length === 0, 'fresh page: "access ended" screen, the page stays');
  }
  {
    const d = boot({ real: true, session: MEMBER }); await settle(d);
    openHistoryCard(d);
    d.st.authDelay = 2000;                       // the profile check of the new member takes 2 s
    d.tab.acct.session = OTHER; d.emit('SIGNED_IN');
    const b = d.state();                         // inside the event, long before the profile answer
    assert(b.hidden && d.tab.reloads === 1, 'another member: the document is hidden and left inside the SIGNED_IN event');
    assert(b.trades === 0 && b.totals === null && b.leak === 0 && !b.history && d.overlay() === null, 'no row of the first member in any element, card window gone, before the profile check answered');
    await d.tick(5000);
    assert(d.st.feed.every((c) => c.who === 'u1') && d.state().trades === 0 && d.state().leak === 0 && d.tab.reloads === 1, 'the profile answer changes nothing: the old document loads nothing for the new member');
    const n = await follow(d, { real: true });
    const c = n.state();
    assert(n.pages === 1 && d.tab.reloads === 1 && n.st.feed.length === 1 && n.st.feed[0].who === 'u2' && c.open === 1 && new RegExp(OPEN_OTHER[0]).test(c.openHtml) && !new RegExp(OPEN[0]).test(c.openHtml), 'fresh page shows the second member only, no further reload');
  }

  console.log('real scripts: the same member again');
  {
    const d = boot({ real: true, session: MEMBER }); await settle(d);
    openHistoryCard(d);
    d.emit('TOKEN_REFRESHED'); d.emit('SIGNED_IN'); await settle(d);
    const b = d.state();
    assert(d.tab.reloads === 0 && d.tab.replaced === null && !b.hidden && b.open === 2 && b.member && b.history && Array.isArray(b.totals) && !!d.overlay() && d.overlay().hidden === false, 'token refresh and repeated sign-in event: nothing dropped, card stays open, the page stays');
  }

  console.log('real scripts: signing in on a page that had no session');
  {
    const d = boot({ real: true }); await settle(d); await d.tick(40000);
    assert(d.state().login === 'flex' && d.state().uid === null && historyAsked(d) === 0, 'no session for 40 s: login screen, the history card gave up waiting');
    d.tab.acct.session = MEMBER; d.emit('SIGNED_IN'); await settle(d); await d.tick(1000);
    const b = d.state();
    assert(d.tab.reloads === 0 && d.tab.replaced === null && !b.hidden && b.uid === 'u1', 'sign-in: the page stays and now belongs to the member');
    assert(d.st.feed.length === 1 && d.st.feed[0].who === 'u1' && b.open === 2 && b.main === 'block', 'the feed is loaded with the session');
    assert(b.history && historyAsked(d) === 1, 'the history card starts over and gets its data');
  }
  {
    const d = boot({ real: true, shared: true }); await settle(d); await d.tick(40000);
    assert(d.st.feed.length === 1 && d.st.feed[0].mode === 'public' && HINT.test(d.state().openHtml), 'shared link, no session for 40 s: public view');
    d.tab.acct.session = MEMBER; d.emit('SIGNED_IN'); await settle(d); await d.tick(1000);
    const b = d.state();
    assert(d.tab.reloads === 0 && !b.hidden && d.st.feed.length === 2 && d.st.feed[1].who === 'u1' && b.open === 2 && b.history, 'sign-in: feed loaded again with the session, history card has its data, the page stays');
  }
  {
    // The public load is still on its way and the profile check never answers.
    const d = boot({ real: true, shared: true, setup: (st) => { st.feedMode = 'hold'; } }); await settle(d);
    assert(d.st.feed.length === 1 && d.st.held.length === 1, 'shared link: public request in flight');
    d.st.authDelay = 1e9; d.st.feedMode = 'ok';
    d.tab.acct.session = MEMBER; d.emit('SIGNED_IN'); await settle(d);
    assert(d.st.feed[0].signal.aborted && d.st.feed.length === 2 && d.st.feed[1].who === 'u1' && d.state().main === 'block', 'sign-in meanwhile: that request is dropped and asked again under the session, the page does not hang');
    d.st.held.forEach((f) => f()); await flush();
    assert(d.state().open === 2 && d.tab.reloads === 0, 'the late answer of the dropped request changes nothing');
  }

  console.log('real scripts: the session ends or changes elsewhere and no event reaches the page');
  for (const how of ['shown', 'focus']) {
    const again = (d) => (how === 'shown' ? d.fireDoc('visibilitychange', {}) : d.fireWin('focus', {}));
    {
      const d = boot({ real: true, session: MEMBER }); await settle(d);
      openHistoryCard(d);
      again(d); await settle(d);
      const a = d.state();
      assert(d.tab.reloads === 0 && !a.hidden && a.open === 2 && a.history && !!d.overlay() && d.st.feed.length === 1, 'tab ' + how + ' again, same member: nothing dropped, nothing asked again');
      d.st.getSession = () => 'error'; d.tab.acct.session = null;
      again(d); await settle(d);
      assert(d.tab.reloads === 0 && !d.state().hidden && d.state().open === 2, 'tab ' + how + ' again, the session lookup fails: that says nothing, the page stays');
      d.st.getSession = null;
      again(d); await flush();
      const b = d.state();
      assert(d.tab.reloads === 1 && b.hidden && b.trades === 0 && b.totals === null && !b.history && b.leak === 0 && d.overlay() === null, 'tab ' + how + ' again, the session is gone: the document is left');
      const n = await follow(d, { real: true });
      assert(n.pages === 1 && n.state().login === 'flex' && n.state().leak === 0 && n.st.feed.length === 0, 'fresh page: login screen, one reload');
    }
    {
      const d = boot({ real: true, session: MEMBER }); await settle(d);
      d.tab.acct.session = OTHER;
      again(d); await flush();
      const b = d.state();
      assert(d.tab.reloads === 1 && b.hidden && b.leak === 0 && d.st.feed.every((c) => c.who === 'u1'), 'tab ' + how + ' again, another member is signed in: the document is left, nothing asked for the new member');
    }
    {
      const d = boot({ real: true }); await settle(d);
      again(d); await settle(d);
      assert(d.tab.reloads === 0 && d.tab.replaced === null && !d.state().hidden && d.state().login === 'flex', 'tab ' + how + ' again on a page without a session: the page stays');
    }
  }

  console.log('member data on a page whose identity was never learnt');
  {
    // The session lookups of the page fail, so it does not know whose it is,
    // yet the auth script reports a member.
    const d = boot({ session: MEMBER, setup: (st) => { st.getSession = () => 'error'; } }); await flush();
    d.ctx.onAuthReady({ id: 'u1' }, null, { access: true }); await flush();
    assert(d.state().uid == null && d.state().member, 'identity unknown, member view granted');
    d.ctx.onAuthSignedOut();
    const b = d.state();
    assert(d.tab.reloads === 1 && b.hidden && !b.member && b.trades === 0 && b.leak === 0, 'sign-out: the document is left, not cleaned in place');
    d.st.getSession = null; d.tab.acct.session = null;
    const n = await follow(d, {});
    assert(n.pages === 1 && d.tab.reloads === 1 && !n.state().hidden, 'fresh page stays');
  }

  console.log('real scripts: page restored from the back/forward cache with requests on their way');
  {
    const d = boot({ real: true, session: MEMBER }); d.st.history = 'hold'; d.st.feedMode = 'hold'; await settle(d);
    assert(d.st.historyHeld.length === 1 && d.st.held.length === 1, 'feed and history requests in flight');
    d.fireWin('pageshow', { persisted: true });
    assert(d.state().hidden && d.tab.reloads === 1, 'hidden and reloaded');
    d.st.historyHeld.forEach((f) => f()); d.st.held.forEach((f) => f()); await flush(); await d.tick(40000);
    const b = d.state();
    assert(!b.history && b.trades === 0 && b.leak === 0 && d.st.feed.length === 1 && d.tab.reloads === 1, 'late answers dropped, nothing asked again');
  }

  console.log('real scripts: no reload loop');
  {
    const d = boot({ real: true }); await settle(d); await d.tick(40000);
    const b = d.state();
    assert(d.tab.reloads === 0 && d.tab.replaced === null && !b.hidden && b.login === 'flex' && d.st.feed.length === 0, 'fresh page without a session: login screen, the page stays');
  }
  {
    const d = boot({ real: true, shared: true }); await settle(d); await d.tick(40000);
    const b = d.state();
    assert(d.tab.reloads === 0 && d.tab.replaced === null && !b.hidden && b.main === 'block' && HINT.test(b.openHtml) && d.st.feed.length === 1, 'fresh page on the shared link without a session: public view, one request, the page stays');
  }
  {
    const tab = newTab(MEMBER, 'expired');
    const d = boot({ real: true, tab }); await settle(d); await d.tick(40000);
    const b = d.state();
    assert(tab.reloads === 0 && tab.replaced === null && !b.hidden && b.expired === 'flex' && !b.history && d.st.feed.length === 0, 'fresh page, session without access: "access ended" screen, the page stays');
  }
  {
    const d = boot({ real: true, session: MEMBER }); await settle(d); await d.tick(40000);
    const b = d.state();
    assert(d.tab.reloads === 0 && d.tab.replaced === null && !b.hidden && b.open === 2 && b.member && d.st.feed.length === 1, 'fresh page, session with access: member view, one request, the page stays');
  }
  {
    // The server still grants the full mode while the page finds no access; the
    // access lookup is slow, so the full answer is on the page before it.
    const tab = newTab(MEMBER, 'expired');
    const setup = (st) => { st.serverSays = 'full'; st.authDelay = 1000; };
    const d = boot({ real: true, shared: true, tab, setup }); await settle(d);
    const first = d.state();
    await d.tick(5000); await d.tick(40000);
    const b = d.state();
    assert(first.open === 2 && first.uid === 'u1', 'the full ledger was on screen before the access lookup answered');
    assert(tab.reloads === 0 && tab.replaced === null && !b.hidden, 'page and server disagree about access: the first check of a fresh page never leaves it, so no loop');
    assert(b.expired === 'flex' && b.dash === 'none' && b.trades === 0 && b.totals === null && b.leak === 0, 'and it shows "access ended" with nothing of the ledger in it');
  }

  console.log(failures ? '\n' + failures + ' FAILED' : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
