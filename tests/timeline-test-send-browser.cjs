// Browser QA: «Тест себе» for timeline posts saves a draft and requests analysis-publish preview only.
const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const root = process.argv[2] || process.cwd();

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [], calls = [];
      let previewReply = { status: 200, json: { ok: true, format: 'post', results: [{ lang: 'ru', ok: true }, { lang: 'en', ok: true }] } };
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', async route => {
        const req = route.request(), url = req.url();
        if (url === 'https://qa.test/admin-pdf-delivery.js') return route.fulfill({ path: root + '/admin-pdf-delivery.js', contentType: 'text/javascript' });
        if (url.includes('supabase-js')) return route.fulfill({ contentType: 'text/javascript', body: `
          const chain = () => { const q = new Proxy(function(){}, { get: (_, k) => k === 'then' ? undefined : k === 'error' ? null
            : k === 'maybeSingle' || k === 'single' ? async () => ({ data: { id: 'tl1', slug: 'tl-slug', subscription_status: 'admin' } }) : () => q }); return q; };
          window.supabase = { createClient: () => ({
            auth: { getSession: async () => ({ data: { session: { access_token: 'test', expires_at: 9999999999, user: { id: 'test' } } } }) },
            from: () => chain(), storage: { from: () => ({ upload: async () => ({}) }) } }) };` });
        if (url.includes('/functions/v1/analysis-publish')) {
          calls.push(req.postDataJSON());
          if (!previewReply) {
            const a = req.postDataJSON().action;
            return route.fulfill(a === 'publish' ? { status: 400, json: { error: 'already_published', hint: 'republish_missing' } } : { json: { ok: true, slug: 'x', sent: ['ru'] } });
          }
          return route.fulfill({ status: previewReply.status, json: previewReply.json });
        }
        if (url.includes('/functions/v1/')) return route.fulfill({ json: {} });
        if (url.startsWith('https://qa.test/admin-analytics.html')) return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(`${root}/admin-analytics.html`, 'utf8') });
        return route.fulfill({ body: '' });
      });
      await page.goto('https://qa.test/admin-analytics.html');
      await page.waitForFunction(() => document.body.classList.contains('ready') && document.getElementById('tl-cap-ru'));
      await page.locator('#tl-headline-ru').fill('Заголовок');
      await page.locator('#tl-headline-en').fill('Headline');
      await page.locator('#tl-body-ru').fill('Текст теста');
      await page.locator('#tl-body-en').fill('Test body');
      await page.locator('#tl-cat-chips button').first().click();

      // Empty EN text with EN ticked: blocked, nothing is sent.
      await page.locator('#tl-body-en').fill('');
      await page.click('#btn-test-send');
      assert.match(await page.locator('#top-msg').textContent(), /EN текст пуст/);
      assert.equal(calls.length, 0);
      await page.locator('#tl-body-en').fill('Test body');

      await page.click('#btn-test-send');
      await page.waitForFunction(() => /Тест отправлен/.test(document.getElementById('top-msg').textContent));
      assert.deepEqual(calls.map(c => c.action), ['preview']);
      assert.equal(calls[0].post_id, 'tl1');
      assert.doesNotMatch(await page.locator('#top-msg').textContent(), /ошибк/);
      assert.equal(await page.locator('#btn-test-send').isDisabled(), false);

      previewReply = { status: 400, json: { error: 'preview_failed', results: [{ lang: 'ru', ok: true }, { lang: 'en', ok: false, error: 'caption_too_long' }] } };
      await page.click('#btn-test-send');
      await page.waitForFunction(() => /EN: caption_too_long/.test(document.getElementById('top-msg').textContent));
      assert.equal(calls.length, 2);
      assert.ok(calls.every(c => c.action === 'preview'), 'a test never publishes');

      // Post already sent to EN only: publish falls back to republish_missing instead of failing.
      calls.length = 0;
      previewReply = null;
      page.once('dialog', d => d.accept());
      await page.evaluate(() => publishTimelinePost());
      await page.waitForFunction(() => /Опубликовано ✓|TG публикация не удалась/.test(document.getElementById('top-msg').textContent));
      assert.deepEqual(calls.map(c => c.action), ['publish', 'republish_missing']);
      assert.match(await page.locator('#top-msg').textContent(), /Опубликовано ✓/);

      await page.locator('#top-msg').scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).length);
      assert.equal(overflow, 0, 'layout overflow');
      assert.deepEqual(errors, []);
      if (process.argv[3]) await page.screenshot({ path: `${process.argv[3]}/timeline-test-send-${width}.png` });
      console.log(`${root}: ${width}px timeline test send: PASS`);
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
