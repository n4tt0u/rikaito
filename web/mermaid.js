// Mermaid diagrams in body_html.
//
// A presenter writes a diagram as Mermaid source inside
// <pre class="mermaid">...</pre>. This module renders each such block
// with the bundled Mermaid library (web/vendor/mermaid.min.js, served
// by rikaito itself — the page never fetches anything from the
// network) into a themed SVG, in place of the block, so the rendered
// diagram is an ordinary inline SVG in the body and figure drawings
// and comments target it like any other diagram. A block whose source
// fails to parse keeps its source text, marked with an error class,
// instead of breaking the page.
//
// Rendering runs with Mermaid's strict security level and HTML labels
// off: labels are plain SVG text, so diagram source cannot turn into
// script execution. Two more locks: the `secure` list in configure()
// stops an %%{init}%% directive in the source from reopening HTML
// labels or injecting themeCSS (which could fetch from the network),
// and the rendered SVG is stripped of every link and external image
// reference Mermaid generated (a diagram is for viewing and drawing on;
// a tap on it must never navigate away). Colors come from
// the page's --diagram-* theme variables, read fresh at render time,
// so diagrams follow the dark/light toggle; blocks re-render when the
// theme attribute flips.
window.rikaitoMermaid = (() => {
  // Gruvbox dark values from style.css, used only when a variable
  // cannot be read (the stylesheet always defines them in practice).
  const FALLBACK_VARS = {
    '--diagram-bg': '#1d2021',
    '--diagram-surface': '#3c3836',
    '--diagram-border': '#665c54',
    '--diagram-text': '#ebdbb2',
    '--diagram-muted': '#a89984',
    '--diagram-blue': '#83a598',
    '--diagram-blue-bg': 'rgba(131, 165, 152, 0.18)',
    '--diagram-yellow': '#fabd2f',
    '--diagram-yellow-bg': 'rgba(250, 189, 47, 0.18)',
    '--font-sans': 'sans-serif',
  };

  function themeVariables(readVar) {
    const get = (name) => {
      let value = '';
      try {
        value = readVar(name) || '';
      } catch (_) {}
      value = String(value).trim();
      return value || FALLBACK_VARS[name] || '';
    };
    const bg = get('--diagram-bg');
    const surface = get('--diagram-surface');
    const border = get('--diagram-border');
    const text = get('--diagram-text');
    const muted = get('--diagram-muted');
    return {
      background: bg,
      primaryColor: surface,
      primaryBorderColor: border,
      primaryTextColor: text,
      secondaryColor: bg,
      secondaryBorderColor: border,
      secondaryTextColor: text,
      tertiaryColor: surface,
      tertiaryBorderColor: border,
      tertiaryTextColor: text,
      lineColor: muted,
      textColor: text,
      mainBkg: surface,
      nodeBorder: border,
      nodeTextColor: text,
      clusterBkg: bg,
      clusterBorder: border,
      edgeLabelBackground: bg,
      actorBkg: surface,
      actorBorder: border,
      actorTextColor: text,
      actorLineColor: muted,
      signalColor: text,
      signalTextColor: text,
      labelBoxBkgColor: surface,
      labelBoxBorderColor: border,
      labelTextColor: text,
      loopTextColor: text,
      noteBkgColor: get('--diagram-yellow-bg'),
      noteBorderColor: get('--diagram-yellow'),
      noteTextColor: text,
      activationBkgColor: get('--diagram-blue-bg'),
      activationBorderColor: get('--diagram-blue'),
      sequenceNumberColor: bg,
      fontFamily: get('--font-sans'),
    };
  }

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

  // Presenters indent the source inside the <pre>; Mermaid wants the
  // diagram keyword at the start of a line, so trim the block and
  // drop the indentation shared by every line.
  function normalizeSource(text) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    let indent = Infinity;
    for (const line of lines) {
      if (!line.trim()) continue;
      const match = /^[ \t]*/.exec(line);
      indent = Math.min(indent, match ? match[0].length : 0);
    }
    if (!Number.isFinite(indent) || indent === 0) return lines.join('\n');
    return lines.map((line) => line.slice(indent)).join('\n');
  }

  let renderSeq = 0;

  function currentVarReader() {
    if (typeof window.getComputedStyle === 'function' && document.documentElement) {
      const style = window.getComputedStyle(document.documentElement);
      return (name) => style.getPropertyValue(name);
    }
    return () => '';
  }

  function configure(lib, palette = themeVariables(currentVarReader())) {
    lib.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      // Keys a %%{init}%% directive in the diagram source may not
      // override: protect the renderer and sanitizer settings from
      // diagram-level configuration. Never accept a sanitizer override.
      secure: [
        'secure',
        'securityLevel',
        'startOnLoad',
        'maxTextSize',
        'maxEdges',
        'flowchart',
        'themeCSS',
        'dompurifyConfig',
      ],
      theme: 'base',
      themeVariables: palette,
      flowchart: { htmlLabels: false },
    });
  }

  function markError(pre) {
    if (pre.dataset) pre.dataset.mermaidState = 'error';
    if (pre.classList) pre.classList.add('mermaid-error');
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

  // Diagrams carry no links or external references (see the header
  // note): anchors lose their href/target outright, and an <image>
  // keeps only fragment or data: references (an external one would
  // make the page fetch from the network).
  function neutralize(container) {
    if (typeof container.querySelectorAll !== 'function') return;
    for (const el of Array.from(container.querySelectorAll('a, image'))) {
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'a') {
        el.removeAttribute('href');
        el.removeAttribute('xlink:href');
        el.removeAttribute('target');
      } else if (tag === 'image') {
        for (const name of ['href', 'xlink:href']) {
          const value = typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
          if (value && !value.startsWith('#') && !value.startsWith('data:')) {
            el.removeAttribute(name);
          }
        }
      }
    }
  }

  // A render that throws midway can leave Mermaid's scratch element
  // (with its error graphic) behind in the document; take it out so a
  // failed block leaves nothing behind but its own source text.
  function removeScratch(id) {
    if (typeof document.getElementById !== 'function') return;
    for (const scratchId of [`d${id}`, id]) {
      const el = document.getElementById(scratchId);
      if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      }
    }
  }

  async function renderBlock(lib, pre) {
    const source = normalizeSource(extractSource(pre));
    if (!source) {
      markError(pre);
      return false;
    }
    const id = `rikaito-mermaid-${(renderSeq += 1)}`;
    try {
      // Parse first: a failed render can leave Mermaid's own error
      // graphic behind in the document, a failed parse cannot.
      await lib.parse(source);
      const result = await lib.render(id, source);
      const container = document.createElement('div');
      container.className = 'mermaid-diagram';
      if (container.dataset) container.dataset.mermaidSource = source;
      container.innerHTML = result.svg;
      neutralize(container);
      replaceNode(pre, container);
      return true;
    } catch (_) {
      removeScratch(id);
      markError(pre);
      return false;
    }
  }

  // Renders every not-yet-processed Mermaid block under root. Without
  // the library (its script failed to load) blocks are left as their
  // readable source text.
  async function renderNew(root, palette) {
    const lib = window.mermaid;
    if (!lib || typeof lib.render !== 'function' || !root) return 0;
    const blocks = Array.from(root.querySelectorAll('pre.mermaid')).filter(
      (pre) => !(pre.dataset && pre.dataset.mermaidState)
    );
    if (!blocks.length) return 0;
    // Mark upfront: a mutation-triggered second pass must not pick up
    // blocks this pass is still rendering.
    for (const pre of blocks) {
      if (pre.dataset) pre.dataset.mermaidState = 'rendering';
    }
    configure(lib, palette);
    let rendered = 0;
    for (const pre of blocks) {
      if (await renderBlock(lib, pre)) rendered += 1;
    }
    notifyLayoutChange();
    return rendered;
  }

  // Re-renders already-rendered diagrams from their stored source
  // (used when the theme flips, so colors follow), then picks up any
  // new blocks.
  async function refresh(root) {
    const lib = window.mermaid;
    if (!lib || typeof lib.render !== 'function' || !root) return;
    const containers = Array.from(root.querySelectorAll('.mermaid-diagram')).filter(
      (c) => c.dataset && c.dataset.mermaidSource
    );
    if (containers.length) {
      configure(lib);
      for (const container of containers) {
        const id = `rikaito-mermaid-${(renderSeq += 1)}`;
        try {
          const result = await lib.render(id, container.dataset.mermaidSource);
          container.innerHTML = result.svg;
          neutralize(container);
        } catch (_) {
          removeScratch(id);
          // Keep the previous rendering if a re-render ever fails.
        }
      }
    }
    await renderNew(root);
    notifyLayoutChange();
  }

  // configure() writes global Mermaid state. Serialize exports with live
  // renders and theme changes, and let later tasks run after a failure.
  let chain = Promise.resolve();
  function enqueue(task) {
    const result = chain.then(task);
    chain = result.catch(() => {});
    return result;
  }

  function renderQueued(root, { snapshotTheme = false } = {}) {
    // Exported CSS and SVGs must describe the same theme even after a queue wait.
    const palette = snapshotTheme ? themeVariables(currentVarReader()) : undefined;
    return enqueue(() => renderNew(root, palette));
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
        renderQueued(body);
      };
      if (typeof queueMicrotask === 'function') queueMicrotask(run);
      else setTimeout(run, 0);
    };
    if (typeof MutationObserver === 'function') {
      new MutationObserver(schedule).observe(body, { childList: true, subtree: true });
      new MutationObserver(() => enqueue(() => refresh(body))).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
    renderQueued(body);
  }

  if (typeof document !== 'undefined' && document.getElementById) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }

  return { extractSource, normalizeSource, themeVariables, neutralize, renderNew, renderQueued, refresh };
})();
