// Shared by the two admin editors. Never use the normal publish action for a retry.
const pdfDelivery = (() => {
  const en = document.documentElement.lang === 'en';
  const languages = ['ru', 'en'];
  const host = () => document.getElementById('pdf-delivery');
  const label = langs => langs.join(' + ').toUpperCase();
  function missing(row, report = false) {
    return languages.filter(l => {
      if (!row['pdf_url_' + l]) return false;
      if (report) {
        const receipt = row['tg_message_ids_' + l];
        return receipt?.cover && receipt.pdf_error && !receipt.pdf_msg_id;
      }
      return row['publish_to_' + l] && row['message_id_' + l] && !row['pdf_message_id_' + l];
    });
  }
  function failed(data) {
    const results = data?.results || {};
    return languages.filter(l => data?.pdf_errors?.[l] ||
      (Array.isArray(results) ? results.some(r => r.lang === l && r.pdf_error) : results[l]?.pdf_error));
  }
  function show(id, langs, report = false, preview = false) {
    const panel = host();
    panel.replaceChildren();
    if (!langs.length) return;
    const box = document.createElement('div');
    box.className = 'msg info';
    box.style.cssText = 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;line-height:1.5';
    const status = document.createElement('span');
    status.style.flex = '1 1 240px';
    status.textContent = (preview ? (en ? 'Preview: ' : 'Тест: ') : '') +
      (en ? 'PDF delivery not confirmed in Telegram: ' : 'Telegram не подтвердил доставку PDF: ') + label(langs) + '.';
    box.append(status);
    panel.append(box);
    // Test deliveries must never offer a channel action.
    if (preview || !id) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = en ? 'Retry PDF only' : 'Дослать только PDF';
    box.append(button);
    button.onclick = async () => {
      if (button.disabled || !confirm((en
        ? 'Check Telegram first. Send the saved PDF without repeating the post? '
        : 'Сначала проверьте Telegram. Дослать сохранённый PDF без повтора поста? ') + label(langs))) return;
      button.disabled = true;
      try {
        if (report) {
          const r = await adminAction({action:'retry_pdf', report_id:id, langs});
          if (!r.ok || !r.data?.ok) throw Error();
          langs = langs.filter(l => !r.data.results?.[l]?.pdf_msg_id);
        } else {
          const session = (await sb.auth.getSession()).data.session;
          if (!session) throw Error();
          const res = await fetch(SUPABASE_URL + '/functions/v1/analysis-publish', {
            method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + session.access_token},
            body:JSON.stringify({action:'retry_pdf', post_id:id, langs})
          });
          const data = await res.json();
          if (!res.ok || !data.ok) throw Error();
          langs = langs.filter(l => !data['pdf_message_id_' + l]);
          if (typeof loadHistory === 'function') loadHistory();
        }
        if (langs.length) throw Error();
        button.remove();
        box.className = 'msg ok';
        status.textContent = en ? 'PDF delivered. Post not repeated.' : 'PDF доставлен. Пост не дублировался.';
      } catch {
        status.textContent = (en ? 'Delivery unconfirmed. Check Telegram and refresh before retrying: ' :
          'Доставка не подтверждена. Проверьте Telegram и обновите страницу перед повтором: ') + label(langs);
      } finally { button.disabled = false; }
    };
  }
  return {missing, failed, show};
})();
