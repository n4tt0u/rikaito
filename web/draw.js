// Drawings on the page and display of stored figure drawings: pen,
// rectangle, and line tools.
//
// In the document body, the drawing layer (.draw-layer) paints stored
// figure_drawing threads over each figure (an inline SVG diagram, an
// embedded image, a rendered chart, or a Mermaid diagram) and stored or
// current-session page drawings over #body-content, letting taps on
// existing strokes open their comment sheet (stored threads remain
// tappable even after submit or close; session page drawings are
// tappable while awaiting input).
//
// Active drawing happens in whole-page drawing mode (entered from the
// header button via enterPageMode() / exited via exitPageMode(), with
// #page-draw-bar offering three tools — a freehand pen, a rectangle, and
// a straight line).
//
// Shapes travel back with the submitted response as structured data
// (see PageDrawing / FigureDrawing in src/model.rs): page drawings are
// returned as page_drawing in #body-content relative 0..1 coordinates
// with ref_width/ref_height, while collect() keeps returning the
// serialized drawings array (empty when no session figure shapes exist)
// with an optional .page_drawing property. Nothing is rasterized: the data
// stays vector and small.
//
// A drawing can also carry a comment: the Comment button opens its sheet
// if the page has session shapes. Returning to the answer keeps the draft,
// and tapping an existing drawing opens its sheet too. Stored anchors are
// re-rendered from every snapshot, so a commented drawing survives a
// page reload; shapes drawn this session live only in memory and are
// gone after a reload.
//
// Shapes carry no color of their own. Every shape is painted as a
// light core over a wider dark outline in fixed, theme-independent
// colors, so a drawing stays visible on any background — light or
// dark theme, plain surface or a saturated diagram fill — where any
// single ink color would vanish somewhere (and a difference blend
// vanishes on mid-tones). The one exception: a stored page drawing
// whose thread has an unread reply paints its core in the theme's
// --primary (see .draw-overlay.is-unread in style.css), the same
// signal the comment list gives; the outline is unchanged.
window.rikaitoDraw = (() => {
  const renderApi =
    (typeof window !== 'undefined' && window.rikaitoDrawRender) ||
    (typeof require === 'function' ? require('./draw-render.js') : null);
  const { strokePath, shapePath, rectCorners, setShapeGeometry, buildShape, buildOverlay } = renderApi;
  const TOOLS = ['pen', 'rect', 'line'];
  // The server's caps (src/session.rs), mirrored so the payload the
  // page builds always stays inside what the server accepts. A
  // rectangle or a line spends 2 points, like the server counts.
  const MAX_SHAPES = 100;
  const MAX_POINTS = 2000;
  const MAX_TOTAL_POINTS = 20000;
  // A pointer move closer than this (in relative units) adds no point:
  // a slow drag would otherwise spend the point budget standing still.
  const MIN_STEP = 0.002;
  const PAGE_MIN_STEP_PX = 2;
  // How close (in relative units) a tap must land to an existing shape
  // to count as tapping that drawing.
  const HIT_TOLERANCE = 0.04;
  const PAGE_HIT_TOLERANCE_PX = 14;

  const clamp01 = v => Math.min(1, Math.max(0, v));
  // The 4-decimal grid shared with the server: stored coordinates
  // stay short and identical on both sides.
  const round4 = v => {
    const r = Math.round(v * 10000) / 10000;
    return r === 0 ? 0 : r;
  };
  const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

  // The [x, y] of a client position inside a figure's rect, in the
  // figure's relative space; null when the figure has no area.
  function pointAt(rect, clientX, clientY) {
    if (!rect || !rect.width || !rect.height) return null;
    return [
      round4(clamp01((clientX - rect.left) / rect.width)),
      round4(clamp01((clientY - rect.top) / rect.height)),
    ];
  }

  function isDegenerateShape(shape) {
    if (!shape || shape.kind === 'pen') return false;
    if (shape.kind === 'line') return !shape.from || !shape.to || samePoint(shape.from, shape.to);
    if (shape.kind === 'rect') {
      if (!shape.from || !shape.to) return true;
      const { from, to } = rectCorners(shape);
      // A zero-width or zero-height rectangle renders as nothing in
      // SVG; the server rejects it as degenerate, so drop it here too.
      return from[0] === to[0] || from[1] === to[1];
    }
    return false;
  }

  // The payload value of one shape, in the server's stored form, or
  // null when the shape is not worth sending (unknown kind, a pen
  // without points, a corner shape with no extent). Pen points beyond
  // the remaining budget are trimmed, like the server caps them.
  function cleanShape(shape, budget) {
    if (!shape) return null;
    if (shape.kind === 'pen') {
      if (!Array.isArray(shape.points) || !shape.points.length) return null;
      const points = shape.points.slice(0, Math.min(MAX_POINTS, budget));
      return points.length ? { kind: 'pen', points } : null;
    }
    if (shape.kind === 'rect' || shape.kind === 'line') {
      if (!Array.isArray(shape.from) || !Array.isArray(shape.to) || budget < 2) return null;
      if (isDegenerateShape(shape)) return null;
      if (shape.kind === 'line') return { kind: 'line', from: shape.from, to: shape.to };
      const { from, to } = rectCorners(shape);
      return { kind: 'rect', from, to };
    }
    return null;
  }

  const shapePoints = shape => (shape.kind === 'pen' ? shape.points.length : 2);

  function cleanShapeList(shapes, budget) {
    const clean = [];
    let spent = 0;
    for (const s of shapes || []) {
      if (clean.length >= MAX_SHAPES) break;
      const shape = cleanShape(s, budget - spent);
      if (!shape) continue;
      spent += shapePoints(shape);
      clean.push(shape);
    }
    return { clean, spent };
  }

  // The response payload: one entry per figure that has shapes, in
  // target order, with invalid shapes and anything past the caps (per
  // shape, per figure, and the total point budget) dropped — the same
  // shape the server validates.
  function serialize(drawings) {
    const out = [];
    let budget = MAX_TOTAL_POINTS;
    const entries = [...drawings.entries()].sort((a, b) => a[0] - b[0]);
    for (const [target, shapes] of entries) {
      if (budget <= 0) break;
      const { clean, spent } = cleanShapeList(shapes, budget);
      budget -= spent;
      if (clean.length) out.push({ target, shapes: clean });
    }
    return out;
  }

  // Whether a relative point lands on any of the shapes: within the
  // tolerance of a pen segment or a line, or inside a rectangle's
  // frame.
  function hitTest(shapes, x, y, tol, tolY = tol) {
    if (!tol || !tolY) return false;
    const sx = 1 / tol;
    const sy = 1 / tolY;
    const qx = x * sx;
    const qy = y * sy;
    const nearSegment = (a, b) => {
      const ax = a[0] * sx;
      const ay = a[1] * sy;
      const bx = b[0] * sx;
      const by = b[1] * sy;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.min(1, Math.max(0, ((qx - ax) * dx + (qy - ay) * dy) / len2)) : 0;
      const px = ax + t * dx - qx;
      const py = ay + t * dy - qy;
      return px * px + py * py <= 1;
    };
    for (const shape of shapes || []) {
      if (!shape) continue;
      if (shape.kind === 'pen') {
        const pts = shape.points || [];
        if (pts.length === 1 && nearSegment(pts[0], pts[0])) return true;
        for (let i = 1; i < pts.length; i++) {
          if (nearSegment(pts[i - 1], pts[i])) return true;
        }
      } else if (shape.kind === 'line') {
        if (shape.from && shape.to && nearSegment(shape.from, shape.to)) return true;
      } else if (shape.kind === 'rect') {
        if (!shape.from || !shape.to) continue;
        const { from, to } = rectCorners(shape);
        if (x >= from[0] - tol && x <= to[0] + tol && y >= from[1] - tolY && y <= to[1] + tolY) {
          return true;
        }
      }
    }
    return false;
  }

  // --- Live page wiring (inert when there is no body element) ---
  const body = typeof document !== 'undefined' && document.getElementById
    ? document.getElementById('body-content')
    : null;
  const pageBar = body ? document.getElementById('page-draw-bar') : null;
  const pageDrawBtn = body ? document.getElementById('page-draw-btn') : null;
  const drawings = new Map();
  let pageShapes = [];
  let pageRefDims = null;
  let saveDraft;
  function persistPage() {
    if (editable()) saveDraft?.({ page: serializedPageEntry() });
  }
  // Drawings already stored server-side as comment anchors, keyed by
  // target: they are re-rendered from every snapshot, so a drawing
  // comment's shapes survive a page reload, and tapping them reopens
  // their thread.
  let threadEntries = new Map();
  let pageThreadEntries = [];
  let state = null;
  // Tagged edit owner: null | { kind: 'page' }.
  let editing = null;
  // Focused page-drawing thread: null | { shapesKey }.
  let focusThread = null;
  let savedPageScroll = null;
  let tool = 'rect';
  let layer = null;
  let gesturing = false;
  let liveEls = null;
  let liveShape = null;
  let liveTarget = null;
  let livePointerId = null;
  let liveBox = null;

  const isEditing = () => editing !== null;
  const isPageMode = () => editing !== null && editing.kind === 'page';

  function pageBox() {
    if (!body || typeof body.getBoundingClientRect !== 'function') return null;
    const r = body.getBoundingClientRect();
    if (!r) return null;
    const width = r.width || 0;
    const height = Math.max(r.height || 0, body.scrollHeight || 0);
    if (!(width > 0 && height > 0)) return null;
    return { left: r.left || 0, top: r.top || 0, width, height };
  }

  const pageTolerance = box => ({
    x: Math.min(HIT_TOLERANCE, PAGE_HIT_TOLERANCE_PX / box.width),
    y: Math.min(HIT_TOLERANCE, PAGE_HIT_TOLERANCE_PX / box.height),
  });
  const pageMinStep = box => ({
    x: Math.min(MIN_STEP, PAGE_MIN_STEP_PX / box.width),
    y: Math.min(MIN_STEP, PAGE_MIN_STEP_PX / box.height),
  });

  function syncPageModeClasses(active) {
    if (typeof document === 'undefined') return;
    if (document.body && document.body.classList) {
      document.body.classList.toggle('page-drawing-active', active);
    }
    if (document.documentElement && document.documentElement.classList) {
      document.documentElement.classList.toggle('page-drawing-active', active);
    }
  }

  function restorePageScroll() {
    syncPageModeClasses(false);
    if (savedPageScroll && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      if ((window.scrollX || 0) !== savedPageScroll.x || (window.scrollY || 0) !== savedPageScroll.y) {
        window.scrollTo({ left: savedPageScroll.x, top: savedPageScroll.y, behavior: 'instant' });
      }
    }
    savedPageScroll = null;
  }

  function resetGesture() {
    gesturing = false;
    liveEls = null;
    liveShape = null;
    liveTarget = null;
    livePointerId = null;
    liveBox = null;
  }

  const editable = () => !!state && state.status === 'awaiting_input';
  // Figure ordinals are the comment module's count, shared so comments
  // and drawings always agree on each figure's number.
  const figures = () => (window.rikaitoComments && typeof window.rikaitoComments.figures === 'function'
    ? window.rikaitoComments.figures()
    : []);
  const unreadPageKeys = () => (window.rikaitoComments && typeof window.rikaitoComments.unreadPageDrawingKeys === 'function'
    ? new Set(window.rikaitoComments.unreadPageDrawingKeys())
    : new Set());
  const shapesOf = target => drawings.get(target) || [];
  const shapesOfTarget = target => (target === 'page' ? pageShapes : shapesOf(target));
  // Points across every figure (or across the page drawing), the live
  // shape included: the total the server's MAX_DRAWING_POINTS caps.
  const totalPoints = () => {
    let total = 0;
    for (const shapes of drawings.values()) {
      for (const s of shapes) total += shapePoints(s);
    }
    return total;
  };
  const pageTotalPoints = () => {
    let total = 0;
    for (const s of pageShapes) total += shapePoints(s);
    return total;
  };
  const totalPointsFor = target => (target === 'page' ? pageTotalPoints() : totalPoints());

  // Finalize an in-progress gesture: degenerate corner shapes (zero-extent
  // line or zero-width/height rect) are dropped, while pen strokes and
  // non-degenerate corner shapes remain in the figure's or page's drawings.
  function finishLiveShape() {
    if (liveShape && isDegenerateShape(liveShape)) {
      const list = shapesOfTarget(liveTarget);
      const idx = list.indexOf(liveShape);
      if (idx >= 0) list.splice(idx, 1);
      if (liveTarget === 'page' && !pageShapes.length) {
        pageRefDims = null;
      }
    }
    resetGesture();
  }

  function finalizeAll() {
    finishLiveShape();
    for (const [target, shapes] of drawings.entries()) {
      const kept = (shapes || []).filter(s => !isDegenerateShape(s));
      if (kept.length !== shapes.length) drawings.set(target, kept);
    }
    if (pageShapes.length) {
      pageShapes = pageShapes.filter(s => !isDegenerateShape(s));
      if (!pageShapes.length) pageRefDims = null;
    }
  }

  function finishEditingSilently() {
    const wasPage = isPageMode();
    finishLiveShape();
    editing = null;
    if (wasPage) restorePageScroll();
  }

  // The comment sheet entry point for one drawing entry, when the
  // comment module offers it.
  function openCommentEntry(entry) {
    const comments = window.rikaitoComments;
    if (comments && typeof comments.openDrawingComment === 'function') {
      comments.openDrawingComment(entry);
    }
  }

  function openPageCommentEntry(entry) {
    const comments = window.rikaitoComments;
    if (comments && typeof comments.openPageDrawingComment === 'function') {
      comments.openPageDrawingComment(entry);
    }
  }

  function serializedEntry(target) {
    return serialize(new Map([[target, shapesOf(target)]]))[0] || null;
  }

  function serializedPageEntry() {
    if (!pageShapes.length) return null;
    const { clean } = cleanShapeList(pageShapes, MAX_TOTAL_POINTS);
    if (!clean.length) return null;
    let dims = pageRefDims;
    if (!dims) {
      const box = pageBox();
      dims = box ? { ref_width: box.width, ref_height: box.height } : { ref_width: 0, ref_height: 0 };
    }
    return {
      shapes: clean,
      ref_width: dims.ref_width,
      ref_height: dims.ref_height,
    };
  }

  // Hit-test a figure's drawings at relative point `p`. Stored threads
  // remain tappable in any state (including submitted/closed); session
  // shapes are tappable only while awaiting input.
  function hitCommentEntry(target, p) {
    for (const entry of threadEntries.get(target) || []) {
      if (hitTest(entry.shapes, p[0], p[1], HIT_TOLERANCE)) {
        return { target, shapes: entry.shapes };
      }
    }
    if (editable()) {
      const own = shapesOf(target);
      if (own.length && hitTest(own, p[0], p[1], HIT_TOLERANCE)) {
        return serializedEntry(target);
      }
    }
    return null;
  }

  function hitPageCommentEntry(p, box) {
    const tol = pageTolerance(box);
    for (const entry of pageThreadEntries) {
      if (hitTest(entry.shapes, p[0], p[1], tol.x, tol.y)) {
        return entry;
      }
    }
    if (editable() && pageShapes.length && hitTest(pageShapes, p[0], p[1], tol.x, tol.y)) {
      return serializedPageEntry();
    }
    return null;
  }

  function shapeKey(shape) {
    const clean = cleanShape(shape, MAX_TOTAL_POINTS);
    return clean ? JSON.stringify(clean) : '';
  }

  // Everything painted on one target: the stored comment anchors plus
  // the shapes drawn this session, deduplicated by their stored form
  // (a commented drawing exists in both places at once).
  function dedupeShapes(lists, excludeKeys = null) {
    const out = [];
    const seen = new Set(excludeKeys || []);
    for (const shapes of lists) {
      for (const s of shapes || []) {
        const k = shapeKey(s);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        out.push(s);
      }
    }
    return out;
  }

  function displayShapes(target) {
    return dedupeShapes([
      ...(threadEntries.get(target) || []).map(e => e.shapes),
      ...(state.response?.drawings || []).filter(e => e.target === target).map(e => e.shapes),
      shapesOf(target),
    ]);
  }

  function pageShapeGroups() {
    const focusedKey = focusThread ? focusThread.shapesKey : null;
    const unreadKeys = unreadPageKeys();
    const focusedLists = [];
    const unreadLists = [];
    const storedLists = [];
    for (const entry of pageThreadEntries) {
      const entryKey = JSON.stringify(entry.shapes);
      if (focusedKey !== null && entryKey === focusedKey) {
        focusedLists.push(entry.shapes);
      } else if (unreadKeys.has(entryKey)) {
        unreadLists.push(entry.shapes);
      } else {
        storedLists.push(entry.shapes);
      }
    }
    const active = dedupeShapes([...focusedLists, state.response?.page_drawing?.shapes, pageShapes]);
    const activeKeys = new Set(active.map(shapeKey));
    const unread = dedupeShapes(unreadLists, activeKeys);
    const unreadShapeKeys = new Set(unread.map(shapeKey));
    const stored = dedupeShapes(storedLists, new Set([...activeKeys, ...unreadShapeKeys]));
    return { stored, unread, active };
  }

  function renderBar() {
    const pageEditing = isPageMode();
    if (pageBar) pageBar.hidden = !pageEditing;
    if (document.body) {
      document.body.classList.toggle('drawing-active', pageEditing);
      document.body.classList.toggle('page-drawing-active', pageEditing);
    }
    if (document.documentElement && document.documentElement.classList) {
      document.documentElement.classList.toggle('page-drawing-active', pageEditing);
    }
    if (pageDrawBtn) {
      if (pageDrawBtn.classList) pageDrawBtn.classList.toggle('active', pageEditing);
      if (typeof pageDrawBtn.setAttribute === 'function') {
        pageDrawBtn.setAttribute('aria-pressed', pageEditing ? 'true' : 'false');
      }
    }
    if (pageBar) {
      for (const btn of pageBar.querySelectorAll('.draw-tool-btn')) {
        btn.classList.toggle('active', !!btn.dataset && btn.dataset.tool === tool);
      }
    }
    const canEditPage = pageEditing && pageShapes.length > 0;
    for (const id of ['page-draw-undo', 'page-draw-clear', 'page-draw-comment']) {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = !canEditPage;
    }
  }

  function applyPageOverlayBox(overlay, pBox) {
    overlay.classList.add('page-draw-overlay');
    overlay.style.left = '0px';
    overlay.style.top = '0px';
    if (pBox) {
      overlay.style.width = pBox.width + 'px';
      overlay.style.height = pBox.height + 'px';
    } else {
      overlay.style.width = '100%';
      overlay.style.height = '100%';
    }
  }

  function renderLayer() {
    if (!body || gesturing) return;
    if (!layer || layer.parentNode !== body) {
      layer = document.createElement('div');
      layer.className = 'draw-layer';
      body.append(layer);
    }
    layer.replaceChildren();
    if (!state) return;
    const base = body.getBoundingClientRect();
    const figs = figures();
    figs.forEach((figure, ordinal) => {
      if (typeof figure.getBoundingClientRect !== 'function') return;
      const r = figure.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const shapes = displayShapes(ordinal);
      if (shapes.length) {
        const overlay = buildOverlay(document, shapes);
        overlay.style.left = (r.left - base.left) + 'px';
        overlay.style.top = (r.top - base.top) + 'px';
        overlay.style.width = r.width + 'px';
        overlay.style.height = r.height + 'px';
        layer.append(overlay);
      }
    });
    const { stored: pStored, unread: pUnread, active: pActive } = pageShapeGroups();
    const pBox = pageBox();
    if (pStored.length && pBox) {
      const storedOverlay = buildOverlay(document, pStored);
      storedOverlay.classList.add('is-stored');
      applyPageOverlayBox(storedOverlay, pBox);
      layer.append(storedOverlay);
    }
    if (pUnread.length && pBox) {
      const unreadOverlay = buildOverlay(document, pUnread);
      unreadOverlay.classList.add('is-stored');
      unreadOverlay.classList.add('is-unread');
      applyPageOverlayBox(unreadOverlay, pBox);
      layer.append(unreadOverlay);
    }
    if (isPageMode() || (pActive.length && pBox)) {
      const activeOverlay = buildOverlay(document, pActive);
      applyPageOverlayBox(activeOverlay, pBox);
      if (isPageMode()) {
        activeOverlay.classList.add('is-editing');
        wireOverlay(activeOverlay);
      }
      layer.append(activeOverlay);
    }
  }

  function render() {
    renderLayer();
    renderBar();
  }

  function wireOverlay(overlay) {
    // Only the pointer that started the shape may move or end it: a
    // second finger touching mid-gesture must not feed its coordinates
    // into the live shape or finish it early.
    const foreign = e => livePointerId !== null && e.pointerId !== undefined && e.pointerId !== livePointerId;
    const measureBox = () => pageBox() || overlay.getBoundingClientRect();
    overlay.addEventListener('pointerdown', e => {
      if (!editable() || !isPageMode() || gesturing) return;
      // A secondary button (right click, pen barrel) opens menus, it
      // does not draw.
      if (typeof e.button === 'number' && e.button !== 0) return;
      if (pageShapes.length >= MAX_SHAPES) return;
      // The shape about to start spends 1 point (pen) or 2 (a corner
      // shape): refuse the gesture when even that no longer fits, so
      // a shape never appears on screen only to be dropped at submit.
      if (pageTotalPoints() + (tool === 'pen' ? 1 : 2) > MAX_TOTAL_POINTS) return;
      e.preventDefault();
      const box = measureBox();
      const p = pointAt(box, e.clientX, e.clientY);
      if (!p) return;
      pageRefDims = { ref_width: box.width, ref_height: box.height };
      if (typeof overlay.setPointerCapture === 'function') {
        try {
          overlay.setPointerCapture(e.pointerId);
        } catch (_) {}
      }
      gesturing = true;
      livePointerId = e.pointerId === undefined ? null : e.pointerId;
      liveTarget = 'page';
      liveBox = box;
      liveShape = tool === 'pen'
        ? { kind: 'pen', points: [p] }
        : { kind: tool, from: p, to: p };
      pageShapes.push(liveShape);
      liveEls = buildShape(document, liveShape);
      for (const el of liveEls) overlay.append(el);
    });
    overlay.addEventListener('pointermove', e => {
      if (!gesturing || !liveShape || !liveEls || foreign(e)) return;
      const box = liveBox || measureBox();
      const p = pointAt(box, e.clientX, e.clientY);
      if (!p) return;
      if (liveShape.kind === 'pen') {
        const pts = liveShape.points;
        const last = pts[pts.length - 1];
        const step = pageMinStep(box);
        if (Math.abs(p[0] - last[0]) < step.x && Math.abs(p[1] - last[1]) < step.y) return;
        if (pts.length >= MAX_POINTS || pageTotalPoints() >= MAX_TOTAL_POINTS) return;
        pts.push(p);
      } else {
        liveShape.to = p;
      }
      for (const el of liveEls) setShapeGeometry(el, liveShape);
    });
    const end = e => {
      if (!gesturing || (e && foreign(e))) return;
      finishLiveShape();
      persistPage();
      // Rebuild the body layer and toolbar so the finished shape settles
      // and undo/clear reflect the new state.
      render();
    };
    overlay.addEventListener('pointerup', end);
    overlay.addEventListener('pointercancel', end);
    // Capture can be lost without an up (a context menu, the browser
    // taking the gesture): without this the gesture would never end
    // and render would stay skipped for the rest of the turn.
    overlay.addEventListener('lostpointercapture', end);
  }

  if (pageBar) {
    for (const btn of pageBar.querySelectorAll('.draw-tool-btn')) {
      btn.onclick = () => {
        if (btn.dataset && TOOLS.includes(btn.dataset.tool)) tool = btn.dataset.tool;
        renderBar();
      };
    }
  }
  if (pageBar) {
    const undo = document.getElementById('page-draw-undo');
    if (undo) {
      undo.onclick = () => {
        if (!isPageMode()) return;
        pageShapes.pop();
        if (!pageShapes.length) pageRefDims = null;
        persistPage();
        render();
      };
    }
    const clear = document.getElementById('page-draw-clear');
    if (clear) {
      clear.onclick = () => {
        if (!isPageMode()) return;
        pageShapes = [];
        pageRefDims = null;
        persistPage();
        render();
      };
    }
    const returnToAnswer = document.getElementById('page-draw-return');
    if (returnToAnswer) returnToAnswer.onclick = exitPageMode;
    const comment = document.getElementById('page-draw-comment');
    if (comment) {
      comment.onclick = () => {
        if (!isPageMode()) return;
        finalizeAll();
        const entry = serializedPageEntry();
        if (!entry) return;
        exitPageMode();
        openPageCommentEntry(entry);
      };
    }
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('selectstart', e => {
      if (isPageMode() && typeof e.preventDefault === 'function') e.preventDefault();
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !isPageMode()) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      exitPageMode();
    });
  }
  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'summary',
    'button',
    '.tab-btn',
    '.step-nav-btn',
    'th.sortable-th',
    '[role="button"]',
    '[role="tab"]',
    'input',
    'textarea',
    'select',
    'option',
    'label',
    'video',
    'audio',
  ].join(', ');


  if (body) {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', render);
    }
    body.addEventListener('load', render, true);
    // Layout shifts that fire neither resize nor load (a <details>
    // opening, a figure resizing) still move the figures under their
    // drawings, so keep the overlay synced to those triggers too.
    body.addEventListener('toggle', render, true);
    if (typeof ResizeObserver === 'function') new ResizeObserver(render).observe(body);
    // Tapping an existing drawing opens its comment sheet. This runs in
    // the capture phase and stops the tap from reaching text-range or
    // page handlers underneath. Normal-state resolution order:
    // 1. stored figure drawing hit, 2. interactive control,
    // 3. text-comment range, 4. page drawing (including rect interior;
    // figures have no tap behavior of their own, so a page drawing over
    // a figure resolves the same as anywhere else on the page).
    // While page mode is active, clicks inside #body-content are blocked.
    body.addEventListener('click', e => {
      if (isPageMode()) {
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        if (typeof e.preventDefault === 'function') e.preventDefault();
        return;
      }
      if (!state || editing !== null || gesturing) return;
      if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number' || !e.target || typeof e.target.closest !== 'function') return;
      if (e.target.closest('a[href]')) return;
      const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function'
        ? window.getSelection()
        : null;
      if (sel && !sel.isCollapsed) return;
      const figs = figures();
      const targets = new Set([
        ...(editable() ? drawings.keys() : []),
        ...threadEntries.keys(),
      ]);
      for (const target of targets) {
        const figure = figs[target];
        if (!figure || typeof figure.getBoundingClientRect !== 'function') continue;
        const r = figure.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        // pointAt clamps, so containment is checked on the raw point:
        // a tap elsewhere on the page must not land on the figure's edge.
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
        const p = pointAt(r, e.clientX, e.clientY);
        if (!p) continue;
        const hit = hitCommentEntry(target, p);
        if (hit) {
          e.stopPropagation();
          e.preventDefault();
          openCommentEntry(hit);
          return;
        }
      }
      const tryPageHit = () => {
        const box = pageBox();
        if (!box
            || e.clientX < box.left || e.clientX > box.left + box.width
            || e.clientY < box.top || e.clientY > box.top + box.height) {
          return false;
        }
        const p = pointAt(box, e.clientX, e.clientY);
        if (!p) return false;
        const hit = hitPageCommentEntry(p, box);
        if (!hit) return false;
        e.stopPropagation();
        e.preventDefault();
        openPageCommentEntry(hit);
        return true;
      };
      if (e.target.closest(INTERACTIVE_SELECTOR)) return;
      const comments = window.rikaitoComments;
      if (comments && typeof comments.hasTextHit === 'function' && comments.hasTextHit(e.clientX, e.clientY)) {
        return;
      }
      tryPageHit();
    }, true);
  }

  function enterPageMode() {
    if (!editable()) return false;
    if (isPageMode()) return true;
    if (!pageBox()) return false;
    if (editing !== null) {
      finishEditingSilently();
    }
    savedPageScroll = typeof window !== 'undefined'
      ? { x: window.scrollX || 0, y: window.scrollY || 0 }
      : null;
    const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function'
      ? window.getSelection()
      : null;
    if (sel && typeof sel.removeAllRanges === 'function') sel.removeAllRanges();
    focusThread = null;
    editing = { kind: 'page' };
    render();
    pageBar?.querySelector('.draw-tool-btn.active')?.focus({ preventScroll: true });
    return true;
  }

  function exitPageMode() {
    if (!isPageMode()) return false;
    finishEditingSilently();
    render();
    pageDrawBtn?.focus({ preventScroll: true });
    return true;
  }

  function parseFocusThread(t) {
    if (t && t.page_drawing && Array.isArray(t.page_drawing.shapes)) {
      return { shapesKey: JSON.stringify(t.page_drawing.shapes) };
    }
    return null;
  }

  function setFocusThread(t) {
    const next = parseFocusThread(t);
    if (next !== null && editing !== null) {
      finishEditingSilently();
    }
    focusThread = next;
    render();
  }

  function clearDraftShapes(t) {
    if (!t || !t.page_drawing || !Array.isArray(t.page_drawing.shapes)) return;
    const sentKeys = new Set(t.page_drawing.shapes.map(shapeKey).filter(Boolean));
    if (sentKeys.size) {
      pageShapes = pageShapes.filter(s => !sentKeys.has(shapeKey(s)));
      if (!pageShapes.length) pageRefDims = null;
    }
    persistPage();
    render();
  }

  function update(snapshot, draft, save) {
    saveDraft = save;
    if (!snapshot) return;
    if (snapshot.session_id !== (state && state.session_id) || snapshot.turn_id !== (state && state.turn_id) ||
        snapshot.answer_revision !== state?.answer_revision) {
      savedPageScroll = null;
      finishEditingSilently();
      focusThread = null;
      drawings.clear();
      for (const { target, shapes } of snapshot.withdrawn?.drawings ?? []) drawings.set(target, shapes);
      pageRefDims = draft?.page === undefined ? snapshot.withdrawn?.page_drawing ?? null : draft.page;
      pageShapes = pageRefDims?.shapes ?? [];
      resetGesture();
    }
    threadEntries = new Map();
    pageThreadEntries = [];
    for (const t of snapshot.threads || []) {
      if (!t) continue;
      if (t.drawing && Array.isArray(t.drawing.shapes)) {
        const list = threadEntries.get(t.drawing.target) || [];
        list.push(t.drawing);
        threadEntries.set(t.drawing.target, list);
      } else if (t.page_drawing && Array.isArray(t.page_drawing.shapes)) {
        pageThreadEntries.push(t.page_drawing);
      }
    }
    state = snapshot;
    if (!editable()) {
      // The turn left the editable state (submitted or closed from
      // anywhere): silently finalize or drop any in-progress shape and
      // exit edit mode without opening a comment sheet.
      finishEditingSilently();
      if (snapshot.response) {
        drawings.clear();
        pageShapes = [];
        pageRefDims = null;
      }
    }
    render();
  }

  function setStatus(status, response = state?.response) {
    if (!state || state.status === status) return;
    update({ ...state, status, response });
  }

  function hasDraft() {
    return [pageShapes, ...drawings.values()].some(shapes =>
      shapes.some(shape => shape && !isDegenerateShape(shape)));
  }

  function collect() {
    finalizeAll();
    const out = serialize(drawings);
    const pageDrawing = serializedPageEntry();
    if (pageDrawing) {
      out.page_drawing = pageDrawing;
    }
    return out;
  }

  return {
    update,
    setStatus,
    collect,
    hasDraft,
    setFocusThread,
    clearDraftShapes,
    isEditing,
    enterPageMode,
    exitPageMode,
    isPageMode,
    pointAt,
    strokePath,
    shapePath,
    buildOverlay,
    serialize,
    hitTest,
    TOOLS,
  };
})();
