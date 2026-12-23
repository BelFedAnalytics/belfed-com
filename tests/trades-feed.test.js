// Publication guard for the trade ledger.
//
// Open trades are for members only. Every reader of the ledger in this repo
// goes through the trades-feed function, which serves visitors the header and
// closed trades and nothing else; the sheet itself is not read directly. The
// static fallback files are public too, so they may carry closed trades only.
//
// This test checks, on SYNTHETIC rows:
//   1. closedOnly (the filter the fallback builder applies before writing)
//      denies by default: case/space variants of "closed" pass, every other
//      status - open, partially closed, merged, empty, unknown - is dropped,
//      the header row is kept, quoted cells and embedded newlines survive;
//   2. the builder cannot write a non-closed row whatever its inputs contain;
//   3. the committed trades-fallback-*.json hold closed trades only;
//   4. no file in the repo reads the sheet directly any more, and every page
//      and script that needs the ledger points at trades-feed;
//   5. the dashboard sends the member session to the feed and shows the
//      sign-in hint, not open rows, when the feed answered in public mode.
//
// No framework - run with:  node tests/trades-feed.test.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { closedOnly } = require('../build_trades_fallback.js');

const ROOT = path.join(__dirname, '..');
let failures = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok   - ' + msg); }
  else { console.error('  FAIL - ' + msg); failures++; }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ---------------------------------------------------------------- 1. filter
console.log('closedOnly: deny by default');
const HEADER = ['#', 'Ticker', 'Direction', 'Status', 'Entry Date', 'Exit Date', 'Entry', 'Risk', 'Exit', 'Result', 'TVlink'];
const row = (ticker, status, extra) => ['1', ticker, 'Long', status, '01.02.2025', '03.02.2025', '10', '9', '12', '2', 'https://example.test/' + ticker].concat(extra || []);
const SAMPLE = [
  HEADER,
  row('AAA', 'Closed'),
  row('BBB', 'Open'),
  row('CCC', '  CLOSED  '),
  row('DDD', 'Partially closed'),
  row('EEE', 'closed'),
  row('FFF', 'Merged'),
  row('GGG', ''),
  row('HHH', 'Closed?'),
  row('III', 'closed early'),
  row('JJJ', null),
  row('KKK', 'cLoSeD', ['', '', 'said "hold",\nthen exit']),
  ['12', '', 'Long', 'Closed', '01.02.2025', '03.02.2025'],
];
const kept = closedOnly(SAMPLE);
assert(kept[0] === HEADER, 'header row is kept as is');
assert(kept.slice(1).map((r) => r[1]).join(',') === 'AAA,CCC,EEE,KKK', 'only closed rows pass, case and spaces ignored (got ' + kept.slice(1).map((r) => r[1]).join(',') + ')');
assert(kept.slice(1).every((r) => String(r[3]).trim().toLowerCase() === 'closed'), 'no row with another status survives');
for (const s of ['Open', 'Partially closed', 'Merged', '', 'Closed?', 'closed early', 'unknown', 'OPEN ', 'cancelled']) {
  assert(closedOnly([HEADER, row('ZZZ', s)]).length === 1, 'status ' + JSON.stringify(s) + ' is dropped');
}
assert(closedOnly([HEADER, row('ZZZ', undefined)]).length === 1, 'missing status is dropped');
assert(closedOnly([HEADER, ['7', '', 'Long', 'Closed']]).length === 1, 'row without a ticker is dropped');
assert(kept[kept.length - 1][13] === 'said "hold",\nthen exit', 'quotes, commas and line breaks inside a cell are untouched');
assert(closedOnly([]).length === 0 && closedOnly([HEADER]).length === 1, 'empty input and header-only input are handled');
assert(SAMPLE.length === 13, 'the input is not mutated');

// ------------------------------------------- 2. builder cannot write them
console.log('build_trades_fallback.js: never writes a non-closed row');
(function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-'));
  try {
    fs.copyFileSync(path.join(ROOT, 'build_trades_fallback.js'), path.join(tmp, 'build_trades_fallback.js'));
    const pad = (r, n) => { const x = r.slice(); while (x.length < n) x.push(''); return x; };
    const fb = SAMPLE;
    // The snapshot marks EVERY row as a members trade, open ones included.
    const snap = (idx) => SAMPLE.map((r, i) => { const x = pad(r, idx + 1); if (i) x[idx] = 'Yes'; return x; });
    fs.writeFileSync(path.join(tmp, 'trades-fallback-crypto.json'), JSON.stringify(fb));
    fs.writeFileSync(path.join(tmp, 'trades-fallback-equities.json'), JSON.stringify(fb));
    fs.writeFileSync(path.join(tmp, 'c.json'), JSON.stringify(snap(14)));
    fs.writeFileSync(path.join(tmp, 'e.json'), JSON.stringify(snap(19)));
    execFileSync(process.execPath, [path.join(tmp, 'build_trades_fallback.js'), path.join(tmp, 'c.json'), path.join(tmp, 'e.json')], { stdio: 'pipe' });
    for (const f of ['trades-fallback-crypto.json', 'trades-fallback-equities.json']) {
      const out = JSON.parse(fs.readFileSync(path.join(tmp, f), 'utf8'));
      assert(out.length === 5 && out.slice(1).every((r) => String(r[3]).trim().toLowerCase() === 'closed'),
        f + ': header + 4 closed rows written, 8 other rows withheld (got ' + out.length + ')');
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})();

// ------------------------------------------------- 3. committed fallbacks
console.log('committed fallback files: closed trades only');
for (const f of ['trades-fallback-crypto.json', 'trades-fallback-equities.json']) {
  const rows = JSON.parse(read(f));
  const bad = rows.slice(1).filter((r) => String(r[3] == null ? '' : r[3]).trim().toLowerCase() !== 'closed');
  assert(rows.length > 1, f + ' has data rows (' + (rows.length - 1) + ')');
  assert(bad.length === 0, f + ': rows that are not closed = ' + bad.length);
  assert(JSON.stringify(closedOnly(rows)) === JSON.stringify(rows), f + ' is unchanged by the publication filter');
}

// --------------------------------------------- 4. no direct sheet reading
console.log('no direct reading of the sheet');
const SKIP_DIR = new Set(['.git', 'node_modules']);
const TEXT = /\.(html|js|cjs|mjs|ts|py|json|ya?ml|md|txt|css|sql|toml)$/i;
const DIRECT = /gviz|docs\.google\.com\/spreadsheets/i;
const SELF = path.join('tests', 'trades-feed.test.js');
const hits = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!TEXT.test(e.name)) continue;
    const rel = path.relative(ROOT, p);
    if (rel === SELF) continue;
    if (DIRECT.test(fs.readFileSync(p, 'utf8'))) hits.push(rel);
  }
})(ROOT);
assert(hits.length === 0, 'no file mentions the sheet export address' + (hits.length ? ' (found in: ' + hits.join(', ') + ')' : ''));

// The spreadsheet id itself must not come back either. It is recognised by its
// SHA-256, so that this guard does not have to spell it out.
const SHEET_ID_SHA256 = '9fc0664e1ea09c43e9cbf567b77e05b14139c9806ba771b675094a4decef4859';
const sha256 = (t) => require('crypto').createHash('sha256').update(t).digest('hex');
const idHits = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!TEXT.test(e.name)) continue;
    const tokens = fs.readFileSync(p, 'utf8').match(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{44}(?![A-Za-z0-9_-])/g) || [];
    if (tokens.some((t) => sha256(t) === SHEET_ID_SHA256)) idHits.push(path.relative(ROOT, p));
  }
})(ROOT);
assert(idHits.length === 0, 'no file carries the spreadsheet id' + (idHits.length ? ' (found in: ' + idHits.join(', ') + ')' : ''));
assert(sha256('x'.repeat(44)) !== SHEET_ID_SHA256 && /^[0-9a-f]{64}$/.test(SHEET_ID_SHA256), 'the id fingerprint is well formed');

const FEED = 'https://obujqvqqmyfcfflhqvud.supabase.co/functions/v1/trades-feed';
for (const f of ['index.html', 'equities-trades.html', 'trades.html', 'dashboard.html', 'scripts/build_landing_chart.py']) {
  assert(read(f).indexOf(FEED) >= 0, f + ' reads the ledger through trades-feed');
}
assert(/\/functions\/v1\/trades-feed\?gid=/.test(read('refresh_review_manifest.js')), 'refresh_review_manifest.js reads the ledger through trades-feed');
for (const f of ['index.html', 'equities-trades.html', 'trades.html', 'dashboard.html']) {
  const csp = (read(f).match(/<meta[^>]+Content-Security-Policy[^>]*>/i) || [''])[0];
  assert(csp.indexOf('docs.google.com') < 0, f + ': page policy no longer allows requests to the sheet host');
}
for (const f of ['equities-trades.html', 'trades.html']) {
  assert(/fetch\(FALLBACK_URL/.test(read(f)), f + ' keeps the static fallback path');
}

// -------------------------------------------------------- 5. dashboard
console.log('dashboard: member session goes to the feed, visitors get the hint');
const dash = read('dashboard.html');
assert(/auth\.getSession\(\)/.test(dash) && /Authorization['"]?\s*[:\]]/.test(dash) && /apikey/.test(dash), 'feed request carries the session token and the publishable key');
assert(/x-trades-feed-mode/i.test(dash), 'dashboard reads the mode the feed answered in');
assert(dash.indexOf('Open trades are available to members after sign-in.') >= 0, 'sign-in hint text is present');
assert(/OPEN_SIGNIN_HINT[\s\S]{0,400}href="\/members\.html"[^>]*>Sign in</.test(dash), 'hint links to the sign-in page');
assert(!/signal/i.test((dash.match(/OPEN_SIGNIN_HINT\s*=\s*[^;]+;/) || [''])[0]) && !/[!\u2014]/.test((dash.match(/OPEN_SIGNIN_HINT\s*=\s*[^;]+;/) || [''])[0]), 'hint wording: no "signals", no exclamation mark, no long dash');

console.log(failures ? '\n' + failures + ' FAILED' : '\nall passed');
process.exit(failures ? 1 : 0);
