// PDF attachments on the EN site (belfed.com).
// The edge functions and the migration live in belfed-website; this repo only
// ships pages, so the checks cover the EN page surfaces.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

// ---------- admin-analysis-posts.html ----------
{
  const html = read('admin-analysis-posts.html');
  for (const lang of ['ru', 'en']) {
    assert.match(html, new RegExp(`id="pdf-file-${lang}"`));
    assert.match(html, new RegExp(`id="pdf-pick-${lang}"`));
    assert.match(html, new RegExp(`id="pdf-remove-${lang}"`));
  }
  assert.match(html, /accept="application\/pdf,\.pdf"/);
  assert.match(html, /async function uploadPendingPdfs\(\)/);
  // Every save path (draft, preview, publish, lead-email test) uploads and merges the PDF fields.
  const n = (html.match(/const pdfs = await uploadPendingPdfs\(\);/g) || []).length;
  assert.ok(n >= 3, `expected >= 3 payload sites, found ${n}`);
  assert.ok(html.includes('const payload = { ...data, ...pdfs, image_paths: paths, image_meta: collectImageMeta(paths)'));
  assert.match(html, /file\.type === 'application\/pdf' || \/\\\.pdf\$\/i\.test\(file\.name\)/);
  assert.match(html, /file\.size > MAX_PDF_MB \* 1024 \* 1024/);
  assert.match(html, /ru: data\.pdf_url_ru \? \{ url: data\.pdf_url_ru, name: null \} : null/);
}

// ---------- admin-analytics.html ----------
{
  const html = read('admin-analytics.html');
  const attachCount = (html.match(/class="pdf-attach" data-pdf-lang=/g) || []).length;
  assert.equal(attachCount, 4, 'two slots per language (report + timeline)');
  assert.match(html, /async function uploadPendingPdfAttachments\(\)/);
  assert.match(html, /sb\.storage\.from\('analysis-images'\)\.upload\(path, item\.file/);
  assert.match(html, /pdf_url_ru: \(state\.pdf\?\.ru\?\.url\) \|\| null/);
  assert.match(html, /payload\.pdf_url_ru = \(state\.pdf\?\.ru\?\.url\) \|\| null/);
  assert.match(html, /ru: rep\.pdf_url_ru \? \{ url: rep\.pdf_url_ru, name: null \} : null/);
  assert.match(html, /ru: post\.pdf_url_ru \? \{ url: post\.pdf_url_ru, name: null \} : null/);
  // Every report save path uploads pending PDFs first.
  const n = (html.match(/await uploadPendingPdfAttachments\(\);/g) || []).length;
  assert.ok(n >= 5, `expected >= 5 upload calls (timeline save + 4 report paths), found ${n}`);
}

// ---------- analytics-view.html ----------
{
  const view = read('analytics-view.html');
  assert.match(view, /const pdfUrl = r\['pdf_url_' \+ state\.lang\] \|\| null;/);
  assert.match(view, /class="pdf-link" href="\$\{escapeHtml\(pdfUrl\)\}"/);
}

// ---------- asset-analysis.html (EN site: EN PDF only) ----------
{
  const asset = read('asset-analysis.html');
  assert.match(asset, /image_paths,related_links,pdf_url_en,published_at/);
  assert.match(asset, /p\.pdf_url_en/);
  assert.match(asset, /\[ PDF \]/);
  assert.ok(!/pdf_url_ru/.test(asset), 'EN public page must not read the RU pdf column');
}

// ---------- analytics.html ----------
{
  const feed = read('analytics.html');
  assert.match(feed, /const tlPdfUrl = p\['pdf_url_' \+ state\.lang\] \|\| null;/);
  assert.match(feed, /const pdfTag = r\['pdf_url_' \+ state\.lang\] \? `<span class="card-tag pdf-tag">PDF<\/span>` : '';/);
}

console.log('PDF attachments (EN pages): admin editors, member and public surfaces pass');
