#!/usr/bin/env node
/*
 * Automatic post-close refresh for trade_review_cards.json.
 *
 * A trade closing on the Google Sheet updates trades.html immediately (the page
 * reads the ledger feed live), but the Review card manifest is a build artifact. Until
 * it is rebuilt the just-closed trade renders the history-free fallback card.
 * This script closes that gap unattended:
 *
 *   1. Fetch the ledger worksheets as CSV from the trades-feed function in its
 *      public mode (header + closed trades only, no secret).
 *   2. Fetch the subscriber-signal lifecycle through the token-gated Supabase RPC
 *      export_review_card_data, which returns only closed archived positions and
 *      is already field-whitelisted server-side. The whitelist below is applied
 *      again on this side, so nothing — no profiles, no subscriptions, no user
 *      ids — can reach disk even if the function is widened later.
 *   3. Reuse build_review_manifest.js reconcile()/fill(): closed rows that have
 *      genuine EN history are regenerated, including existing bot cards.
 *   4. Write the manifest only when its bytes actually change.
 *
 * The run is idempotent: with no newly closed trade it rewrites nothing and
 * reports changed=false, so the scheduled workflow produces no commit.
 *
 * Usage:
 *   node refresh_review_manifest.js [--manifest path] [--dry-run]
 *
 * Env:
 *   SUPABASE_URL               (optional, defaults to the public project URL)
 *   SUPABASE_PUBLISHABLE_KEY   (required; the public apikey, gate is the token)
 *   SUPABASE_CARD_EXPORT_KEY   (required; the RPC's p_token argument)
 *   GITHUB_OUTPUT              (optional; changed/upgraded are appended)
 *
 * There is no degraded mode. A missing secret, a rejected token or a payload
 * that fails validation aborts with a non-zero exit and leaves the manifest
 * untouched, so a silent half-refresh can never be committed.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const B = require(path.join(__dirname, 'build_review_manifest.js'));

// gid + worksheet name as used by build_review_manifest.js MS_IDX / sheet_row_id.
const WORKSHEETS = [
  { key: 'crypto', ws: 'Crypto', gid: '1219794768' },
  { key: 'equities', ws: 'Equties', gid: '0' },
];
const DEFAULT_SUPABASE_URL = 'https://obujqvqqmyfcfflhqvud.supabase.co';
const RPC_NAME = 'export_review_card_data';

// Only these columns ever leave Supabase. Everything else in the row — and every
// other table — stays untouched, so no subscriber or billing data can reach the
// repository even by accident.
const SAFE_POSITION = ['sheet_row_id', 'ticker', 'direction', 'status', 'asset_class',
  'result_rr', 'exit_price', 'opened_at', 'closed_at',
  'comment_en', 'comment_ru', 'close_comment_en', 'close_comment_ru'];
const SAFE_EVENT = ['id', 'event_type', 'triggered_at', 'triggered_price',
  'message_id_en', 'message_id_ru', 'chart_url', 'chart_image_url'];
const SAFE_EVENT_PAYLOAD = ['event', 'is_addon', 'old_stop', 'new_stop',
  'comment_en', 'comment_ru', 'partial_close_id'];
const SAFE_PARTIAL = ['id', 'closed_at', 'exit_price', 'pct_closed',
  'comment_en', 'comment_ru', 'source', 'chart_url', 'chart_image_url'];

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  return out;
}

function sanitizePosition(p) {
  const out = pick(p, SAFE_POSITION);
  out.events = (p.events || []).map(e => {
    const ev = pick(e, SAFE_EVENT);
    ev.payload = pick(e.payload || {}, SAFE_EVENT_PAYLOAD);
    return ev;
  });
  out.partial_closes = (p.partial_closes || []).map(pc => pick(pc, SAFE_PARTIAL));
  return out;
}

function sanitizePositions(positions) {
  return (positions || []).map(sanitizePosition);
}

// RFC-4180 aware parser, byte-identical in behaviour to the one in trades.html:
// a quoted cell may hold commas and newlines, and must not shift later columns.
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else { inQ = false; } }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur.trim()); cur = ''; }
    else if (ch === '\n') { row.push(cur.trim()); rows.push(row); row = []; cur = ''; }
    else if (ch === '\r') { if (text[i + 1] !== '\n') { row.push(cur.trim()); rows.push(row); row = []; cur = ''; } }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur.trim()); rows.push(row); }
  return rows;
}

// reconcile() addresses a row as sheet row i+1 and looks the position up by
// "<worksheet>:<i+1>" (sheet_row_id). The public trades-feed omits every row that
// is not a closed trade, so a feed index says nothing about the sheet row number
// and no constant offset can be recovered. Rows are therefore placed BY CONTENT:
// a feed row belongs to a position when ticker, direction, entry date and exit
// date all agree — the very four fields reconcile() re-checks before it attaches
// a position — and it is then put at index n-1, where n comes from that
// position's sheet_row_id.
//
// Rules, in order (nothing is ever guessed):
//   * key seen once among the positions and once among the feed rows -> matched;
//   * key seen k>1 times on BOTH sides with the same count -> the feed keeps the
//     sheet order, so the k rows are paired with the k positions in ascending
//     sheet row number. The pairing is accepted only if it does not contradict
//     the order of the uniquely matched rows around it; otherwise all k
//     positions are reported as ambiguous and left alone;
//   * key with different counts on the two sides -> ambiguous, left alone;
//   * key with no feed row -> unmatched, left alone.
// A position that is left alone gets no row at its index, so reconcile() cannot
// attach it and its card is not touched. Feed rows that belong to no position go
// to free indices (>= 3, never a position's own index) in feed order: they still
// take part in reconcile()'s pair-alias bookkeeping but can never pick up a
// position.
function contentKey(ticker, direction, entryISO, exitISO) {
  return String(ticker || '').toUpperCase() + '|' +
    String(direction || '').trim().toLowerCase() + '|' + entryISO + '|' + exitISO;
}
// Supabase timestamp -> ISO date, as build_review_manifest.js reads it.
function tsISO(t) { return String(t == null ? '' : t).trim().slice(0, 10); }

// sheet_row_id is "<worksheet name>:<1-based sheet row>".
const SHEET_ROW_ID_RE = /^(.+):(\d+)$/;

// Positions no worksheet pass can place: sheet_row_id is not in the expected
// form, or it names a worksheet this script does not read. They take part in
// no "matched N of M" line, so they are counted here and reported on their own.
function unplacedPositions(positions) {
  const known = new Set(WORKSHEETS.map(w => w.ws));
  const malformed = [], unknownWorksheet = [];
  for (const p of positions || []) {
    const sid = String((p && p.sheet_row_id) || '');
    const m = sid.match(SHEET_ROW_ID_RE);
    if (!m || parseInt(m[2], 10) < 1) malformed.push(sid);
    else if (!known.has(m[1])) unknownWorksheet.push(sid);
  }
  return { malformed, unknownWorksheet };
}

// Values that reach the build log are cut down to a harmless alphabet first.
function logSafe(v) {
  return String(v).replace(/[^A-Za-z0-9 _.:-]/g, '?').slice(0, 40);
}
function logList(list, max) {
  const shown = list.slice(0, max).map(logSafe).join(', ');
  return list.length > max ? shown + ', ... (' + (list.length - max) + ' more)' : shown;
}

function unplacedReport(u) {
  const lines = [];
  if (u.malformed.length) {
    lines.push('::warning title=review manifest::' + u.malformed.length +
      ' position(s) with a malformed sheet_row_id, not counted in any worksheet, cards left untouched');
  }
  if (u.unknownWorksheet.length) {
    lines.push('::warning title=review manifest::' + u.unknownWorksheet.length +
      ' position(s) on an unknown worksheet, not counted in any worksheet, cards left untouched: ' +
      logList(u.unknownWorksheet, 20));
  }
  return lines;
}

// Two positions can share one card key (same worksheet, direction, ticker,
// entry date and exit date). fill() then writes the card of the later sheet row
// over the earlier one, and both trades show that card. The behaviour is left
// as it is; the overlap is only counted so that it is visible in the log.
function cardKeyCollisions(rows) {
  const byKey = {};
  for (const r of rows || []) {
    if (!(r.fullyClosed && r.enHistory === 'yes' && r.cardKind !== 'manual')) continue;
    (byKey[r.safeKey] = byKey[r.safeKey] || []).push(r.sid);
  }
  return Object.keys(byKey).filter(k => byKey[k].length > 1)
    .map(k => ({ key: k, positions: byKey[k] }));
}

function collisionReport(collisions) {
  if (!collisions.length) return [];
  const sids = [].concat.apply([], collisions.map(c => c.positions));
  return ['::warning title=review manifest::' + collisions.length + ' card key(s) shared by ' + sids.length +
    ' positions, the card of the last sheet row is shown for each of them: ' + logList(sids, 20)];
}

function alignWorksheet(csvRows, positions, ws) {
  const want = [];
  for (const p of positions || []) {
    // Positions skipped here are counted by unplacedPositions().
    const m = String(p.sheet_row_id || '').match(SHEET_ROW_ID_RE);
    if (!m || m[1] !== ws || parseInt(m[2], 10) < 1) continue;
    want.push({
      sid: p.sheet_row_id, n: parseInt(m[2], 10),
      key: contentKey(p.ticker, p.direction, tsISO(p.opened_at), tsISO(p.closed_at)),
    });
  }
  want.sort((a, b) => a.n - b.n);
  const wantByKey = {};
  for (const w of want) (wantByKey[w.key] = wantByKey[w.key] || []).push(w);

  // Data rows only: reconcile() skips rows without a ticker and the label row.
  const data = [];
  (csvRows || []).forEach(function (r, f) {
    const ticker = String((r && r[1]) || '').trim();
    if (!ticker || ticker.toLowerCase() === 'ticker') return;
    data.push({ f: f, row: r, n: null, key: contentKey(ticker, r[2], B.toISO(r[4]), B.toISO(r[5])) });
  });
  const dataByKey = {};
  for (const d of data) (dataByKey[d.key] = dataByKey[d.key] || []).push(d);

  const unmatched = [], ambiguous = [], pairs = [];
  for (const key of Object.keys(wantByKey)) {
    const ws_ = wantByKey[key], ds = dataByKey[key] || [];
    if (!ds.length) { for (const w of ws_) unmatched.push(w.sid); continue; }
    if (ws_.length !== ds.length) { for (const w of ws_) ambiguous.push(w.sid); continue; }
    pairs.push({ unique: ws_.length === 1, ws: ws_, ds: ds });
  }
  // Unique matches first: they are the anchors the duplicate groups are checked
  // against.
  for (const p of pairs) if (p.unique) p.ds[0].n = p.ws[0].n;
  for (const p of pairs) {
    if (p.unique) continue;
    let consistent = true;
    for (let k = 0; k < p.ds.length && consistent; k++) {
      const f = p.ds[k].f, n = p.ws[k].n;
      for (const d of data) {
        if (d.n == null || d.key === p.ds[k].key) continue;
        if ((d.f < f && d.n >= n) || (d.f > f && d.n <= n)) { consistent = false; break; }
      }
    }
    if (consistent) for (let k = 0; k < p.ds.length; k++) p.ds[k].n = p.ws[k].n;
    else for (const w of p.ws) ambiguous.push(w.sid);
  }

  const reserved = new Set(want.map(w => w.n - 1));
  const rows = [];
  let matched = 0;
  for (const d of data) if (d.n != null) { rows[d.n - 1] = d.row; matched++; }
  let cursor = 3;
  for (const d of data) {
    if (d.n != null) { cursor = Math.max(cursor, d.n); continue; }
    while (reserved.has(cursor) || rows[cursor] !== undefined) cursor++;
    rows[cursor++] = d.row;
  }
  for (let i = 0; i < rows.length; i++) if (rows[i] === undefined) rows[i] = [];
  const byRow = (a, b) => parseInt(a.split(':').pop(), 10) - parseInt(b.split(':').pop(), 10);
  return {
    rows, total: want.length, matched,
    unmatched: unmatched.sort(byRow), ambiguous: ambiguous.sort(byRow),
  };
}

// Log lines for one worksheet. A position that could not be placed is never a
// silent miss: it is listed by sheet_row_id as a GitHub Actions warning. The run
// itself goes on (it is scheduled every 15 minutes); the affected cards are
// simply left as they are.
function alignmentReport(ws, feedRows, a) {
  const lines = [ws + ': matched ' + a.matched + ' of ' + a.total + ' position(s) (' + feedRows + ' feed rows)'];
  if (a.unmatched.length) {
    lines.push('::warning title=review manifest::' + ws + ': no feed row for ' + a.unmatched.length +
      ' closed position(s), cards left untouched: ' + a.unmatched.join(', '));
  }
  if (a.ambiguous.length) {
    lines.push('::warning title=review manifest::' + ws + ': duplicate trade key, ' + a.ambiguous.length +
      ' position(s) not matched, cards left untouched: ' + a.ambiguous.join(', '));
  }
  return lines;
}

// Pure core: given aligned sheet rows, sanitized positions and the current
// manifest, return the next manifest and whether anything changed. Exported so
// the tests can exercise the whole decision path with no network.
function buildUpdate(alignedCrypto, alignedEquities, positions, manifest) {
  const before = JSON.stringify(manifest);
  const next = JSON.parse(before);
  const src = {
    crypto: alignedCrypto,
    equities: alignedEquities,
    supabase: { positions: positions || [] },
    manifest: next,
  };
  const rows = B.reconcile(src);
  const collisions = cardKeyCollisions(rows);
  const { upgraded, pruned } = B.fill(rows, next);
  const resultDiscrepancies = rows.filter(r => r.fullyClosed && r.pos &&
    B.fmtR(r.result) !== B.fmtR(r.pos.result_rr)).map(r => ({
      key:r.safeKey, published:B.fmtR(r.result), database:B.fmtR(r.pos.result_rr),
    }));
  return {
    manifest: next,
    changed: JSON.stringify(next) !== before,
    upgraded: upgraded.map(r => ({ ticker: r.ticker, asset: r.asset, key: r.safeKey })),
    pruned,
    resultDiscrepancies,
    collisions,
  };
}

// --- IO ---------------------------------------------------------------------

async function fetchText(url, headers) {
  const res = await fetch(url, { headers: headers || {} });
  if (!res.ok) throw new Error('GET ' + url.split('?')[0] + ' -> HTTP ' + res.status);
  return res.text();
}

// No Authorization header: the feed answers in its public mode, so a row that
// is not a closed trade never reaches this script or the repository.
async function fetchWorksheet(gid, baseUrl) {
  const url = String(baseUrl || DEFAULT_SUPABASE_URL).replace(/\/+$/, '') +
    '/functions/v1/trades-feed?gid=' + gid;
  return parseCsv(await fetchText(url));
}

// The single privileged read: a token-gated RPC that returns only closed,
// archived positions with the card fields whitelisted server-side. The apikey is
// the project's public publishable key — the actual gate is p_token, which is
// never logged and never echoed into an error message.
function rpcRequest(baseUrl, publishableKey, token) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  // The token travels in the request body; a plaintext scheme would leak it.
  if (!/^https:\/\//.test(base)) throw new Error('SUPABASE_URL must be an https:// URL');
  return {
    url: base + '/rest/v1/rpc/' + RPC_NAME,
    options: {
      method: 'POST',
      headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_token: token }),
    },
  };
}

// The payload arrives as four parallel arrays; reconcile() wants events and
// partial closes nested under their position. Validate hard before nesting: a
// truncated or shape-shifted response must abort the run, not silently produce a
// manifest with the history stripped out of half the cards.
function groupLifecycle(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(RPC_NAME + ': expected an object payload');
  }
  if (typeof payload.generated_at !== 'string' || !payload.generated_at) {
    throw new Error(RPC_NAME + ': payload has no generated_at');
  }
  for (const k of ['positions', 'events', 'partial_closes']) {
    if (!Array.isArray(payload[k])) throw new Error(RPC_NAME + ': payload.' + k + ' is not an array');
  }
  if (!payload.positions.length) throw new Error(RPC_NAME + ': payload.positions is empty');

  const byId = new Map();
  const out = [];
  for (const p of payload.positions) {
    if (!p || typeof p !== 'object') throw new Error(RPC_NAME + ': malformed position entry');
    const id = p.id != null ? p.id : p.position_id;
    if (id == null) throw new Error(RPC_NAME + ': position is missing its id');
    if (!p.sheet_row_id) throw new Error(RPC_NAME + ': position ' + id + ' has no sheet_row_id');
    if (byId.has(String(id))) throw new Error(RPC_NAME + ': duplicate position id ' + id);
    const pos = Object.assign({}, p, { events: [], partial_closes: [] });
    byId.set(String(id), pos);
    out.push(pos);
  }
  // Children whose parent is absent are dropped rather than guessed at: the RPC
  // filters to archived positions, so an orphan means the parent was excluded.
  for (const e of payload.events) {
    const parent = e && byId.get(String(e.position_id));
    if (parent) parent.events.push(e);
  }
  for (const pc of payload.partial_closes) {
    const parent = pc && byId.get(String(pc.position_id));
    if (parent) parent.partial_closes.push(pc);
  }
  return out;
}

async function fetchLifecycle(baseUrl, publishableKey, token, doFetch) {
  const req = rpcRequest(baseUrl, publishableKey, token);
  const res = await (doFetch || fetch)(req.url, req.options);
  if (!res.ok) {
    // Deliberately terse: the response body of a rejected auth call is not
    // something to print into a public build log.
    throw new Error('POST ' + RPC_NAME + ' -> HTTP ' + res.status +
      (res.status === 401 || res.status === 403 ? ' (token rejected)' : ''));
  }
  let payload;
  try { payload = JSON.parse(await res.text()); }
  catch (err) { throw new Error(RPC_NAME + ': response is not valid JSON'); }
  return sanitizePositions(groupLifecycle(payload));
}

// Missing configuration is a hard error, not a quiet skip: the secrets are
// provisioned, so their absence means the workflow is misconfigured and the
// schedule should go red instead of silently never refreshing anything.
function resolveConfig(env) {
  const missing = ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_CARD_EXPORT_KEY'].filter(n => !env[n]);
  if (missing.length) throw new Error('missing required secret(s): ' + missing.join(', '));
  return {
    baseUrl: env.SUPABASE_URL || DEFAULT_SUPABASE_URL,
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
    token: env.SUPABASE_CARD_EXPORT_KEY,
  };
}

function ghOutput(pairs) {
  const f = process.env.GITHUB_OUTPUT;
  if (!f) return;
  fs.appendFileSync(f, Object.keys(pairs).map(k => k + '=' + pairs[k]).join('\n') + '\n');
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const mi = argv.indexOf('--manifest');
  const manifestPath = mi >= 0 ? argv[mi + 1] : path.join(__dirname, 'trade_review_cards.json');

  const cfg = resolveConfig(process.env);
  const positions = await fetchLifecycle(cfg.baseUrl, cfg.publishableKey, cfg.token);
  console.log(RPC_NAME + ': ' + positions.length + ' closed position(s) exported.');
  const sheets = {};
  for (const w of WORKSHEETS) sheets[w.key] = await fetchWorksheet(w.gid, cfg.baseUrl);

  const aligned = {};
  for (const w of WORKSHEETS) {
    const a = alignWorksheet(sheets[w.key], positions, w.ws);
    aligned[w.key] = a.rows;
    for (const line of alignmentReport(w.ws, sheets[w.key].length, a)) console.log(line);
  }
  for (const line of unplacedReport(unplacedPositions(positions))) console.log(line);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const res = buildUpdate(aligned.crypto, aligned.equities, positions, manifest);
  for (const line of collisionReport(res.collisions)) console.log(line);
  for (const d of res.resultDiscrepancies) {
    console.warn(`ACCOUNTING_REVIEW ${d.key}: published=${d.published}, database=${d.database}; no accounting values changed`);
  }

  if (!res.changed) {
    console.log('no change: every generated card matches the current history and result.');
    ghOutput({ changed: 'false', upgraded: '0' });
    return;
  }
  for (const u of res.upgraded) console.log('upgraded -> ' + u.key);
  if (res.pruned.length) console.log('pruned ambiguous alias(es): ' + res.pruned.join(', '));
  if (dryRun) {
    console.log('dry run: ' + res.upgraded.length + ' card(s) would be written.');
    ghOutput({ changed: 'false', upgraded: String(res.upgraded.length) });
    return;
  }
  fs.writeFileSync(manifestPath, JSON.stringify(res.manifest) + '\n');
  console.log('manifest written -> ' + manifestPath);
  ghOutput({ changed: 'true', upgraded: String(res.upgraded.length) });
}

if (require.main === module) {
  main().catch(err => { console.error(String(err && err.message ? err.message : err)); process.exit(1); });
}

module.exports = {
  parseCsv, sanitizePosition, sanitizePositions, contentKey,
  alignWorksheet, alignmentReport, unplacedPositions, unplacedReport,
  cardKeyCollisions, collisionReport, buildUpdate, WORKSHEETS, RPC_NAME,
  rpcRequest, groupLifecycle, fetchLifecycle, resolveConfig,
  SAFE_POSITION, SAFE_EVENT, SAFE_EVENT_PAYLOAD, SAFE_PARTIAL,
};
