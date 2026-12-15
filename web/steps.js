// Paged steps in body_html:
//
// A presenter opts into paged step-by-step navigation by writing
// <ol class="steps paged"> whose direct <li> children are steps:
//
//   <ol class="steps paged">
//     <li><h4>Step 1</h4><p>...</p></li>
//     <li><h4>Step 2</h4><p>...</p></li>
//   </ol>
//
// Static <ol class="steps"> containers and paged containers with
// fewer than two <li> steps are left untouched. Navigation controls
// (<div class="step-nav">) are inserted as the first child of the
// container without creating <img> or <svg> elements so figure ordinals
// never shift, and prose offsets (web/comments.js) stay invariant.
//
// State lives strictly in data-* attributes (data-steps-ready on the
// container, data-step-active on the visible <li>, data-step-number for
// the step badge number) rather than classes: the HTML sanitizer strips
// all data-* attributes from author HTML, so failing or disabled JS
// always falls back to all steps stacked visibly. Step switches and
// rikaito:reveal events only flip data-step-active and aria-current
// without moving DOM nodes, then notify comments.js and draw.js via
// rikaitoComments.refresh() and a window resize event.
window.rikaitoSteps = (() => {
  const tagOf = (node) => (node && node.tagName ? String(node.tagName).toLowerCase() : '');

  const childElements = (el) => {
    const raw = el && el.children && el.children.length ? el.children : (el && el.childNodes) || [];
    return Array.from(raw).filter((n) => n && n.nodeType === 1);
  };

  function isStepsContainer(el) {
    return !!(
      el
      && el.nodeType === 1
      && tagOf(el) === 'ol'
      && el.classList
      && el.classList.contains('steps')
      && el.classList.contains('paged')
    );
  }

  function isStepNav(el) {
    return !!(el && el.nodeType === 1 && el.classList && el.classList.contains('step-nav'));
  }

  function hasDataFlag(el, attrName, dataKey) {
    if (!el) return false;
    if (typeof el.hasAttribute === 'function' && el.hasAttribute(attrName)) return true;
    return !!(el.dataset && el.dataset[dataKey] !== undefined);
  }

  function setDataFlag(el, attrName, dataKey, active) {
    if (!el) return;
    if (active) {
      if (typeof el.setAttribute === 'function') el.setAttribute(attrName, '');
      if (el.dataset && el.dataset[dataKey] === undefined) el.dataset[dataKey] = '';
    } else {
      if (typeof el.removeAttribute === 'function') el.removeAttribute(attrName);
      if (el.dataset && el.dataset[dataKey] !== undefined) delete el.dataset[dataKey];
    }
  }

  function setDataValue(el, attrName, dataKey, value) {
    if (!el) return;
    const str = String(value);
    if (typeof el.setAttribute === 'function') el.setAttribute(attrName, str);
    if (el.dataset) el.dataset[dataKey] = str;
  }

  const isReady = (container) => hasDataFlag(container, 'data-steps-ready', 'stepsReady');

  function resync() {
    try {
      if (
        typeof window !== 'undefined'
        && window.rikaitoComments
        && typeof window.rikaitoComments.refresh === 'function'
      ) {
        window.rikaitoComments.refresh();
      }
    } catch (_) {}
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        const Evt = typeof Event === 'function' ? Event : window.Event;
        if (typeof Evt === 'function') {
          window.dispatchEvent(new Evt('resize'));
        }
      }
    } catch (_) {}
  }

  function getStepNav(container) {
    return childElements(container).find(isStepNav) || null;
  }

  function getSteps(container) {
    return childElements(container).filter((el) => tagOf(el) === 'li' && !isStepNav(el));
  }

  function getStartNumber(container) {
    const raw = container && typeof container.getAttribute === 'function'
      ? container.getAttribute('start')
      : null;
    if (raw === null) return 1;
    const trimmed = String(raw).trim();
    if (!trimmed) return 1;
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) ? parsed : 1;
  }

  function setButtonDisabled(btn, disabled) {
    if (!btn) return;
    btn.disabled = !!disabled;
    if (disabled) {
      if (typeof btn.setAttribute === 'function') btn.setAttribute('disabled', '');
    } else if (typeof btn.removeAttribute === 'function') {
      btn.removeAttribute('disabled');
    }
  }

  function getNavParts(container) {
    const nav = getStepNav(container);
    if (!nav) return { prevBtn: null, countEl: null, nextBtn: null };
    const children = childElements(nav);
    return {
      prevBtn: children[0] || null,
      countEl: children[1] || null,
      nextBtn: children[2] || null,
    };
  }

  function pauseMedia(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const media = root.querySelectorAll('video, audio');
    if (!media) return;
    for (const el of Array.from(media)) {
      if (el && typeof el.pause === 'function') {
        el.pause();
      }
    }
  }

  function applyState(container, steps, index) {
    const start = getStartNumber(container);
    for (let i = 0; i < steps.length; i += 1) {
      const active = i === index;
      setDataFlag(steps[i], 'data-step-active', 'stepActive', active);
      setDataValue(steps[i], 'data-step-number', 'stepNumber', start + i);
      if (active) {
        if (typeof steps[i].setAttribute === 'function') steps[i].setAttribute('aria-current', 'step');
      } else {
        if (typeof steps[i].removeAttribute === 'function') {
          steps[i].removeAttribute('aria-current');
        }
        pauseMedia(steps[i]);
      }
    }
    const { prevBtn, countEl, nextBtn } = getNavParts(container);
    if (countEl) {
      countEl.textContent = `${index + 1} / ${steps.length}`;
    }
    setButtonDisabled(prevBtn, index <= 0);
    setButtonDisabled(nextBtn, index >= steps.length - 1);
  }

  function activateStep(container, targetStep) {
    if (!container || !targetStep) return null;
    const steps = getSteps(container);
    const index = steps.indexOf(targetStep);
    if (index < 0) return null;
    applyState(container, steps, index);
    return targetStep;
  }

  function enhanceContainer(container, doc) {
    if (!isStepsContainer(container) || isReady(container)) return false;
    const steps = getSteps(container);
    if (steps.length < 2) return false;
    const targetDoc = doc || container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc || typeof targetDoc.createElement !== 'function') return false;

    const nav = targetDoc.createElement('div');
    nav.className = 'step-nav';
    if (typeof nav.setAttribute === 'function') {
      nav.setAttribute('role', 'group');
      nav.setAttribute('aria-label', 'ステップ移動');
    }

    const prevBtn = targetDoc.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'step-nav-btn';
    if (typeof prevBtn.setAttribute === 'function') {
      prevBtn.setAttribute('type', 'button');
    }
    prevBtn.textContent = '前へ';

    const countEl = targetDoc.createElement('span');
    countEl.className = 'step-count';

    const nextBtn = targetDoc.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'step-nav-btn';
    if (typeof nextBtn.setAttribute === 'function') {
      nextBtn.setAttribute('type', 'button');
    }
    nextBtn.textContent = '次へ';

    nav.appendChild(prevBtn);
    nav.appendChild(countEl);
    nav.appendChild(nextBtn);

    const moveBy = (delta) => {
      const currentSteps = getSteps(container);
      if (!currentSteps.length) return;
      const currentIndex = currentSteps.findIndex((s) => hasDataFlag(s, 'data-step-active', 'stepActive'));
      const baseIndex = currentIndex >= 0 ? currentIndex : 0;
      const nextIndex = Math.max(0, Math.min(currentSteps.length - 1, baseIndex + delta));
      if (nextIndex === baseIndex) return;
      applyState(container, currentSteps, nextIndex);
      resync();
    };

    if (typeof prevBtn.addEventListener === 'function') {
      prevBtn.addEventListener('click', () => moveBy(-1));
    }
    if (typeof nextBtn.addEventListener === 'function') {
      nextBtn.addEventListener('click', () => moveBy(1));
    }

    if (typeof container.insertBefore === 'function') {
      container.insertBefore(nav, container.firstChild || null);
    } else if (typeof container.prepend === 'function') {
      container.prepend(nav);
    } else if (typeof container.appendChild === 'function') {
      container.appendChild(nav);
    }

    applyState(container, steps, 0);
    setDataFlag(container, 'data-steps-ready', 'stepsReady', true);
    return true;
  }

  function renderNew(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return 0;
    const containers = Array.from(root.querySelectorAll('ol.steps.paged')).filter((c) => !isReady(c));
    let count = 0;
    for (const container of containers) {
      if (enhanceContainer(container, doc)) count += 1;
    }
    if (count > 0) resync();
    return count;
  }

  function reveal(anchor) {
    if (!anchor) return false;
    const start = anchor.nodeType === 1 ? anchor : (anchor.parentElement || anchor.parentNode);
    if (!start || start.nodeType !== 1) return false;

    const body = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('body-content')
      : null;

    const matches = [];
    for (let node = start; node && node.nodeType === 1; node = node.parentNode) {
      if (body && node === body) break;
      const parent = node.parentNode;
      if (!parent || parent.nodeType !== 1) break;
      if (isStepsContainer(parent) && isReady(parent) && tagOf(node) === 'li') {
        matches.push({ container: parent, step: node });
      }
      if (body && parent === body) break;
    }

    if (!matches.length) return false;

    const isStepActive = (step) => hasDataFlag(step, 'data-step-active', 'stepActive');
    if (matches.every(({ step }) => isStepActive(step))) return false;

    // Activate from outermost to innermost so nested paged steps also
    // become visible on reveal.
    matches.reverse();
    for (const { container, step } of matches) {
      if (isStepActive(step)) continue;
      activateStep(container, step);
    }
    resync();
    return true;
  }

  function handleReveal(event) {
    const anchor = event && event.detail ? event.detail.anchor : null;
    reveal(anchor);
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

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('rikaito:reveal', handleReveal);
  }

  if (typeof document !== 'undefined' && document.getElementById) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }

  return { enhanceContainer, activateStep, reveal, renderNew };
})();
