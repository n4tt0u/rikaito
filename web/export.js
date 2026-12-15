(() => {
  'use strict';

  function filename(title) {
    const name = (title || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    return (Array.from(name).slice(0, 60).join('') || 'rikaito') + '.html';
  }

  // Rebuild from the presentation so drafts, comments and interactive
  // controls never enter the file. Tabs and paged steps default to all visible.
  async function buildDocument(doc, screen, theme, css, win) {
    function add(parent, tag, className, text) {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (text != null) el.textContent = text;
      return parent.appendChild(el);
    }

    doc.documentElement.setAttribute('lang', 'ja');
    doc.documentElement.setAttribute('data-theme', theme);
    add(doc.head, 'meta').setAttribute('charset', 'utf-8');
    const policy = add(doc.head, 'meta');
    policy.setAttribute('http-equiv', 'Content-Security-Policy');
    policy.setAttribute('content', "default-src 'none'; style-src 'unsafe-inline'; img-src data: http: https:; media-src http: https:; base-uri 'none'; form-action 'none'");
    const viewport = add(doc.head, 'meta');
    viewport.setAttribute('name', 'viewport');
    viewport.setAttribute('content', 'width=device-width, initial-scale=1');
    doc.title = (screen.title || '').trim() || 'rikaito';
    add(doc.head, 'style', null, css);

    const main = add(doc.body, 'main', 'app-main exported-screen');
    add(main, 'h1', null, doc.title);
    if (screen.sections || screen.body_html) {
      const fragment = win.rikaitoSanitize.sanitizeBodyHtml(screen.sections ?? screen.body_html, doc);
      const card = add(main, 'section', 'card body-card');
      const body = add(card, 'div', 'body-content');
      body.appendChild(fragment);
      win.rikaitoCharts.renderNew(body);
      win.rikaitoCode.renderNew(body);
      win.rikaitoTable.renderSparklines(body);
      await win.rikaitoMermaid.renderQueued(body, { snapshotTheme: true });
    }
  }

  async function download(screen, theme) {
    // The server combines all app styles into /style.css. Read it without a new request after shutdown.
    const sheet = document.querySelector('link[rel="stylesheet"][href="/style.css"]').sheet;
    const css = Array.from(sheet.cssRules, rule => rule.cssText).join('\n');
    const doc = document.implementation.createHTMLDocument();
    await buildDocument(doc, screen, theme, css, window);
    const blob = new Blob(['<!doctype html>\n', doc.documentElement.outerHTML], {
      type: 'text/html;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename(screen.title);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildDocument, filename };
  } else {
    window.rikaitoExport = { download };
  }
})();
