// Tabs in body_html:
//
// A presenter writes tabbed content as <div class="tabs"> whose direct
// element children are panels:
//
//   <div class="tabs">
//     <div><h3>Pricing</h3><p>...</p></div>
//     <div><h3>Steps</h3><p>...</p></div>
//   </div>
//
// Containers with fewer than two panels are left untouched. Each panel's
// tab label comes from the textContent of its first heading (h2-h4) in
// document order belonging directly to this .tabs container (headings
// inside nested .tabs are ignored), falling back to "セクションN" when
// missing or whitespace-only. Headings stay in place inside the panels so
// the prose offset space (web/comments.js) stays invariant, and the tab
// bar never creates <img> or <svg> elements so figure ordinals never
// shift.
//
// State lives strictly in data-* attributes (data-tabs-ready on the
// container, data-tab-active on the visible panel) rather than classes:
// the HTML sanitizer strips all data-* attributes from author HTML, so
// failing or disabled JS always falls back to all panels stacked visibly.
// Tab switches and rikaito:reveal events only flip data-tab-active and
// aria-selected without moving DOM nodes, then notify comments.js and
// draw.js via rikaitoComments.refresh() and a window resize event.
window.rikaitoTabs = (() => {
  const tagOf = (node) => (node && node.tagName ? String(node.tagName).toLowerCase() : '');

  const childElements = (el) => {
    const raw = el && el.children && el.children.length ? el.children : (el && el.childNodes) || [];
    return Array.from(raw).filter((n) => n && n.nodeType === 1);
  };

  function isTabsContainer(el) {
    return !!(el && el.nodeType === 1 && el.classList && el.classList.contains('tabs'));
  }

  function isTabBar(el) {
    return !!(el && el.nodeType === 1 && el.classList && el.classList.contains('tab-bar'));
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

  const isReady = (container) => hasDataFlag(container, 'data-tabs-ready', 'tabsReady');

  function closestTabs(el) {
    if (el && typeof el.closest === 'function') {
      return el.closest('.tabs');
    }
    for (let cur = el; cur; cur = cur.parentNode) {
      if (isTabsContainer(cur)) return cur;
    }
    return null;
  }

  function findHeadings(panel) {
    if (typeof panel.querySelectorAll === 'function') {
      return Array.from(panel.querySelectorAll('h2, h3, h4'));
    }
    const found = [];
    const walk = (node) => {
      for (const child of childElements(node)) {
        const tag = tagOf(child);
        if (tag === 'h2' || tag === 'h3' || tag === 'h4') found.push(child);
        walk(child);
      }
    };
    walk(panel);
    return found;
  }

  function extractLabel(container, panel, index) {
    const fallback = `セクション${index + 1}`;
    if (!panel) return fallback;
    for (const heading of findHeadings(panel)) {
      if (closestTabs(heading) === container) {
        const text = typeof heading.textContent === 'string' ? heading.textContent.trim() : '';
        return text || fallback;
      }
    }
    return fallback;
  }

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

  function getTabBar(container) {
    return childElements(container).find(isTabBar) || null;
  }

  function getPanels(container) {
    return childElements(container).filter((el) => !isTabBar(el));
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

  function activatePanel(container, targetPanel) {
    if (!container || !targetPanel) return null;
    const panels = getPanels(container);
    const index = panels.indexOf(targetPanel);
    if (index < 0) return null;
    for (let i = 0; i < panels.length; i += 1) {
      const active = i === index;
      setDataFlag(panels[i], 'data-tab-active', 'tabActive', active);
      if (!active) pauseMedia(panels[i]);
    }
    const tabBar = getTabBar(container);
    const buttons = tabBar ? childElements(tabBar) : [];
    for (let i = 0; i < buttons.length; i += 1) {
      if (typeof buttons[i].setAttribute === 'function') {
        buttons[i].setAttribute('aria-selected', i === index ? 'true' : 'false');
      }
    }
    return buttons[index] || null;
  }

  const handledKeyEvents = typeof WeakSet === 'function' ? new WeakSet() : null;

  function moveFocusAndActivate(container, buttons, panels, nextIndex) {
    const targetBtn = buttons[nextIndex];
    const targetPanel = panels[nextIndex];
    if (!targetBtn || !targetPanel) return;
    const alreadyActive = hasDataFlag(targetPanel, 'data-tab-active', 'tabActive');
    activatePanel(container, targetPanel);
    if (typeof targetBtn.focus === 'function') targetBtn.focus();
    if (typeof targetBtn.scrollIntoView === 'function') {
      targetBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (!alreadyActive) resync();
  }

  function enhanceContainer(container, doc) {
    if (!container || isReady(container)) return false;
    const panels = getPanels(container);
    if (panels.length < 2) return false;
    const targetDoc = doc || container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc || typeof targetDoc.createElement !== 'function') return false;

    const tabBar = targetDoc.createElement('div');
    tabBar.className = 'tab-bar';
    if (typeof tabBar.setAttribute === 'function') {
      tabBar.setAttribute('role', 'tablist');
    }

    const buttons = panels.map((panel, index) => {
      const btn = targetDoc.createElement('button');
      btn.type = 'button';
      btn.className = 'tab-btn';
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('type', 'button');
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
      }
      btn.textContent = extractLabel(container, panel, index);
      if (typeof btn.addEventListener === 'function') {
        btn.addEventListener('click', () => {
          const alreadyActive = hasDataFlag(panel, 'data-tab-active', 'tabActive');
          if (alreadyActive) return;
          activatePanel(container, panel);
          resync();
        });
        btn.addEventListener('keydown', (e) => {
          if (!e || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
          if (handledKeyEvents) {
            if (handledKeyEvents.has(e)) return;
            handledKeyEvents.add(e);
          }
          if (typeof e.preventDefault === 'function') e.preventDefault();
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const nextIndex = (index + delta + panels.length) % panels.length;
          moveFocusAndActivate(container, buttons, panels, nextIndex);
        });
      }
      tabBar.appendChild(btn);
      return btn;
    });

    if (typeof tabBar.addEventListener === 'function') {
      tabBar.addEventListener('keydown', (e) => {
        if (!e || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
        if (handledKeyEvents) {
          if (handledKeyEvents.has(e)) return;
          handledKeyEvents.add(e);
        }
        const activeTarget = e.target || (targetDoc && targetDoc.activeElement) || null;
        const idx = buttons.findIndex(
          (b) => b === activeTarget || (activeTarget && typeof activeTarget.closest === 'function' && activeTarget.closest('.tab-btn') === b)
        );
        if (idx < 0) return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const nextIndex = (idx + delta + panels.length) % panels.length;
        moveFocusAndActivate(container, buttons, panels, nextIndex);
      });
    }

    if (typeof container.insertBefore === 'function') {
      container.insertBefore(tabBar, container.firstChild || null);
    } else if (typeof container.prepend === 'function') {
      container.prepend(tabBar);
    } else if (typeof container.appendChild === 'function') {
      container.appendChild(tabBar);
    }

    for (let i = 0; i < panels.length; i += 1) {
      setDataFlag(panels[i], 'data-tab-active', 'tabActive', i === 0);
    }
    setDataFlag(container, 'data-tabs-ready', 'tabsReady', true);
    return true;
  }

  function renderNew(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return 0;
    const containers = Array.from(root.querySelectorAll('.tabs')).filter((c) => !isReady(c));
    let count = 0;
    for (const container of containers) {
      if (enhanceContainer(container, doc)) count += 1;
    }
    if (count > 0) resync();
    return count;
  }

  function scrollButtonIntoBar(tabBar, btn) {
    if (!tabBar || !btn) return;
    const barWidth = Number(tabBar.clientWidth);
    const btnLeft = Number(btn.offsetLeft);
    const btnWidth = Number(btn.offsetWidth);
    const scrollLeft = Number(tabBar.scrollLeft || 0);
    if (!Number.isFinite(barWidth) || barWidth <= 0) return;
    if (!Number.isFinite(btnLeft) || !Number.isFinite(btnWidth) || !Number.isFinite(scrollLeft)) return;
    const btnRight = btnLeft + btnWidth;
    const viewRight = scrollLeft + barWidth;
    if (btnLeft < scrollLeft) {
      tabBar.scrollLeft = btnLeft;
    } else if (btnRight > viewRight) {
      tabBar.scrollLeft = Math.min(btnLeft, btnRight - barWidth);
    }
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
      if (isTabsContainer(parent) && isReady(parent) && !isTabBar(node)) {
        matches.push({ container: parent, panel: node });
      }
      if (body && parent === body) break;
    }

    if (!matches.length) return false;

    const isPanelActive = (panel) => hasDataFlag(panel, 'data-tab-active', 'tabActive');
    if (matches.every(({ panel }) => isPanelActive(panel))) return false;

    // Activate from outermost to innermost so inner tab bars become visible
    // before updating horizontal scrollLeft on their active tab button.
    matches.reverse();
    for (const { container, panel } of matches) {
      if (isPanelActive(panel)) continue;
      const btn = activatePanel(container, panel);
      scrollButtonIntoBar(getTabBar(container), btn);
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

  return { extractLabel, enhanceContainer, activatePanel, reveal, renderNew };
})();
