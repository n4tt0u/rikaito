// Charts in body_html.
//
// A presenter writes chart data as JSON inside
// <pre class="chart">...</pre>:
//
//   {"type":"bar","labels":["A","B"],
//    "series":[{"name":"Sales","values":[3,5]}]}
//
// This module parses each such block and replaces it with an SVG
// chart generated here in the page (rikaito serves every asset
// itself; the page never fetches anything from the network). Types:
// "bar", "line", "area", "pie" (with "donut": true for a ring), and
// "scatter" (series carry "points": [[x, y], ...] instead of
// "values"). Colors come from CSS classes bound to the --diagram-*
// theme variables (see style.css), so charts follow the dark/light
// toggle with no re-render. The generated SVG is an ordinary inline
// SVG in the body, so figure drawings and comments target it like any
// other diagram; before rendering — and after a failed parse, when the
// block keeps its source text with an error class — the <pre> itself
// is the figure, so its figure ordinal is the same in every state.
window.rikaitoCharts = (() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TYPES = new Set(['bar', 'line', 'area', 'pie', 'scatter']);
  const MAX_LABELS = 48;
  const MAX_SERIES = 5;
  const MAX_POINTS = 400;
  const MAX_LABEL_LENGTH = 60;
  const MAX_NAME_LENGTH = 60;
  const MAX_TITLE_LENGTH = 80;

  const WIDTH = 640;
  const PLOT_HEIGHT = 280;
  const MARGIN_LEFT = 54;
  const MARGIN_RIGHT = 14;

  // The block's text as the presenter wrote it: text nodes verbatim,
  // a <br> (kept by the sanitizer as an element) back into a line
  // break, and any other inline markup flattened to its text.
  function extractSource(node) {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) {
        out += n.nodeValue || '';
        return;
      }
      if (n.nodeType !== 1) return;
      if ((n.tagName || '').toLowerCase() === 'br') {
        out += '\n';
        return;
      }
      for (const child of Array.from(n.childNodes || [])) walk(child);
    };
    for (const child of Array.from(node.childNodes || [])) walk(child);
    return out;
  }

  const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

  function cleanText(value, max) {
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length <= max ? trimmed : null;
  }

  // Parses and validates a chart block's JSON. Returns a normalized
  // spec, or null when anything is off: the block then stays visible
  // as its source text instead of breaking the page. Unknown keys are
  // ignored; known keys must have the right shape.
  function parseSpec(text) {
    let data;
    try {
      data = JSON.parse(String(text).trim());
    } catch (_) {
      return null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (!TYPES.has(data.type)) return null;
    const spec = { type: data.type, series: [] };
    if (data.title !== undefined) {
      spec.title = cleanText(data.title, MAX_TITLE_LENGTH);
      if (spec.title === null) return null;
    }
    if (data.type === 'scatter') {
      if (!Array.isArray(data.series) || !data.series.length || data.series.length > MAX_SERIES) return null;
      for (const raw of data.series) {
        if (!raw || typeof raw !== 'object') return null;
        const entry = { points: [] };
        if (raw.name !== undefined) {
          entry.name = cleanText(raw.name, MAX_NAME_LENGTH);
          if (entry.name === null) return null;
        }
        if (!Array.isArray(raw.points) || !raw.points.length || raw.points.length > MAX_POINTS) return null;
        for (const point of raw.points) {
          if (!Array.isArray(point) || point.length !== 2 || !isFiniteNumber(point[0]) || !isFiniteNumber(point[1])) return null;
          entry.points.push([point[0], point[1]]);
        }
        spec.series.push(entry);
      }
      return spec;
    }
    if (!Array.isArray(data.labels) || !data.labels.length || data.labels.length > MAX_LABELS) return null;
    spec.labels = [];
    for (const rawLabel of data.labels) {
      const label = cleanText(rawLabel, MAX_LABEL_LENGTH);
      if (label === null) return null;
      spec.labels.push(label);
    }
    if (!Array.isArray(data.series) || !data.series.length || data.series.length > MAX_SERIES) return null;
    for (const raw of data.series) {
      if (!raw || typeof raw !== 'object') return null;
      const entry = { values: [] };
      if (raw.name !== undefined) {
        entry.name = cleanText(raw.name, MAX_NAME_LENGTH);
        if (entry.name === null) return null;
      }
      if (!Array.isArray(raw.values) || raw.values.length !== spec.labels.length) return null;
      for (const value of raw.values) {
        if (!isFiniteNumber(value)) return null;
        entry.values.push(value);
      }
      spec.series.push(entry);
    }
    if (data.type === 'pie') {
      // A pie shows the first series; every value must be a
      // non-negative share of a positive total.
      const values = spec.series[0].values;
      if (values.some((v) => v < 0)) return null;
      if (!(values.reduce((a, b) => a + b, 0) > 0)) return null;
      spec.donut = data.donut === true;
    }
    return spec;
  }

  // A scale with round tick steps (1/2/5 × 10^n) covering [min, max].
  function niceScale(min, max, targetTicks = 5) {
    if (min > max) [min, max] = [max, min];
    if (min === max) {
      // Pad relatively: ±1 is a no-op at 1e20 in floating point.
      const pad = Math.abs(min) > 0 ? Math.abs(min) / 2 : 1;
      min -= pad;
      max += pad;
    }
    const span = max - min;
    const rawStep = span / targetTicks;
    const mag = 10 ** Math.floor(Math.log10(rawStep));
    const norm = rawStep / mag;
    const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    // Round away float noise only where ×1e10 stays meaningful; micro
    // and huge scales keep their exact values instead of collapsing
    // to 0 (which would zero the scale and NaN every coordinate).
    // Every scale value is a multiple of step, so anything far below
    // step is the zero multiple's residue and snaps to it.
    const round = (v) => {
      if (Math.abs(v) < step / 1000) return 0;
      const a = Math.abs(v);
      return a !== 0 && (a < 1e-6 || a >= 1e15) ? v : Math.round(v * 1e10) / 1e10;
    };
    const niceMin = round(Math.floor(min / step) * step);
    let niceMax = round(Math.ceil(max / step) * step);
    if (!(niceMax > niceMin)) niceMax = round(niceMin + step);
    const ticks = [];
    for (let v = niceMin; v <= niceMax + step / 2 && ticks.length < 20; v = round(v + step)) {
      ticks.push(v);
    }
    return { min: niceMin, max: niceMax, step, ticks };
  }

  function formatNumber(value) {
    if (!Number.isFinite(value)) return '';
    const abs = Math.abs(value);
    if (abs !== 0 && (abs >= 1e7 || abs < 1e-3)) return value.toExponential(1).replace('e+', 'e');
    const rounded = Math.round(value * 100) / 100;
    return String(rounded === 0 ? 0 : rounded);
  }

  function make(doc, name, attrs, parent, text) {
    const node = doc.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  const round2 = (v) => Math.round(v * 100) / 100;

  // Builds the chart's SVG element for a validated spec. All data
  // text goes through textContent, never markup, so a label cannot
  // turn into page structure.
  function buildChart(spec, doc = document) {
    const legendRows = spec.type === 'pie'
      ? spec.labels.length
      : (spec.series.length > 1 ? spec.series.length : 0);
    const titleHeight = spec.title ? 28 : 8;
    const svg = make(doc, 'svg', { class: 'chart-svg', role: 'img' });
    const titleText = spec.title || {
      bar: '棒グラフ', line: '折れ線グラフ', area: '面グラフ', pie: '円グラフ', scatter: '散布図',
    }[spec.type];
    make(doc, 'title', {}, svg, titleText);
    if (spec.title) {
      make(doc, 'text', { x: WIDTH / 2, y: 20, class: 'chart-title', 'text-anchor': 'middle' }, svg, spec.title);
    }
    if (spec.type === 'pie') buildPie(spec, svg, doc, titleHeight, legendRows);
    else buildCartesian(spec, svg, doc, titleHeight, legendRows);
    return svg;
  }

  function legendRow(svg, doc, x, y, index, text) {
    make(doc, 'rect', { x, y: y - 9, width: 10, height: 10, class: `chart-fill-${index}` }, svg);
    make(doc, 'text', { x: x + 16, y, class: 'chart-legend' }, svg, text);
  }

  function buildPie(spec, svg, doc, top, legendRows) {
    const values = spec.series[0].values;
    // Normalize before summing: every value is finite, yet the raw sum
    // can still overflow to Infinity (two 1e308 shares), which would
    // NaN every sweep. Shares of the peak stay small and exact enough.
    const peak = Math.max(...values);
    const shares = values.map((v) => v / peak);
    const total = shares.reduce((a, b) => a + b, 0);
    const size = 264;
    const cx = WIDTH / 2;
    const cy = top + size / 2 + 4;
    const r = size / 2;
    const inner = spec.donut ? r * 0.55 : 0;
    const point = (radius, a) => [round2(cx + radius * Math.cos(a)), round2(cy + radius * Math.sin(a))];
    let angle = -Math.PI / 2;
    shares.forEach((value, i) => {
      const sweep = (value / total) * Math.PI * 2;
      const from = angle;
      const to = angle + sweep;
      angle = to;
      if (value === 0) return;
      const cls = `chart-fill-${i % 5}`;
      if (sweep >= Math.PI * 2 - 1e-9) {
        if (!inner) {
          make(doc, 'circle', { cx, cy, r, class: cls }, svg);
        } else {
          // A full ring: two circle subpaths, the inner one reversed,
          // cut out with evenodd.
          const ring = [
            `M ${round2(cx - r)} ${round2(cy)} A ${r} ${r} 0 1 0 ${round2(cx + r)} ${round2(cy)} A ${r} ${r} 0 1 0 ${round2(cx - r)} ${round2(cy)}`,
            `M ${round2(cx - inner)} ${round2(cy)} A ${inner} ${inner} 0 1 1 ${round2(cx + inner)} ${round2(cy)} A ${inner} ${inner} 0 1 1 ${round2(cx - inner)} ${round2(cy)}`,
          ].join(' ');
          make(doc, 'path', { d: ring, 'fill-rule': 'evenodd', class: cls }, svg);
        }
        return;
      }
      const large = sweep > Math.PI ? 1 : 0;
      const [ox1, oy1] = point(r, from);
      const [ox2, oy2] = point(r, to);
      if (inner) {
        const [ix1, iy1] = point(inner, from);
        const [ix2, iy2] = point(inner, to);
        const d = `M ${ox1} ${oy1} A ${r} ${r} 0 ${large} 1 ${ox2} ${oy2} L ${ix2} ${iy2} A ${inner} ${inner} 0 ${large} 0 ${ix1} ${iy1} Z`;
        make(doc, 'path', { d, class: cls }, svg);
      } else {
        const d = `M ${ox1} ${oy1} A ${r} ${r} 0 ${large} 1 ${ox2} ${oy2} L ${round2(cx)} ${round2(cy)} Z`;
        make(doc, 'path', { d, class: cls }, svg);
      }
    });
    const legendTop = cy + r + 22;
    spec.labels.forEach((label, i) => {
      const pct = formatNumber((shares[i] / total) * 100);
      legendRow(svg, doc, cx - r, legendTop + i * 18, i % 5, `${label}　${formatNumber(values[i])}（${pct}%）`);
    });
    svg.setAttribute('viewBox', `0 0 ${WIDTH} ${legendTop + legendRows * 18 + 4}`);
  }

  function buildCartesian(spec, svg, doc, top, legendRows) {
    const isScatter = spec.type === 'scatter';
    const plotW = WIDTH - MARGIN_LEFT - MARGIN_RIGHT;
    const plotH = PLOT_HEIGHT;
    const plotTop = top;
    const plotBottom = plotTop + plotH;
    const rotateLabels = !isScatter && Math.max(...spec.labels.map((l) => l.length)) > 7;
    const labelH = rotateLabels ? 40 : 22;
    const legendTop = plotBottom + labelH + 6;
    const height = legendTop + (legendRows ? legendRows * 18 + 6 : 0);

    let xMin = 0, xMax = 1, yMin = 0, yMax = 1;
    if (isScatter) {
      const xs = spec.series.flatMap((s) => s.points.map((p) => p[0]));
      const ys = spec.series.flatMap((s) => s.points.map((p) => p[1]));
      const pad = (lo, hi) => {
        const span = hi - lo || Math.abs(hi) || 1;
        return [lo - span * 0.06, hi + span * 0.06];
      };
      [xMin, xMax] = pad(Math.min(...xs), Math.max(...xs));
      [yMin, yMax] = pad(Math.min(...ys), Math.max(...ys));
    } else {
      const all = spec.series.flatMap((s) => s.values);
      yMin = Math.min(...all);
      yMax = Math.max(...all);
      if (spec.type === 'bar' || spec.type === 'area') {
        yMin = Math.min(0, yMin);
        yMax = Math.max(0, yMax);
      } else {
        const span = yMax - yMin || Math.abs(yMax) || 1;
        yMin -= span * 0.06;
        yMax += span * 0.06;
      }
      xMin = 0;
      xMax = spec.labels.length;
    }
    const yScale = niceScale(yMin, yMax);
    const xScale = isScatter ? niceScale(xMin, xMax) : null;
    const x = (v) => MARGIN_LEFT + ((v - (xScale ? xScale.min : 0)) / ((xScale ? xScale.max : xMax) - (xScale ? xScale.min : 0))) * plotW;
    const y = (v) => plotTop + (1 - (v - yScale.min) / (yScale.max - yScale.min)) * plotH;

    // Gridlines and y tick labels.
    for (const tick of yScale.ticks) {
      const ty = round2(y(tick));
      make(doc, 'line', { x1: MARGIN_LEFT, y1: ty, x2: MARGIN_LEFT + plotW, y2: ty, class: tick === 0 ? 'chart-axis' : 'chart-grid' }, svg);
      make(doc, 'text', { x: MARGIN_LEFT - 8, y: ty + 4, class: 'chart-tick', 'text-anchor': 'end' }, svg, formatNumber(tick));
    }
    // Axes.
    make(doc, 'line', { x1: MARGIN_LEFT, y1: plotTop, x2: MARGIN_LEFT, y2: plotBottom, class: 'chart-axis' }, svg);
    make(doc, 'line', { x1: MARGIN_LEFT, y1: plotBottom, x2: MARGIN_LEFT + plotW, y2: plotBottom, class: 'chart-axis' }, svg);

    if (isScatter) {
      for (const tick of xScale.ticks) {
        const tx = round2(x(tick));
        make(doc, 'line', { x1: tx, y1: plotTop, x2: tx, y2: plotBottom, class: 'chart-grid' }, svg);
        make(doc, 'text', { x: tx, y: plotBottom + 16, class: 'chart-tick', 'text-anchor': 'middle' }, svg, formatNumber(tick));
      }
      spec.series.forEach((s, si) => {
        for (const [px, py] of s.points) {
          make(doc, 'circle', { cx: round2(x(px)), cy: round2(y(py)), r: 3.5, class: `chart-fill-${si}` }, svg);
        }
      });
    } else {
      const band = plotW / spec.labels.length;
      const center = (i) => MARGIN_LEFT + band * (i + 0.5);
      spec.labels.forEach((label, i) => {
        const attrs = { x: round2(center(i)), y: plotBottom + 16, class: 'chart-tick', 'text-anchor': 'middle' };
        if (rotateLabels) {
          attrs.transform = `rotate(-35 ${attrs.x} ${attrs.y})`;
          attrs['text-anchor'] = 'end';
        }
        make(doc, 'text', attrs, svg, label);
      });
      if (spec.type === 'bar') {
        const groupW = band * 0.72;
        const barW = Math.min(30, groupW / spec.series.length);
        const zeroY = y(0);
        spec.series.forEach((s, si) => {
          s.values.forEach((value, i) => {
            const bx = center(i) - (barW * spec.series.length) / 2 + si * barW;
            const vy = y(value);
            make(doc, 'rect', {
              x: round2(bx), y: round2(Math.min(vy, zeroY)),
              width: round2(Math.max(1, barW - 2)), height: round2(Math.abs(zeroY - vy)),
              class: `chart-fill-${si}`,
            }, svg);
          });
        });
      } else {
        const zeroY = Math.min(Math.max(y(0), plotTop), plotBottom);
        spec.series.forEach((s, si) => {
          const points = s.values.map((v, i) => [round2(center(i)), round2(y(v))]);
          const line = points.map((p, i) => `${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ');
          if (spec.type === 'area') {
            make(doc, 'path', { d: `${line} L ${points[points.length - 1][0]} ${round2(zeroY)} L ${points[0][0]} ${round2(zeroY)} Z`, class: `chart-area-${si}` }, svg);
          }
          make(doc, 'path', { d: line, class: `chart-line-${si}` }, svg);
          for (const [px, py] of points) make(doc, 'circle', { cx: px, cy: py, r: 3, class: `chart-fill-${si}` }, svg);
        });
      }
    }

    if (legendRows) {
      spec.series.forEach((s, si) => {
        legendRow(svg, doc, MARGIN_LEFT, legendTop + si * 18 + 12, si, s.name || `系列${si + 1}`);
      });
    }
    svg.setAttribute('viewBox', `0 0 ${WIDTH} ${height}`);
  }

  function replaceNode(oldNode, newNode) {
    if (typeof oldNode.replaceWith === 'function') {
      oldNode.replaceWith(newNode);
      return;
    }
    const parent = oldNode.parentNode;
    if (parent && typeof parent.insertBefore === 'function') {
      parent.insertBefore(newNode, oldNode);
      if (typeof oldNode.remove === 'function') oldNode.remove();
    }
  }

  // Drawing overlays and comment anchors are positioned from figure
  // rectangles; a finished render changes the layout, so nudge the
  // resize listeners that resync their positions.
  function notifyLayoutChange() {
    try {
      if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('resize'));
      }
    } catch (_) {}
  }

  function renderBlock(pre) {
    // A block holding live elements (an unescaped <img> or <svg> inside
    // a JSON string) is not clean JSON text. Leave it unrendered: the
    // elements stay in the document, so the figure count the server
    // made from the raw HTML stays true in this state too.
    const hasElement = Array.from(pre.childNodes || []).some((n) => n.nodeType === 1);
    const spec = hasElement ? null : parseSpec(extractSource(pre));
    if (pre.dataset) pre.dataset.chartState = spec ? 'done' : 'error';
    if (!spec) {
      if (pre.classList) pre.classList.add('chart-error');
      return false;
    }
    const container = document.createElement('div');
    container.className = 'rikaito-chart';
    if (container.dataset) container.dataset.chartSource = extractSource(pre);
    container.appendChild(buildChart(spec));
    replaceNode(pre, container);
    return true;
  }

  // Renders every not-yet-processed chart block under root.
  function renderNew(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    const blocks = Array.from(root.querySelectorAll('pre.chart')).filter(
      (pre) => !(pre.dataset && pre.dataset.chartState)
    );
    let rendered = 0;
    for (const pre of blocks) {
      if (renderBlock(pre)) rendered += 1;
    }
    if (blocks.length) notifyLayoutChange();
    return rendered;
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

  return { extractSource, parseSpec, niceScale, formatNumber, buildChart, renderBlock, renderNew };
})();
