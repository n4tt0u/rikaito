// Table enhancements in body_html:
//
// 1. Sortable tables: <table class="sortable"> with a <thead> containing <th>
//    cells. Clicking/tapping a header sorts its <tbody> rows ascending, and
//    clicking again toggles descending/ascending. Columns where every non-empty
//    cell parses as a finite number are compared numerically; all other columns
//    are compared as strings. Empty cells always sort last. Sort direction is
//    indicated solely through CSS classes and ::after pseudo-elements (never
//    by inserting text nodes), and original row indices are recorded in
//    tr.dataset.sortOrder before any reordering so web/comments.js can keep
//    the prose offset space invariant.
// 2. Semantic cell colors: cell-good / cell-warn / cell-bad / cell-accent on
//    <td> or <th>, styled via theme CSS variables in web/style.css.
// 3. Inline sparklines: <span class="spark">3,5,2,8</span> renders a small SVG
//    line chart in place, and <span class="spark spark-bar">...</span> renders
//    a bar chart. Values are 2..64 comma- or whitespace-separated finite
//    numbers; invalid data leaves the source text intact. Sparkline subtrees
//    are excluded from the comment offset space and figure counting in
//    web/comments.js in both unrendered and rendered states.
window.rikaitoTable = (() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SPARK_MIN = 2;
  const SPARK_MAX = 64;
  const SPARK_WIDTH = 80;
  const SPARK_HEIGHT = 20;
  const SPARK_PAD_X = 2;
  const SPARK_PAD_Y = 2.5;

  const NUM_RE = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  const SPARK_NUM_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

  const tagOf = (node) => (node && node.tagName ? String(node.tagName).toLowerCase() : '');

  const childElements = (el) => {
    const raw = el && el.children && el.children.length ? el.children : (el && el.childNodes) || [];
    return Array.from(raw).filter((n) => n && n.nodeType === 1);
  };

  function extractSource(node) {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) {
        out += n.nodeValue || '';
        return;
      }
      if (n.nodeType !== 1) return;
      if (tagOf(n) === 'br') {
        out += '\n';
        return;
      }
      for (const child of Array.from(n.childNodes || [])) walk(child);
    };
    for (const child of Array.from((node && node.childNodes) || [])) walk(child);
    return out;
  }

  function extractCellText(cell) {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) {
        out += n.nodeValue || '';
        return;
      }
      if (n.nodeType !== 1) return;
      if (tagOf(n) === 'span' && n.classList && n.classList.contains('spark')) return;
      if (tagOf(n) === 'br') {
        out += ' ';
        return;
      }
      for (const child of Array.from(n.childNodes || [])) walk(child);
    };
    walk(cell);
    if (!out && (!cell.childNodes || !cell.childNodes.length) && typeof cell.textContent === 'string') {
      out = cell.textContent;
    }
    return out.trim();
  }

  function parseNumeric(text) {
    if (typeof text !== 'string' && typeof text !== 'number') return null;
    const trimmed = String(text).trim();
    if (!trimmed || !NUM_RE.test(trimmed)) return null;
    const num = Number(trimmed.replace(/,/g, ''));
    return Number.isFinite(num) ? num : null;
  }

  function parseSparkValues(text) {
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    if (!trimmed) return null;
    if (/^,|,$|,,/.test(trimmed.replace(/\s+/g, ''))) return null;
    const parts = trimmed.split(/[\s,]+/);
    if (parts.length < SPARK_MIN || parts.length > SPARK_MAX) return null;
    const values = [];
    for (const part of parts) {
      if (!SPARK_NUM_RE.test(part)) return null;
      const num = Number(part);
      if (!Number.isFinite(num)) return null;
      values.push(num);
    }
    return values;
  }

  const round2 = (v) => Math.round(v * 100) / 100;

  function makeSvg(doc, name, attrs, parent) {
    const node = doc.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attrs || {})) {
      node.setAttribute(key, String(value));
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function buildSparkline(values, isBar, doc = document) {
    const svg = makeSvg(doc, 'svg', {
      class: 'spark-svg',
      viewBox: `0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`,
      width: SPARK_WIDTH,
      height: SPARK_HEIGHT,
      fill: 'none',
      role: 'img',
      'aria-label': values.join(', '),
    });
    const plotW = SPARK_WIDTH - SPARK_PAD_X * 2;
    const plotH = SPARK_HEIGHT - SPARK_PAD_Y * 2;
    const min = Math.min(...values);
    const max = Math.max(...values);

    if (isBar) {
      const lo = Math.min(0, min);
      const hi = Math.max(0, max);
      const span = hi - lo;
      const slot = plotW / values.length;
      const barW = Math.max(0.6, slot * 0.72);
      const yOf = (v) => (span === 0
        ? SPARK_HEIGHT - SPARK_PAD_Y
        : SPARK_PAD_Y + (1 - (v - lo) / span) * plotH);
      const zeroY = yOf(0);
      values.forEach((v, i) => {
        const bx = SPARK_PAD_X + i * slot + (slot - barW) / 2;
        if (span === 0) {
          makeSvg(doc, 'rect', {
            x: round2(bx),
            y: round2(zeroY - 1.5),
            width: round2(barW),
            height: 1.5,
            rx: 0.5,
            class: 'spark-bar-item',
          }, svg);
          return;
        }
        const vy = yOf(v);
        const rawH = Math.abs(zeroY - vy);
        const h = rawH < 0.8 ? 0.8 : rawH;
        const y = v >= 0 ? (rawH < 0.8 ? zeroY - 0.8 : vy) : zeroY;
        makeSvg(doc, 'rect', {
          x: round2(bx),
          y: round2(y),
          width: round2(barW),
          height: round2(h),
          rx: 0.5,
          class: 'spark-bar-item',
        }, svg);
      });
      return svg;
    }

    const points = values.map((v, i) => {
      const x = SPARK_PAD_X + (i / (values.length - 1)) * plotW;
      const y = max === min
        ? SPARK_HEIGHT / 2
        : SPARK_PAD_Y + (1 - (v - min) / (max - min)) * plotH;
      return [round2(x), round2(y)];
    });
    const d = points.map((p, i) => `${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ');
    makeSvg(doc, 'path', { d, class: 'spark-line' }, svg);
    const last = points[points.length - 1];
    makeSvg(doc, 'circle', { cx: last[0], cy: last[1], r: 1.8, class: 'spark-dot' }, svg);
    return svg;
  }

  function notifyLayoutChange() {
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('resize'));
      }
    } catch (_) {}
  }

  function renderSparkline(span, doc = document) {
    const hasElement = Array.from(span.childNodes || []).some((n) => n.nodeType === 1);
    const values = hasElement ? null : parseSparkValues(extractSource(span));
    if (!values) {
      if (span.dataset) span.dataset.sparkState = 'error';
      if (span.classList) span.classList.add('spark-error');
      return false;
    }
    const isBar = !!(span.classList && span.classList.contains('spark-bar'));
    const svg = buildSparkline(values, isBar, doc);
    if (typeof span.replaceChildren === 'function') {
      span.replaceChildren(svg);
    } else if (typeof span.removeChild === 'function') {
      while (span.firstChild) span.removeChild(span.firstChild);
      span.appendChild(svg);
    } else {
      span.childNodes = [];
      span.appendChild(svg);
    }
    if (span.dataset) span.dataset.sparkState = 'done';
    return true;
  }

  function parseSpan(el, attr) {
    const raw = typeof el.getAttribute === 'function' ? el.getAttribute(attr) : null;
    const n = raw ? parseInt(raw, 10) : 1;
    return Number.isInteger(n) && n > 1 ? n : 1;
  }

  function cellAtColumn(tr, colIndex) {
    let col = 0;
    for (const cell of childElements(tr)) {
      const t = tagOf(cell);
      if (t !== 'td' && t !== 'th') continue;
      const span = parseSpan(cell, 'colspan');
      if (col <= colIndex && colIndex < col + span) return cell;
      col += span;
    }
    return null;
  }

  function ensureRowOrder(tbody) {
    let idx = 0;
    for (const tr of childElements(tbody)) {
      if (tagOf(tr) !== 'tr') continue;
      if (!tr.dataset) tr.dataset = {};
      if (tr.dataset.sortOrder === undefined) {
        tr.dataset.sortOrder = String(idx);
      }
      idx += 1;
    }
  }

  function compareStrings(a, b) {
    const cmp = a.localeCompare(b, undefined, { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return a === b ? 0 : (a < b ? -1 : 1);
  }

  function sortTable(table, colIndex, direction, headerCells) {
    const tbodies = childElements(table).filter((el) => tagOf(el) === 'tbody');
    if (!tbodies.length) return false;
    const dir = direction === 'desc' ? 'desc' : 'asc';

    const nonEmptyTexts = [];
    for (const tbody of tbodies) {
      ensureRowOrder(tbody);
      for (const tr of childElements(tbody)) {
        if (tagOf(tr) !== 'tr') continue;
        const cell = cellAtColumn(tr, colIndex);
        const text = cell ? extractCellText(cell) : '';
        if (text !== '') nonEmptyTexts.push(text);
      }
    }
    const isNumeric = nonEmptyTexts.length > 0 && nonEmptyTexts.every((t) => parseNumeric(t) !== null);

    for (const tbody of tbodies) {
      const rows = childElements(tbody).filter((el) => tagOf(el) === 'tr');
      const items = rows.map((tr) => {
        const cell = cellAtColumn(tr, colIndex);
        const text = cell ? extractCellText(cell) : '';
        return {
          tr,
          order: Number(tr.dataset.sortOrder),
          text,
          num: isNumeric && text !== '' ? parseNumeric(text) : null,
        };
      });
      items.sort((a, b) => {
        const aEmpty = a.text === '';
        const bEmpty = b.text === '';
        if (aEmpty && bEmpty) return a.order - b.order;
        if (aEmpty) return 1;
        if (bEmpty) return -1;
        let cmp = isNumeric ? (a.num - b.num) : compareStrings(a.text, b.text);
        if (dir === 'desc') cmp = -cmp;
        return cmp !== 0 ? cmp : a.order - b.order;
      });
      const children = Array.from(tbody.childNodes || []);
      const rowSet = new Set(rows);
      if (children.length === 0) {
        for (const item of items) tbody.appendChild(item.tr);
      } else {
        let sortedIdx = 0;
        const nextChildren = children.map((child) => (rowSet.has(child) ? items[sortedIdx++].tr : child));
        if (typeof tbody.insertBefore === 'function') {
          let pos = 0;
          for (const node of nextChildren) {
            if (tbody.childNodes[pos] !== node) {
              tbody.insertBefore(node, tbody.childNodes[pos] || null);
            }
            pos += 1;
          }
        } else if (typeof tbody.replaceChildren === 'function') {
          tbody.replaceChildren(...nextChildren);
        } else {
          for (const item of items) {
            if (typeof tbody.removeChild === 'function') tbody.removeChild(item.tr);
            tbody.appendChild(item.tr);
          }
        }
      }
    }

    if (headerCells) {
      for (const entry of headerCells) {
        const th = entry.th;
        if (th.classList) {
          th.classList.remove('sort-asc', 'sort-desc');
          if (entry.colIndex === colIndex) {
            th.classList.add(dir === 'asc' ? 'sort-asc' : 'sort-desc');
          }
        }
        if (typeof th.setAttribute === 'function') {
          th.setAttribute('aria-sort', entry.colIndex === colIndex ? (dir === 'asc' ? 'ascending' : 'descending') : 'none');
        }
      }
    }

    if (typeof window !== 'undefined' && window.rikaitoComments && typeof window.rikaitoComments.refresh === 'function') {
      window.rikaitoComments.refresh();
    }
    notifyLayoutChange();
    return true;
  }

  function initSortableTable(table) {
    if (!table || (table.dataset && table.dataset.tableState)) return false;
    const thead = childElements(table).find((el) => tagOf(el) === 'thead');
    const tbodies = childElements(table).filter((el) => tagOf(el) === 'tbody');
    if (!thead || !tbodies.length) return false;
    const headerRows = childElements(thead).filter((el) => tagOf(el) === 'tr');
    if (!headerRows.length) return false;
    const headerRow = headerRows[headerRows.length - 1];
    const cells = childElements(headerRow).filter((el) => {
      const t = tagOf(el);
      return t === 'th' || t === 'td';
    });
    if (!cells.some((el) => tagOf(el) === 'th')) return false;

    for (const tbody of tbodies) ensureRowOrder(tbody);

    const headerCells = [];
    let col = 0;
    for (const cell of cells) {
      const span = parseSpan(cell, 'colspan');
      if (tagOf(cell) === 'th' && span === 1) {
        headerCells.push({ th: cell, colIndex: col });
      }
      col += span;
    }
    if (!headerCells.length) return false;

    let activeCol = null;
    let activeDir = 'asc';

    for (const entry of headerCells) {
      const th = entry.th;
      if (th.classList) th.classList.add('sortable-th');
      if (typeof th.setAttribute === 'function') {
        th.setAttribute('tabindex', '0');
        th.setAttribute('aria-sort', 'none');
      }
      const activate = () => {
        if (activeCol === entry.colIndex) {
          activeDir = activeDir === 'asc' ? 'desc' : 'asc';
        } else {
          activeCol = entry.colIndex;
          activeDir = 'asc';
        }
        sortTable(table, activeCol, activeDir, headerCells);
      };
      if (typeof th.addEventListener === 'function') {
        th.addEventListener('click', () => {
          const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? window.getSelection()
            : null;
          if (sel && !sel.isCollapsed) return;
          activate();
        });
        th.addEventListener('keydown', (e) => {
          if (!e) return;
          if (e.key === 'Enter' || e.key === ' ') {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            activate();
          }
        });
      }
    }

    if (table.dataset) table.dataset.tableState = 'done';
    return true;
  }

  function insideCodeOrSvg(node, root) {
    for (let el = node ? node.parentNode : null; el && el !== root; el = el.parentNode) {
      const tag = tagOf(el);
      if (tag === 'pre' || tag === 'svg') return true;
    }
    return false;
  }

  function renderNew(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    let count = 0;
    const tables = Array.from(root.querySelectorAll('table.sortable')).filter(
      (t) => !(t.dataset && t.dataset.tableState)
    );
    for (const table of tables) {
      if (initSortableTable(table)) count += 1;
    }
    const renderedSparks = renderSparklines(root);
    if (renderedSparks) notifyLayoutChange();
    return count + renderedSparks;
  }

  function renderSparklines(root) {
    const sparks = Array.from(root.querySelectorAll('span.spark')).filter(
      (s) => !(s.dataset && s.dataset.sparkState) && !insideCodeOrSvg(s, root)
    );
    let count = 0;
    for (const span of sparks) {
      if (renderSparkline(span)) count += 1;
    }
    return count;
  }

  function boot() {
    const body = document.getElementById('body-content');
    if (!body) return;
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      const run = () => {
        scheduled = false;
        renderNew(body);
      };
      if (typeof queueMicrotask === 'function') queueMicrotask(run);
      else setTimeout(run, 0);
    };
    if (typeof MutationObserver === 'function') {
      new MutationObserver(schedule).observe(body, { childList: true, subtree: true });
    }
    renderNew(body);
  }

  if (typeof document !== 'undefined' && document.getElementById) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }

  return {
    extractSource,
    extractCellText,
    parseNumeric,
    parseSparkValues,
    buildSparkline,
    renderSparkline,
    renderSparklines,
    sortTable,
    initSortableTable,
    renderNew,
  };
})();
