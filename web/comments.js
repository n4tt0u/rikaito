// Text positions count UTF-16 code units in the sanitized body, as DOM Range does.
//
// Inline comments cover two anchor kinds: prose text ranges and stored
// drawing threads (opened from draw.js via openDrawingComment /
// openPageDrawingComment).
window.rikaitoComments = (() => {
  const el = id => document.getElementById(id);
  const body = el('body-content');
  const bar = el('comment-bar');
  const sheet = el('comment-sheet');
  const history = el('comment-history');
  const input = el('comment-input');
  const form = el('comment-form');
  const seen = new Map();
  const drafts = new Map();
  const sending = new Map();
  let saveDraft;
  function persistComments() {
    if (editable()) saveDraft?.({ comments: [...drafts], sending: [...sending] });
  }
  let draftReturn = null;
  let state, selection, active;
  let ranges = [];
  const key = t => t.drawing
    ? JSON.stringify(['drawing', t.drawing.target, t.drawing.shapes])
    : t.page_drawing
      ? JSON.stringify(['page_drawing', t.page_drawing.shapes])
      : JSON.stringify([t.start, t.end, t.quote]);
  const thread = t => state.threads.find(item => key(item) === key(t));
  const editable = () => state?.status === 'awaiting_input';
  const unread = t => Math.floor(t.messages.length / 2) > (seen.get(key(t)) || 0);
  const pending = t => t.messages.length % 2 === 1;
  const unreadPageDrawingKeys = () => (state?.threads || [])
    .filter(t => t.page_drawing && unread(t))
    .map(t => JSON.stringify(t.page_drawing.shapes));

  function refreshBar() {
    const count = state?.threads.filter(unread).length || 0;
    const selecting = !!selection && editable();
    el('comment-detail').hidden = el('comment-write').hidden = !selecting;
    const inbox = el('comment-inbox');
    inbox.hidden = !state?.threads.length || selecting;
    inbox.textContent = '質問 ' + (state?.threads.length || 0) + '件';
    inbox.classList.toggle('has-unread', count > 0);
    inbox.classList.toggle('is-pending', !count && (state?.threads.some(pending) || false));
    inbox.setAttribute('aria-label', inbox.textContent + (count ? '、新着の回答 ' + count + '件' : ''));
    bar.hidden = !selecting && inbox.hidden;
  }

  // Figure subtrees are not prose: the text of a chart
  // block — its JSON source before rendering, the generated axis and
  // legend labels after — and of a Mermaid block — its source before
  // rendering, the generated labels and <style> text after — and of an
  // inline sparkline (<span class="spark">) never enters the offset
  // space below, so prose offsets are identical in every figure state
  // and a render (or a theme re-render) cannot shift the comments
  // around it. The drawing layer (web/draw.js), tab bars (web/tabs.js,
  // .tab-bar), and step navigation (web/steps.js, .step-nav) are UI
  // chrome in the same sense: their pencil buttons, tab button labels,
  // and step navigation controls are not prose. Free zones (.free) are
  // excluded for the same reason: because authors edit their contents
  // freely, counting them would shift comment offsets on surrounding
  // prose whenever a free zone changes.
  function inFigure(node) {
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1 || !el.classList) continue;
      if (el.classList.contains('rikaito-chart')) return true;
      if (el.classList.contains('mermaid-diagram')) return true;
      if (el.classList.contains('draw-layer')) return true;
      if (el.classList.contains('tab-bar')) return true;
      if (el.classList.contains('step-nav')) return true;
      if (el.classList.contains('free')) return true;
      if ((el.tagName || '').toLowerCase() === 'pre' && el.classList.contains('chart')) return true;
      if ((el.tagName || '').toLowerCase() === 'pre' && el.classList.contains('mermaid')) return true;
      if ((el.tagName || '').toLowerCase() === 'span' && el.classList.contains('spark')) return true;
    }
    return false;
  }

  // Hidden panels inside an enhanced .tabs container stay in the offset
  // space so positions stay invariant, but their text is not visible to
  // the user and must not enter a cross-tab drag selection.
  function insideHiddenTabPanel(node) {
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1) continue;
      const parent = el.parentNode;
      if (
        parent && parent.nodeType === 1
        && parent.classList && parent.classList.contains('tabs')
        && (typeof parent.hasAttribute === 'function'
          ? parent.hasAttribute('data-tabs-ready')
          : !!(parent.dataset && parent.dataset.tabsReady !== undefined))
        && (typeof el.hasAttribute === 'function'
          ? !el.hasAttribute('data-tab-active')
          : !(el.dataset && el.dataset.tabActive !== undefined))
      ) {
        return true;
      }
    }
    return false;
  }

  // Hidden steps inside an enhanced paged <ol class="steps"> stay
  // in the offset space so positions stay invariant, but their text is
  // not visible to the user and must not enter a cross-step selection.
  function insideHiddenStep(node) {
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1 || (el.tagName || '').toLowerCase() !== 'li') continue;
      const parent = el.parentNode;
      if (
        parent && parent.nodeType === 1
        && parent.classList
        && parent.classList.contains('steps')
        && parent.classList.contains('paged')
        && (typeof parent.hasAttribute === 'function'
          ? parent.hasAttribute('data-steps-ready')
          : !!(parent.dataset && parent.dataset.stepsReady !== undefined))
        && (typeof el.hasAttribute === 'function'
          ? !el.hasAttribute('data-step-active')
          : !(el.dataset && el.dataset.stepActive !== undefined))
      ) {
        return true;
      }
    }
    return false;
  }

  function sortableRowOf(node) {
    for (let el = node; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1) continue;
      if ((el.tagName || '').toLowerCase() === 'tr' && el.dataset && el.dataset.sortOrder !== undefined) {
        const order = Number(el.dataset.sortOrder);
        if (Number.isInteger(order) && order >= 0) {
          return { tr: el, group: el.parentNode || null, order };
        }
      }
    }
    return null;
  }

  function sortableGroupOf(node) {
    const row = sortableRowOf(node);
    if (row) return { group: row.group, row };
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1) continue;
      if ((el.tagName || '').toLowerCase() === 'tbody') {
        const hasSortableRow = Array.from(el.childNodes || []).some(
          c => c && c.nodeType === 1 && (c.tagName || '').toLowerCase() === 'tr'
            && c.dataset && c.dataset.sortOrder !== undefined
        );
        if (hasSortableRow) return { group: el, row: null };
      }
    }
    return null;
  }

  function segmentLayout() {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const items = [];
    let gap = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (inFigure(node)) {
        gap = true;
        continue;
      }
      items.push({ node, gapBefore: gap, ctx: sortableGroupOf(node) });
      gap = false;
    }
    const ordered = [];
    let forceGap = false;
    for (let i = 0; i < items.length; ) {
      const firstCtx = items[i].ctx;
      if (!firstCtx || !firstCtx.group) {
        ordered.push({ node: items[i].node, gapBefore: items[i].gapBefore || forceGap });
        forceGap = false;
        i += 1;
        continue;
      }
      const group = firstCtx.group;
      const run = [];
      while (i < items.length && items[i].ctx && items[i].ctx.group === group) {
        run.push(items[i]);
        i += 1;
      }
      const childList = Array.from(group.childNodes || []);
      const rowList = [];
      const childSlot = new Map();
      if (childList.length) {
        for (const child of childList) {
          if (child && child.nodeType === 1 && (child.tagName || '').toLowerCase() === 'tr'
            && child.dataset && child.dataset.sortOrder !== undefined) {
            rowList.push(child);
          } else if (child) {
            childSlot.set(child, rowList.length);
          }
        }
      } else {
        const seenRows = new Set();
        for (const item of run) {
          if (item.ctx.row && !seenRows.has(item.ctx.row.tr)) {
            seenRows.add(item.ctx.row.tr);
            rowList.push(item.ctx.row.tr);
          }
        }
      }
      let prevOrder = -1;
      let reordered = false;
      for (const tr of rowList) {
        const ord = Number(tr.dataset.sortOrder);
        if (ord < prevOrder) reordered = true;
        prevOrder = ord;
      }
      if (!reordered) {
        for (let k = 0; k < run.length; k += 1) {
          ordered.push({ node: run[k].node, gapBefore: run[k].gapBefore || (k === 0 && forceGap) });
        }
        forceGap = false;
        continue;
      }
      const rowEntries = new Map();
      const wsBySlot = new Map();
      for (const item of run) {
        if (item.ctx.row) {
          let list = rowEntries.get(item.ctx.row.tr);
          if (!list) {
            list = [];
            rowEntries.set(item.ctx.row.tr, list);
          }
          list.push(item);
        } else {
          let topChild = item.node;
          while (topChild && topChild.parentNode !== group) topChild = topChild.parentNode;
          const slot = childSlot.has(topChild) ? childSlot.get(topChild) : rowList.length;
          let list = wsBySlot.get(slot);
          if (!list) {
            list = [];
            wsBySlot.set(slot, list);
          }
          list.push(item);
        }
      }
      const sortedRows = [...rowList].sort((a, b) => Number(a.dataset.sortOrder) - Number(b.dataset.sortOrder));
      for (let s = 0; s < sortedRows.length; s += 1) {
        for (const ws of wsBySlot.get(s) || []) {
          ordered.push({ node: ws.node, gapBefore: true });
        }
        const entries = rowEntries.get(sortedRows[s]) || [];
        for (let e = 0; e < entries.length; e += 1) {
          ordered.push({ node: entries[e].node, gapBefore: entries[e].gapBefore || e === 0 });
        }
      }
      for (const ws of wsBySlot.get(sortedRows.length) || []) {
        ordered.push({ node: ws.node, gapBefore: true });
      }
      forceGap = true;
    }
    const segments = [];
    const segByNode = new Map();
    let end = 0;
    for (const item of ordered) {
      const seg = { node: item.node, start: end, end: end += item.node.length, gapBefore: item.gapBefore };
      segments.push(seg);
      segByNode.set(item.node, seg);
    }
    const domSegments = items.map(item => segByNode.get(item.node)).filter(Boolean);
    return { segments, domSegments };
  }

  const textSegments = () => segmentLayout().segments;

  // Resolves a selection boundary (text node + character offset, or
  // element + child index — a triple-click or drag to a paragraph edge
  // produces those) to a { index, offset } position in domSegments
  // (current DOM display order). Boundaries inside excluded figure
  // subtrees clamp to the boundary between adjacent prose segments.
  function resolveDomBoundary(domSegments, container, offset) {
    if (!container) return null;
    if (container.nodeType === 3) {
      const index = domSegments.findIndex(s => s.node === container);
      if (index >= 0) {
        return { index, offset: Math.max(0, Math.min(domSegments[index].node.length, offset)) };
      }
      // A boundary inside an excluded subtree (a figure's source text or
      // its rendered labels) clamps to the nearest prose boundary in DOM
      // order, so a drag that strays into a chart still comments on the
      // prose it covered.
      if (typeof container.compareDocumentPosition !== 'function') return null;
      for (let i = 0; i < domSegments.length; i += 1) {
        const pos = container.compareDocumentPosition(domSegments[i].node);
        // A node cut off from the document (a render replaced it
        // mid-gesture) has no prose position; its other bits are
        // implementation-defined, so do not guess from them.
        if (pos & 1) return null;
        if (pos & 4) return { index: i, offset: 0 };
      }
      return { index: domSegments.length, offset: 0 };
    }
    if (typeof container.compareDocumentPosition !== 'function') return null;
    const ref = container.childNodes ? container.childNodes[offset] || null : null;
    for (let i = 0; i < domSegments.length; i += 1) {
      const seg = domSegments[i];
      // With a reference child, the boundary is right before it: a
      // segment counts when it ends before the child starts (a
      // segment inside the child is already past the boundary). At
      // the element's end there is no child: segments before the
      // element (2) and inside it (16) count.
      const pos = ref
        ? seg.node.compareDocumentPosition(ref)
        : container.compareDocumentPosition(seg.node);
      if (pos & 1) return null;
      const before = ref ? (pos & 4) !== 0 && (pos & 16) === 0 : (pos & 18) !== 0;
      if (!before) return { index: i, offset: 0 };
    }
    return { index: domSegments.length, offset: 0 };
  }

  function comparePointToTextBoundary(container, offset, textNode, textOffset) {
    if (!container || !textNode) return null;
    if (container.nodeType === 3) {
      if (container === textNode) {
        return offset < textOffset ? -1 : offset > textOffset ? 1 : 0;
      }
      if (typeof container.compareDocumentPosition !== 'function') return null;
      const pos = container.compareDocumentPosition(textNode);
      if (pos & 1) return null;
      if (pos & 4) return -1;
      if (pos & 2) return 1;
      return null;
    }
    if (typeof container.compareDocumentPosition !== 'function' || typeof textNode.compareDocumentPosition !== 'function') {
      return null;
    }
    const ref = container.childNodes ? container.childNodes[offset] || null : null;
    const pos = ref
      ? textNode.compareDocumentPosition(ref)
      : container.compareDocumentPosition(textNode);
    if (pos & 1) return null;
    const after = ref ? (pos & 4) !== 0 && (pos & 16) === 0 : (pos & 18) !== 0;
    return after ? 1 : -1;
  }

  // Returns true when the selection Range actually covers text inside
  // any .free element, using document-order boundary comparison so a
  // preceding selection whose end coincides with (first, 0) (such as
  // triple-clicking the paragraph before a free zone) is not rejected.
  function selectionCoversFreeText(range) {
    if (!range || typeof body.querySelectorAll !== 'function' || typeof document.createTreeWalker !== 'function') {
      return false;
    }
    const freeZones = body.querySelectorAll('.free');
    for (const free of freeZones) {
      const walker = document.createTreeWalker(free, NodeFilter.SHOW_TEXT);
      let first = null;
      let last = null;
      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        if (!textNode.nodeValue || !/\S/.test(textNode.nodeValue)) continue;
        if (!first) first = textNode;
        last = textNode;
      }
      if (!first) continue;
      const endVsFirst = comparePointToTextBoundary(range.endContainer, range.endOffset, first, 0);
      const startVsLast = comparePointToTextBoundary(range.startContainer, range.startOffset, last, last.length);
      if (endVsFirst !== null && startVsLast !== null && endVsFirst > 0 && startVsLast < 0) {
        return true;
      }
    }
    return false;
  }

  const isDrawEditing = () => {
    const draw = window.rikaitoDraw;
    if (!draw) return false;
    if (typeof draw.isEditing === 'function' && draw.isEditing()) return true;
    if (typeof draw.isPageMode === 'function' && draw.isPageMode()) return true;
    return false;
  };
  const syncFocusThread = t => {
    if (window.rikaitoDraw && typeof window.rikaitoDraw.setFocusThread === 'function') {
      window.rikaitoDraw.setFocusThread(t && t.page_drawing ? t : null);
    }
  };
  function captureSelection() {
    if (sheet.open) return;
    if (isDrawEditing()) {
      selection = null;
      refreshBar();
      return;
    }
    selection = null;
    const sel = window.getSelection();
    if (editable() && sel.rangeCount && !sel.isCollapsed) {
      const r = sel.getRangeAt(0);
      if (body.contains(r.commonAncestorContainer) && !selectionCoversFreeText(r)) {
        const { segments, domSegments } = segmentLayout();
        const from = resolveDomBoundary(domSegments, r.startContainer, r.startOffset);
        const to = resolveDomBoundary(domSegments, r.endContainer, r.endOffset);
        if (from && to) {
          // Walk covered segments in DOM (display) order and take the
          // min/max in the original row-order offset space, so a drag
          // across sorted table rows covers all selected rows and maps
          // back to a consistent span regardless of display sort order.
          let start = Infinity;
          let finish = -1;
          const last = Math.min(to.index, domSegments.length - 1);
          for (let i = from.index; i <= last; i += 1) {
            const seg = domSegments[i];
            const s = i === from.index ? from.offset : 0;
            const e = i === to.index ? to.offset : seg.node.length;
            if (s >= e) continue;
            if (insideHiddenTabPanel(seg.node) || insideHiddenStep(seg.node)) {
              start = Infinity;
              finish = -1;
              break;
            }
            if (seg.start + s < start) start = seg.start + s;
            if (seg.start + e > finish) finish = seg.start + e;
          }
          if (start < finish) {
            // Always build quote from the original-order prose slice so
            // both figure exclusions and sorted table row order stay
            // canonical and match the stored {start, end} span.
            let quote = '';
            for (const n of segments) {
              if (n.end <= start) continue;
              if (n.start >= finish) break;
              const text = n.node.textContent || n.node.nodeValue || '';
              quote += text.slice(Math.max(0, start - n.start), Math.min(n.node.length, finish - n.start));
            }
            if (quote.trim()) selection = { start, end: finish, quote };
          }
        }
      }
    }
    refreshBar();
  }

  function highlights() {
    const nodes = textSegments();
    ranges = [];
    const total = nodes.length ? nodes[nodes.length - 1].end : 0;
    for (const t of state.threads) {
      if (t.drawing || t.page_drawing) continue;
      // A thread outside the prose (a stale offset) is skipped, never
      // clamped into a range: setStart/setEnd would throw and take the
      // whole highlight pass down with it.
      if (t.start < 0 || t.end > total) continue;
      const covered = nodes.filter(n => n.end > t.start && n.start < t.end);
      if (!covered.length) continue;
      // A thread normally gets one range over its segments. Only when
      // the span crosses a figure does that single range become wrong:
      // it would also paint the figure text between the segments (the
      // JSON source or the rendered labels), which is not part of the
      // quote — so a crossing thread is painted per segment instead.
      if (!covered.some((n, i) => i > 0 && n.gapBefore)) {
        const range = document.createRange();
        range.setStart(covered[0].node, t.start - covered[0].start);
        range.setEnd(covered[covered.length - 1].node, t.end - covered[covered.length - 1].start);
        ranges.push({ range, t });
        continue;
      }
      for (const n of covered) {
        const range = document.createRange();
        range.setStart(n.node, Math.max(0, t.start - n.start));
        range.setEnd(n.node, Math.min(n.node.length, t.end - n.start));
        ranges.push({ range, t });
      }
    }
    if (window.CSS?.highlights) {
      CSS.highlights.set('questions', new Highlight(...ranges.map(x => x.range)));
      CSS.highlights.set('questions-pending', new Highlight(...ranges.filter(x => pending(x.t) && !unread(x.t)).map(x => x.range)));
      CSS.highlights.set('questions-unread', new Highlight(...ranges.filter(x => unread(x.t)).map(x => x.range)));
    }
  }

  function insideSvg(node) {
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if ((el.tagName || '').toLowerCase() === 'svg') return true;
    }
    return false;
  }

  // The drawing layer (web/draw.js) is UI chrome laid over the body:
  // its overlay <svg> displays the user's strokes, it is not a figure,
  // and counting it would shift every later figure's ordinal away from
  // the server's count.
  function insideDrawLayer(node) {
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.classList && el.classList.contains('draw-layer')) return true;
    }
    return false;
  }

  function insideSpark(node) {
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1 || !el.classList) continue;
      if ((el.tagName || '').toLowerCase() === 'span' && el.classList.contains('spark')) return true;
    }
    return false;
  }

  // Figures are the body's inline SVGs, images, charts, and Mermaid
  // diagrams, in document order — matching the server's figure ordinals.
  // A chart block and a Mermaid block each count as one figure in every
  // state: before rendering (and after a failed render) the block is the
  // <pre> itself, after rendering it is the SVG that replaced the block.
  // A figure nested inside another figure (an <svg> or <img> within a
  // rendered diagram) is part of its outer figure, not a figure of its own.
  // Inline sparklines (<span class="spark">) are table cell content, not
  // figures, so their rendered SVGs are excluded here.
  function figures() {
    if (typeof document.createTreeWalker !== 'function') return [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT);
    const found = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType !== 1) continue;
      const tag = (node.tagName || '').toLowerCase();
      if (tag === 'svg' || tag === 'img') {
        if (!insideSvg(node) && !insideDrawLayer(node) && !insideSpark(node)) found.push(node);
      }
      else if (tag === 'pre' && node.classList && (node.classList.contains('chart') || node.classList.contains('mermaid'))) {
        found.push(node);
      }
    }
    return found;
  }

  // The sheet label for a comment on a drawing: the figure's own label
  // (an image's alt text, a diagram's title) when it has one.
  function drawingLabel(target) {
    if (!target) return '図への描き込み';
    if ((target.tagName || '').toLowerCase() === 'img') {
      const alt = typeof target.getAttribute === 'function' && target.getAttribute('alt');
      return ((alt && alt.trim()) || '画像') + 'への描き込み';
    }
    const title = typeof target.querySelector === 'function' && target.querySelector('title');
    return ((title && title.textContent.trim()) || '図') + 'への描き込み';
  }

  // Opens the comment sheet on a drawing (the draw module's entry
  // point): the drawing itself is the thread's anchor. A stored thread
  // for the same drawing is matched by its key when the sheet renders,
  // so this reopens that conversation instead of starting a second one.
  function openDrawingComment(drawing) {
    if (!drawing || !state) return;
    const candidate = { start: 0, end: 0, quote: drawingLabel(figures()[drawing.target]), drawing, messages: [] };
    const existing = Array.isArray(state.threads) ? thread(candidate) : null;
    openSheet(existing ? { ...candidate, quote: existing.quote } : candidate);
  }

  function openPageDrawingComment(page_drawing) {
    if (!page_drawing || !state) return;
    const candidate = { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing, messages: [] };
    const existing = Array.isArray(state.threads) ? thread(candidate) : null;
    openSheet(existing ? { ...candidate, quote: existing.quote } : candidate);
    if (!existing) {
      draftReturn = { kind: 'page', key: key(candidate), thread: candidate };
    }
  }

  function append(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    history.append(node);
    return node;
  }

  function renderSheet() {
    history.replaceChildren();
    sheet.classList.toggle('is-pending', !!active && (thread(active)?.messages.length || 0) % 2 === 1);
    if (active) {
      const messages = thread(active)?.messages || [];
      append('blockquote', active.quote);
      messages.forEach((text, i) => {
        append('strong', i % 2 ? 'AI' : 'あなた');
        append('p', text);
      });
      const waiting = messages.length % 2 === 1;
      form.hidden = waiting || !editable();
      seen.set(key(active), Math.floor(messages.length / 2));
      highlights();
    } else {
      form.hidden = true;
      for (const t of state.threads) {
        const fresh = unread(t);
        const waiting = pending(t);
        const button = append('button', t.quote);
        button.classList.toggle('has-unread', fresh);
        button.classList.toggle('is-pending', waiting && !fresh);
        button.classList.toggle('is-drawing', !!(t.drawing || t.page_drawing));
        const status = [fresh && '新着', waiting && '回答待ち'].filter(Boolean).join('、') || '回答あり';
        button.setAttribute('aria-label', status + '　' + t.quote);
        button.onclick = () => openSheet(t);
      }
    }
    refreshBar();
  }

  function hiddenDepth(node) {
    let depth = 0;
    const hasFlag = (el, attr, key) => (typeof el.hasAttribute === 'function'
      ? el.hasAttribute(attr)
      : !!(el.dataset && el.dataset[key] !== undefined));
    for (let el = node ? node.parentNode : null; el && el !== body; el = el.parentNode) {
      if (el.nodeType !== 1) continue;
      const parent = el.parentNode;
      if (!parent || parent.nodeType !== 1 || !parent.classList) continue;
      const hiddenTab = parent.classList.contains('tabs')
        && hasFlag(parent, 'data-tabs-ready', 'tabsReady')
        && !hasFlag(el, 'data-tab-active', 'tabActive');
      const hiddenStep = (el.tagName || '').toLowerCase() === 'li'
        && parent.classList.contains('steps')
        && parent.classList.contains('paged')
        && hasFlag(parent, 'data-steps-ready', 'stepsReady')
        && !hasFlag(el, 'data-step-active', 'stepActive');
      if (hiddenTab || hiddenStep) depth += 1;
    }
    return depth;
  }

  function revealAnchor(t) {
    if (!t) return null;
    if (t.drawing) return figures()[t.drawing.target] || null;
    if (t.page_drawing) return null;
    const segs = textSegments();
    const covered = typeof t.end === 'number'
      ? segs.filter(s => s.end > t.start && s.start < t.end)
      : [];
    let hiddenSeg = null;
    let maxDepth = 0;
    for (const s of covered) {
      const depth = hiddenDepth(s.node);
      if (depth > maxDepth) {
        maxDepth = depth;
        hiddenSeg = s;
      }
    }
    if (hiddenSeg) return hiddenSeg.node;
    const seg = segs.find(s => s.start <= t.start && t.start < s.end)
      || segs.find(s => s.end > t.start);
    return seg ? seg.node : null;
  }

  function revealThread(t) {
    const anchor = revealAnchor(t);
    if (!anchor) return;
    const RevealEvent = typeof CustomEvent === 'function'
      ? CustomEvent
      : (typeof window !== 'undefined' && typeof window.CustomEvent === 'function' ? window.CustomEvent : null);
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || !RevealEvent) return;
    try {
      window.dispatchEvent(new RevealEvent('rikaito:reveal', { detail: { anchor } }));
    } catch (_) {}
  }

  function openSheet(t) {
    draftReturn = null;
    active = t;
    selection = null;
    window.getSelection().removeAllRanges();
    input.value = t ? drafts.get(key(t)) || '' : '';
    syncFocusThread(t);
    // Reveal any hidden tab panel containing the thread synchronously
    // before renderSheet(), so its highlights paint in one pass.
    if (t) revealThread(t);
    renderSheet();
    const wasOpen = sheet.open;
    if (!wasOpen) {
      // Opening the sheet must never move the page behind it. A modal
      // dialog's own focusing steps — and the title focus below — can
      // make the browser scroll the page so the focused element shows,
      // shifting the anchored figure (or the selected text) out from
      // under the user even where the sheet does not cover it. Hold the
      // scroll position across the whole opening sequence and put it
      // back if anything in it moved the page.
      const sx = window.scrollX, sy = window.scrollY;
      sheet.showModal();
      // Never focus the input from here: on a phone that would raise the
      // keyboard before the user has seen the sheet — or the anchored
      // figure or text behind it. The keyboard opens only when the user
      // taps the input itself. Focus the non-editable title instead, so
      // the dialog's own initial focus cannot land on the textarea
      // either — with preventScroll, so this focus cannot shift the
      // page either.
      el('comment-title').focus({ preventScroll: true });
      if ((window.scrollX !== sx || window.scrollY !== sy) && typeof window.scrollTo === 'function') {
        window.scrollTo({ left: sx, top: sy, behavior: 'instant' });
      }
    }
  }

  // SSE can confirm a send even if reload interrupted the HTTP response.
  function acceptComment(t, request) {
    const id = key(t);
    if (sending.get(id) !== request) return;
    sending.delete(id);
    if (draftReturn?.key === id) draftReturn = null;
    if (t.page_drawing) window.rikaitoDraw?.clearDraftShapes?.(t);
    if (request.sentFromSheet && drafts.get(id) === request.originalDraft) {
      drafts.delete(id);
      if (active && key(active) === id && input.value === request.originalDraft) input.value = '';
    }
    persistComments();
  }

  async function send(t, message) {
    const session = state.session_id, turn = state.turn_id;
    const revision = thread(t)?.messages.length || 0;
    if (revision % 2) { openSheet(t); return; }
    selection = null;
    window.getSelection().removeAllRanges();
    refreshBar();
    const sentReturn = draftReturn && draftReturn.key === key(t) ? draftReturn : null;
    const sentFromSheet = sheet.open;
    const originalDraft = drafts.get(key(t));
    const request = { revision, message, sentFromSheet, originalDraft };
    sending.set(key(t), request);
    persistComments();
    if (sentFromSheet) form.querySelector('button').disabled = true;
    try {
      const res = await fetch('/api/comment', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rikaito-Request': '1' },
        body: JSON.stringify({
          session_id: session,
          turn_id: turn,
          start: t.start,
          end: t.end,
          quote: t.quote,
          revision,
          message,
          ...(t.drawing ? { drawing: t.drawing } : {}),
          ...(t.page_drawing ? { page_drawing: t.page_drawing } : {}),
        }),
      });
      if (!res.ok) throw Error();
      if (session !== state.session_id || turn !== state.turn_id) return;
      acceptComment(t, request);
    } catch {
      if (sending.get(key(t)) !== request) return;
      sending.delete(key(t));
      if (session !== state.session_id || turn !== state.turn_id) return;
      if (!drafts.has(key(t))) drafts.set(key(t), message);
      persistComments();
      if (!sheet.open || (active && key(active) === key(t))) {
        const savedReturn = (draftReturn && draftReturn.key === key(t) ? draftReturn : null) || sentReturn;
        openSheet(t);
        if (savedReturn) draftReturn = savedReturn;
        append('p', '送信できませんでした。もう一度お試しください。').setAttribute('role', 'alert');
      }
    } finally {
      if (sentFromSheet) form.querySelector('button').disabled = false;
    }
  }

  document.addEventListener('selectionchange', captureSelection);
  bar.onmousedown = e => e.preventDefault();
  el('comment-detail').onclick = () => selection && send(selection, 'ここを詳しく');
  el('comment-write').onclick = () => selection && openSheet(selection);
  el('comment-inbox').onclick = () => {
    if (isDrawEditing()) return;
    openSheet(state.threads.length === 1 ? state.threads[0] : null);
  };
  function hitTextRange(clientX, clientY) {
    if (typeof clientX !== 'number' || typeof clientY !== 'number') return null;
    const hits = ranges.filter(({ range }) =>
      Array.from(range.getClientRects()).some(r => clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom));
    if (!hits.length) return null;
    const span = x => x.t.end - x.t.start;
    hits.sort((a, b) => unread(a.t) - unread(b.t) || span(b) - span(a));
    return hits.pop().t;
  }

  function hasTextHit(clientX, clientY) {
    return Boolean(hitTextRange(clientX, clientY));
  }

  body.addEventListener('click', e => {
    if (isDrawEditing()) return;
    if ((typeof e.target?.closest === 'function' && e.target.closest('a[href]')) || !window.getSelection().isCollapsed) return;
    const target = hitTextRange(e.clientX, e.clientY);
    if (target) {
      e.preventDefault();
      openSheet(target);
    }
  });
  // Backdrop close: only a press that starts and ends outside the sheet closes it,
  // so a drag or text selection begun inside never closes the sheet by accident.
  let pressOutside = false;
  const outsideSheet = e => {
    const r = sheet.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  sheet.addEventListener('pointerdown', e => { if (e.button === 0) pressOutside = outsideSheet(e); });
  sheet.addEventListener('click', e => {
    // Keyboard-generated clicks (detail 0, coordinates 0,0) are not backdrop presses.
    if (pressOutside && e.detail !== 0 && outsideSheet(e)) sheet.close();
    pressOutside = false;
  });
  sheet.onclose = () => {
    const ret = draftReturn;
    draftReturn = null;
    active = null;
    syncFocusThread(null);
    refreshBar();
    const alreadyStored = !!(ret && Array.isArray(state?.threads) && (ret.thread ? thread(ret.thread) : state.threads.some(item => key(item) === ret.key)));
    if (ret && !alreadyStored && ret.kind === 'page' && window.rikaitoDraw && typeof window.rikaitoDraw.enterPageMode === 'function') {
      window.rikaitoDraw.enterPageMode();
    }
  };
  input.oninput = () => {
    if (!active) return;
    drafts.set(key(active), input.value);
    persistComments();
  };
  sheet.onkeydown = e => e.stopPropagation();
  form.onsubmit = e => {
    e.preventDefault();
    if (active && input.value.trim()) send(active, input.value.trim());
  };

  function setStatus(status) {
    if (!state || state.status === status) return;
    state = { ...state, status };
    if (sheet.open) renderSheet();
    else refreshBar();
  }

  function update(snapshot, draft, save) {
    saveDraft = save;
    if (snapshot.session_id !== state?.session_id || snapshot.turn_id !== state?.turn_id) {
      draftReturn = null;
      if (sheet.open) sheet.close();
      active = selection = null;
      sending.clear();
      for (const [id, request] of draft?.sending ?? []) sending.set(id, request);
      drafts.clear();
      for (const [id, value] of draft?.comments ?? []) drafts.set(id, value);
      seen.clear();
    }
    state = snapshot;
    highlights();
    if (sheet.open) renderSheet();
    else refreshBar();
  }

  function reconcileSends() {
    for (const t of state.threads ?? []) {
      const request = sending.get(key(t));
      if (request && t.messages[request.revision] === request.message) acceptComment(t, request);
    }
  }

  function refresh() {
    if (!state) return;
    highlights();
  }

  // `figures` lists the body's figures in document order, shared with
  // the drawing module (draw.js) so a drawing's target ordinal matches
  // the server's figure ordinals.
  return { setStatus, update, reconcileSends, refresh, figures: figures, hasTextHit, openDrawingComment, openPageDrawingComment, unreadPageDrawingKeys };
})();
