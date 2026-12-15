// HTML/SVG body sanitizer shared between the live workspace (app.js) and
// the session history viewer (history.js).
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const DROP_SUBTREE_TAGS = new Set([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'applet',
    'foreignobject',
    'template',
    'noscript',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'meta',
    'link',
    'base',
  ]);

  const ALLOWED_HTML_TAGS = new Set([
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr',
    'div', 'span', 'section', 'article', 'header', 'footer',
    'details', 'summary',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
    'code', 'pre', 'kbd', 'blockquote',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
    'figure', 'figcaption',
    'a', 'img', 'video', 'audio',
  ]);

  const ALLOWED_SVG_TAGS = new Map([
    ['svg', 'svg'],
    ['g', 'g'],
    ['path', 'path'],
    ['rect', 'rect'],
    ['circle', 'circle'],
    ['ellipse', 'ellipse'],
    ['line', 'line'],
    ['polyline', 'polyline'],
    ['polygon', 'polygon'],
    ['text', 'text'],
    ['tspan', 'tspan'],
    ['defs', 'defs'],
    ['marker', 'marker'],
    ['lineargradient', 'linearGradient'],
    ['radialgradient', 'radialGradient'],
    ['stop', 'stop'],
    ['title', 'title'],
    ['desc', 'desc'],
  ]);

  const ALLOWED_HTML_ATTRS = new Set([
    'class', 'title', 'colspan', 'rowspan', 'scope', 'align',
    'open', 'alt', 'width', 'height', 'start', 'href', 'src',
  ]);

  const ALLOWED_SVG_ATTRS = new Map([
    ['id', 'id'],
    ['class', 'class'],
    ['width', 'width'],
    ['height', 'height'],
    ['viewbox', 'viewBox'],
    ['preserveaspectratio', 'preserveAspectRatio'],
    ['xmlns', 'xmlns'],
    ['x', 'x'],
    ['y', 'y'],
    ['x1', 'x1'],
    ['y1', 'y1'],
    ['x2', 'x2'],
    ['y2', 'y2'],
    ['cx', 'cx'],
    ['cy', 'cy'],
    ['r', 'r'],
    ['rx', 'rx'],
    ['ry', 'ry'],
    ['dx', 'dx'],
    ['dy', 'dy'],
    ['d', 'd'],
    ['points', 'points'],
    ['color', 'color'],
    ['fill', 'fill'],
    ['fill-opacity', 'fill-opacity'],
    ['fill-rule', 'fill-rule'],
    ['stroke', 'stroke'],
    ['stroke-width', 'stroke-width'],
    ['stroke-opacity', 'stroke-opacity'],
    ['stroke-dasharray', 'stroke-dasharray'],
    ['stroke-linecap', 'stroke-linecap'],
    ['stroke-linejoin', 'stroke-linejoin'],
    ['opacity', 'opacity'],
    ['font-size', 'font-size'],
    ['font-weight', 'font-weight'],
    ['font-family', 'font-family'],
    ['text-anchor', 'text-anchor'],
    ['dominant-baseline', 'dominant-baseline'],
    ['transform', 'transform'],
    ['marker-end', 'marker-end'],
    ['marker-start', 'marker-start'],
    ['marker-mid', 'marker-mid'],
    ['refx', 'refX'],
    ['refy', 'refY'],
    ['markerwidth', 'markerWidth'],
    ['markerheight', 'markerHeight'],
    ['markerunits', 'markerUnits'],
    ['orient', 'orient'],
    ['offset', 'offset'],
    ['stop-color', 'stop-color'],
    ['stop-opacity', 'stop-opacity'],
    ['gradientunits', 'gradientUnits'],
  ]);

  const SVG_REF_ATTRS = new Set([
    'color',
    'fill',
    'stroke',
    'stop-color',
    'marker-start',
    'marker-mid',
    'marker-end',
  ]);

  function isSafeUrl(raw) {
    if (typeof raw !== 'string') return false;
    // Strip ASCII control chars and surrounding whitespace before scheme check
    const normalized = raw.replace(/[\u0000-\u001F\u007F]+/g, '').trim();
    if (!normalized) return false;
    if (normalized.startsWith('#')) return true;
    return /^(https?:|mailto:)/i.test(normalized);
  }

  // Images may be embedded directly in body_html as base64 data URIs so a
  // screen stays self-contained (no external fetch). Raster formats only:
  // SVG data URIs are rejected because SVG can carry script. The cap keeps
  // one image from bloating the screen payload (about 6MB once decoded).
  const MAX_IMAGE_DATA_URI_LENGTH = 8388608;

  function isSafeImageDataUri(raw) {
    if (typeof raw !== 'string') return false;
    const normalized = raw.replace(/[\u0000-\u001F\u007F]+/g, '').trim();
    if (!normalized || normalized.length > MAX_IMAGE_DATA_URI_LENGTH) return false;
    const match = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(normalized);
    if (!match) return false;
    return match[1].length % 4 === 0;
  }

  function isSafeSvgPaintOrMarker(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (/url\s*\(/i.test(trimmed)) {
      return /^url\(#[-A-Za-z0-9_:]+\)$/.test(trimmed);
    }
    return true;
  }


  const FORBIDDEN_STYLE_SUBSTRINGS = [
    'url(',
    'image-set(',
    'src(',
    'cross-fade(',
    'element(',
    'expression(',
    'javascript:',
    'behavior',
    '-moz-binding',
  ];

  function isSafeInlineStyle(value) {
    if (typeof value !== 'string') return false;
    const lower = value.toLowerCase();
    if (lower.includes('\\') || lower.includes('/*') || lower.includes('@')) {
      return false;
    }
    for (const token of FORBIDDEN_STYLE_SUBSTRINGS) {
      if (lower.includes(token)) return false;
    }
    let varIdx = lower.indexOf('var(');
    while (varIdx !== -1) {
      if (!lower.startsWith('var(--diagram-', varIdx)) {
        return false;
      }
      varIdx = lower.indexOf('var(', varIdx + 4);
    }
    for (const decl of lower.split(';')) {
      const colonIdx = decl.indexOf(':');
      if (colonIdx === -1) continue;
      const prop = decl.slice(0, colonIdx).trim();
      if (prop.startsWith('--')) return false;
      if (prop === 'position') {
        const val = decl.slice(colonIdx + 1).trim().replace(/!\s*important$/, '').trim();
        if (val !== 'static' && val !== 'relative' && val !== 'absolute') return false;
      }
    }
    return true;
  }

  function sanitizeNodeInto(sourceNode, targetParent, doc, inSvg, inFree = false) {
    const insideFree = Boolean(inFree);
    const nodeType = sourceNode.nodeType;
    if (nodeType === 3) {
      targetParent.appendChild(doc.createTextNode(sourceNode.nodeValue || ''));
      return;
    }
    if (nodeType !== 1) {
      return;
    }

    const tagLower = sourceNode.tagName.toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tagLower)) {
      return;
    }

    const isSvgTag = ALLOWED_SVG_TAGS.has(tagLower) && (inSvg || tagLower === 'svg');
    const isHtmlTag = !inSvg && ALLOWED_HTML_TAGS.has(tagLower);

    if (!isSvgTag && !isHtmlTag) {
      // Unwrap unknown benign containers so readable text is preserved
      for (const child of Array.from(sourceNode.childNodes)) {
        sanitizeNodeInto(child, targetParent, doc, inSvg, insideFree);
      }
      return;
    }

    const nextEl = isSvgTag
      ? doc.createElementNS(SVG_NS, ALLOWED_SVG_TAGS.get(tagLower))
      : doc.createElement(tagLower);

    for (const attr of Array.from(sourceNode.attributes || [])) {
      const attrLower = attr.name.toLowerCase();
      if (attrLower.startsWith('on')) continue;

      if (attrLower === 'style') {
        if (insideFree && isSafeInlineStyle(attr.value)) {
          nextEl.setAttribute('style', attr.value);
        }
        continue;
      }

      if (isSvgTag) {
        const canonical = ALLOWED_SVG_ATTRS.get(attrLower);
        if (!canonical) continue;
        if (SVG_REF_ATTRS.has(attrLower) && !isSafeSvgPaintOrMarker(attr.value)) {
          continue;
        }
        nextEl.setAttribute(canonical, attr.value);
      } else {
        if (attrLower === 'controls') {
          if (tagLower === 'video' || tagLower === 'audio') {
            nextEl.setAttribute('controls', '');
          }
          continue;
        }
        if (attrLower === 'poster') {
          if (tagLower === 'video' && isSafeUrl(attr.value)) {
            nextEl.setAttribute('poster', attr.value);
          }
          continue;
        }
        if (!ALLOWED_HTML_ATTRS.has(attrLower)) continue;
        if (attrLower === 'href' || attrLower === 'src') {
          const isImgSrc = attrLower === 'src' && tagLower === 'img';
          if (!isSafeUrl(attr.value) && !(isImgSrc && isSafeImageDataUri(attr.value))) continue;
        }
        nextEl.setAttribute(attrLower, attr.value);
      }
    }

    if (!isSvgTag && tagLower === 'a' && nextEl.hasAttribute('href')) {
      nextEl.setAttribute('rel', 'noopener noreferrer');
      nextEl.setAttribute('target', '_blank');
    }

    const classAttr = isHtmlTag ? nextEl.getAttribute('class') : null;
    const startsFree =
      typeof classAttr === 'string' && classAttr.split(/\s+/).includes('free');
    const childInFree = insideFree || startsFree;

    for (const child of Array.from(sourceNode.childNodes)) {
      sanitizeNodeInto(child, nextEl, doc, isSvgTag, childInFree);
    }

    targetParent.appendChild(nextEl);
  }

  function sanitizeBodyHtml(html, doc = document) {
    const fragment = doc.createDocumentFragment();
    if (Array.isArray(html)) {
      for (const section of html) {
        const wrapper = doc.createElement('div');
        wrapper.appendChild(sanitizeBodyHtml(section.html, doc));
        fragment.appendChild(wrapper);
      }
      return fragment;
    }
    if (typeof html !== 'string' || html.trim().length === 0) {
      return fragment;
    }
    const parser = new DOMParser();
    const parsed = parser.parseFromString(html, 'text/html');
    const body = parsed && parsed.body;
    if (!body) {
      return fragment;
    }
    for (const child of Array.from(body.childNodes)) {
      sanitizeNodeInto(child, fragment, doc, false, false);
    }
    return fragment;
  }

  const api = {
    isSafeUrl,
    isSafeImageDataUri,
    isSafeSvgPaintOrMarker,
    isSafeInlineStyle,
    sanitizeNodeInto,
    sanitizeBodyHtml,
  };

  if (typeof window !== 'undefined') {
    window.rikaitoSanitize = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
