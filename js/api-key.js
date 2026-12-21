/*
 * ApiKeyStore: the price-service API key, kept only in browser local storage
 * (functional-spec.md FRU-8 to FRU-10; security-design.md SD1).
 *
 * read() is called only by PriceServiceAdapter.fetchSeries and SettingsView.open.
 * Everything else asks has() or stamp(). The key is never logged or put in any message.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_NAME = 'apiKey';
  const VERSION = 1;

  const MESSAGES = Object.freeze({
    SAVED: 'Saved.',
    EMPTY: 'Enter your API key before saving.',
    INVALID:
      'The key can only contain letters, numbers and standard symbols. ' +
      'Check that it was copied without extra characters.',
    CLEARED: 'Key cleared.',
    NOT_SAVED: "The browser's storage is full, so the key could not be saved.",
  });

  // A key is visible ASCII only, "!" to "~" (review R-02): no spaces, smart quotes or
  // non-breaking spaces, which would otherwise end up in the request header.
  const VISIBLE_ASCII = /^[\x21-\x7E]+$/;

  function createApiKeyStore(options) {
    const opts = options || {};
    const storage = opts.storage;
    if (!storage) throw new Error('ApiKeyStore needs a storage wrapper');
    const now = opts.now || (() => Date.now());

    /** The stored entry with its trimmed key, or null. Validated on read (NFR6.7). */
    function entry() {
      const stored = storage.readJson(STORAGE_NAME);
      if (stored.status !== 'ok') return null;
      const value = stored.value;
      if (!value || typeof value !== 'object' || value.version !== VERSION) return null;
      if (typeof value.value !== 'string') return null;
      const key = value.value.trim();
      if (!VISIBLE_ASCII.test(key)) return null;
      return { key, savedAt: typeof value.savedAt === 'string' ? value.savedAt : null };
    }

    /** The stored key, or null. */
    function read() {
      const found = entry();
      return found ? found.key : null;
    }

    function has() {
      return entry() !== null;
    }

    /**
     * When the stored key was saved, or null (review R-03). Lets AnalysisRun tell a
     * changed key from the same one without reading the key (SD1).
     */
    function stamp() {
      const found = entry();
      return found ? found.savedAt : null;
    }

    /** FRU-8: trimmed; an empty key or one with a non-visible-ASCII character is refused. */
    function save(text) {
      const key = String(text === null || text === undefined ? '' : text).trim();
      if (key === '') return { ok: false, message: MESSAGES.EMPTY, code: 'empty' };
      if (!VISIBLE_ASCII.test(key)) {
        return { ok: false, message: MESSAGES.INVALID, code: 'invalid' };
      }
      const written = storage.writeJson(STORAGE_NAME, {
        version: VERSION,
        value: key,
        savedAt: new Date(now()).toISOString(),
      });
      if (!written.ok) return { ok: false, message: MESSAGES.NOT_SAVED, code: 'not-saved' };
      return { ok: true, message: MESSAGES.SAVED };
    }

    /** FRU-9. */
    function clear() {
      storage.remove(STORAGE_NAME);
      return { ok: true, message: MESSAGES.CLEARED };
    }

    return { read, has, stamp, save, clear };
  }

  return {
    ApiKeyStore: { create: createApiKeyStore },
    createApiKeyStore,
    API_KEY_MESSAGES: MESSAGES,
  };
});
