// Each page owns its theme; only the user's selection is persisted.
(() => {
  'use strict';

  const STORAGE_KEY = 'rikaito-theme';

  function createTheme(env, onToggle) {
    const doc = env.document;
    const button = doc.getElementById('theme-toggle-btn');
    let current = 'dark';
    let storage;
    // Browser settings may deny access to localStorage itself.
    try { storage = env.storage || env.window.localStorage; } catch {}

    function apply(theme) {
      current = theme;
      const root = doc.documentElement;
      if (root) {
        if (current === 'light') {
          root.setAttribute('data-theme', 'light');
        } else if (typeof root.removeAttribute === 'function') {
          root.removeAttribute('data-theme');
        } else {
          root.setAttribute('data-theme', 'dark');
        }
      }
      if (button) button.textContent = current === 'light' ? '☾' : '☀';
    }

    function init() {
      let saved;
      try { saved = storage?.getItem(STORAGE_KEY); } catch {}
      apply(saved === 'light' ? 'light' : 'dark');
      button?.addEventListener('click', toggle);
    }

    function toggle() {
      apply(current === 'light' ? 'dark' : 'light');
      try { storage?.setItem(STORAGE_KEY, current); } catch {}
      return onToggle?.();
    }

    return { init, toggle, get current() { return current; } };
  }

  const api = { createTheme };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.rikaitoTheme = api;
})();
