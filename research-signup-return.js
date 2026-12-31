/*
 * Used by confirm.html. When the reader started signup on a report page and then
 * opened the link from the email in the same browser, send them back to that
 * report. Does nothing otherwise.
 */
(function (global) {
  'use strict';

  var KEY = 'bf_rs_pending';
  var MAX_AGE_MS = 60 * 60 * 1000;

  function read() {
    try {
      var p = JSON.parse(global.localStorage.getItem(KEY));
      if (!p || !/^[a-z0-9][a-z0-9-]{2,140}$/.test(p.slug) || (p.lang !== 'ru' && p.lang !== 'en')) return null;
      return Date.now() - p.ts < MAX_AGE_MS ? p : null;
    } catch (e) { return null; }
  }

  // Call once a session exists. Returns true if a redirect is under way.
  function resume(session) {
    var p = read();
    if (!p || !session) return false;
    try { global.localStorage.removeItem(KEY); } catch (e) {}
    var go = function () {
      global.location.replace('/analytics-view.html?slug=' + encodeURIComponent(p.slug) + '&lang=' + p.lang + '&from=signup');
    };
    if (!p.marketing) { go(); return true; }
    var req = global.fetch('https://obujqvqqmyfcfflhqvud.supabase.co/functions/v1/research-funnel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action: 'consent', lang: p.lang, slug: p.slug }),
      keepalive: true
    }).catch(function () {});
    Promise.race([req, new Promise(function (done) { setTimeout(done, 1500); })]).then(go);
    return true;
  }

  global.BelfedSignupReturn = { pending: read, resume: resume };
})(window);
