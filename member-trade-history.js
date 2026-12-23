/* BelFed member trade history cards (dashboard only).
 *
 * Adds a "History / История" button to rows of the member dashboard tables
 * (open positions, opened this week, closed this week, Scorecard closed-trade
 * ledger) and opens a card with
 * the full lifecycle of that position: every published message verbatim,
 * the chart at the time of each operation and a link to the original
 * Telegram message.
 *
 * Data comes live from the member-only RPC public.member_position_history()
 * (requires an active subscription, trial or admin). Nothing is cached in
 * public files. Private chart uploads are resolved through an access-checked
 * endpoint into short-lived signed image URLs.
 */
(function () {
  "use strict";

  var LANG = (function () {
    try {
      var h = (location.hostname || "").toLowerCase();
      if (h === "belfed.ru" || /\.ru$/.test(h)) return "ru";
    } catch (e) {}
    var d = (document.documentElement.getAttribute("lang") || "").toLowerCase();
    return d.indexOf("ru") === 0 ? "ru" : "en";
  })();

  var TG = {
    ru: { chat: "3773738299", topic: "4", midKey: "message_id_ru" },
    en: { chat: "3869302680", topic: "6", midKey: "message_id_en" }
  }[LANG];

  var T = {
    ru: {
      btn: "История", btnAria: "История сделки", close: "Закрыть",
      title: function (tk) { return "История сделки " + tk; },
      long: "Long", short: "Short",
      st: { open: "Открыта", partial: "Частично закрыта", closed: "Закрыта" },
      opened: "Открытие", added: "Добавление", stopMoved: "Перенос стопа", stopHit: "Стоп сработал",
      closedLbl: "Полное закрытие", partialLbl: "Частичное закрытие",
      target: function (n) { return "Цель " + n + " достигнута"; },
      fOpened: function (p, s, tg) { return "Вход по " + p + (s ? ". Стоп " + s : "") + (tg ? ". Цели: " + tg : "") + "."; },
      fStop: function (o, n) { return "Стоп перенесён" + (o ? " с " + o : "") + (n ? " на " + n : "") + "."; },
      fStopHit: function (p) { return "Стоп сработал" + (p ? " по " + p : "") + "."; },
      fTarget: function (n, p) { return "Цель " + n + " достигнута" + (p ? " по " + p : "") + "."; },
      fPartial: function (pct, p, r) { return "Закрыто " + pct + "%" + (p ? " по " + p : "") + (r ? " (" + r + ")" : "") + "."; },
      fClosed: function (p) { return "Позиция закрыта" + (p ? " по " + p : "") + "."; },
      entry: "Вход", stop: "Стоп", initStop: "Исходный стоп", targets: "Цели", remaining: "Остаток",
      realized: "Зафиксировано", result: "Результат", openedAt: "Дата входа", closedAt: "Дата выхода",
      entryChart: "График на момент входа", stepChart: "График на момент операции",
      tgLink: "Сообщение в Telegram", comment: "Комментарий",
      intro: "Все этапы сделки: сообщения из группы участников, графики и ссылки на исходные посты в Telegram.",
      empty: "Событий по сделке пока нет.",
      loading: "Загружаем историю...", fail: "Не удалось загрузить историю. Обновите страницу."
    },
    en: {
      btn: "History", btnAria: "Trade history", close: "Close",
      title: function (tk) { return tk + " trade history"; },
      long: "Long", short: "Short",
      st: { open: "Open", partial: "Partially closed", closed: "Closed" },
      opened: "Opened", added: "Added", stopMoved: "Stop moved", stopHit: "Stop hit",
      closedLbl: "Closed", partialLbl: "Partial close",
      target: function (n) { return "Target " + n + " hit"; },
      fOpened: function (p, s, tg) { return "Entry at " + p + (s ? ". Stop " + s : "") + (tg ? ". Targets: " + tg : "") + "."; },
      fStop: function (o, n) { return "Stop moved" + (o ? " from " + o : "") + (n ? " to " + n : "") + "."; },
      fStopHit: function (p) { return "Stop hit" + (p ? " at " + p : "") + "."; },
      fTarget: function (n, p) { return "Target " + n + " reached" + (p ? " at " + p : "") + "."; },
      fPartial: function (pct, p, r) { return "Closed " + pct + "%" + (p ? " at " + p : "") + (r ? " (" + r + ")" : "") + "."; },
      fClosed: function (p) { return "Position closed" + (p ? " at " + p : "") + "."; },
      entry: "Entry", stop: "Stop", initStop: "Initial stop", targets: "Targets", remaining: "Remaining",
      realized: "Realized", result: "Result", openedAt: "Entry date", closedAt: "Exit date",
      entryChart: "Chart at entry", stepChart: "Chart at the time of this update",
      tgLink: "Message in Telegram", comment: "Comment",
      intro: "Every stage of the trade: messages from the members group, charts and links to the original Telegram posts.",
      empty: "No events on this trade yet.",
      loading: "Loading history...", fail: "Could not load the history. Please refresh the page."
    }
  }[LANG];

  // ------------------------------------------------------------------ utils
  function trim(s) { return s == null ? "" : String(s).trim(); }
  function esc(s) {
    return trim(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function num(x) {
    if (x == null || x === "") return NaN;
    return typeof x === "number" ? x : parseFloat(String(x).replace(",", "."));
  }
  function fmtNum(x) {
    var n = num(x);
    if (isNaN(n)) return "";
    var s = String(n);
    if (s.indexOf("e") >= 0) s = n.toFixed(10);
    if (s.indexOf(".") >= 0) s = s.replace(/\.?0+$/, "");
    return s;
  }
  function fmtR(x) {
    var n = num(x);
    if (isNaN(n)) return "";
    return (n >= 0 ? "+" : "") + n.toFixed(2) + "R";
  }
  function isSystem(c) { var v = trim(c); return /^(auto |corrected )/i.test(v) || /\(per sheet recap\)/i.test(v); }
  function httpsOnly(u) { var v = trim(u); return /^https:\/\/\S+$/i.test(v) ? v : ""; }
  function chartImg(url) {
    var m = String(url || "").match(/tradingview\.com\/x\/([A-Za-z0-9]+)/);
    if (!m) return "";
    return "https://s3.tradingview.com/snapshots/" + m[1].charAt(0).toLowerCase() + "/" + m[1] + ".png";
  }
  var MSK = "Europe/Moscow";
  function parts(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return null;
    var o = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: MSK, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d)
      .forEach(function (p) { o[p.type] = p.value; });
    return o;
  }
  function fmtDate(ts) { var o = parts(ts); return o ? o.day + "." + o.month + "." + o.year : ""; }
  function fmtDateTime(ts) { var o = parts(ts); return o ? o.day + "." + o.month + "." + o.year + " " + o.hour + ":" + o.minute + " MSK" : ""; }
  function isoMsk(ts) { var o = parts(ts); return o ? o.year + "-" + o.month + "-" + o.day : ""; }
  function isoSheet(s) {
    var m = trim(s).match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
    if (!m) return "";
    var y = m[3].length === 2 ? "20" + m[3] : m[3];
    return y + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
  }
  function dirOf(s) { return /short/i.test(trim(s)) ? "short" : "long"; }
  function assetOfTab() { return window.currentTab === "crypto" ? "crypto" : "stock"; }
  function tgHref(mid) {
    var id = trim(mid);
    return /^\d+$/.test(id) ? "https://t.me/c/" + TG.chat + "/" + TG.topic + "/" + id : "";
  }

  // Stored message text: drop the chart line (the chart is shown as an image)
  // and the hashtag line; keep everything else verbatim.
  function cleanText(t) {
    var lines = trim(t).split(/\r?\n/).filter(function (ln) {
      var s = ln.trim();
      if (/^(🖼|📊|📋)/u.test(s)) return false;
      if (s && /^(#[\p{L}\p{N}_]+\s*)+$/u.test(s)) return false;
      return true;
    });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function linkify(escaped) {
    return escaped.replace(/(https:\/\/[^\s<]+?)([.,;:!?)]*)(?=\s|$)/g, function (_a, url, tail) {
      return '<a href="' + url + '" target="_blank" rel="noopener">' + url + "</a>" + tail;
    });
  }

  // ------------------------------------------------------------------ data
  // Private chart uploads -> short-lived signed image URLs (in place).
  async function signMedia(c, list) {
    var mediaItems = [];
    list.forEach(function(p){ mediaItems.push.apply(mediaItems,(p.events||[]).concat(p.partial_closes||[])); });
    var ids = [];
    mediaItems.forEach(function(item){
      try {
        var u=new URL(item.chart_image_url);
        if(u.origin==='https://obujqvqqmyfcfflhqvud.supabase.co'&&u.pathname==='/functions/v1/position-chart-media'){
          var id=u.searchParams.get('id');if(id&&ids.indexOf(id)<0)ids.push(id);
        }
      } catch(e) {}
    });
    var signed = {};
    try {
      for(var offset=0;offset<ids.length;offset+=100){
        var media=await c.functions.invoke('position-chart-media',{body:{ids:ids.slice(offset,offset+100)}});
        if(media.error)throw media.error;
        Object.assign(signed,media.data.urls||{});
      }
      mediaItems.forEach(function(item){
        try { var id=new URL(item.chart_image_url).searchParams.get('id');if(signed[id])item.chart_image_url=signed[id]; } catch(e) {}
      });
    } catch(e) { console.warn('[BFD history] Chart access temporarily unavailable'); }
  }

  var dataPromise = null;
  var positions = [];
  // Bumped by reset(): answers asked for before it are ignored.
  var gen = 0;
  function load() {
    if (dataPromise) return dataPromise;
    var g = gen;
    dataPromise = new Promise(function (resolve) {
      var tries = 0;
      (function wait() {
        if (g !== gen) return resolve(null);
        var c = window.supaClient;
        if (!c || !c.rpc) { if (++tries < 60) return setTimeout(wait, 250); return resolve(null); }
        c.auth.getSession().then(function (s) {
          if (!s || !s.data || !s.data.session) {
            if (++tries < 60) return setTimeout(wait, 500);
            return resolve(null);
          }
          if (g !== gen) return resolve(null);
          c.rpc("member_position_history").then(async function (res) {
            if (g !== gen) return resolve(null);
            if (res.error || !res.data) { console.warn("[BFD history]", res.error); return resolve(null); }
            var list = res.data.positions || [];
            await signMedia(c, list);
            if (g !== gen) return resolve(null);
            positions = list;
            resolve(positions);
          }, function (err) { console.warn("[BFD history]", err); resolve(null); });
        });
      })();
    });
    return dataPromise;
  }

  // Closed-trade ledger (Scorecard): a light index of every closed position
  // and full cards fetched one at a time when a member opens them. If these
  // RPCs are unavailable the ledger simply keeps its chart links.
  var closedIndex = [];
  var indexPromise = null;
  var cards = {};
  function loadIndex() {
    if (indexPromise) return indexPromise;
    var c = window.supaClient;
    if (!c || !c.rpc) return Promise.resolve([]);
    var g = gen;
    indexPromise = Promise.resolve(c.rpc("member_closed_position_index")).then(function (res) {
      if (g === gen && res && !res.error && Array.isArray(res.data)) closedIndex = res.data;
      return closedIndex;
    }, function () { return closedIndex; });
    return indexPromise;
  }
  function loadCard(id) {
    var known = positions.filter(function (x) { return x.id === id; })[0] || cards[id];
    if (known) return Promise.resolve(known);
    var c = window.supaClient;
    if (!c || !c.rpc) return Promise.resolve(null);
    var g = gen;
    return Promise.resolve(c.rpc("member_position_card", { p_id: id })).then(async function (res) {
      if (g !== gen || !res || res.error || !res.data || !res.data.id) return null;
      await signMedia(c, [res.data]);
      if (g !== gen) return null;
      cards[id] = res.data;
      return res.data;
    }, function () { return null; });
  }

  // Match a dashboard row to a position. Primary key: asset|ticker|direction|date
  // (entry date for open rows, exit date for closed rows). Fallback: the only
  // candidate with the same asset|ticker|direction in the same state.
  function findPosition(ticker, dir, dateStr, closed, list, openStr) {
    var asset = assetOfTab();
    var tk = trim(ticker).toUpperCase();
    var d = dirOf(dir);
    var iso = isoSheet(dateStr);
    var cands = (list || positions).filter(function (p) {
      if (trim(p.asset_class).toLowerCase() !== asset) return false;
      if (trim(p.ticker).toUpperCase() !== tk) return false;
      if (dirOf(p.direction) !== d) return false;
      return closed ? p.status === "closed" : p.status !== "closed";
    });
    var exact = cands.filter(function (p) { return isoMsk(closed ? p.closed_at : p.opened_at) === iso; });
    if (exact.length > 1 && openStr) {
      var both = exact.filter(function (p) { return isoMsk(p.opened_at) === isoSheet(openStr); });
      if (both.length === 1) return both[0];
    }
    if (exact.length === 1) return exact[0];
    if (!exact.length && openStr) {
      var byOpen = cands.filter(function (p) { return isoMsk(p.opened_at) === isoSheet(openStr); });
      if (byOpen.length === 1) return byOpen[0];
    }
    if (!exact.length && cands.length === 1 && !list) return cands[0];
    return exact[0] || null;
  }

  // ------------------------------------------------------------------ card
  function stepBody(text, fallback, comment) {
    var t = cleanText(text);
    if (t) return '<div class="mth-msg">' + linkify(esc(t)) + "</div>";
    var h = '<div class="mth-msg">' + esc(fallback);
    if (trim(comment)) h += "\n\n" + esc(T.comment) + ": " + esc(comment);
    return linkify(h) + "</div>";
  }

  function chartBlock(url, cap, image) {
    var uploaded = /^https:\/\/obujqvqqmyfcfflhqvud\.supabase\.co\/(?:functions\/v1\/position-chart-media\?id=|storage\/v1\/object\/sign\/position-close-charts\/)/i.test(image||'') ? image : '';
    var u = httpsOnly(url);
    if (!u && !uploaded) return "";
    u = u || uploaded;
    var img = uploaded || chartImg(u);
    if (!img) return '<a class="mth-link" href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(cap) + " ↗</a>";
    return '<a class="mth-chart" href="' + esc(u) + '" target="_blank" rel="noopener">' +
      '<img src="' + esc(img) + '" alt="' + esc(cap) + '" loading="lazy" ' +
      'onerror="this.parentNode.style.display=\'none\'"><span>' + esc(cap) + " ↗</span></a>";
  }

  function buildSteps(p) {
    var ck = "comment_" + LANG;
    var tk = "text_" + LANG;
    var steps = [];
    var pcById = {};
    (p.partial_closes || []).forEach(function (pc) { pcById[pc.id] = pc; });
    var usedPc = {};
    var pcQueue = (p.partial_closes || []).slice();
    // Monitor-generated tranche records ("Auto target_1_hit", "Auto stop_hit")
    // belong to the matching level event: attach the closed % and R to it.
    function autoPc(e) {
      var best = null, bestDt = 1e15, t0 = new Date(e.triggered_at).getTime();
      (p.partial_closes || []).forEach(function (pc) {
        if (usedPc[pc.id]) return;
        var c = trim(pc.comment_en).toLowerCase();
        if (c !== "auto " + e.event_type) return;
        var dt = Math.abs(new Date(pc.closed_at).getTime() - t0);
        if (dt < bestDt) { best = pc; bestDt = dt; }
      });
      if (!best || bestDt > 15 * 60 * 1000) return "";
      usedPc[best.id] = true;
      return " " + T.fPartial(Math.round(num(best.pct_closed)), "", fmtR(best.r_result));
    }
    var targets = [p.target_1, p.target_2, p.target_3].map(fmtNum).filter(Boolean).join(" / ");

    (p.events || []).forEach(function (e) {
      var price = fmtNum(e.triggered_price);
      var lbl, fb = "", cm = trim(e[ck]);
      var chart = httpsOnly(e.chart_url);
      var image = httpsOnly(e.chart_image_url);
      switch (e.event_type) {
        case "opened":
          lbl = e.is_addon ? T.added : T.opened;
          fb = T.fOpened(price || fmtNum(p.entry_price), fmtNum(p.initial_stop_price), targets);
          cm = cm || trim(p[ck]);
          if (chart === httpsOnly(p.tradingview_url)) chart = "";
          break;
        case "stop_moved":
          lbl = T.stopMoved; fb = T.fStop(fmtNum(e.old_stop), fmtNum(e.new_stop)); break;
        case "stop_hit":
          lbl = T.stopHit; fb = T.fStopHit(price) + autoPc(e); break;
        case "target_1_hit": lbl = T.target(1); fb = T.fTarget(1, price) + autoPc(e); break;
        case "target_2_hit": lbl = T.target(2); fb = T.fTarget(2, price) + autoPc(e); break;
        case "target_3_hit": lbl = T.target(3); fb = T.fTarget(3, price) + autoPc(e); break;
        case "partial_closed": {
          lbl = T.partialLbl;
          var pc = (e.partial_close_id != null && pcById[e.partial_close_id]) ? pcById[e.partial_close_id] : null;
          if (!pc) {
            while (pcQueue.length && (usedPc[pcQueue[0].id] || isSystem(pcQueue[0].comment_en))) pcQueue.shift();
            pc = pcQueue.shift() || null;
          }
          if (pc) {
            usedPc[pc.id] = true;
            fb = T.fPartial(Math.round(num(pc.pct_closed)), fmtNum(pc.exit_price), fmtR(pc.r_result));
            cm = cm || trim(pc[ck]);
            if (!chart) chart = httpsOnly(pc.chart_url);
            if (!image) image = httpsOnly(pc.chart_image_url);
          } else {
            fb = T.fPartial("", price, "");
          }
          break;
        }
        case "closed":
          lbl = T.closedLbl; fb = T.fClosed(price || fmtNum(p.exit_price)); cm = cm || trim(p["close_comment_" + LANG]); break;
        default:
          if (/^partial_stop_\d+_hit$/.test(e.event_type)) { lbl = T.stopHit; fb = T.fStopHit(price) + autoPc(e); break; }
          return;
      }
      steps.push({ ts: e.triggered_at, lbl: lbl, body: stepBody(e[tk], fb, cm), chart: chart, image: image, mid: e[TG.midKey] });
    });

    // Partial closes recorded without a published event (e.g. from the sheet).
    (p.partial_closes || []).forEach(function (pc) {
      if (usedPc[pc.id] || (isSystem(pc.comment_en) && !pc.chart_url && !pc.chart_image_url)) return;
      steps.push({
        ts: pc.closed_at, lbl: T.partialLbl,
        body: stepBody("", T.fPartial(Math.round(num(pc.pct_closed)), fmtNum(pc.exit_price), fmtR(pc.r_result)), pc[ck]),
        chart: httpsOnly(pc.chart_url), image: httpsOnly(pc.chart_image_url), mid: null
      });
    });
    steps.sort(function (a, b) { return new Date(a.ts) - new Date(b.ts); });
    return steps;
  }

  function renderCard(p) {
    var d = dirOf(p.direction);
    var status = p.status === "closed" ? "closed" : (p.status === "open" ? "open" : "partial");
    var rVal = status === "closed" ? p.result_rr : p.realized_r;
    var rStr = fmtR(rVal);
    var rCls = num(rVal) >= 0 ? "mth-win" : "mth-loss";

    var head = '<div class="mth-head"><span class="mth-ticker">' + esc(p.ticker) + "</span>" +
      '<span class="mth-badge mth-' + d + '">' + esc(d === "short" ? T.short : T.long) + "</span>" +
      '<span class="mth-status">' + esc(T.st[status]) + "</span>" +
      (rStr && (status === "closed" || num(rVal) !== 0)
        ? '<span class="mth-r ' + rCls + '">' + (status === "closed" ? "" : esc(T.realized) + " ") + esc(rStr) + "</span>" : "") +
      "</div>";

    var fields = [];
    function f(k, v) { if (v) fields.push('<div class="mth-f"><span>' + esc(k) + "</span><b>" + esc(v) + "</b></div>"); }
    f(T.openedAt, fmtDate(p.opened_at));
    if (status === "closed") f(T.closedAt, fmtDate(p.closed_at));
    f(T.entry, fmtNum(p.entry_price));
    f(T.initStop, fmtNum(p.initial_stop_price));
    if (status !== "closed" && fmtNum(p.stop_price) !== fmtNum(p.initial_stop_price)) f(T.stop, fmtNum(p.stop_price));
    f(T.targets, [p.target_1, p.target_2, p.target_3].map(fmtNum).filter(Boolean).join(" / "));
    if (status !== "closed" && num(p.remaining_pct) < 100) f(T.remaining, Math.round(num(p.remaining_pct)) + "%");
    if (status === "closed" && rStr) f(T.result, rStr);

    var entryChart = chartBlock(p.tradingview_url, T.entryChart);
    var steps = buildSteps(p);
    var tl = steps.length
      ? '<ol class="mth-tl">' + steps.map(function (s) {
          var link = tgHref(s.mid);
          return '<li class="mth-step"><div class="mth-step-h"><b>' + esc(s.lbl) + "</b><time>" + esc(fmtDateTime(s.ts)) + "</time></div>" +
            s.body + chartBlock(s.chart, T.stepChart, s.image) +
            (link ? '<a class="mth-link" href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(T.tgLink) + " ↗</a>" : "") +
            "</li>";
        }).join("") + "</ol>"
      : '<p class="mth-empty">' + esc(T.empty) + "</p>";

    return '<article class="mth-card">' + head + '<div class="mth-fields">' + fields.join("") + "</div>" +
      (entryChart ? '<div class="mth-entry">' + entryChart + "</div>" : "") +
      '<p class="mth-intro">' + esc(T.intro) + "</p>" + tl + "</article>";
  }

  // ------------------------------------------------------------------ modal
  var overlay, box, bodyEl, titleEl, closeBtn, lastFocused = null;
  function buildOverlay() {
    overlay = document.createElement("div");
    overlay.className = "mth-overlay";
    overlay.hidden = true;
    overlay.innerHTML = '<div class="mth-box" role="dialog" aria-modal="true" aria-labelledby="mth-title">' +
      '<div class="mth-bar"><h2 id="mth-title" class="mth-title"></h2>' +
      '<button class="mth-close" type="button" aria-label="' + esc(T.close) + '">✕</button></div>' +
      '<div class="mth-body"></div></div>';
    document.body.appendChild(overlay);
    box = overlay.querySelector(".mth-box");
    bodyEl = overlay.querySelector(".mth-body");
    titleEl = overlay.querySelector(".mth-title");
    closeBtn = overlay.querySelector(".mth-close");
    closeBtn.addEventListener("click", closeModal);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeModal(); });
    document.addEventListener("keydown", function (e) {
      if (overlay.hidden) return;
      if (e.key === "Escape") { closeModal(); return; }
      if (e.key === "Tab") {
        var fs = Array.prototype.filter.call(box.querySelectorAll("a[href],button"), function (el) { return el.offsetParent !== null; });
        if (!fs.length) return;
        var first = fs[0], last = fs[fs.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
  }
  function openModal(trigger, title, html) {
    if (!overlay) buildOverlay();
    else if (!overlay.parentNode) document.body.appendChild(overlay);
    lastFocused = trigger;
    titleEl.textContent = title;
    bodyEl.innerHTML = html;
    overlay.hidden = false;
    document.body.style.overflow = "hidden";
    closeBtn.focus();
  }
  function closeModal() {
    overlay.hidden = true;
    document.body.style.overflow = "";
    if (lastFocused && lastFocused.focus) lastFocused.focus();
  }

  // ------------------------------------------------------------------ rows
  // The History button replaces the Telegram link in open-position tables
  // (the card already links every Telegram message) and sits next to the
  // chart link in the closed table. If a row has no matching position, the
  // original cell content stays untouched.
  // key -> { ticker, dir, date, closed, target column, replace? }
  var TABLES = {
    openBody:       { t: 0, d: 1, dt: 8, closed: false, col: 9, replace: true },
    openedWeekBody: { t: 0, d: 1, dt: 8, closed: false, col: 9, replace: true },
    closedWeekBody: { t: 0, d: 1, dt: 4, closed: true,  col: 6, replace: false },
    watchlistBody:  { t: 0, d: 1, dt: 6, closed: false, col: 7, replace: true },
    // Scorecard ledger: ticker and side share a cell, so rows carry
    // data-ticker / data-dir / data-date / data-open attributes.
    scoreTradesBody: { t: 0, d: 0, dt: 2, closed: true, col: 4, replace: true, ledger: true }
  };

  function decorate(key) {
    var root = document.getElementById(key);
    var cfg = TABLES[key];
    if (!root || (!positions.length && !(cfg.ledger && closedIndex.length))) return;
    Array.prototype.forEach.call(root.querySelectorAll("tr"), function (tr) {
      if (tr.cells.length <= Math.max(cfg.dt, cfg.col) || tr.querySelector(".mth-btn")) return;
      var ds = tr.dataset || {};
      var ticker = trim(ds.ticker || tr.cells[cfg.t].textContent);
      var dir = trim(ds.dir || tr.cells[cfg.d].textContent);
      var date = trim(ds.date || tr.cells[cfg.dt].textContent);
      // Ledger rows span all history, so only exact matches count there.
      var p = cfg.ledger ? findPosition(ticker, dir, date, true, positions, ds.open)
                         : findPosition(ticker, dir, date, cfg.closed);
      if (!p && cfg.ledger && closedIndex.length) {
        p = findPosition(ticker, dir, date, true, closedIndex, ds.open);
        if (p && p.has_history === false) p = null;
      }
      if (!p) return;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "mth-btn" + (cfg.replace ? " mth-btn-solo" : "");
      b.textContent = T.btn;
      b.setAttribute("aria-label", T.btnAria + " " + ticker);
      b.setAttribute("data-position-id", String(p.id));
      var cell = tr.cells[cfg.col];
      if (cfg.replace) cell.textContent = "";
      cell.appendChild(b);
    });
  }
  function decorateAll() { Object.keys(TABLES).forEach(decorate); }

  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest(".mth-btn") : null;
    if (!b) return;
    e.preventDefault();
    var id = Number(b.getAttribute("data-position-id"));
    var p = positions.filter(function (x) { return x.id === id; })[0] || cards[id];
    if (p) { openModal(b, T.title(p.ticker), renderCard(p)); return; }
    openModal(b, T.btnAria, '<p class="mth-empty">' + esc(T.loading) + "</p>");
    loadCard(id).then(function (full) {
      if (overlay.hidden || lastFocused !== b) return;
      if (!full) { bodyEl.innerHTML = '<p class="mth-empty">' + esc(T.fail) + "</p>"; return; }
      titleEl.textContent = T.title(full.ticker);
      bodyEl.innerHTML = renderCard(full);
    });
  });

  function start() {
    load().then(function (list) {
      if (!list) return;
      return (document.getElementById("scoreTradesBody") ? loadIndex() : Promise.resolve([])).then(function () {
        if (!list.length && !closedIndex.length) return;
        observe();
      });
    });
  }
  var observing = false;
  function observe() {
      decorateAll();
      if (!window.MutationObserver || observing) return;
      observing = true;
      var pending = false;
      new MutationObserver(function () {
        if (pending) return;
        pending = true;
        setTimeout(function () { pending = false; decorateAll(); }, 50);
      }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  // Sign-out or lost access (called by the dashboard): the card window is closed
  // and taken out of the page, loaded positions are forgotten, answers still on
  // the way are ignored. Loading then waits for a session again, as on page load;
  // with stop = true (the page is being left) nothing is asked for again.
  function hasData() {
    return positions.length > 0 || closedIndex.length > 0 || Object.keys(cards).length > 0;
  }
  function reset(stop) {
    gen++;
    positions = []; closedIndex = []; cards = {};
    dataPromise = null; indexPromise = null;
    if (overlay) {
      overlay.hidden = true;
      document.body.style.overflow = "";
      titleEl.textContent = ""; bodyEl.innerHTML = "";
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    lastFocused = null;
    if (!stop) start();
  }

  // reset/hasData are used by the dashboard, the rest is exposed for tests only.
  window.__BFD_MTH__ = { cleanText: cleanText, buildSteps: buildSteps, renderCard: renderCard,
    findPosition: findPosition, _set: function (list) { positions = list; },
    _setIndex: function (list) { closedIndex = list; }, reset: reset, hasData: hasData };
})();
