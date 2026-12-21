/*
 * KeptPrices: same-day reuse of fetched prices, wrapping PriceServiceAdapter
 * (functional-spec.md FRU-17 to FRU-19; performance-design.md PD3). Mirrors the
 * terminal app's CachingPriceProvider (src/portfolio_analyzer/market_data/cache.py).
 *
 * Each success is kept under portfolioAnalyzer.kept.<SYMBOL> as
 *   { version: 1, symbol, marketDate, fetchedAt, dates, closes }
 * and reused for the rest of that New York calendar date. A failure is never kept.
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  const PREFIX = 'kept.';
  const VERSION = 1;
  const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

  function round6(value) {
    return value === null ? null : Math.round(value * 1e6) / 1e6;
  }

  function isStoredClose(value) {
    return value === null || (typeof value === 'number' && Number.isFinite(value) && value > 0);
  }

  /** FRU-18: the FRU-13 checks again, on read. Returns a series or null. */
  function validEntry(value, symbol, today) {
    if (!value || typeof value !== 'object' || value.version !== VERSION) return null;
    if (value.symbol !== symbol || value.marketDate !== today) return null;
    const { dates, closes } = value;
    if (!Array.isArray(dates) || !Array.isArray(closes)) return null;
    if (dates.length === 0 || dates.length !== closes.length) return null;
    for (let i = 0; i < dates.length; i += 1) {
      if (typeof dates[i] !== 'string' || !DATE_PATTERN.test(dates[i])) return null;
      if (i > 0 && !(dates[i] > dates[i - 1])) return null;
      if (!isStoredClose(closes[i])) return null;
    }
    return {
      symbol,
      dates: dates.slice(),
      closes: closes.slice(),
      asOf: dates[dates.length - 1],
    };
  }

  /**
   * options:
   *   storage       storage wrapper (createStorage)
   *   priceService  PriceServiceAdapter ({ fetchSeries })
   *   now           () => ms since epoch (the injected clock)
   *   newYorkDate   (ms) => 'YYYY-MM-DD' (from price-service.js)
   */
  function createKeptPrices(options) {
    const opts = options || {};
    const storage = opts.storage;
    const priceService = opts.priceService;
    const newYorkDate = opts.newYorkDate || deps.newYorkDate;
    if (!storage) throw new Error('KeptPrices needs a storage wrapper');
    if (!priceService || typeof priceService.fetchSeries !== 'function') {
      throw new Error('KeptPrices needs a priceService');
    }
    if (typeof newYorkDate !== 'function') throw new Error('KeptPrices needs newYorkDate');
    const now = opts.now || (() => Date.now());

    function today() {
      return newYorkDate(now());
    }

    /** The usable kept series for today, or null. A bad or stale entry is deleted. */
    function peek(symbol) {
      const stored = storage.readJson(PREFIX + symbol);
      if (stored.status === 'missing') return null;
      const series = stored.status === 'ok' ? validEntry(stored.value, symbol, today()) : null;
      if (!series) storage.remove(PREFIX + symbol);
      return series;
    }

    /** FRU-19: delete entries from an older date, unreadable ones and unlisted symbols. */
    function cleanUp(listedSymbols) {
      const listed = new Set(listedSymbols);
      const date = today();
      for (const name of storage.names(PREFIX)) {
        const symbol = name.slice(PREFIX.length);
        const stored = storage.readJson(name);
        const keep =
          listed.has(symbol) && stored.status === 'ok' && validEntry(stored.value, symbol, date);
        if (!keep) storage.remove(name);
      }
    }

    function keep(series, fetchedAtMs) {
      return storage.writeJson(PREFIX + series.symbol, {
        version: VERSION,
        symbol: series.symbol,
        marketDate: newYorkDate(fetchedAtMs),
        fetchedAt: new Date(fetchedAtMs).toISOString(),
        dates: series.dates.slice(),
        closes: series.closes.map(round6),
      });
    }

    /**
     * Resolves to { ok: true, series, fromKept, kept } or the adapter's failure.
     * kept is false when the write failed (storage full); the series is still returned.
     */
    async function get(symbol) {
      const reused = peek(symbol);
      if (reused) return { ok: true, series: reused, fromKept: true, kept: true };
      const outcome = await priceService.fetchSeries(symbol);
      if (!outcome.ok) return outcome;
      const written = keep(outcome.series, now());
      return { ok: true, series: outcome.series, fromKept: false, kept: written.ok };
    }

    function forget(symbol) {
      storage.remove(PREFIX + symbol);
    }

    return { peek, get, cleanUp, forget, today };
  }

  return { KeptPrices: { create: createKeptPrices }, createKeptPrices };
});
