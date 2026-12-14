// Playwright check of the «Правка в Telegram» card in admin-analytics.html (v46).
// Usage: node tests/report-edit-tg-browser.cjs <repo-root> [screenshot-dir]
const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const root = process.argv[2] || process.cwd();
const shots = process.argv[3] || null;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('dialog', d => d.accept());
      const report = { id: 'qa-report', slug: 'qa', status: 'published', report_date: '2026-11-29',
        report_type: 'weekly', title_ru: 'Тест', title_en: 'Test',
        pdf_url_ru:'https://qa.test/old.pdf', tg_message_ids_ru:{cover:12, pdf_error:'upload failed'} };
      const sections = [0, 1, 2, 3].map(p => ({ id: 's' + p, report_id: 'qa-report', position: p, is_conclusion: false,
        headline_ru: 'З' + p, headline_en: 'H' + p, body_ru: 'текст', body_en: 'text', chart_images: [] }));
      const calls = [];
      await page.route('**/*', async route => {
        if (route.request().url() === 'https://qa.test/admin-pdf-delivery.js')
          return route.fulfill({ path: root + '/admin-pdf-delivery.js', contentType: 'text/javascript' });
        const req = route.request(), url = req.url();
        if (url.includes('supabase-js')) return route.fulfill({ contentType: 'text/javascript',
          body: `window.supabase={createClient:()=>({
            auth:{getSession:async()=>({data:{session:{access_token:'test',expires_at:9999999999,user:{id:'test'}}}}), refreshSession:async()=>({data:{}})},
            from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{subscription_status:'admin'}})})})})
          })};` });
        if (url.includes('/functions/v1/analytics-admin-action')) {
          const b = req.postDataJSON(); calls.push(b);
          let data = {};
          if (b.action === 'get') data = { report, sections };
          if (b.action === 'retry_pdf') data = {ok:true, pdf_only:true, results:{ru:{pdf_msg_id:123}}};
          if (b.action === 'save') data = { ok: true, report_id: 'qa-report' };
          if (b.action === 'edit_tg') data = { ok: true, edit_status: {
            ru: { cover: 'ok', sections: [ { position: 0, photo: 'ok', charts: 'ok' }, { position: 1, photo: 'stale' },
              { position: 2, photo: 'error', charts: 'rate_limited' }, { position: 3, skipped: 'linked_section' } ] },
            en: { cover: 'ok', sections: [ { position: 0, photo: 'ok', charts: 'ok' }, { position: 1, photo: 'ok' },
              { position: 2, photo: 'ok', charts: 'ok' }, { position: 3, skipped: 'linked_section' } ] } } };
          return route.fulfill({ json: data });
        }
        if (url.startsWith('https://qa.test/admin-analytics.html')) return route.fulfill({ contentType: 'text/html',
          body: fs.readFileSync(`${root}/admin-analytics.html`, 'utf8') });
        return route.fulfill({ body: '' });
      });
      await page.goto('https://qa.test/admin-analytics.html?id=qa-report');
      await page.waitForFunction(() => state.destination === 'report' && document.body.classList.contains('ready'), null, { timeout: 8000 })
        .catch(e => { throw new Error('page not ready: ' + errors.join(' | ') + ' ' + e.message.slice(0, 200)); });
      await page.locator('#edit-tg-card').waitFor({ state: 'visible' });
      const panel = page.locator('#pdf-delivery');
      assert.match(await panel.textContent(), /RU/);
      if (shots) await page.screenshot({path:shots + '/pdf-' + width + '.png'});
      await panel.locator('button').click();
      await page.waitForFunction(() => document.querySelector('#pdf-delivery .ok'));
      assert.deepEqual(calls.filter(c=>!['get','email_stats'].includes(c.action)), [{action:'retry_pdf',report_id:report.id,langs:['ru']}]);
      await page.evaluate(() => {
        document.getElementById('cb-lang-ru').checked = true;
        state.pdf.ru = {file:new File(['%PDF'], 'new.pdf'), url:null};
        sb.storage = {from:()=>({upload:async()=>({error:{message:'offline'}})})};
        return onEditTg();
      });
      assert.match(await page.locator('#top-msg').textContent(),/Прежняя ссылка сохранена/);
      assert.equal(await page.isEnabled('#btn-edit-tg'),true);
      assert.equal(calls.some(c=>c.action === 'save' || c.action === 'edit_tg'),false);
      await page.evaluate(() => {
        sb.storage = {from:()=>({upload:async()=>({error:null})})};
      });

      // no language selected -> nothing is sent
      await page.evaluate(() => { document.getElementById('cb-lang-ru').checked = false; document.getElementById('cb-lang-en').checked = false; });
      await page.click('#btn-edit-tg');
      assert.equal(calls.filter(c => c.action === 'edit_tg').length, 0);

      // bad section numbers -> nothing is sent
      await page.check('#cb-lang-ru'); await page.check('#cb-lang-en');
      await page.check('#cb-edit-replace-charts');
      await page.fill('#f-edit-chart-sections', '0, x');
      await page.click('#btn-edit-tg');
      assert.equal(calls.filter(c => c.action === 'edit_tg').length, 0);

      await page.fill('#f-edit-chart-sections', '3, 1 3');
      await page.click('#btn-edit-tg');
      await page.waitForFunction(() => document.getElementById('edit-tg-result').textContent.includes('RU'));
      const saveIdx = calls.findIndex(c => c.action === 'save');
      const editIdx = calls.findIndex(c => c.action === 'edit_tg');
      assert.ok(saveIdx >= 0 && editIdx > saveIdx, 'save happens before edit_tg');
      const edit = calls[editIdx];
      assert.deepEqual(edit.langs, ['ru', 'en']);
      assert.equal(edit.replace_charts, true);
      assert.deepEqual(edit.chart_positions, [0, 2]);
      const res = await page.locator('#edit-tg-result').textContent();
      assert.match(res, /RU: секций без ошибок 2; проблемы: секция 3: подпись error, графики rate_limited/);
      assert.match(res, /EN: секций без ошибок 3/);
      assert.match(res, /Повторить только эти секции: 3/);
      assert.equal(await page.inputValue('#f-edit-chart-sections'), '3');
      assert.equal(await page.isChecked('#cb-lang-ru'), true);
      assert.equal(await page.isChecked('#cb-lang-en'), true);

      // without replace_charts the payload carries no chart fields
      await page.uncheck('#cb-edit-replace-charts');
      await page.click('#btn-edit-tg');
      await page.waitForTimeout(300);
      const last = calls.filter(c => c.action === 'edit_tg').pop();
      assert.match(calls.find(c=>c.action === 'save').pdf_url_ru, /\/pdf\/\d+_ru\.pdf$/);
      assert.equal(last.replace_charts, undefined);
      assert.equal(last.chart_positions, undefined);

      if (shots) {
        await page.locator('#edit-tg-card').scrollIntoViewIfNeeded();
        await page.check('#cb-edit-replace-charts');
        await page.locator('#edit-tg-card').screenshot({ path: `${shots}/edit-tg-card-${width}.png` });
      }

      // drafts do not show the card
      report.status = 'draft';
      await page.evaluate(() => syncFromBackend('qa-report'));
      await page.waitForFunction(() => document.getElementById('edit-tg-card').style.display === 'none');
      assert.deepEqual(errors, []);
      await page.close();
      console.log('ok', width);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
