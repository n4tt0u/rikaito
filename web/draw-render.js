// Pure SVG overlay builder for figure drawings, shared between draw.js and history.js.
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  // SVG path data for a polyline in the 0..1 viewBox. A single point
  // repeats itself so the round line cap paints it as a dot.
  function strokePath(points) {
    if (!points || !points.length) return '';
    const pts = points.length === 1 ? [points[0], points[0]] : points;
    return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(' ');
  }

  // Path data for the path-drawn shapes (pen and line); rectangles
  // are <rect> elements instead and have no path data.
  function shapePath(shape) {
    if (!shape) return '';
    if (shape.kind === 'pen') return strokePath(shape.points);
    if (shape.kind === 'line') return strokePath([shape.from, shape.to]);
    return '';
  }

  // The normalized rectangle corners: `from` is the smaller-x /
  // smaller-y corner, whichever way the user dragged — the form the
  // server stores.
  function rectCorners(shape) {
    return {
      from: [Math.min(shape.from[0], shape.to[0]), Math.min(shape.from[1], shape.to[1])],
      to: [Math.max(shape.from[0], shape.to[0]), Math.max(shape.from[1], shape.to[1])],
    };
  }

  function setShapeGeometry(el, shape) {
    if (shape.kind === 'rect') {
      const { from, to } = rectCorners(shape);
      el.setAttribute('x', from[0]);
      el.setAttribute('y', from[1]);
      el.setAttribute('width', to[0] - from[0]);
      el.setAttribute('height', to[1] - from[1]);
    } else {
      el.setAttribute('d', shapePath(shape));
    }
  }

  // One shape as a halo + core pair: the dark outline goes under, the
  // light core over it, so the pair reads on any background.
  function buildShape(doc, shape) {
    const tag = shape.kind === 'rect' ? 'rect' : 'path';
    const pair = [];
    for (const layer of ['halo', 'core']) {
      const el = doc.createElementNS(SVG_NS, tag);
      el.setAttribute('class', `draw-shape draw-shape-${layer}`);
      setShapeGeometry(el, shape);
      pair.push(el);
    }
    return pair;
  }

  // The overlay SVG showing one figure's shapes. `doc` is injectable
  // for tests, like charts' buildChart.
  function buildOverlay(doc, shapes) {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'draw-overlay');
    svg.setAttribute('viewBox', '0 0 1 1');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const shape of shapes || []) {
      if (!shape) continue;
      if (shape.kind === 'pen' && (!Array.isArray(shape.points) || !shape.points.length)) continue;
      if ((shape.kind === 'rect' || shape.kind === 'line') && (!shape.from || !shape.to)) continue;
      for (const el of buildShape(doc, shape)) svg.appendChild(el);
    }
    return svg;
  }

  const api = { strokePath, shapePath, rectCorners, setShapeGeometry, buildShape, buildOverlay };

  if (typeof window !== 'undefined') {
    window.rikaitoDrawRender = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
