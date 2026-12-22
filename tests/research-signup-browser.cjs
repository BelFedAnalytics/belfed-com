// Playwright check of the report-page email-code signup on a 390px screen.
// Every network request is served locally or mocked: nothing reaches Supabase,
// and no email is sent.
// Usage: node tests/research-signup-browser.cjs [repo-root] [screenshot-dir]
// Needs playwright and @supabase/supabase-js (for its browser build).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(process.argv[2] || process.cwd());
const shots = process.argv[3] || null;
const SDK = fs.readFileSync(path.join(path.dirname(require.resolve('@supabase/supabase-js/package.json')), 'dist/umd/supabase.js'), 'utf8');
const lang = /<html lang="en"/.test(fs.readFileSync(path.join(root, 'research/index.html'), 'utf8').slice(0, 300)) ? 'en' : 'ru';
const SLUG = '2026-12-10-2018-vs-2026';
const ORIGIN = lang === 'ru' ? 'https://belfed.ru' : 'https://belfed.com';
const SUPA = 'https://obujqvqqmyfcfflhqvud.supabase.co';

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const user = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'reader@qa.test', email_confirmed_at: '2026-12-01T00:00:00Z' };
function session() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user };
}
const report = { id: 'r1', slug: SLUG, status: 'published', report_date: '2026-12-10', report_type: 'weekly', tags: ['SMH'], title_ru: 'Снова 2018-й: тот же страх, другая ФРС', title_en: '2018 again: same fear, different Fed', subtitle_ru: 'Сравниваем 2026 и 2018 годы.', subtitle_en: 'Comparing 2026 with 2018.' };
const sections = [{ id: 's1', position: 1, headline_ru: 'Полный раздел', headline_en: 'Full section', body_ru: 'Текст только для участников.', body_en: 'Members only text.' }];

async function open(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: opts.dark ? 'dark' : 'light' });
  const log = { otp: [], verify: [], funnel: [], other: [], errors: [] };
  const mock = { access: true, verify: 'ok', otp: 'ok', enabled: true, ...opts };
  if (opts.loggedIn) {
    await context.addInitScript(([s]) => { if (!sessionStorage.getItem('qa')) { localStorage.setItem('sb-obujqvqqmyfcfflhqvud-auth-token', s); sessionStorage.setItem('qa', '1'); } }, [JSON.stringify(session())]);
  }
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (body, status = 200) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.href.startsWith('https://cdn.jsdelivr.net/npm/@supabase/supabase-js')) return route.fulfill({ contentType: 'text/javascript', body: SDK });
    if (url.origin === SUPA) {
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = () => JSON.parse(req.postData() || '{}');
      if (url.pathname === '/auth/v1/otp') {
        log.otp.push({ ...body(), redirect: url.searchParams.get('redirect_to') });
        if (mock.otp === 'rate') return json({ code: 429, error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' }, 429);
        return json({});
      }
      if (url.pathname === '/auth/v1/verify') {
        log.verify.push(body());
        if (mock.verify !== 'ok') return json({ code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' }, 403);
        return json(session());
      }
      if (url.pathname === '/auth/v1/user') return json(user);
      if (url.pathname === '/functions/v1/research-funnel') {
        log.funnel.push(body());
        // Behaves like a function that is not deployed yet.
        return mock.funnelMissing ? route.fulfill({ status: 404, body: 'not found' }) : json({ ok: true });
      }
      if (url.pathname === '/functions/v1/analytics-get') {
        const signedIn = (req.headers().authorization || '').endsWith('.sig');
        return signedIn && mock.access ? json({ ok: true, report, sections }) : json({ ok: true, report, sections: [], gated: true });
      }
      if (url.pathname === '/rest/v1/subscriptions') return json([]);
      if (url.pathname === '/rest/v1/profiles') return json({ id: user.id, subscription_status: mock.access ? 'trial' : 'expired', trial_end: mock.access ? '2099-01-01T00:00:00Z' : '2026-01-01T00:00:00Z' });
      log.other.push(url.pathname);
      return json({});
    }
    if (url.origin === ORIGIN) {
      let file = path.join(root, decodeURIComponent(url.pathname));
      if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
      let data = fs.readFileSync(file);
      // Same injection as the prerender step; the release list is opened for the test.
      if (url.pathname.startsWith('/research/') && file.endsWith('.html')) data = String(data).replace('</body>', '<script src="/research-signup.js" defer></script></body>');
      if (url.pathname === '/research-signup.js' && mock.enabled) data = String(data).replace('var ENABLED_SLUGS = { ru: [], en: [] };', "var ENABLED_SLUGS = { ru: ['*'], en: ['*'] };");
      return route.fulfill({ contentType: types[path.extname(file)] || 'application/octet-stream', body: data });
    }
    return route.fulfill({ status: 204, body: '' });
  });
  const page = await context.newPage();
  page.on('pageerror', e => log.errors.push(e.message));
  return { context, page, log, mock };
}

const pageUrl = `${ORIGIN}/research/${SLUG}/?utm_source=threads&utm_medium=social&utm_campaign=qa`;
async function shot(page, name, el) {
  if (!shots) return;
  if (el) await page.locator(el).evaluate(n => n.scrollIntoView({ behavior: 'instant', block: 'start' }));
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(shots, `${lang}-${name}.png`) });
}
async function submitEmail(page, email, marketing) {
  await page.fill('#bfEmail', email);
  await page.check('#bfTerms');
  if (marketing) await page.check('#bfMarketing');
  await page.click('#bfSignup button[type=submit]');
}
async function noOverflow(page) {
  assert.equal(await page.evaluate(() => {
    const card = document.getElementById('bfSignup');
    const r = card.getBoundingClientRect();
    return [...card.querySelectorAll('*')].filter(n => n.getBoundingClientRect().width && (n.getBoundingClientRect().right > r.right + 0.5 || n.getBoundingClientRect().left < r.left - 0.5)).length;
  }), 0, 'nothing sticks out of the card');
}
const done = name => console.log('ok', lang, name);

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    { // not released: page untouched
      const { page, context, log } = await open(browser, { enabled: false });
      await page.goto(pageUrl);
      await page.waitForTimeout(500);
      assert.equal(await page.locator('#bfSignup').count(), 0);
      assert.ok(await page.locator('.gate a.btn.primary').first().isVisible());
      assert.equal(log.funnel.length, 0);
      await context.close(); done('not released: old block stays');
    }
    { // new user, marketing ticked, reload in between
      const { page, context, log } = await open(browser);
      await page.goto(pageUrl);
      await page.waitForSelector('#bfEmail');
      assert.equal(await page.locator('#bfSignup').count(), 1);
      assert.equal(await page.locator('#bfSignup input[type=password]').count(), 0);
      assert.equal(await page.isChecked('#bfMarketing'), false);
      assert.equal(await page.locator('.gate:not(.bf-gate-link):visible').count(), 0);
      assert.ok(await page.locator('.bf-gate-link').count() >= 1);
      assert.equal(await page.locator('main a[href*="t.me/belfedbot"]:visible').count(), 0);
      await shot(page, '01-email', '#bfSignup');
      await page.click('#bfSignup button[type=submit]');
      assert.ok((await page.textContent('#bfSignup .err')).length > 0);
      await page.fill('#bfEmail', 'reader@qa.test');
      await page.click('#bfSignup button[type=submit]');
      assert.equal(log.otp.length, 0, 'no request without consent');
      await shot(page, '02-consent-required', '#bfSignup');
      await submitEmail(page, 'Reader@QA.test', true);
      await page.waitForSelector('#bfCode');
      const sent = log.otp[0];
      assert.equal(sent.email, 'reader@qa.test');
      assert.equal(sent.redirect, ORIGIN + '/confirm.html');
      assert.equal(sent.create_user, true);
      for (const k of ['accept_privacy', 'accept_terms']) assert.equal(sent.data[k], true);
      for (const k of ['privacy_consent_at', 'terms_consent_at', 'consent_user_agent']) assert.ok(sent.data[k]);
      assert.equal(sent.data.consent_locale, lang);
      assert.equal(sent.data.source, 'web_signup');
      assert.equal(await page.getAttribute('#bfCode', 'autocomplete'), 'one-time-code');
      assert.equal(await page.getAttribute('#bfCode', 'inputmode'), 'numeric');
      assert.ok(await page.isDisabled('.resend'));
      await noOverflow(page);
      await shot(page, '03-code', '#bfSignup');
      await page.reload();
      await page.waitForSelector('#bfCode');
      assert.equal(await page.textContent('#bfSignup .addr'), 'reader@qa.test');
      assert.equal(log.otp.length, 1, 'reload does not send again');
      await page.fill('#bfCode', '123 456');
      await Promise.all([page.waitForURL(/analytics-view\.html/), page.click('#bfSignup button[type=submit]')]);
      assert.equal(log.verify[0].type, 'email');
      assert.equal(log.verify[0].token, '123456');
      const to = new URL(page.url());
      assert.equal(to.searchParams.get('slug'), SLUG);
      assert.equal(to.searchParams.get('lang'), lang);
      await page.waitForSelector('.welcome-note');
      await page.waitForSelector('.section-headline');
      await shot(page, '04-full-report');
      const events = log.funnel.filter(f => f.action === 'event');
      for (const e of ['card_view', 'email_submitted', 'code_sent', 'code_verified', 'report_opened']) assert.ok(events.some(f => f.event === e), e);
      assert.equal(events.filter(f => f.event === 'card_view').length, 1);
      for (const f of events) {
        assert.ok(!JSON.stringify(f).includes('@') && !JSON.stringify(f).includes(user.id));
        assert.equal(f.utm_source, 'threads'); assert.equal(f.slug, SLUG); assert.ok(f.tab_id);
      }
      assert.equal(log.funnel.filter(f => f.action === 'consent').length, 1);
      assert.deepEqual(log.errors, []);
      await context.close(); done('new user');
    }
    { // existing user, no marketing, events function not deployed
      const { page, context, log } = await open(browser, { funnelMissing: true });
      await page.goto(pageUrl);
      await submitEmail(page, 'old@qa.test', false);
      await page.fill('#bfCode', '12345678');
      await Promise.all([page.waitForURL(/analytics-view\.html/), page.click('#bfSignup button[type=submit]')]);
      await page.waitForSelector('.section-headline');
      assert.equal(log.funnel.filter(f => f.action === 'consent').length, 0);
      assert.ok(!log.other.some(p => p.includes('start_web_trial')));
      await context.close(); done('existing user, function missing');
    }
    { // expired access: subscription offer
      const { page, context } = await open(browser, { access: false });
      await page.goto(pageUrl);
      await submitEmail(page, 'expired@qa.test', false);
      await page.fill('#bfCode', '123456');
      await Promise.all([page.waitForURL(/analytics-view\.html/), page.click('#bfSignup button[type=submit]')]);
      const offer = page.locator(lang === 'ru' ? '.access-offer a[href="/billing.html"]' : '#expiredScreen [data-tribute-cta]');
      await offer.waitFor({ state: 'visible' });
      assert.equal(await page.locator('.welcome-note:visible').count(), 0);
      await shot(page, '05-expired');
      await context.close(); done('expired user');
    }
    { // wrong code, expired code, resend, change email
      const { page, context, log, mock } = await open(browser, { verify: 'bad' });
      await page.clock.install();
      await page.goto(pageUrl);
      await page.waitForSelector('#bfEmail');
      await submitEmail(page, 'reader@qa.test', false);
      await page.fill('#bfCode', '12');
      await page.click('#bfSignup button[type=submit]');
      assert.equal(log.verify.length, 0);
      await page.fill('#bfCode', '000000');
      await page.click('#bfSignup button[type=submit]');
      await page.waitForFunction(() => document.querySelector('#bfSignup .err').textContent.length > 0);
      const wrong = await page.textContent('#bfSignup .err');
      await shot(page, '06-wrong-code', '#bfSignup');
      await page.clock.fastForward('01:01:00');
      await page.click('#bfSignup button[type=submit]');
      await page.waitForFunction(t => { const e = document.querySelector('#bfSignup .err').textContent; return e && e !== t; }, wrong);
      await shot(page, '07-expired-code', '#bfSignup');
      assert.equal(await page.isDisabled('.resend'), false);
      await page.click('.resend');
      await page.waitForFunction(() => document.querySelector('#bfSignup .msg').textContent.length > 0);
      assert.equal(log.otp.length, 2);
      assert.ok(await page.isDisabled('.resend'));
      await shot(page, '08-resent', '#bfSignup');
      mock.otp = 'rate';
      await page.clock.fastForward('01:01');
      await page.click('.resend');
      await page.waitForFunction(() => document.querySelector('#bfSignup .err').textContent.length > 0);
      await shot(page, '09-rate-limit', '#bfSignup');
      assert.ok(log.funnel.some(f => f.event === 'error' && f.error_code === 'otp_expired'));
      await page.click('.change');
      await page.waitForSelector('#bfEmail');
      assert.equal(await page.inputValue('#bfEmail'), 'reader@qa.test');
      await context.close(); done('wrong code, expired code, resend, rate limit, change email');
    }
    { // already signed in, dark theme
      const { page, context, log } = await open(browser, { loggedIn: true, dark: true });
      await page.goto(pageUrl);
      await page.waitForSelector('#bfSignup .open');
      assert.equal(await page.locator('#bfEmail').count(), 0);
      await noOverflow(page);
      await shot(page, '10-signed-in-dark', '#bfSignup');
      await page.locator('.bf-gate-link').first().evaluate(n => n.scrollIntoView({ block: 'center' }));
      await shot(page, '11-other-locked-section-dark');
      await Promise.all([page.waitForURL(/analytics-view\.html/), page.click('#bfSignup .open')]);
      await page.waitForSelector('.section-headline');
      assert.equal(log.otp.length, 0);
      await context.close(); done('signed-in visitor');
    }
    { // email link opened in the same browser
      const { page, context } = await open(browser);
      await page.goto(pageUrl);
      await submitEmail(page, 'reader@qa.test', false);
      await page.waitForSelector('#bfCode');
      const s = session();
      await page.goto(`${ORIGIN}/confirm.html#access_token=${s.access_token}&refresh_token=r&type=magiclink&expires_in=3600&token_type=bearer`);
      await page.waitForURL(/analytics-view\.html\?slug=/);
      await context.close(); done('email link returns to the report');
    }
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
