// Regression tests for refresh_review_manifest.js — the unattended post-close
// manifest refresh.
//
// Regressions under test:
//   1. Sanitisation: only whitelisted lifecycle columns may leave Supabase, so a
//      production row carrying user ids / emails / billing fields can never be
//      rendered into a card or committed to the repo.
//   2. Row alignment: reconcile() addresses sheet rows positionally, while the
//      public trades-feed omits every row that is not a closed trade, so no
//      constant offset exists. Rows must be placed BY CONTENT (ticker, direction,
//      entry date, exit date) at the index named by sheet_row_id; a duplicate
//      key that cannot be resolved leaves the card untouched and is reported —
//      a guess would silently attach one trade's history to another's card.
//   3. Idempotency / no-op: a second run over an unchanged ledger must report
//      changed=false and rewrite nothing, so the schedule produces no commit.
//   4. Closed-only policy survives the automation: an open position is never
//      upgraded, and a newly closed one is.
//   5. RPC contract: the export is read through the token-gated
//      export_review_card_data RPC only — publishable apikey, p_token body, no
//      service-role header — and a rejected token or malformed payload aborts the
//      run rather than producing a manifest with history quietly missing.
//
// No test framework / dependencies — run with:  node tests/refresh-manifest.test.js

'use strict';

const path = require('path');
const R = require(path.join(__dirname, '..', 'refresh_review_manifest.js'));

let failures = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok   - ' + msg); }
  else { console.error('  FAIL - ' + msg); failures++; }
}

function mkRow(o) {
  const r = new Array(27).fill('');
  r[1] = o.ticker || '';
  r[2] = o.dir || 'Long';
  r[3] = o.status || 'Closed';
  r[4] = o.entry || '';
  r[5] = o.exit || '';
  r[6] = o.entryP || '';
  r[8] = o.exitP || '';
  r[9] = o.result != null ? o.result : '';
  r[10] = o.tvLink || '';
  if (o.msIdx != null && o.ms != null) r[o.msIdx] = o.ms;
  return r;
}

console.log('review-manifest refresh automation');

// 1) Sanitisation --------------------------------------------------------------
{
  const raw = {
    // whitelisted
    sheet_row_id: 'Crypto:47', ticker: 'CL', direction: 'long', status: 'closed',
    asset_class: 'crypto', result_rr: 2.62, exit_price: 84,
    opened_at: '2026-07-10T12:03:56.923Z', closed_at: '2026-07-27T06:15:05.353Z',
    comment_en: 'EN opening.', comment_ru: 'RU opening.',
    close_comment_en: null, close_comment_ru: null,
    // must never survive
    user_id: '00000000-0000-0000-0000-000000000001',
    created_by_email: 'trader@example.com',
    telegram_chat_id: 123456789,
    internal_notes: 'do not publish',
    events: [{
      id: 1, event_type: 'opened', triggered_at: '2026-07-10T12:03:56.923Z',
      triggered_price: 72.77, message_id_en: 1128, message_id_ru: 1098,
      author_email: 'ops@example.com', raw_message: 'unpublished draft',
      payload: { event: 'opened', is_addon: false, comment_en: 'EN note', subscriber_ids: [1, 2, 3] },
    }],
    partial_closes: [{
      id: 3, closed_at: '2026-07-22T08:26:11.301Z', exit_price: 87.22, pct_closed: 25,
      comment_en: 'EN partial.', comment_ru: 'RU partial.', source: 'manual',
      broker_account: 'ACC-9931',
    }],
  };
  const clean = R.sanitizePosition(raw);
  const flat = JSON.stringify(clean);

  assert(clean.ticker === 'CL' && clean.result_rr === 2.62 && clean.sheet_row_id === 'Crypto:47',
    'whitelisted position fields survive sanitisation');
  ['user_id', 'created_by_email', 'telegram_chat_id', 'internal_notes'].forEach(function (k) {
    assert(!(k in clean), 'position field "' + k + '" is stripped');
  });
  assert(flat.indexOf('trader@example.com') === -1 && flat.indexOf('ops@example.com') === -1,
    'no e-mail address can reach the manifest via a sanitised position');
  assert(flat.indexOf('ACC-9931') === -1 && flat.indexOf('unpublished draft') === -1,
    'broker/account and unpublished draft fields are stripped');
  assert(clean.events[0].message_id_en === 1128 && clean.events[0].payload.comment_en === 'EN note',
    'the event fields the card builder needs are kept');
  assert(!('author_email' in clean.events[0]) && !('subscriber_ids' in clean.events[0].payload),
    'unknown event and payload fields are stripped');
  assert(clean.partial_closes[0].pct_closed === 25 && !('broker_account' in clean.partial_closes[0]),
    'partial-close whitelist keeps pct/price and drops the rest');
  assert(Object.keys(clean.events[0].payload).every(k => R.SAFE_EVENT_PAYLOAD.indexOf(k) >= 0),
    'payload keys are exactly the documented safe set');
  assert(R.sanitizePositions([raw, raw]).length === 2, 'sanitizePositions maps the whole collection');
}

// 2) CSV parsing ---------------------------------------------------------------
{
  const rows = R.parseCsv('a,b,c\n1,"two, still two",3\n4,"line\nbreak",6\n');
  assert(rows.length === 3, 'parses one row per record');
  assert(rows[1][1] === 'two, still two', 'a quoted comma does not split the cell');
  assert(rows[2][1] === 'line\nbreak', 'a quoted newline does not split the row (columns stay aligned)');
}

// 3) Row alignment is by content, never by position ----------------------------
{
  const P = (sid, ticker, dir, opened, closed) => ({
    sheet_row_id: sid, ticker: ticker, direction: dir,
    opened_at: opened + 'T10:00:00Z', closed_at: closed + 'T10:00:00Z',
  });
  const header = mkRow({ ticker: 'Ticker', dir: 'Direction', status: 'Status' });

  // The public feed keeps the header and closed trades only: sheet rows 5 and 7
  // (still open) are simply absent, so feed indices are useless as row numbers.
  const feed = [
    ['Banner'], [], header,
    mkRow({ ticker: 'AAA', entry: '01.07.2026', exit: '03.07.2026' }),               // sheet row 4
    mkRow({ ticker: 'CL', entry: '10.07.2026', exit: '27.07.2026' }),                // sheet row 6
    mkRow({ ticker: 'ETH', dir: 'Short', entry: '23.07.2026', exit: '26.07.2026' }), // sheet row 8
    mkRow({ ticker: 'NOPOS', entry: '02.08.2026', exit: '04.08.2026' }),             // no position
  ];
  const positions = [
    P('Crypto:6', 'CL', 'long', '2026-07-10', '2026-07-27'),
    P('Crypto:8', 'ETH', 'short', '2026-07-23', '2026-07-26'),
  ];
  const a = R.alignWorksheet(feed, positions, 'Crypto');
  assert(a.rows[5][1] === 'CL' && a.rows[7][1] === 'ETH',
    'each matched row sits at index n-1 of its sheet_row_id, whatever its feed index was');
  assert(a.matched === 2 && a.total === 2 && a.unmatched.length === 0 && a.ambiguous.length === 0,
    'matched N of M is reported (2 of 2)');
  const flat = a.rows.map(r => r[1] || '');
  assert(flat.filter(t => t === 'AAA').length === 1 && flat.filter(t => t === 'NOPOS').length === 1,
    'rows without a position are kept exactly once (alignment never drops data)');
  assert(flat.indexOf('AAA') >= 3 && flat.indexOf('NOPOS') >= 3 &&
    [5, 7].indexOf(flat.indexOf('AAA')) === -1 && [5, 7].indexOf(flat.indexOf('NOPOS')) === -1,
    'they go to free indices >= 3 and never onto a position\'s own index');
  assert(flat.indexOf('Ticker') === -1, 'the label row is not carried into the data area');

  // Same content, feed thinned differently (option A: rows blanked in place) —
  // the result is the same because nothing depends on feed positions.
  const blanked = [['Banner'], [], header, feed[3], [], feed[4], [], feed[5], feed[6]];
  const b = R.alignWorksheet(blanked, positions, 'Crypto');
  assert(b.rows[5][1] === 'CL' && b.rows[7][1] === 'ETH' && b.matched === 2,
    'a feed that blanks hidden rows in place aligns identically');

  // A worksheet with no position of its own is not rearranged on a guess.
  const none = R.alignWorksheet(feed, positions, 'Equties');
  assert(none.total === 0 && none.matched === 0 && none.unmatched.length === 0,
    'positions of another worksheet are ignored');

  // A closed position whose row is not in the feed: reported, never guessed.
  const missing = R.alignWorksheet(feed, positions.concat([P('Crypto:20', 'GONE', 'long', '2026-06-01', '2026-06-02')]), 'Crypto');
  assert(missing.matched === 2 && missing.total === 3 && missing.unmatched.join() === 'Crypto:20',
    'a position with no feed row is listed by sheet_row_id');
  assert((missing.rows[19] || []).length === 0, 'and nothing is placed at its index');

  // Same ticker on the row, but the dates differ -> not the same trade.
  const wrongDate = R.alignWorksheet(feed, [P('Crypto:6', 'CL', 'long', '2026-07-11', '2026-07-27')], 'Crypto');
  assert(wrongDate.matched === 0 && wrongDate.unmatched.join() === 'Crypto:6',
    'a ticker match alone is not enough: all four key fields must agree');
  const wrongDir = R.alignWorksheet(feed, [P('Crypto:6', 'CL', 'short', '2026-07-10', '2026-07-27')], 'Crypto');
  assert(wrongDir.matched === 0, 'a different direction is a different trade');

  // Duplicate key, same count on both sides: paired in sheet order.
  const dupFeed = [
    ['Banner'], [], header,
    mkRow({ ticker: 'AAA', entry: '01.07.2026', exit: '03.07.2026' }),
    mkRow({ ticker: 'DUP', entry: '05.07.2026', exit: '09.07.2026', exitP: 'first' }),
    mkRow({ ticker: 'MID', entry: '06.07.2026', exit: '08.07.2026' }),
    mkRow({ ticker: 'DUP', entry: '05.07.2026', exit: '09.07.2026', exitP: 'second' }),
  ];
  const dupPos = [
    P('Crypto:12', 'DUP', 'long', '2026-07-05', '2026-07-09'),
    P('Crypto:4', 'AAA', 'long', '2026-07-01', '2026-07-03'),
    P('Crypto:9', 'DUP', 'long', '2026-07-05', '2026-07-09'),
    P('Crypto:10', 'MID', 'long', '2026-07-06', '2026-07-08'),
  ];
  const d = R.alignWorksheet(dupFeed, dupPos, 'Crypto');
  assert(d.matched === 4 && d.ambiguous.length === 0 &&
    d.rows[8][8] === 'first' && d.rows[11][8] === 'second',
    'k duplicate rows and k duplicate positions are paired in ascending sheet row order');
  const dAgain = R.alignWorksheet(dupFeed, dupPos.slice().reverse(), 'Crypto');
  assert(JSON.stringify(dAgain.rows) === JSON.stringify(d.rows),
    'the pairing does not depend on the order positions arrive in (deterministic)');

  // Duplicate key, counts differ: nobody can tell which row is whose.
  const oneOfTwo = R.alignWorksheet(dupFeed, [dupPos[0], dupPos[1]], 'Crypto');
  assert(oneOfTwo.matched === 1 && oneOfTwo.ambiguous.join() === 'Crypto:12' &&
    (oneOfTwo.rows[11] || []).length === 0,
    'two rows for one position: reported as ambiguous, nothing placed at its index');
  const twoForOne = R.alignWorksheet(dupFeed.slice(0, 6), dupPos, 'Crypto');
  assert(twoForOne.matched === 2 && twoForOne.ambiguous.join() === 'Crypto:9,Crypto:12',
    'one row for two positions: both reported as ambiguous, neither is matched');

  // Duplicate key, same count, but the order contradicts the unique matches
  // around it (MID is between the two DUP rows in the feed, not after both).
  const contradict = R.alignWorksheet(dupFeed, [
    P('Crypto:9', 'DUP', 'long', '2026-07-05', '2026-07-09'),
    P('Crypto:10', 'DUP', 'long', '2026-07-05', '2026-07-09'),
    P('Crypto:14', 'MID', 'long', '2026-07-06', '2026-07-08'),
  ], 'Crypto');
  assert(contradict.matched === 1 && contradict.ambiguous.join() === 'Crypto:9,Crypto:10',
    'a duplicate pairing that contradicts the surrounding row order is refused');

  // An unresolved position is never carded: reconcile() finds no row for it.
  const hist = {
    sheet_row_id: 'Crypto:12', ticker: 'DUP', direction: 'long', status: 'closed', asset_class: 'crypto',
    result_rr: 1, exit_price: 10, opened_at: '2026-07-05T09:00:00Z', closed_at: '2026-07-09T09:00:00Z',
    comment_en: 'Opening DUP.', comment_ru: 'Открываем DUP.',
    events: [
      { id: 1, event_type: 'opened', triggered_at: '2026-07-05T09:00:00Z', triggered_price: 9, message_id_en: 700, message_id_ru: 600, payload: {} },
      { id: 2, event_type: 'closed', triggered_at: '2026-07-09T09:00:00Z', triggered_price: 10, message_id_en: 701, message_id_ru: 601, payload: {} },
    ],
    partial_closes: [],
  };
  const carded = dupFeed.map(r => r.slice());
  carded[4][8] = '10'; carded[4][9] = '1'; carded[6][8] = '10'; carded[6][9] = '1';
  const amb = R.alignWorksheet(carded, R.sanitizePositions([hist]), 'Crypto');
  const res = R.buildUpdate(amb.rows, [[], [], []], R.sanitizePositions([hist]), {});
  assert(amb.ambiguous.join() === 'Crypto:12' && res.changed === false && res.upgraded.length === 0,
    'an ambiguous position produces no card and no manifest change');

  // Nothing is silent: the log carries "matched N of M" and a visible warning.
  const lines = R.alignmentReport('Crypto', dupFeed.length, missing);
  assert(lines[0] === 'Crypto: matched 2 of 3 position(s) (7 feed rows)', 'log line reports matched N of M per worksheet');
  assert(lines.length === 2 && lines[1].indexOf('::warning') === 0 && lines[1].indexOf('Crypto:20') > 0,
    'unmatched sheet_row_id values are listed on a separate ::warning:: line');
  const ambLines = R.alignmentReport('Crypto', dupFeed.length, twoForOne);
  assert(ambLines.some(l => l.indexOf('::warning') === 0 && l.indexOf('Crypto:9, Crypto:12') > 0),
    'ambiguous sheet_row_id values are listed on a ::warning:: line too');
  assert(R.alignmentReport('Crypto', feed.length, a).length === 1, 'a clean worksheet prints no warning');
}

// 4) End-to-end: newly closed trade is upgraded, then the run is a no-op -------
{
  const pos = {
    sheet_row_id: 'Crypto:5', ticker: 'AAA', direction: 'long', status: 'closed',
    asset_class: 'crypto', result_rr: 1.5, exit_price: 120,
    opened_at: '2026-07-01T09:00:00Z', closed_at: '2026-07-09T15:00:00Z',
    comment_en: 'Opening AAA.', comment_ru: 'Открываем AAA.',
    events: [
      { id: 1, event_type: 'opened', triggered_at: '2026-07-01T09:00:00Z', triggered_price: 100, message_id_en: 900, message_id_ru: 800, payload: {} },
      { id: 2, event_type: 'closed', triggered_at: '2026-07-09T15:00:00Z', triggered_price: 120, message_id_en: 950, message_id_ru: 850, payload: {} },
    ],
    partial_closes: [],
  };
  const positions = R.sanitizePositions([pos]);
  const csv = [];
  for (let i = 0; i < 3; i++) csv.push([]);
  csv.push(mkRow({ ticker: 'AAA', entry: '01.07.2026', exit: '09.07.2026', exitP: '120', result: '1,5', msIdx: 14, ms: 'Yes' }));
  const aligned = R.alignWorksheet(csv, positions, 'Crypto').rows;

  const first = R.buildUpdate(aligned, [[], [], []], positions, {});
  assert(first.changed === true, 'a newly closed trade with history changes the manifest');
  assert(first.upgraded.length === 1 && first.upgraded[0].key === 'crypto#long#AAA|2026-07-01|2026-07-09',
    'it is written under the collision-safe key');
  assert(first.manifest['crypto#long#AAA|2026-07-01|2026-07-09'].kind === 'bot', 'the card is a bot timeline');
  assert(first.manifest['crypto#long#AAA|2026-07-01|2026-07-09'].en.indexOf('https://t.me/c/3869302680/6/900') >= 0,
    'the timeline links the real EN signal message');

  const second = R.buildUpdate(aligned, [[], [], []], positions, first.manifest);
  assert(second.changed === false && second.upgraded.length === 0,
    're-running over the same ledger is a no-op (idempotent, no commit)');

  // The input manifest is never mutated in place — the caller decides to write.
  const input = {};
  R.buildUpdate(aligned, [[], [], []], positions, input);
  assert(Object.keys(input).length === 0, 'buildUpdate does not mutate the manifest it was given');

  // Existing entries are preserved verbatim alongside the new card.
  const withPrior = R.buildUpdate(aligned, [[], [], []], positions,
    { 'ZZZ|2026-01-01|2026-01-02': { kind: 'legacy', en: 'PRIOR', ru: 'PRIOR' } });
  assert(withPrior.manifest['ZZZ|2026-01-01|2026-01-02'].en === 'PRIOR',
    'unrelated existing cards are preserved byte-for-byte');
}

// 4b) Positions that no worksheet pass can place are counted, not lost ----------
{
  const P = (sid) => ({ sheet_row_id: sid, ticker: 'AAA', direction: 'long',
    opened_at: '2026-07-01T10:00:00Z', closed_at: '2026-07-03T10:00:00Z' });
  const positions = [P('Crypto:4'), P('Equties:9'), P('Crypto'), P('Crypto:'), P(':7'), P('Crypto:4a'),
    P('Crypto:0'), P(''), { ticker: 'AAA' }, P('Forex:12'), P('crypto:5'), P('Equities:6')];
  const u = R.unplacedPositions(positions);
  assert(u.malformed.length === 7, 'sheet_row_id that is not "<worksheet>:<row >= 1>" is counted as malformed');
  assert(JSON.stringify(u.unknownWorksheet) === JSON.stringify(['Forex:12', 'crypto:5', 'Equities:6']),
    'a well-formed id on a worksheet the script does not read is counted separately (names are case-sensitive)');
  const placed = R.WORKSHEETS.reduce((n, w) => n + R.alignWorksheet([], positions, w.ws).total, 0);
  assert(placed === 2 && placed + u.malformed.length + u.unknownWorksheet.length === positions.length,
    'worksheet totals + malformed + unknown worksheet account for every exported position');

  const lines = R.unplacedReport(u);
  assert(lines.length === 2 && lines.every(l => l.indexOf('::warning title=review manifest::') === 0),
    'each kind gets its own warning line');
  assert(/^::warning title=review manifest::7 position\(s\) with a malformed sheet_row_id/.test(lines[0]) &&
    lines[0].indexOf('Crypto:4a') === -1, 'malformed ids are reported as a count only');
  assert(/3 position\(s\) on an unknown worksheet.*: Forex:12, crypto:5, Equities:6$/.test(lines[1]),
    'unknown-worksheet positions are listed by sheet_row_id');
  assert(R.unplacedReport(R.unplacedPositions([P('Crypto:4'), P('Equties:9')])).length === 0 &&
    R.unplacedReport(R.unplacedPositions([])).length === 0 && R.unplacedReport(R.unplacedPositions(null)).length === 0,
    'nothing is logged when every position can be placed');

  // What reaches the build log cannot start a second workflow command or flood it.
  const hostile = [];
  for (let i = 0; i < 25; i++) hostile.push(P('Tab' + i + ' %0A<b>,"\t' + 'y'.repeat(80) + ':3'));
  const hl = R.unplacedReport(R.unplacedPositions(hostile));
  assert(hl.length === 1 && !/[%<>"\t\r\n]/.test(hl[0]) && hl[0].indexOf('Tab0 ?0A?b????yyy') > 0,
    'listed values are reduced to a safe alphabet');
  const nl = R.unplacedReport(R.unplacedPositions([P('Crypto\n::error::x:3'), P('Crypto\r:3'), P('Crypto\u2028:3')]));
  assert(nl.length === 1 && /^::warning title=review manifest::3 position\(s\) with a malformed/.test(nl[0]) &&
    nl[0].indexOf('error') === -1, 'an id with a line break is malformed and never printed');
  assert(/, \.\.\. \(5 more\)$/.test(hl[0]) && hl[0].length < 1200, 'the list is capped at 20 entries of 40 characters');
}

// 4c) Two positions under one card key: counted and logged, behaviour unchanged --
{
  const mk = (sid, exitPrice, rr, enId) => ({
    sheet_row_id: sid, ticker: 'AAA', direction: 'long', status: 'closed', asset_class: 'crypto',
    result_rr: rr, exit_price: exitPrice,
    opened_at: '2026-07-01T09:00:00Z', closed_at: '2026-07-09T15:00:00Z',
    comment_en: 'Opening AAA.', comment_ru: 'Открываем AAA.',
    events: [
      { id: 1, event_type: 'opened', triggered_at: '2026-07-01T09:00:00Z', triggered_price: 100, message_id_en: enId, message_id_ru: enId + 1, payload: {} },
      { id: 2, event_type: 'closed', triggered_at: '2026-07-09T15:00:00Z', triggered_price: exitPrice, message_id_en: enId + 2, message_id_ru: enId + 3, payload: {} },
    ],
    partial_closes: [],
  });
  const other = Object.assign(mk('Crypto:8', 50, 2, 700), { ticker: 'BBB' });
  const positions = R.sanitizePositions([mk('Crypto:5', 120, 1.5, 900), mk('Crypto:6', 130, 2.5, 910), other]);
  const csv = [[], [], [],
    mkRow({ ticker: 'AAA', entry: '01.07.2026', exit: '09.07.2026', entryP: '100', exitP: '120', result: '1,5' }),
    mkRow({ ticker: 'AAA', entry: '01.07.2026', exit: '09.07.2026', entryP: '101', exitP: '130', result: '2,5' }),
    mkRow({ ticker: 'BBB', entry: '01.07.2026', exit: '09.07.2026', entryP: '40', exitP: '50', result: '2' }),
  ];
  const a = R.alignWorksheet(csv, positions, 'Crypto');
  assert(a.matched === 3 && a.ambiguous.length === 0, 'both same-key positions are placed (sheet order)');

  const res = R.buildUpdate(a.rows, [[], [], []], positions, {});
  const key = 'crypto#long#AAA|2026-07-01|2026-07-09';
  assert(res.collisions.length === 1 && res.collisions[0].key === key &&
    JSON.stringify(res.collisions[0].positions) === JSON.stringify(['Crypto:5', 'Crypto:6']),
    'the shared card key is reported with both sheet_row_id, the other trade is not');
  const lines = R.collisionReport(res.collisions);
  assert(lines.length === 1 &&
    lines[0] === '::warning title=review manifest::1 card key(s) shared by 2 positions, the card of the last sheet row is shown for each of them: Crypto:5, Crypto:6',
    'one warning line with the number of shared keys and the positions');

  // Behaviour is exactly what build_review_manifest.js does on its own: the
  // later sheet row wins.
  const B = require(path.join(__dirname, '..', 'build_review_manifest.js'));
  const plain = {};
  B.fill(B.reconcile({ crypto: a.rows, equities: [[], [], []], supabase: { positions: positions }, manifest: plain }), plain);
  assert(JSON.stringify(res.manifest) === JSON.stringify(plain), 'the manifest is byte-identical to reconcile() + fill() without the counter');
  assert(res.manifest[key].en.indexOf('/910') >= 0 && res.manifest[key].en.indexOf('/900') === -1,
    'unchanged behaviour: the card of the later sheet row is the one kept');

  const single = R.buildUpdate(R.alignWorksheet(csv.slice(0, 4), positions.slice(0, 1), 'Crypto').rows, [[], [], []], positions.slice(0, 1), {});
  assert(single.collisions.length === 0 && R.collisionReport(single.collisions).length === 0,
    'no warning when every card key belongs to one position');
}

// 5) Closed-only policy holds in the automation --------------------------------
{
  const pos = {
    sheet_row_id: 'Crypto:5', ticker: 'BBB', direction: 'short', status: 'partially_closed',
    asset_class: 'crypto', result_rr: null, exit_price: null,
    opened_at: '2026-07-01T09:00:00Z', closed_at: null,
    comment_en: 'Opening BBB.', comment_ru: 'Открываем BBB.',
    events: [{ id: 1, event_type: 'opened', triggered_at: '2026-07-01T09:00:00Z', triggered_price: 100, message_id_en: 901, message_id_ru: 801, payload: {} }],
    partial_closes: [],
  };
  const positions = R.sanitizePositions([pos]);
  const csv = [[], [], [], mkRow({ ticker: 'BBB', dir: 'Short', status: 'Open', entry: '01.07.2026', exit: '', exitP: '', result: '', msIdx: 14, ms: 'Yes' })];
  const res = R.buildUpdate(csv, [[], [], []], positions, {});
  assert(res.changed === false && res.upgraded.length === 0,
    'a still-open position is never carded by the refresh (no half-written timeline)');
}

// 6) RPC request contract ------------------------------------------------------
{
  const req = R.rpcRequest('https://proj.supabase.co/', 'PUB_KEY', 'TOKEN');
  assert(req.url === 'https://proj.supabase.co/rest/v1/rpc/export_review_card_data',
    'posts to /rest/v1/rpc/export_review_card_data with the trailing slash normalised');
  assert(req.options.method === 'POST', 'the export is a POST');
  assert(req.options.headers.apikey === 'PUB_KEY', 'apikey header carries the publishable key');
  assert(req.options.headers['Content-Type'] === 'application/json', 'Content-Type is application/json');
  assert(!('Authorization' in req.options.headers),
    'no Authorization/service-role header is sent — the token is the only gate');
  assert(req.options.body === '{"p_token":"TOKEN"}', 'the token is passed as the p_token argument');

  let threw = null;
  try { R.rpcRequest('http://proj.supabase.co', 'PUB_KEY', 'TOKEN'); } catch (e) { threw = e; }
  assert(threw !== null, 'a plaintext http:// URL is refused (the token is in the body)');
}

// 7) Response validation and nesting -------------------------------------------
{
  const payload = {
    generated_at: '2026-07-27T07:00:00Z',
    positions: [
      { id: 331, sheet_row_id: 'Crypto:47', ticker: 'CL', direction: 'long', status: 'closed',
        asset_class: 'crypto', result_rr: 2.62, exit_price: 84,
        opened_at: '2026-07-10T12:03:56.923Z', closed_at: '2026-07-27T06:15:05.353Z',
        comment_en: 'EN open.', comment_ru: 'RU open.' },
      { id: 337, sheet_row_id: 'Crypto:49', ticker: 'ETH', direction: 'short', status: 'closed',
        asset_class: 'crypto', result_rr: -1, exit_price: 1941,
        opened_at: '2026-07-23T16:28:29.917Z', closed_at: '2026-07-26T22:35:04.995Z',
        comment_en: 'EN open.', comment_ru: 'RU open.' },
    ],
    events: [
      { position_id: 331, id: 1, event_type: 'opened', triggered_at: '2026-07-10T12:03:56.923Z', triggered_price: 72.77, message_id_en: 1128, message_id_ru: 1098, payload: {} },
      { position_id: 337, id: 2, event_type: 'opened', triggered_at: '2026-07-23T16:28:29.917Z', triggered_price: 1887.38, message_id_en: 1316, message_id_ru: 1291, payload: {} },
      { position_id: 999, id: 3, event_type: 'opened', triggered_at: '2026-07-01T00:00:00Z', triggered_price: 1, message_id_en: 1, message_id_ru: 1, payload: {} },
    ],
    partial_closes: [
      { position_id: 331, id: 7, closed_at: '2026-07-22T08:26:11.301Z', exit_price: 87.22, pct_closed: 25 },
    ],
  };

  const grouped = R.groupLifecycle(payload);
  assert(grouped.length === 2, 'one entry per exported position');
  assert(grouped[0].events.length === 1 && grouped[0].events[0].message_id_ru === 1098,
    'events are nested under their own position by position_id');
  assert(grouped[1].events.length === 1 && grouped[1].events[0].message_id_en === 1316,
    'a second position does not inherit the first one\'s history');
  assert(grouped[0].partial_closes.length === 1 && grouped[1].partial_closes.length === 0,
    'partial closes are nested by position_id too');
  assert(!grouped.some(p => p.events.some(e => e.position_id === 999)),
    'an orphan event is dropped rather than attached to an arbitrary position');

  // The client-side whitelist still applies to the RPC payload.
  const clean = R.sanitizePositions(grouped);
  assert(!('id' in clean[0]) && !('position_id' in clean[0].events[0]),
    'join keys are stripped after nesting — nothing extra reaches the manifest');

  function rejects(mutate, what) {
    const bad = JSON.parse(JSON.stringify(payload));
    mutate(bad);
    let threw = null;
    try { R.groupLifecycle(bad); } catch (e) { threw = e; }
    assert(threw !== null, 'rejects ' + what);
  }
  rejects(p => { delete p.generated_at; }, 'a payload with no generated_at');
  rejects(p => { p.positions = null; }, 'a payload whose positions is not an array');
  rejects(p => { p.events = {}; }, 'a payload whose events is not an array');
  rejects(p => { delete p.partial_closes; }, 'a payload missing partial_closes entirely');
  rejects(p => { p.positions = []; }, 'an empty export (a truncated response, not a real no-op)');
  rejects(p => { delete p.positions[0].id; }, 'a position with no id to join on');
  rejects(p => { delete p.positions[1].sheet_row_id; }, 'a position with no sheet_row_id');
  rejects(p => { p.positions[1].id = 331; }, 'duplicate position ids (ambiguous join)');
  [null, [], 'ok', 42].forEach(function (v) {
    let threw = null;
    try { R.groupLifecycle(v); } catch (e) { threw = e; }
    assert(threw !== null, 'rejects a non-object payload (' + JSON.stringify(v) + ')');
  });
}

// 8) Missing secrets are a hard failure, not a silent skip ----------------------
{
  const full = {
    SUPABASE_URL: 'https://proj.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'PUB_KEY',
    SUPABASE_CARD_EXPORT_KEY: 'TOKEN',
  };
  const cfg = R.resolveConfig(full);
  assert(cfg.baseUrl === 'https://proj.supabase.co' && cfg.token === 'TOKEN' && cfg.publishableKey === 'PUB_KEY',
    'a fully configured environment resolves');

  const noUrl = Object.assign({}, full); delete noUrl.SUPABASE_URL;
  assert(R.resolveConfig(noUrl).baseUrl.indexOf('https://') === 0,
    'SUPABASE_URL is optional and defaults to the project URL');

  ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_CARD_EXPORT_KEY'].forEach(function (name) {
    const env = Object.assign({}, full); delete env[name];
    let threw = null;
    try { R.resolveConfig(env); } catch (e) { threw = e; }
    assert(threw !== null && String(threw.message).indexOf(name) >= 0,
      'a missing ' + name + ' fails loudly and names the secret');
  });

  // The old service-role no-op must be gone: having only that key is not enough.
  let threw = null;
  try { R.resolveConfig({ SUPABASE_SERVICE_ROLE_KEY: 'legacy' }); } catch (e) { threw = e; }
  assert(threw !== null, 'a service-role key alone no longer satisfies the config');
}

// 9) HTTP failures abort — nothing is written, no secret is echoed --------------
{
  function fakeFetch(status, body) {
    const f = function (url, options) {
      f.last = { url, options };
      return Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        text: () => Promise.resolve(body == null ? '' : body),
      });
    };
    return f;
  }

  const good = JSON.stringify({
    generated_at: '2026-07-27T07:00:00Z',
    positions: [{ id: 1, sheet_row_id: 'Crypto:5', ticker: 'AAA' }],
    events: [], partial_closes: [],
  });

  const cases = [
    [401, '{"message":"invalid export token","hint":"TOKEN"}', 'a 401 rejected token'],
    [403, 'forbidden', 'a 403'],
    [500, 'boom', 'a 5xx'],
  ];
  Promise.all(cases.map(function (c) {
    const f = fakeFetch(c[0], c[1]);
    return R.fetchLifecycle('https://proj.supabase.co', 'PUB_KEY', 'TOKEN', f)
      .then(() => ({ err: null }), err => ({ err }));
  })).then(function (results) {
    results.forEach(function (r, i) {
      assert(r.err !== null, cases[i][2] + ' aborts the run instead of returning zero positions');
      const msg = String(r.err && r.err.message);
      assert(msg.indexOf('TOKEN') === -1 && msg.indexOf('PUB_KEY') === -1,
        'the ' + cases[i][0] + ' error message leaks neither the token nor the response body');
    });

    const f = fakeFetch(200, 'not json at all');
    return R.fetchLifecycle('https://proj.supabase.co', 'PUB_KEY', 'TOKEN', f)
      .then(() => ({ err: null }), err => ({ err }));
  }).then(function (r) {
    assert(r.err !== null, 'a 200 with a non-JSON body aborts the run');

    const f = fakeFetch(200, good);
    return R.fetchLifecycle('https://proj.supabase.co', 'PUB_KEY', 'TOKEN', f)
      .then(positions => ({ positions, sent: f.last }));
  }).then(function (r) {
    assert(r.positions.length === 1 && r.positions[0].sheet_row_id === 'Crypto:5',
      'a valid export is sanitised and returned');
    assert(r.sent.url.indexOf('/rest/v1/rpc/export_review_card_data') > 0 &&
      r.sent.options.headers.apikey === 'PUB_KEY' &&
      JSON.parse(r.sent.options.body).p_token === 'TOKEN',
      'the live call uses exactly the documented request contract');
    finish();
  }).catch(function (err) {
    console.error('  FAIL - unexpected rejection: ' + err.message);
    failures++;
    finish();
  });
}

function finish() {
  console.log(failures === 0 ? '\nAll refresh-automation tests passed.' : '\n' + failures + ' assertion(s) failed.');
  process.exit(failures === 0 ? 0 : 1);
}
