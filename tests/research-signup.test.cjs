// Static and prerender checks for the report-page signup. No network access.
// Run: node tests/research-signup.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const src = read('research-signup.js');
const TEXT = eval('(' + /var TEXT = (\{[\s\S]*?\n  \});/.exec(src)[1] + ')');

test('release list ships closed', () => {
  assert.match(src, /var ENABLED_SLUGS = \{ ru: \[\], en: \[\] \};/);
});

test('copy: both locales complete, no dashes, banned words, emoji or exclamation marks', () => {
  assert.deepEqual(Object.keys(TEXT.ru), Object.keys(TEXT.en));
  for (const lang of ['ru', 'en']) {
    for (const [key, value] of Object.entries(TEXT[lang])) {
      const text = value.replace(/<[^>]+>/g, '');
      assert.doesNotMatch(text, /[\u2013\u2014!]|сигнал|\p{Extended_Pictographic}/iu, `${lang}.${key}`);
      if (lang === 'en') assert.doesNotMatch(text, /[а-яё]/i, key);
    }
  }
});

test('no password field, no trial RPC, code accepts 6 to 10 digits', () => {
  assert.doesNotMatch(src, /type="password"|start_web_trial/);
  assert.match(src, /token\.length < 6 \|\| token\.length > 10/);
  assert.match(src, /type: 'email'/);
});

test('confirm page only redirects when a report signup is pending', () => {
  assert.match(read('confirm.html'), /research-signup-return\.js/);
  const store = {};
  const win = { localStorage: { getItem: k => store[k] ?? null, removeItem: k => delete store[k] }, location: { replace: u => (win.to = u) } };
  new Function('window', read('research-signup-return.js'))(win);
  assert.equal(win.BelfedSignupReturn.resume({ access_token: 'a' }), false);
  store.bf_rs_pending = JSON.stringify({ slug: '../admin', lang: 'ru', ts: Date.now() });
  assert.equal(win.BelfedSignupReturn.pending(), null);
  store.bf_rs_pending = JSON.stringify({ slug: 'abc-report', lang: 'ru', ts: Date.now() - 2 * 3600e3 });
  assert.equal(win.BelfedSignupReturn.pending(), null);
  store.bf_rs_pending = JSON.stringify({ slug: 'abc-report', lang: 'en', ts: Date.now() });
  assert.equal(win.BelfedSignupReturn.resume({ access_token: 'a' }), true);
  assert.equal(win.to, '/analytics-view.html?slug=abc-report&lang=en&from=signup');
});

test('prerender adds the script to report pages and not to the index', async () => {
  const page = '<!doctype html><html><head><link rel="canonical" href="x"></head><body><main>' + 'x'.repeat(2500) + '</main></body></html>';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/research-list')) return res.end(JSON.stringify({ ok: true, items: [{ slug: 'qa-report' }] }));
    res.end(page);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-prerender-'));
  fs.writeFileSync(path.join(dir, 'CNAME'), 'belfed.ru\n');
  try {
    await new Promise((resolve, reject) => execFile(process.execPath, [path.join(root, 'scripts/prerender-research.mjs')], {
      cwd: dir,
      env: { ...process.env, RESEARCH_LANG: 'ru', SITE_ORIGIN: 'https://belfed.ru', FUNCTIONS_BASE: `http://127.0.0.1:${server.address().port}` },
    }, (error, out, err) => (error ? reject(new Error(err)) : resolve())));
    const report = fs.readFileSync(path.join(dir, 'research/qa-report/index.html'), 'utf8');
    assert.equal(report.match(/<script src="\/research-signup\.js" defer><\/script>/g).length, 1);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'research/index.html'), 'utf8'), /research-signup/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
