/*
 * Holdings: the user's list of stock symbols (functional-spec.md FRU-1 to FRU-7, FRU-2a).
 *
 * Stored under portfolioAnalyzer.holdings as { version: 1, symbols: [...], savedAt }.
 * Never sees the API key.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_NAME = 'holdings';
  const VERSION = 1;
  // The terminal app's TICKER_PATTERN (src/portfolio_analyzer/models.py).
  const SYMBOL_PATTERN = /^[A-Z0-9.\-^=]{1,15}$/;

  const MESSAGES = Object.freeze({
    EMPTY: 'Type a stock symbol, for example AAPL.',
    FORMAT: "That doesn't look like a stock symbol.",
    duplicate: (symbol) => `${symbol} is already in your holdings.`,
    notSaved: (symbol) => `The browser's storage is full, so ${symbol} could not be saved.`,
  });

  /** FRU-1: trimmed and upper-cased. */
  function normalise(text) {
    return String(text === null || text === undefined ? '' : text)
      .trim()
      .toUpperCase();
  }

  function isValidSymbol(symbol) {
    return typeof symbol === 'string' && SYMBOL_PATTERN.test(symbol);
  }

  /** FRU-2a: dot-only symbols and symbols with ^ or = are listed but never requested. */
  function isRequestable(symbol) {
    return isValidSymbol(symbol) && !/^\.+$/.test(symbol) && !/[\^=]/.test(symbol);
  }

  /** FRU-2: empty, then format, then duplicate; the first failure wins. */
  function check(text, symbols) {
    const symbol = normalise(text);
    if (symbol === '') return { ok: false, symbol, message: MESSAGES.EMPTY, code: 'empty' };
    if (!SYMBOL_PATTERN.test(symbol)) {
      return { ok: false, symbol, message: MESSAGES.FORMAT, code: 'format' };
    }
    if (symbols.includes(symbol)) {
      return { ok: false, symbol, message: MESSAGES.duplicate(symbol), code: 'duplicate' };
    }
    return { ok: true, symbol };
  }

  /**
   * options: storage (from createStorage), now () => ms since epoch.
   */
  function createHoldings(options) {
    const opts = options || {};
    const storage = opts.storage;
    if (!storage) throw new Error('Holdings needs a storage wrapper');
    const now = opts.now || (() => Date.now());
    let symbols = [];

    function save(list) {
      return storage.writeJson(STORAGE_NAME, {
        version: VERSION,
        symbols: list.slice(),
        savedAt: new Date(now()).toISOString(),
      });
    }

    /**
     * FRU-6, FRU-7. Returns { symbols, unreadable, firstVisit }.
     * Never throws: a bad stored value gives an empty list and unreadable: true.
     */
    function load() {
      const stored = storage.readJson(STORAGE_NAME);
      if (stored.status === 'missing') {
        symbols = [];
        return { symbols: [], unreadable: false, firstVisit: true };
      }
      const value = stored.value;
      const usable =
        stored.status === 'ok' &&
        value !== null &&
        typeof value === 'object' &&
        value.version === VERSION &&
        Array.isArray(value.symbols) &&
        value.symbols.every((s) => typeof s === 'string');
      if (!usable) {
        symbols = [];
        return { symbols: [], unreadable: true, firstVisit: false };
      }
      const cleaned = [];
      for (const s of value.symbols) {
        if (isValidSymbol(s) && !cleaned.includes(s)) cleaned.push(s);
      }
      symbols = cleaned;
      const dropped = cleaned.length !== value.symbols.length;
      if (dropped) save(cleaned);
      return { symbols: cleaned.slice(), unreadable: dropped, firstVisit: false };
    }

    function list() {
      return symbols.slice();
    }

    function has(symbol) {
      return symbols.includes(symbol);
    }

    /** FRU-2 to FRU-5. Returns { ok: true, symbol } or { ok: false, symbol, message, code }. */
    function add(text) {
      const result = check(text, symbols);
      if (!result.ok) return result;
      const next = [...symbols, result.symbol];
      const written = save(next);
      if (!written.ok) {
        return {
          ok: false,
          symbol: result.symbol,
          message: MESSAGES.notSaved(result.symbol),
          code: 'not-saved',
        };
      }
      symbols = next;
      return { ok: true, symbol: result.symbol };
    }

    /** FRU-4: removal by exact symbol. Returns { removed, saved }. */
    function remove(symbol) {
      if (!symbols.includes(symbol)) return { removed: false, saved: true };
      symbols = symbols.filter((s) => s !== symbol);
      return { removed: true, saved: save(symbols).ok };
    }

    return { load, list, has, add, remove };
  }

  return {
    Holdings: { create: createHoldings, isRequestable, normalise, check },
    createHoldings,
    isRequestable,
    isValidSymbol,
    normaliseSymbol: normalise,
    checkSymbol: check,
    HOLDINGS_MESSAGES: MESSAGES,
    SYMBOL_PATTERN,
  };
});
