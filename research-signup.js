/*
 * Email-code signup card for public report pages (/research/<slug>/).
 * Added to the pages by scripts/prerender-research.mjs. The file is the same on
 * belfed.ru and belfed.com; the language comes from <html lang>.
 */
(function () {
  'use strict';

  // Release switch. Report slugs per locale where the card replaces the locked
  // block; '*' means every report. Pages not listed stay as they are.
  var ENABLED_SLUGS = { ru: [], en: [] };

  var SUPABASE_URL = 'https://obujqvqqmyfcfflhqvud.supabase.co';
  var SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9idWpxdnFxbXlmY2ZmbGhxdnVkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQzNDgxNjYsImV4cCI6MjA4OTkyNDE2Nn0.syl4YBLbf8aBitxyK3gCL51pPYxWjEW99mMTXJaQQ8w';
  var SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
  var FUNNEL_URL = SUPABASE_URL + '/functions/v1/research-funnel';

  var STATE_KEY = 'bf_rs_state';     // sessionStorage: pending email and step
  var PENDING_KEY = 'bf_rs_pending'; // localStorage: report to return to from the email link
  var TAB_KEY = 'bf_rs_tab';
  var UTM_KEY = 'bf_rs_utm';
  var COOLDOWN_S = 60;
  var CODE_TTL_MS = 60 * 60 * 1000;

  var TEXT = {
    ru: {
      title: 'Читать отчёт целиком',
      lead: '14 дней полного доступа, карта не нужна',
      email: 'Электронная почта',
      terms: 'Принимаю <a href="/privacy.html" target="_blank" rel="noopener">Политику конфиденциальности</a> и <a href="/oferta.html" target="_blank" rel="noopener">Условия использования (Оферту)</a>',
      marketing: 'Даю согласие получать на email бесплатные исследования BelFed Analytics. Отписаться можно в один клик в любом письме.',
      send: 'Получить код',
      sending: 'Отправляем',
      noPassword: 'Пришлём код на почту. Пароль не нужен.',
      codeTitle: 'Введите код из письма',
      sentTo: 'Отправили письмо на',
      linkHint: 'Введите код из него, чтобы остаться на этой странице. Ссылка в письме тоже подойдёт.',
      code: 'Код из письма',
      verify: 'Открыть отчёт',
      verifying: 'Проверяем',
      resend: 'Отправить код ещё раз',
      resendIn: 'Отправить ещё раз через',
      change: 'Изменить почту',
      spam: 'Письма нет? Проверьте папку «Спам».',
      resent: 'Отправили новый код. Введите цифры из последнего письма.',
      alreadySent: 'Код уже отправлен. Введите его или повторите запрос чуть позже.',
      signedIn: 'Вы уже вошли. Отчёт можно открыть целиком.',
      openFull: 'Открыть отчёт полностью',
      more: 'Читать отчёт целиком',
      errEmail: 'Проверьте адрес почты.',
      errTerms: 'Чтобы продолжить, примите Политику конфиденциальности и Условия использования.',
      errCodeFormat: 'Введите код из письма: только цифры.',
      errCode: 'Код не подошёл или уже истёк. Проверьте цифры из последнего письма или запросите новый код.',
      errExpired: 'Срок действия кода истёк. Запросите новый код.',
      errRate: 'Слишком много запросов. Подождите несколько минут и попробуйте снова.',
      errNetwork: 'Не получилось связаться с сервером. Проверьте интернет и попробуйте снова.',
      errSend: 'Не получилось отправить письмо. Попробуйте чуть позже.'
    },
    en: {
      title: 'Read the full report',
      lead: '14 days of full access, no card required',
      email: 'Email',
      terms: 'I accept the <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a> and the <a href="/terms.html" target="_blank" rel="noopener">Terms of Use</a>',
      marketing: 'I agree to receive free BelFed Analytics research by email. You can unsubscribe in one click from any email.',
      send: 'Email me a code',
      sending: 'Sending',
      noPassword: 'We will email you a code. No password needed.',
      codeTitle: 'Enter the code from the email',
      sentTo: 'We sent an email to',
      linkHint: 'Enter the code from it to stay on this page. The link in the email works too.',
      code: 'Code from the email',
      verify: 'Open the report',
      verifying: 'Checking',
      resend: 'Send the code again',
      resendIn: 'Send again in',
      change: 'Change email',
      spam: 'No email? Check your spam folder.',
      resent: 'A new code is on its way. Use the digits from the latest email.',
      alreadySent: 'A code was already sent. Enter it, or ask again a little later.',
      signedIn: 'You are signed in. The full report is ready to open.',
      openFull: 'Open the full report',
      more: 'Read the full report',
      errEmail: 'Please check the email address.',
      errTerms: 'To continue, accept the Privacy Policy and the Terms of Use.',
      errCodeFormat: 'Enter the code from the email, digits only.',
      errCode: 'That code is incorrect or has expired. Check the digits in the latest email or request a new code.',
      errExpired: 'This code has expired. Ask for a new one.',
      errRate: 'Too many requests. Wait a few minutes and try again.',
      errNetwork: 'We could not reach the server. Check your connection and try again.',
      errSend: 'We could not send the email. Please try again a little later.'
    }
  };

  var CSS = [
    '.bf-signup{border:1px solid var(--rs-rule-ink);border-top-width:3px;background:var(--rs-paper);padding:var(--rs-s5) var(--rs-pad);margin:var(--rs-s4) 0 0;display:grid;grid-template-columns:minmax(0,1fr);gap:var(--rs-s3);scroll-margin-top:calc(var(--hdr) + 16px)}',
    '.bf-signup h3{font-size:var(--rs-fs-h3);margin:0;padding:0;border:0;line-height:1.25}',
    '.bf-signup p{margin:0;font-size:var(--rs-fs-small);line-height:1.5;color:var(--rs-ink-2);overflow-wrap:anywhere}',
    '.bf-signup p.bf-lead{color:var(--rs-ink);font-size:var(--rs-fs-body)}',
    '.bf-signup form{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--rs-s3);margin:0}',
    '.bf-signup .lbl{font-family:var(--rs-mono);font-size:var(--rs-fs-label);letter-spacing:.12em;text-transform:uppercase;color:var(--rs-ink-2);display:block;margin-bottom:6px}',
    '.bf-signup .fld{width:100%;min-width:0;min-height:48px;padding:10px 12px;font:400 17px/1.3 var(--rs-mono);color:var(--rs-ink);background:var(--rs-bg);border:1px solid var(--rs-rule-ink);border-radius:2px;-webkit-appearance:none;appearance:none}',
    '.bf-signup .fld.code{letter-spacing:.3em;font-size:22px}',
    '.bf-signup .chk{display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.45;color:var(--rs-ink-2);cursor:pointer}',
    '.bf-signup .chk input{width:20px;height:20px;margin:0;flex:0 0 20px;accent-color:var(--rs-green)}',
    '.bf-signup .chk a{color:var(--rs-ink);text-decoration:underline;text-underline-offset:2px}',
    '.bf-signup .btn{width:100%;min-height:48px;text-align:center}',
    '.bf-signup .btn[disabled]{opacity:.55;cursor:default}',
    '.bf-signup .links{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 16px}',
    '.bf-signup .lnk{background:none;border:0;padding:0;min-height:44px;font:500 13px var(--rs-mono);color:var(--rs-ink);text-decoration:underline;text-underline-offset:3px;cursor:pointer}',
    '.bf-signup .lnk[disabled]{color:var(--rs-ink-3);text-decoration:none;cursor:default}',
    '.bf-signup .msg{color:var(--rs-ink)}',
    '.bf-signup .err{color:#a11212;border-left:3px solid currentColor;padding-left:10px}',
    'html[data-theme="dark"] .bf-signup .err{color:#ff8a80}',
    '.bf-signup .err:empty,.bf-signup .msg:empty{display:none}',
    '.bf-signup .fine{font-family:var(--rs-mono);font-size:12px;color:var(--rs-ink-2)}',
    '.bf-gate-link a{justify-self:start;font-family:var(--rs-mono);font-size:13px;font-weight:600;min-height:44px;display:inline-flex;align-items:center}',
    'body.bf-signup-on .rs-banner,body.bf-signup-on .cta-mid{display:none!important}',
    '@media (min-width:641px){.bf-signup .btn{width:auto;justify-self:start;min-width:260px}}'
  ].join('\n');

  var lang = (document.documentElement.getAttribute('lang') || '').slice(0, 2) === 'ru' ? 'ru' : 'en';
  var T = TEXT[lang];
  var match = /^\/research\/([a-z0-9][a-z0-9-]{2,140})\/(?:index\.html)?$/.exec(location.pathname);
  if (!match) return;
  var slug = match[1];
  var list = ENABLED_SLUGS[lang] || [];
  if (list.indexOf('*') === -1 && list.indexOf(slug) === -1) return;

  // ---- storage (may be blocked in some in-app browsers) ----
  var memory = {};
  function get(store, key) {
    try { var v = window[store].getItem(key); if (v !== null) return JSON.parse(v); } catch (e) {}
    return memory[key] || null;
  }
  function set(store, key, val) {
    memory[key] = val;
    try {
      if (val === null) window[store].removeItem(key);
      else window[store].setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); });
  }
  var tabId = get('sessionStorage', TAB_KEY);
  if (!tabId) { tabId = uuid(); set('sessionStorage', TAB_KEY, tabId); }

  var utm = get('sessionStorage', UTM_KEY) || {};
  var query = new URLSearchParams(location.search);
  if (query.get('utm_source') || query.get('utm_campaign')) {
    utm = {};
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (k) {
      var v = query.get(k);
      if (v) utm[k] = v.slice(0, 64);
    });
    set('sessionStorage', UTM_KEY, utm);
  }

  // Funnel events carry no email or account id. Never blocks the page.
  function track(event, code) {
    try {
      var body = { action: 'event', event: event, slug: slug, lang: lang, tab_id: tabId };
      for (var k in utm) body[k] = utm[k];
      if (code) body.error_code = String(code).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
      // text/plain keeps this a simple request, so it survives navigation.
      fetch(FUNNEL_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body), keepalive: true })
        .catch(function () {});
    } catch (e) {}
  }

  function reportUrl(fromSignup) {
    return '/analytics-view.html?slug=' + encodeURIComponent(slug) + '&lang=' + lang + (fromSignup ? '&from=signup' : '');
  }

  function recordConsent(session) {
    if (!session || !session.access_token) return Promise.resolve();
    var req = fetch(FUNNEL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action: 'consent', lang: lang, slug: slug }),
      keepalive: true
    }).catch(function () {});
    // Give it a short head start, then open the report regardless.
    return Promise.race([req, new Promise(function (done) { setTimeout(done, 1500); })]);
  }

  // ---- card ----
  var client = null;
  var card = null;
  var timer = null;
  var busy = false;

  function $(sel) { return card.querySelector(sel); }
  function setError(text) { var el = $('.err'); if (el) el.textContent = text || ''; }
  function setNote(text) { var el = $('.msg'); if (el) el.textContent = text || ''; }

  function view(html) {
    clearInterval(timer);
    card.innerHTML = html;
  }

  function renderEmail(prefill) {
    var saved = prefill || {};
    view(
      '<h3 id="bfSignupTitle">' + T.title + '</h3>' +
      '<p class="bf-lead">' + T.lead + '</p>' +
      '<form novalidate>' +
      '<div><label class="lbl" for="bfEmail">' + T.email + '</label>' +
      '<input class="fld" id="bfEmail" type="email" name="email" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false"></div>' +
      '<label class="chk"><input type="checkbox" id="bfTerms"><span>' + T.terms + '</span></label>' +
      '<label class="chk"><input type="checkbox" id="bfMarketing"><span>' + T.marketing + '</span></label>' +
      '<p class="err" role="alert"></p>' +
      '<button class="btn primary" type="submit">' + T.send + '</button>' +
      '</form>' +
      '<p class="fine">' + T.noPassword + '</p>'
    );
    $('#bfEmail').value = saved.email || '';
    $('#bfTerms').checked = !!saved.terms;
    $('#bfMarketing').checked = !!saved.marketing;
    $('form').addEventListener('submit', onEmailSubmit);
  }

  function renderCode(state) {
    view(
      '<h3 id="bfSignupTitle">' + T.codeTitle + '</h3>' +
      '<p>' + T.sentTo + ' <b class="addr"></b>. ' + T.linkHint + '</p>' +
      '<form novalidate>' +
      '<div><label class="lbl" for="bfCode">' + T.code + '</label>' +
      '<input class="fld code" id="bfCode" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*"></div>' +
      '<p class="err" role="alert"></p>' +
      '<p class="msg" role="status"></p>' +
      '<button class="btn primary" type="submit">' + T.verify + '</button>' +
      '</form>' +
      '<div class="links"><button type="button" class="lnk resend"></button><button type="button" class="lnk change">' + T.change + '</button></div>' +
      '<p class="fine">' + T.spam + '</p>'
    );
    $('.addr').textContent = state.email;
    $('form').addEventListener('submit', onCodeSubmit);
    $('.resend').addEventListener('click', onResend);
    $('.change').addEventListener('click', function () {
      set('sessionStorage', STATE_KEY, null);
      set('localStorage', PENDING_KEY, null);
      renderEmail({ email: state.email, terms: true, marketing: state.marketing });
      $('#bfEmail').focus();
    });
    tick();
    timer = setInterval(tick, 1000);
  }

  function tick() {
    var state = get('sessionStorage', STATE_KEY);
    var btn = $('.resend');
    if (!state || !btn) return;
    var left = Math.ceil((state.resendAt - Date.now()) / 1000);
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? T.resendIn + ' ' + Math.floor(left / 60) + ':' + ('0' + (left % 60)).slice(-2) : T.resend;
  }

  function renderSignedIn() {
    view(
      '<h3 id="bfSignupTitle">' + T.title + '</h3>' +
      '<p>' + T.signedIn + '</p>' +
      '<a class="btn primary open" href="' + reportUrl(false).replace(/&/g, '&amp;') + '">' + T.openFull + '</a>'
    );
    $('.open').addEventListener('click', function () { track('report_opened'); });
  }

  function retryAfter(err) {
    var m = /after (\d+) second/i.exec((err && err.message) || '');
    return m ? Number(m[1]) : 0;
  }
  function isRate(err) {
    return !!err && (err.status === 429 || /rate_limit/.test(err.code || '') || /rate limit|too many|security purposes/i.test(err.message || ''));
  }
  function isNetwork(err) {
    return !!err && (err.name === 'AuthRetryableFetchError' || err.status === 0 || /failed to fetch|network|load failed/i.test(err.message || ''));
  }
  function errCode(err) {
    return (err && (err.code || (err.status ? 'http_' + err.status : ''))) || 'network';
  }

  function sendCode(email, marketing) {
    var now = new Date().toISOString();
    return client.auth.signInWithOtp({
      email: email,
      options: {
        emailRedirectTo: location.origin + '/confirm.html',
        data: {
          accept_privacy: true,
          accept_terms: true,
          privacy_consent_at: now,
          terms_consent_at: now,
          consent_locale: lang,
          consent_user_agent: (navigator.userAgent || '').slice(0, 500),
          source: 'web_signup'
        }
      }
    }).then(function (res) { if (res.error) throw res.error; })
      .then(function () { remember(email, marketing, Date.now(), COOLDOWN_S); });
  }

  function remember(email, marketing, sentAt, cooldown) {
    set('sessionStorage', STATE_KEY, { slug: slug, email: email, marketing: marketing, sentAt: sentAt, resendAt: Date.now() + cooldown * 1000 });
    set('localStorage', PENDING_KEY, { slug: slug, lang: lang, marketing: marketing, ts: Date.now() });
  }

  function lock(btn, label) {
    busy = true;
    var old = btn.textContent;
    btn.disabled = true;
    if (label) btn.textContent = label;
    return function () { busy = false; btn.disabled = false; btn.textContent = old; };
  }

  function onEmailSubmit(e) {
    e.preventDefault();
    if (busy) return;
    var email = $('#bfEmail').value.trim().toLowerCase();
    var marketing = $('#bfMarketing').checked;
    setError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { setError(T.errEmail); $('#bfEmail').focus(); return; }
    if (!$('#bfTerms').checked) { setError(T.errTerms); return; }
    track('email_submitted');
    var unlock = lock($('button[type=submit]'), T.sending);
    sendCode(email, marketing).then(function () {
      unlock();
      track('code_sent');
      renderCode(get('sessionStorage', STATE_KEY));
      $('#bfCode').focus();
    }).catch(function (err) {
      unlock();
      track('error', errCode(err));
      var wait = retryAfter(err);
      if (wait) {
        // A code for this address went out moments ago.
        remember(email, marketing, Date.now(), wait);
        renderCode(get('sessionStorage', STATE_KEY));
        setNote(T.alreadySent);
        return;
      }
      if (isRate(err)) setError(T.errRate);
      else if (isNetwork(err)) setError(T.errNetwork);
      else if (/email_address_invalid|validation_failed/.test(err.code || '')) setError(T.errEmail);
      else setError(T.errSend);
    });
  }

  function onResend() {
    var state = get('sessionStorage', STATE_KEY);
    if (busy || !state || state.resendAt > Date.now()) return;
    setError(''); setNote('');
    var unlock = lock($('.resend'), T.sending);
    sendCode(state.email, state.marketing).then(function () {
      unlock();
      track('code_sent');
      $('#bfCode').value = '';
      setNote(T.resent);
      tick();
    }).catch(function (err) {
      unlock();
      track('error', errCode(err));
      var wait = retryAfter(err) || (isRate(err) ? COOLDOWN_S : 0);
      if (wait) { state.resendAt = Date.now() + wait * 1000; set('sessionStorage', STATE_KEY, state); }
      setError(isRate(err) ? T.errRate : isNetwork(err) ? T.errNetwork : T.errSend);
      tick();
    });
  }

  function onCodeSubmit(e) {
    e.preventDefault();
    if (busy) return;
    var state = get('sessionStorage', STATE_KEY);
    var token = $('#bfCode').value.replace(/\D/g, '');
    setError(''); setNote('');
    if (!state) { renderEmail(); return; }
    if (token.length < 6 || token.length > 10) { setError(T.errCodeFormat); return; }
    var unlock = lock($('button[type=submit]'), T.verifying);
    client.auth.verifyOtp({ email: state.email, token: token, type: 'email' }).then(function (res) {
      if (res.error) throw res.error;
      set('sessionStorage', STATE_KEY, null);
      set('localStorage', PENDING_KEY, null);
      track('code_verified');
      var consent = state.marketing ? recordConsent(res.data && res.data.session) : Promise.resolve();
      return consent.then(function () {
        track('report_opened');
        unlock();
        renderSignedIn();
        location.assign(reportUrl(true));
      });
    }).catch(function (err) {
      unlock();
      track('error', errCode(err));
      if (isRate(err)) setError(T.errRate);
      else if (isNetwork(err)) setError(T.errNetwork);
      else setError(Date.now() - state.sentAt > CODE_TTL_MS ? T.errExpired : T.errCode);
    });
  }

  // ---- page wiring ----
  function scrollToCard(e) {
    if (e) e.preventDefault();
    card.scrollIntoView({ block: 'start' });
  }

  function mount(gates) {
    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    document.body.classList.add('bf-signup-on');

    card = document.createElement('div');
    card.className = 'bf-signup';
    card.id = 'bfSignup';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-labelledby', 'bfSignupTitle');
    gates[0].hidden = true;
    gates[0].parentNode.insertBefore(card, gates[0].nextSibling);

    Array.prototype.slice.call(gates, 1).forEach(function (gate) {
      var link = document.createElement('div');
      link.className = 'gate bf-gate-link';
      var k = gate.querySelector('.k');
      if (k) link.appendChild(k.cloneNode(true));
      var a = document.createElement('a');
      a.href = '#bfSignup';
      a.textContent = T.more;
      a.addEventListener('click', scrollToCard);
      link.appendChild(a);
      gate.hidden = true;
      gate.parentNode.insertBefore(link, gate.nextSibling);
    });

    // Other trial buttons on the page lead to the card; the channel button is
    // not repeated next to it.
    [].forEach.call(document.querySelectorAll('main a.btn[href*="t.me/"]'), function (a) {
      if (a.closest('.gate') || a.closest('.cta-mid')) return;
      var href = a.getAttribute('href');
      if (/t\.me\/belfedbot/i.test(href)) {
        a.setAttribute('href', '#bfSignup');
        a.textContent = T.more;
        a.addEventListener('click', scrollToCard);
      } else if (/t\.me\/BelFedFree/i.test(href)) {
        a.hidden = true;
      }
    });
  }

  function watchView() {
    var key = 'bf_rs_viewed_' + slug;
    function seen() {
      if (get('sessionStorage', key)) return;
      set('sessionStorage', key, 1);
      track('card_view');
    }
    if (!window.IntersectionObserver) { seen(); return; }
    var io = new IntersectionObserver(function (entries) {
      if (entries.some(function (en) { return en.isIntersecting; })) { seen(); io.disconnect(); }
    }, { threshold: 0.3 });
    io.observe(card);
  }

  function currentSession() {
    return client.auth.getSession()
      .then(function (r) { return r && r.data && r.data.session; })
      .catch(function () { return null; });
  }

  function start() {
    var gates = document.querySelectorAll('section.rp-sec.locked div.gate');
    if (!gates.length) return;
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    currentSession().then(function (session) {
      mount(gates);
      var state = get('sessionStorage', STATE_KEY);
      if (session) {
        renderSignedIn();
      } else if (state && state.slug === slug && Date.now() - state.sentAt < 2 * CODE_TTL_MS) {
        renderCode(state);
        // Back from the mail app after a reload: return to the code field.
        setTimeout(function () { scrollToCard(); }, 300);
      } else {
        renderEmail();
      }
      watchView();
    });

    // The reader may have signed in through the email link in another tab.
    function recheck() {
      if (document.visibilityState !== 'visible' || !card || card.querySelector('.open')) return;
      currentSession().then(function (session) { if (session && !busy) renderSignedIn(); });
    }
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('pageshow', function (e) { if (e.persisted) recheck(); });
  }

  // Without the auth library the page keeps its original locked block.
  function boot() {
    if (window.supabase && window.supabase.createClient) { start(); return; }
    var s = document.createElement('script');
    s.src = SDK_URL;
    s.onload = start;
    s.onerror = function () { track('error', 'sdk_load'); };
    document.head.appendChild(s);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
