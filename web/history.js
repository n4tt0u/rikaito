// Read-only session history viewer (/sessions and /sessions/{record_id}).
(() => {
  'use strict';

  function pauseClosedDetailsMedia({ target }) {
    if (target?.tagName !== 'DETAILS' || target.open) return;
    for (const media of target.querySelectorAll('video, audio')) media.pause();
  }

  function parseRoute(pathname) {
    const clean = String(pathname || '/').replace(/\/+$/, '') || '/';
    if (clean === '/sessions') {
      return { mode: 'list' };
    }
    const match = /^\/sessions\/([^/]+)$/.exec(clean);
    if (match) {
      let recordId = match[1];
      try {
        recordId = decodeURIComponent(recordId);
      } catch (_) {}
      return { mode: 'detail', recordId };
    }
    return { mode: 'unknown' };
  }

  function formatTimestamp(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
    try {
      return new Date(ms).toLocaleString('ja-JP');
    } catch (_) {
      return String(ms);
    }
  }

  function closeReasonLabel(reason) {
    switch (reason) {
      case 'user_ended':
        return 'ユーザー終了';
      case 'tab_closed':
        return 'タブ閉鎖';
      case 'ai_closed':
        return 'AI終了';
      case 'idle_timeout':
        return 'タイムアウト';
      default:
        return '';
    }
  }

  function statusInfo(status, closeReason) {
    if (status === 'awaiting_input') {
      return { label: '入力待ち', badgeClass: 'badge-awaiting' };
    }
    if (status === 'submitted') {
      return { label: '送信済み', badgeClass: 'badge-submitted' };
    }
    if (status === 'closed') {
      const reason = closeReasonLabel(closeReason);
      return {
        label: reason ? `終了済み (${reason})` : '終了済み',
        badgeClass: 'badge-closed',
      };
    }
    return { label: '待機中', badgeClass: 'badge-loading' };
  }

  // Rewrites SVG-internal IDs and references (`id`, `href`, `xlink:href`,
  // `url(#...)`, and `#id` selectors inside `<style>`) with `prefix` so
  // multiple turns on the same page never collide, matching live
  // `rewriteZoomCloneIds`.
  function rewriteSvgIds(root, prefix) {
    if (!root || !prefix) return;
    const allEls = [root];
    if (typeof root.querySelectorAll === 'function') {
      for (const el of root.querySelectorAll('*')) {
        allEls.push(el);
      }
    }
    const idSet = new Set();
    for (const el of allEls) {
      const id = typeof el.getAttribute === 'function' ? el.getAttribute('id') : el.id;
      if (typeof id === 'string' && id.length > 0) {
        idSet.add(id);
      }
    }
    if (idSet.size === 0) return;

    const sortedIds = Array.from(idSet).sort((a, b) => b.length - a.length);
    const escapedIds = sortedIds.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const hashRefRe = new RegExp(`#(${escapedIds.join('|')})(?![A-Za-z0-9_-])`, 'g');
    const urlRefRe = /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/gi;

    for (const el of allEls) {
      if (el.attributes) {
        for (const attr of Array.from(el.attributes)) {
          const nameLower = (attr.name || '').toLowerCase();
          const val = attr.value;
          if (typeof val !== 'string' || !val) continue;
          let nextVal = val;
          if (nameLower === 'id') {
            if (idSet.has(val)) {
              nextVal = `${prefix}${val}`;
            }
          } else if (nameLower === 'href' || nameLower === 'xlink:href') {
            if (val.startsWith('#') && idSet.has(val.slice(1))) {
              nextVal = `#${prefix}${val.slice(1)}`;
            }
          } else if (/url\s*\(/i.test(val)) {
            nextVal = val.replace(urlRefRe, (match, quote, id) =>
              idSet.has(id) ? `url(${quote}#${prefix}${id}${quote})` : match
            );
          }
          if (nextVal !== val) {
            if (attr.namespaceURI && typeof el.setAttributeNS === 'function') {
              el.setAttributeNS(attr.namespaceURI, attr.name, nextVal);
            } else if (typeof el.setAttribute === 'function') {
              el.setAttribute(attr.name, nextVal);
            }
          }
        }
      } else {
        const oldId = typeof el.getAttribute === 'function' ? el.getAttribute('id') : el.id;
        if (typeof oldId === 'string' && idSet.has(oldId)) {
          if (typeof el.setAttribute === 'function') {
            el.setAttribute('id', `${prefix}${oldId}`);
          } else {
            el.id = `${prefix}${oldId}`;
          }
        }
      }
    }

    if (typeof root.querySelectorAll === 'function') {
      for (const styleEl of root.querySelectorAll('style')) {
        if (typeof styleEl.textContent === 'string' && styleEl.textContent.includes('#')) {
          styleEl.textContent = styleEl.textContent.replace(
            hashRefRe,
            (_, id) => `#${prefix}${id}`
          );
        }
      }
    }
  }

  function insideTag(node, stopRoot, tagName) {
    for (let el = node ? node.parentNode : null; el && el !== stopRoot; el = el.parentNode) {
      if ((el.tagName || '').toLowerCase() === tagName) return true;
    }
    return false;
  }

  function insideClass(node, stopRoot, className) {
    for (let el = node ? node.parentNode : null; el && el !== stopRoot; el = el.parentNode) {
      if (el.nodeType === 1 && el.classList && el.classList.contains(className)) return true;
    }
    return false;
  }

  // Matches comments.js figures() document-order enumeration without requiring
  // TreeWalker so mock DOMs in tests behave identically to browsers.
  function collectFigures(bodyEl) {
    const found = [];
    if (!bodyEl) return found;
    const walk = (node) => {
      for (const child of Array.from(node.childNodes || [])) {
        if (!child || child.nodeType !== 1) continue;
        const tag = (child.tagName || '').toLowerCase();
        if (tag === 'svg' || tag === 'img') {
          if (
            !insideTag(child, bodyEl, 'svg') &&
            !insideClass(child, bodyEl, 'draw-layer') &&
            !insideClass(child, bodyEl, 'spark')
          ) {
            found.push(child);
          }
        } else if (
          tag === 'pre' &&
          child.classList &&
          (child.classList.contains('chart') || child.classList.contains('mermaid'))
        ) {
          found.push(child);
        }
        walk(child);
      }
    };
    walk(bodyEl);
    return found;
  }

  function mergeTurnShapes(turn) {
    const shapesByTarget = new Map();
    const seenByTarget = new Map();
    const addDrawing = (drawing) => {
      if (!drawing || !Number.isInteger(drawing.target) || drawing.target < 0) return;
      if (!Array.isArray(drawing.shapes) || !drawing.shapes.length) return;
      let list = shapesByTarget.get(drawing.target);
      let seen = seenByTarget.get(drawing.target);
      if (!list) {
        list = [];
        seen = new Set();
        shapesByTarget.set(drawing.target, list);
        seenByTarget.set(drawing.target, seen);
      }
      for (const shape of drawing.shapes) {
        if (!shape) continue;
        const key = JSON.stringify(shape);
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(shape);
      }
    };
    for (const thread of (turn && turn.threads) || []) {
      if (thread && thread.drawing) addDrawing(thread.drawing);
    }
    if (turn && turn.response && Array.isArray(turn.response.drawings)) {
      for (const drawing of turn.response.drawings) {
        addDrawing(drawing);
      }
    }
    return shapesByTarget;
  }

  function span(doc, className, text = '') {
    const el = doc.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  }

  function createTurnRenderer(env, contentEl) {
    const doc = env.document;
    const win = env.window;
    const namespacedSvgs = new WeakSet();

    function getSanitizeBodyHtml() {
      if (typeof env.sanitizeBodyHtml === 'function') return env.sanitizeBodyHtml;
      if (win && win.rikaitoSanitize && typeof win.rikaitoSanitize.sanitizeBodyHtml === 'function') {
        return win.rikaitoSanitize.sanitizeBodyHtml;
      }
      if (typeof require === 'function') {
        return require('./sanitize.js').sanitizeBodyHtml;
      }
      return null;
    }

    function getBuildOverlay() {
      if (typeof env.buildOverlay === 'function') return env.buildOverlay;
      if (win && win.rikaitoDrawRender && typeof win.rikaitoDrawRender.buildOverlay === 'function') {
        return win.rikaitoDrawRender.buildOverlay;
      }
      if (typeof require === 'function') {
        return require('./draw-render.js').buildOverlay;
      }
      return null;
    }

    function getRenderers() {
      const provided = env.renderers || {};
      return {
        charts: provided.charts || (win && win.rikaitoCharts) || null,
        code: provided.code || (win && win.rikaitoCode) || null,
        table: provided.table || (win && win.rikaitoTable) || null,
        tabs: provided.tabs || (win && win.rikaitoTabs) || null,
        steps: provided.steps || (win && win.rikaitoSteps) || null,
        mermaid: provided.mermaid || (win && win.rikaitoMermaid) || null,
      };
    }

    function applySvgPrefix(bodyEl, turnId, onlyMermaid = false) {
      if (!bodyEl || typeof bodyEl.querySelectorAll !== 'function') return;
      const prefix = `h${turnId}-`;
      const svgs = onlyMermaid
        ? Array.from(bodyEl.querySelectorAll('.mermaid-diagram')).flatMap((diag) =>
            typeof diag.querySelectorAll === 'function' ? Array.from(diag.querySelectorAll('svg')) : []
          )
        : Array.from(bodyEl.querySelectorAll('svg'));
      for (const svg of svgs) {
        if (insideTag(svg, bodyEl, 'svg') || insideClass(svg, bodyEl, 'draw-layer') || insideClass(svg, bodyEl, 'spark')) {
          continue;
        }
        if (onlyMermaid) {
          const curId = typeof svg.getAttribute === 'function' ? svg.getAttribute('id') : svg.id;
          if (typeof curId === 'string' && curId.startsWith(prefix) && namespacedSvgs.has(svg)) {
            continue;
          }
          namespacedSvgs.delete(svg);
        } else if (namespacedSvgs.has(svg)) {
          continue;
        }
        rewriteSvgIds(svg, prefix);
        namespacedSvgs.add(svg);
      }
    }

    function renderTurnOverlays(ctx) {
      if (!ctx || !ctx.bodyEl) return;
      const buildOverlay = getBuildOverlay();
      if (!buildOverlay) return;
      const bodyEl = ctx.bodyEl;

      if (!ctx.shapesByTarget.size && !ctx.pageShapes.length) {
        if (ctx.layer && typeof ctx.layer.replaceChildren === 'function') {
          ctx.layer.replaceChildren();
        }
        return;
      }

      if (!ctx.layer || ctx.layer.parentNode !== bodyEl) {
        ctx.layer = doc.createElement('div');
        ctx.layer.className = 'draw-layer';
        bodyEl.appendChild(ctx.layer);
      }
      if (typeof ctx.layer.replaceChildren === 'function') {
        ctx.layer.replaceChildren();
      } else {
        ctx.layer.textContent = '';
      }

      const base =
        typeof bodyEl.getBoundingClientRect === 'function'
          ? bodyEl.getBoundingClientRect()
          : { left: 0, top: 0, width: 0, height: 0 };
      if (ctx.pageShapes.length) {
        const overlay = buildOverlay(doc, ctx.pageShapes);
        Object.assign(overlay.style, { inset: '0', width: '100%', height: '100%' });
        ctx.layer.appendChild(overlay);
      }
      const figs = collectFigures(bodyEl);
      figs.forEach((figure, ordinal) => {
        const shapes = ctx.shapesByTarget.get(ordinal);
        if (!shapes || !shapes.length) return;
        if (typeof figure.getBoundingClientRect !== 'function') return;
        const r = figure.getBoundingClientRect();
        if (!r || !r.width || !r.height) return;
        const overlay = buildOverlay(doc, shapes);
        overlay.style.left = `${r.left - base.left}px`;
        overlay.style.top = `${r.top - base.top}px`;
        overlay.style.width = `${r.width}px`;
        overlay.style.height = `${r.height}px`;
        ctx.layer.appendChild(overlay);
      });
    }

    async function refreshMermaidAndOverlays(renderedTurns) {
      const { mermaid } = getRenderers();
      for (const ctx of renderedTurns) {
        if (mermaid && typeof mermaid.refresh === 'function') {
          await mermaid.refresh(ctx.bodyEl);
          applySvgPrefix(ctx.bodyEl, ctx.turnId, true);
        }
        renderTurnOverlays(ctx);
      }
    }

    function renderThreadsSection(threads) {
      if (!Array.isArray(threads) || !threads.length) return null;

      const section = doc.createElement('div');
      section.className = 'history-section';

      const heading = doc.createElement('h3');
      heading.className = 'history-section-title';
      heading.textContent = `質問・コメント (${threads.length}件)`;
      section.appendChild(heading);

      const list = doc.createElement('div');
      list.className = 'history-threads';

      for (const thread of threads) {
        const card = doc.createElement('div');
        card.className = 'history-thread';

        const quote = doc.createElement('blockquote');
        quote.className = 'history-thread-quote';
        quote.textContent = typeof thread.quote === 'string' ? thread.quote : '';
        card.appendChild(quote);

        const messagesEl = doc.createElement('div');
        messagesEl.className = 'history-thread-messages';
        const msgs = Array.isArray(thread.messages) ? thread.messages : [];
        msgs.forEach((msg, index) => {
          const row = doc.createElement('div');
          row.className = 'history-thread-msg';
          const speaker = doc.createElement('strong');
          speaker.className = 'history-speaker';
          speaker.textContent = index % 2 === 0 ? 'あなた' : 'AI';
          const body = doc.createElement('p');
          body.className = 'history-msg-text';
          body.textContent = String(msg);
          row.appendChild(speaker);
          row.appendChild(body);
          messagesEl.appendChild(row);
        });
        card.appendChild(messagesEl);
        list.appendChild(card);
      }

      section.appendChild(list);
      return section;
    }

    function renderAttachment(recordId, turnId) {
      const url = `/api/sessions/${encodeURIComponent(recordId)}/turns/${turnId}/image`;
      const attachment = doc.createElement('div');
      attachment.className = 'history-attachment';
      const zoom = doc.createElement('a');
      zoom.href = url;
      zoom.target = '_blank';
      zoom.rel = 'noopener';
      const image = doc.createElement('img');
      image.alt = '添付画像';
      image.loading = 'lazy';
      image.addEventListener('error', () => {
        attachment.textContent = '添付画像を読み込めません。ファイルがないか、履歴の期限が切れています。';
      });
      image.src = url;
      zoom.appendChild(image);
      zoom.appendChild(doc.createTextNode('別タブで拡大'));
      attachment.appendChild(zoom);
      const download = doc.createElement('a');
      download.href = url;
      download.download = `reply-${turnId}.png`;
      download.textContent = 'PNGをダウンロード';
      attachment.appendChild(download);
      return attachment;
    }

    function questionItem(text, index) {
      const item = doc.createElement('div');
      item.className = 'history-answer-item';
      const row = doc.createElement('div');
      row.className = 'history-answer-q';
      row.appendChild(span(doc, 'question-badge', 'Q' + (index + 1)));
      row.appendChild(span(doc, '', typeof text === 'string' ? text : ''));
      item.appendChild(row);
      return item;
    }

    function renderResponseSection(response, questions, recordId, turnId) {
      if (!response) return null;

      const section = doc.createElement('div');
      section.className = 'history-section history-response';

      const heading = doc.createElement('h3');
      heading.className = 'history-section-title';
      heading.textContent = '回答';
      section.appendChild(heading);

      const answers = Array.isArray(response.answers) ? response.answers : [];
      if (answers.length) {
        const answersList = doc.createElement('div');
        answersList.className = 'history-answers';
        answers.forEach((entry, index) => {
          const item = questionItem(entry.text, index);

          const addLine = text => {
            const line = doc.createElement('p');
            line.className = 'history-answer-a';
            line.textContent = text;
            item.appendChild(line);
          };
          const answer = entry.answer;
          if (entry.rating) addLine(`1＝${entry.rating[1]}、5＝${entry.rating[5]}`);
          if (typeof answer?.unit === 'string') {
            addLine(answer.quick ? '定型：' + answer.quick
              : answer.value == null ? '（未回答）' : answer.value + ' ' + answer.unit);
          } else if (entry.rating && /^[1-5]$/.test(answer)) {
            addLine(answer + '点');
          } else if (Array.isArray(answer?.selected)) {
            const ranked = questions?.find(q => q.id === entry.id)?.ranking;
            answer.selected.forEach((label, i) => addLine((ranked ? `${i + 1}位 ` : '✓ ') + label));
            if (answer.quick) addLine('定型：' + answer.quick);
            if (answer.supplement) addLine('補足：' + answer.supplement);
            if (!answer.selected.length && !answer.quick && !answer.supplement) addLine('（未回答）');
          } else {
            addLine(typeof answer === 'string' && answer ? answer : '（未回答）');
          }
          answersList.appendChild(item);
        });
        section.appendChild(answersList);
      }

      if (response.image_path) {
        section.appendChild(renderAttachment(recordId, turnId));
      }
      if (typeof response.note === 'string' && response.note.trim().length > 0) {
        const noteBox = doc.createElement('div');
        noteBox.className = 'history-note-box';
        const noteLabel = doc.createElement('span');
        noteLabel.className = 'history-note-label';
        noteLabel.textContent = '全体コメント・追加の指示';
        const noteText = doc.createElement('p');
        noteText.className = 'history-note-text';
        noteText.textContent = response.note;
        noteBox.appendChild(noteLabel);
        noteBox.appendChild(noteText);
        section.appendChild(noteBox);
      }

      response.corrections?.forEach((text, index) => {
        const correction = doc.createElement('p');
        correction.className = 'history-note-text';
        correction.textContent = '訂正 ' + (index + 1) + '　' + text;
        section.appendChild(correction);
      });
      return section;
    }

    function renderPendingQuestionsSection(questions) {
      if (!Array.isArray(questions) || !questions.length) return null;

      const section = doc.createElement('div');
      section.className = 'history-section';

      const heading = doc.createElement('h3');
      heading.className = 'history-section-title';
      heading.textContent = '質問（未回答）';
      section.appendChild(heading);

      const list = doc.createElement('div');
      list.className = 'history-answers';
      questions.forEach((q, index) => {
        const item = questionItem(q.text, index);
        if (q.rating) {
          const scale = doc.createElement('p');
          scale.className = 'rating-scale';
          scale.textContent = `1＝${q.rating[1]}、5＝${q.rating[5]}`;
          item.appendChild(scale);
        }
        list.appendChild(item);
      });
      section.appendChild(list);
      return section;
    }

    async function renderTurn(turn, recordId) {
      const card = doc.createElement('section');
      card.className = 'card body-card history-turn';
      if (card.dataset) card.dataset.turnId = String(turn.turn_id);

      const header = doc.createElement('div');
      header.className = 'history-turn-header';

      const badge = doc.createElement('span');
      badge.className = 'history-turn-badge';
      badge.textContent = `Turn ${turn.turn_id}`;
      header.appendChild(badge);

      const title = doc.createElement('h2');
      title.className = 'history-turn-title';
      const screenTitle =
        turn.screen && typeof turn.screen.title === 'string' && turn.screen.title.trim()
          ? turn.screen.title.trim()
          : '';
      title.textContent = screenTitle || (turn.screen ? '(無題)' : '未表示・中断ターン');
      header.appendChild(title);
      card.appendChild(header);

      let turnCtx = null;

      if (turn.screen) {
        const sanitizeBodyHtml = getSanitizeBodyHtml();
        const bodyEl = doc.createElement('div');
        bodyEl.className = 'body-content history-turn-body';
        bodyEl.addEventListener('toggle', pauseClosedDetailsMedia, true);
        const body = turn.screen.sections ?? turn.screen.body_html;
        if (sanitizeBodyHtml && body) {
          const fragment = sanitizeBodyHtml(body, doc);
          bodyEl.appendChild(fragment);
        }
        card.appendChild(bodyEl);
        contentEl.appendChild(card);

        const renderers = getRenderers();
        for (const key of ['charts', 'code', 'table', 'tabs', 'steps']) {
          const mod = renderers[key];
          if (mod && typeof mod.renderNew === 'function') {
            await mod.renderNew(bodyEl);
          }
        }
        await renderers.mermaid?.renderQueued(bodyEl);

        applySvgPrefix(bodyEl, turn.turn_id, false);

        turnCtx = {
          turnId: turn.turn_id,
          card,
          header,
          bodyEl,
          shapesByTarget: mergeTurnShapes(turn),
          pageShapes: [...(turn.threads || []), turn.response].flatMap(
            item => item?.page_drawing?.shapes || []
          ),
          layer: null,
        };

        if (typeof bodyEl.addEventListener === 'function') {
          bodyEl.addEventListener('load', () => renderTurnOverlays(turnCtx), true);
          bodyEl.addEventListener('toggle', () => renderTurnOverlays(turnCtx), true);
        }
        if (typeof ResizeObserver === 'function') {
          new ResizeObserver(() => renderTurnOverlays(turnCtx)).observe(bodyEl);
        }
        renderTurnOverlays(turnCtx);
      } else {
        const emptyNote = doc.createElement('p');
        emptyNote.className = 'history-turn-empty';
        emptyNote.textContent = 'このターンには表示された画面がありません。';
        card.appendChild(emptyNote);
        contentEl.appendChild(card);
      }

      const threadsEl = renderThreadsSection(turn.threads);
      if (threadsEl) card.appendChild(threadsEl);

      const responseEl = renderResponseSection(turn.response, turn.screen?.questions, recordId, turn.turn_id);
      if (responseEl) {
        card.appendChild(responseEl);
      } else if (turn.screen) {
        const pendingEl = renderPendingQuestionsSection(turn.screen.questions);
        if (pendingEl) card.appendChild(pendingEl);
      }

      return turnCtx;
    }

    return { renderTurn, renderTurnOverlays, refreshMermaidAndOverlays };
  }

  function enableComparison(doc, win, screens) {
    const end = doc.getElementById('history-compare-end');
    for (let i = 1; i < screens.length; i++) {
      const before = screens[i - 1];
      const after = screens[i];
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'history-back-link history-compare';
      button.textContent = `Turn ${before.turnId} と比較`;
      after.header.appendChild(button);
      button.addEventListener('click', () => {
        const triggerTop = button.getBoundingClientRect().top;
        doc.documentElement.classList.add('history-comparing');
        before.card.classList.add('compare-before');
        after.card.classList.add('compare-after');
        for (const screen of screens) {
          if (screen === before || screen === after) continue;
          for (const media of screen.card.querySelectorAll('video, audio')) {
            if (!media.paused) media.pause();
          }
        }
        end.classList.remove('hidden');
        end.focus();
        win.scrollTo(0, 0);
        end.onclick = () => {
          doc.documentElement.classList.remove('history-comparing');
          before.card.classList.remove('compare-before');
          after.card.classList.remove('compare-after');
          end.classList.add('hidden');
          end.onclick = null;
          button.focus({ preventScroll: true });
          win.scrollTo(0, win.scrollY + button.getBoundingClientRect().top - triggerTop);
        };
      });
    }
  }

  function sessionRow(doc, session) {
    const item = doc.createElement('li');
    item.className = 'history-session-item';
    const link = doc.createElement('a');
    link.className = 'history-session-link';
    link.setAttribute('href', '/sessions/' + encodeURIComponent(session.record_id));

    const title = String(session.title || '').trim() || '(無題)';
    const top = doc.createElement('div');
    top.className = 'history-session-top';
    top.appendChild(span(doc, 'history-session-title', title));
    const info = statusInfo(session.status, session.close_reason);
    const badge = span(doc, 'status-badge ' + info.badgeClass);
    badge.appendChild(span(doc, 'badge-dot'));
    badge.appendChild(span(doc, 'badge-text', info.label));
    top.appendChild(badge);
    link.appendChild(top);

    const meta = doc.createElement('div');
    meta.className = 'history-session-meta';
    meta.appendChild(span(doc, '', '更新: ' + formatTimestamp(session.updated_at)));
    meta.appendChild(span(doc, '', 'ターン数: ' + session.turn_count));
    meta.appendChild(span(doc, '', '再開ID: ' + session.record_id));
    link.appendChild(meta);
    item.appendChild(link);
    return { item, title, session };
  }

  function emptyCard(doc, message) {
    const card = doc.createElement('section');
    card.className = 'card history-empty-card';
    const p = doc.createElement('p');
    p.textContent = message;
    card.appendChild(p);
    return card;
  }

  function mountSessionList(env, contentEl, data, showError, hideError) {
    const { document: doc, fetch: fetchFn } = env;
    if (!Array.isArray(data?.sessions)) throw new Error('履歴一覧の読み込みに失敗しました。');
    let revision = 0;
    let pending = 0;
    let rows = [];

    const filters = doc.createElement('div');
    filters.className = 'history-filters';
    const search = doc.createElement('input');
    search.value = '';
    search.type = 'search';
    search.className = 'history-search';
    search.placeholder = 'タイトルを検索';
    search.setAttribute('aria-label', search.placeholder);
    filters.appendChild(search);
    const label = doc.createElement('label');
    const only = doc.createElement('input');
    only.checked = false;
    only.type = 'checkbox';
    only.className = 'history-only-favorites';
    label.appendChild(only);
    label.appendChild(doc.createTextNode(' お気に入りのみ'));
    filters.appendChild(label);
    const results = doc.createElement('span');
    results.className = 'history-results';
    results.setAttribute('role', 'status');
    filters.appendChild(results);
    const note = doc.createElement('small');
    filters.appendChild(note);

    function filter() {
      const query = (search.value || '').trim().toLowerCase();
      let count = 0;
      for (const row of rows) {
        const visible = row.title.toLowerCase().includes(query) && (!only.checked || row.session.favorite);
        row.item.classList.toggle('hidden', !visible);
        if (visible) count++;
      }
      results.textContent = `${count}件 / 全${rows.length}件`;
    }
    search.addEventListener('input', filter);
    only.addEventListener('change', filter);

    function favoriteButton({ title, session }) {
      const star = doc.createElement('button');
      star.type = 'button';
      star.className = 'history-favorite';
      star.setAttribute('aria-label', title + 'のお気に入り');
      function updateStar() {
        star.setAttribute('aria-pressed', String(!!session.favorite));
        star.textContent = session.favorite ? '★' : '☆';
        star.title = session.favorite ? 'お気に入りから解除' : 'お気に入りに登録';
      }
      updateStar();
      star.disabled = !data.can_edit_favorites;
      star.addEventListener('click', async () => {
        if (star.disabled) return;
        star.disabled = true;
        revision++;
        pending++;
        const favorite = !session.favorite;
        try {
          const response = await fetchFn('/api/favorites/' + encodeURIComponent(session.record_id), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Rikaito-Request': '1' },
            body: JSON.stringify({ favorite }),
          });
          if (!response.ok) throw new Error();
          hideError();
          session.favorite = favorite;
          updateStar();
          filter();
        } catch (_) {
          showError('お気に入りの変更を保存できませんでした。');
        } finally {
          pending--;
          star.disabled = false;
        }
      });
      return star;
    }

    function render() {
      rows = data.sessions.map(session => sessionRow(doc, session));
      if (!rows.length) {
        contentEl.replaceChildren(emptyCard(doc, '保存された対話履歴はありません。'));
        return;
      }
      note.textContent = data.can_edit_favorites
        ? 'お気に入りは履歴と同じ保存先に記録されます。履歴の保存期間は変わりません。'
        : '読み取り専用です。お気に入りはライブサーバーの履歴一覧で変更できます。';
      const list = doc.createElement('ul');
      list.className = 'history-list';
      for (const row of rows) {
        row.item.appendChild(favoriteButton(row));
        list.appendChild(row.item);
      }
      filter();
      contentEl.replaceChildren(filters, list);
    }

    render();
    return async function refresh() {
      if (pending) return;
      const current = ++revision;
      try {
        const response = await fetchFn('/api/sessions', { cache: 'no-store' });
        if (!response.ok) return;
        const next = await response.json();
        if (current !== revision || !Array.isArray(next?.sessions)) return;
        if (JSON.stringify(next) !== JSON.stringify(data)) {
          data = next;
          render();
        }
      } catch (_) {
        // Keep the last confirmed list if the server is unavailable.
      }
    };
  }

  function createHistoryApp(env) {
    const doc = env.document;
    const win = env.window;
    const fetchFn = env.fetch;
    const loc = env.location || (win && win.location) || { pathname: '/sessions' };

    const titleEl = doc.getElementById('history-title');
    const liveLinkEl = doc.getElementById('history-live-link');
    const subbarEl = doc.getElementById('history-subbar');
    const statusBadgeEl = doc.getElementById('history-status-badge');
    const metaInfoEl = doc.getElementById('history-meta-info');
    const loadingEl = doc.getElementById('history-loading');
    const errorEl = doc.getElementById('history-error');
    const errorTextEl = doc.getElementById('history-error-text');
    const contentEl = doc.getElementById('history-content');

    let renderChain = Promise.resolve();
    const renderedTurns = [];
    let refreshList;
    const { renderTurn, renderTurnOverlays, refreshMermaidAndOverlays } = createTurnRenderer(env, contentEl);

    const enqueueRender = (task) => {
      renderChain = renderChain.then(task, task);
      return renderChain;
    };

    const theme = (win.rikaitoTheme || require('./theme.js')).createTheme(env, () =>
      enqueueRender(() => refreshMermaidAndOverlays(renderedTurns))
    );

    function renderAllOverlays() {
      for (const ctx of renderedTurns) {
        renderTurnOverlays(ctx);
      }
    }

    function setLoading(loading) {
      if (loadingEl) {
        loadingEl.classList.toggle('hidden', !loading);
      }
    }

    function showError(message) {
      if (errorTextEl) errorTextEl.textContent = message;
      if (errorEl) errorEl.classList.remove('hidden');
    }

    function hideError() {
      if (errorEl) errorEl.classList.add('hidden');
      if (errorTextEl) errorTextEl.textContent = '';
    }

    function clearContent() {
      refreshList = null;
      renderedTurns.length = 0;
      contentEl.replaceChildren();
    }

    function setPageTitle(title) {
      const text = title && String(title).trim() ? String(title).trim() : '対話履歴';
      if (titleEl) titleEl.textContent = text;
      doc.title = `${text} - rikaito`;
    }

    function renderSessionList(data) {
      clearContent();
      if (subbarEl) subbarEl.classList.add('hidden');
      setPageTitle('対話履歴');
      refreshList = mountSessionList(env, contentEl, data, showError, hideError);
    }

    async function renderSessionDetail(detail) {
      clearContent();

      const turns = Array.isArray(detail.turns) ? detail.turns : [];
      const latest = turns.findLast(turn => {
        const title = turn?.screen?.title;
        return typeof title === 'string' && title.trim();
      });
      setPageTitle(latest?.screen.title || detail.record_id);

      if (subbarEl) subbarEl.classList.remove('hidden');
      if (statusBadgeEl) {
        const info = statusInfo(detail.status, detail.close_reason);
        statusBadgeEl.className = `status-badge ${info.badgeClass}`;
        const textEl = statusBadgeEl.querySelector('.badge-text');
        if (textEl) textEl.textContent = info.label;
      }
      if (metaInfoEl) {
        metaInfoEl.textContent = `更新: ${formatTimestamp(detail.updated_at)} / ${turns.length} ターン`;
      }

      if (!turns.length) {
        contentEl.appendChild(emptyCard(doc, 'ターン履歴はありません。'));
        return;
      }

      // Render turns strictly sequentially so global Mermaid state never races.
      for (const turn of turns) {
        const ctx = await renderTurn(turn, detail.record_id);
        if (ctx) renderedTurns.push(ctx);
      }
      enableComparison(doc, win, renderedTurns);
    }

    async function load() {
      hideError();
      setLoading(true);
      const route = parseRoute(loc.pathname);

      try {
        if (route.mode === 'list') {
          const res = await fetchFn('/api/sessions');
          if (!res.ok) {
            throw new Error(`履歴一覧の取得に失敗しました (ステータス: ${res.status})`);
          }
          const data = await res.json();
          await enqueueRender(() => renderSessionList(data));
          return;
        }
        if (route.mode === 'detail') {
          const res = await fetchFn(`/api/sessions/${encodeURIComponent(route.recordId)}`);
          if (!res.ok) {
            throw new Error(
              res.status === 404
                ? '指定されたセッション履歴が見つかりません。'
                : `履歴詳細の取得に失敗しました (ステータス: ${res.status})`
            );
          }
          const detail = await res.json();
          await enqueueRender(() => renderSessionDetail(detail));
          return;
        }
        throw new Error('不明な履歴パスです。');
      } catch (err) {
        clearContent();
        showError((err && err.message) || '履歴の読み込みに失敗しました。');
      } finally {
        setLoading(false);
      }
    }

    function setupEventListeners() {
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('resize', renderAllOverlays);
        win.addEventListener('focus', () => refreshList?.());
      }
    }

    async function detectLiveServer() {
      if (!liveLinkEl) return false;
      liveLinkEl.classList.add('hidden');
      if (typeof fetchFn !== 'function') return false;
      try {
        const res = await fetchFn('/', { method: 'HEAD', cache: 'no-store' });
        if (res && res.ok) {
          liveLinkEl.classList.remove('hidden');
          return true;
        }
      } catch (_) {}
      liveLinkEl.classList.add('hidden');
      return false;
    }

    function init() {
      theme.init();
      setupEventListeners();
      return Promise.all([load(), detectLiveServer()]).then(() => {});
    }

    return {
      init,
      load,
      detectLiveServer,
      toggleTheme: theme.toggle,
      renderSessionList,
      renderSessionDetail,
      getState: () => ({
        currentTheme: theme.current,
        renderedTurnsCount: renderedTurns.length,
      }),
    };
  }

  function createTurnNavigator(env) {
    const get = id => env.document.getElementById(id);
    const dialog = get('turn-dialog');
    const open = get('turn-open');
    const prev = get('turn-prev');
    const next = get('turn-next');
    const position = get('turn-position');
    const message = get('turn-message');
    const content = get('history-content');
    const { renderTurn } = createTurnRenderer(env, content);
    let sessionId, recordId, latest;
    let turns = [];
    let index = -1;
    let request = 0;
    let loadedLatest = null;

    function updateControls() {
      prev.disabled = index <= 0;
      next.disabled = index < 0 || (index === turns.length - 1 && loadedLatest !== latest);
      position.textContent = index < 0 ? '' : `${turns[index].turn_id} / ${latest}`;
    }

    async function show(i) {
      if (i === turns.length) {
        dialog.close();
        return;
      }
      index = i;
      updateControls();
      content.textContent = '';
      dialog.scrollTop = 0;
      const turn = turns[i];
      try {
        await renderTurn(turn, recordId);
      } catch {
        if (turns[index] === turn) message.textContent = 'ターンを表示できませんでした。';
      }
    }

    async function load() {
      const id = ++request;
      message.textContent = index < 0 ? '読み込み中…' : '新しいターンが届きました。';
      updateControls();
      try {
        const response = await env.fetch('/api/sessions/' + encodeURIComponent(recordId));
        if (!response.ok) throw new Error();
        const detail = await response.json();
        if (id !== request || !dialog.open) return;
        if (detail.record_id !== recordId || detail.session_id !== sessionId) throw new Error();
        const past = detail.turns.filter(turn => turn.turn_id < latest);
        if (index < 0) {
          loadedLatest = latest;
          message.textContent = past.length ? '' : '過去のターンはありません。';
          turns = past;
          if (past.length) show(past.length - 1);
        } else {
          // Keep the visible card and its scroll position during SSE updates.
          const current = past.findIndex(turn => turn.turn_id === turns[index].turn_id);
          if (current < 0) throw new Error();
          loadedLatest = latest;
          turns = past;
          index = current;
          updateControls();
        }
      } catch {
        if (id === request && dialog.open) message.textContent = '履歴を取得できませんでした。最新へ戻って再度お試しください。';
      }
    }

    open.addEventListener('click', () => {
      dialog.showModal();
      load();
    });
    prev.addEventListener('click', () => show(index - 1));
    next.addEventListener('click', () => show(index + 1));
    get('turn-latest').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      request++;
      loadedLatest = null;
      turns = [];
      index = -1;
      content.textContent = '';
    });

    function update(snapshot) {
      if (dialog.open && (sessionId !== snapshot.session_id || recordId !== snapshot.record_id)) {
        dialog.close();
      }
      sessionId = snapshot.session_id;
      recordId = snapshot.record_id;
      const changed = latest !== snapshot.turn_id;
      latest = snapshot.turn_id;
      open.hidden = !recordId || latest < 2;
      if (changed && dialog.open) load();
    }

    return { update };
  }

  const api = {
    pauseClosedDetailsMedia,
    createTurnNavigator,
    parseRoute,
    rewriteSvgIds,
    collectFigures,
    mergeTurnShapes,
    createHistoryApp,
  };

  if (typeof window !== 'undefined') {
    window.rikaitoHistory = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else if (typeof document !== 'undefined' && document.getElementById('history-title')) {
    const app = createHistoryApp({
      document,
      window,
      fetch: window.fetch.bind(window),
    });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => app.init());
    } else {
      app.init();
    }
  }
})();
