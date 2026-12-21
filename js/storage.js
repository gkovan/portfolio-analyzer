/*
 * Local-storage wrapper (security-design.md SD5; NFR6.7, NFR6.8).
 *
 * The one owner of every localStorage call. Every key is prefixed with
 * "portfolioAnalyzer.", and nothing outside that prefix is read or written. Reads never
 * throw; writes return { ok: true } or { ok: false, reason: 'quota' | 'unavailable' }.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PREFIX = 'portfolioAnalyzer.';

  function isQuotaError(error) {
    if (!error) return false;
    return (
      error.name === 'QuotaExceededError' ||
      error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      error.code === 22 ||
      error.code === 1014
    );
  }

  /**
   * backend: a Web Storage object, or a function returning one. Accessing
   * window.localStorage can itself throw, so the default is looked up lazily.
   */
  function createStorage(backend) {
    function store() {
      try {
        const found = typeof backend === 'function' ? backend() : backend;
        return found || null;
      } catch {
        return null;
      }
    }

    /** The stored text for a name, or null when it is missing or cannot be read. */
    function readText(name) {
      const s = store();
      if (!s) return null;
      try {
        const value = s.getItem(PREFIX + name);
        return typeof value === 'string' ? value : null;
      } catch {
        return null;
      }
    }

    /**
     * { status: 'missing' } | { status: 'ok', value } | { status: 'corrupt' }.
     * The caller still validates the value's shape (FRU-6, FRU-18).
     */
    function readJson(name) {
      const text = readText(name);
      if (text === null) return { status: 'missing' };
      try {
        return { status: 'ok', value: JSON.parse(text) };
      } catch {
        return { status: 'corrupt' };
      }
    }

    function writeText(name, text) {
      const s = store();
      if (!s) return { ok: false, reason: 'unavailable' };
      try {
        s.setItem(PREFIX + name, String(text));
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: isQuotaError(error) ? 'quota' : 'unavailable' };
      }
    }

    function writeJson(name, value) {
      let text;
      try {
        text = JSON.stringify(value);
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
      return writeText(name, text);
    }

    function remove(name) {
      const s = store();
      if (!s) return { ok: false, reason: 'unavailable' };
      try {
        s.removeItem(PREFIX + name);
        return { ok: true };
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    }

    /** Names (without the prefix) of every stored key that starts with PREFIX + start. */
    function names(start) {
      const s = store();
      if (!s) return [];
      const wanted = PREFIX + (start || '');
      const found = [];
      try {
        for (let i = 0; i < s.length; i += 1) {
          const key = s.key(i);
          if (typeof key === 'string' && key.startsWith(wanted)) {
            found.push(key.slice(PREFIX.length));
          }
        }
      } catch {
        return found;
      }
      return found;
    }

    return { readText, readJson, writeText, writeJson, remove, names };
  }

  return { createStorage, STORAGE_PREFIX: PREFIX, isQuotaError };
});
