/*
 * PriceServiceAdapter for Tiingo end-of-day prices (functional-spec.md FRU-11 to FRU-16;
 * security-design.md SD1, SD4).
 *
 * The one place that talks to the price service. For one symbol it returns either
 *   { ok: true, series: { symbol, dates, closes, asOf } }
 * or
 *   { ok: false, symbol, reason }
 * with one of the fixed reasons. It never throws, and it never puts the key anywhere
 * except the Authorization request header: not in the address, an error, or a log.
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  const BASE = 'https://api.tiingo.com';
  const TIMEOUT_MS = 15000;
  const HISTORY_DAYS = 120;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const REASONS = Object.freeze({
    UNKNOWN_SYMBOL: 'unknown symbol',
    LIMIT_REACHED: 'request limit reached',
    NO_RESPONSE: 'no response from the price service',
    KEY_NOT_ACCEPTED: 'key not accepted',
    UNREADABLE: 'price data could not be read',
    NO_NETWORK: 'no network',
    WAITING_FOR_KEY: 'waiting for an API key',
  });

  // Tiingo's limit messages ("You have run over your hourly request allocation", "... your
  // 500 symbol look up for this month") name the hourly, daily or monthly request or
  // unique-symbol allocation, or say a limit was exceeded or reached (FRU-14).
  const LIMIT_TEXT =
    /(hourly|daily|monthly)\b[^.]*\b(allocation|limit)|unique[- ]symbol|symbol look ?up|\brun over your\b|(allocation|limit)\b[^.]*\b(exceeded|reached)|\bexceeded\b[^.]*\b(allocation|limit)/i;

  const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

  const NEW_YORK_FORMAT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  /** The New York calendar date of an instant (ms since epoch), as YYYY-MM-DD (FRU-17). */
  function newYorkDate(instantMs) {
    const parts = {};
    for (const part of NEW_YORK_FORMAT.formatToParts(new Date(instantMs))) {
      parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  /** YYYY-MM-DD minus a number of calendar days. */
  function minusDays(isoDate, days) {
    const ms = Date.parse(`${isoDate}T00:00:00Z`) - days * DAY_MS;
    return new Date(ms).toISOString().slice(0, 10);
  }

  /** Tiingo's form of a symbol: lower case, every "." as "-" (FRU-12; BRK.B -> brk-b). */
  function tiingoSymbol(symbol) {
    return String(symbol).toLowerCase().split('.').join('-');
  }

  function buildUrl(symbol, startDate, base = BASE) {
    const segment = encodeURIComponent(tiingoSymbol(symbol));
    return `${base}/tiingo/daily/${segment}/prices?startDate=${startDate}`;
  }

  /**
   * Where the page sends price requests. Opened from disk (file:), it calls Tiingo
   * directly: Tiingo's CORS answer allows the "null" origin a file page has. Served over
   * HTTPS (the CloudFront site in infra/), it calls its own origin, which forwards
   * /tiingo/daily/* to api.tiingo.com, because Tiingo refuses CORS for other origins.
   */
  function priceServiceBase(location) {
    if (location && location.protocol === 'https:' && typeof location.origin === 'string') {
      return location.origin;
    }
    return BASE;
  }

  function isGoodClose(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  /** FRU-13: a JSON array of {date, adjClose}, sorted ascending, dates unique. */
  function parseSeries(symbol, payload) {
    if (!Array.isArray(payload)) return { ok: false, symbol, reason: REASONS.UNREADABLE };
    if (payload.length === 0) return { ok: false, symbol, reason: REASONS.UNKNOWN_SYMBOL };
    const points = [];
    for (const item of payload) {
      if (item === null || typeof item !== 'object') {
        return { ok: false, symbol, reason: REASONS.UNREADABLE };
      }
      const date = typeof item.date === 'string' ? item.date.slice(0, 10) : '';
      if (!DATE_PREFIX.test(date)) return { ok: false, symbol, reason: REASONS.UNREADABLE };
      // A bad close is kept as null and judged later, only inside the 50-close window.
      points.push({ date, close: isGoodClose(item.adjClose) ? item.adjClose : null });
    }
    points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (let i = 1; i < points.length; i += 1) {
      if (points[i].date === points[i - 1].date) {
        return { ok: false, symbol, reason: REASONS.UNREADABLE };
      }
    }
    const dates = points.map((p) => p.date);
    return {
      ok: true,
      series: { symbol, dates, closes: points.map((p) => p.close), asOf: dates[dates.length - 1] },
    };
  }

  function defaultIsOnline() {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * options:
   *   keyStore       { read() } - ApiKeyStore; read only inside fetchSeries (SD1)
   *   isRequestable  (symbol) => boolean - Holdings rule FRU-2a (required)
   *   fetchImpl      fetch stand-in; defaults to the browser fetch
   *   now            () => ms since epoch; defaults to Date.now
   *   timeoutSignal  () => AbortSignal; defaults to AbortSignal.timeout(15000)
   *   isOnline       () => boolean; defaults to navigator.onLine
   *   minIntervalMs  spacing between request starts; 0 for Tiingo (FRU-15)
   *   sleep          (ms) => Promise; used only when minIntervalMs > 0
   *   baseUrl        origin for requests; defaults to https://api.tiingo.com
   */
  function createPriceService(options) {
    const opts = options || {};
    const keyStore = opts.keyStore;
    const isRequestable = opts.isRequestable || (deps.Holdings && deps.Holdings.isRequestable);
    if (!keyStore || typeof keyStore.read !== 'function') {
      throw new Error('PriceServiceAdapter needs a keyStore with read()');
    }
    if (typeof isRequestable !== 'function') {
      throw new Error('PriceServiceAdapter needs isRequestable');
    }
    const fetchImpl = opts.fetchImpl || ((url, init) => globalThis.fetch(url, init));
    const now = opts.now || (() => Date.now());
    const timeoutSignal = opts.timeoutSignal || (() => AbortSignal.timeout(TIMEOUT_MS));
    const isOnline = opts.isOnline || defaultIsOnline;
    const minIntervalMs = Number.isFinite(opts.minIntervalMs) ? opts.minIntervalMs : 0;
    const sleep = opts.sleep || defaultSleep;
    const baseUrl = typeof opts.baseUrl === 'string' && opts.baseUrl ? opts.baseUrl : BASE;
    let lastStart = null;

    async function pace() {
      if (minIntervalMs <= 0 || lastStart === null) return;
      const wait = lastStart + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
    }

    function classifyRejection(symbol, error) {
      const name = error && error.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        return { ok: false, symbol, reason: REASONS.NO_RESPONSE };
      }
      // A network failure, a refused redirect (redirect: 'error') or a CORS refusal.
      const reason = isOnline() ? REASONS.NO_RESPONSE : REASONS.NO_NETWORK;
      return { ok: false, symbol, reason };
    }

    async function fetchSeries(symbol) {
      try {
        if (!isRequestable(symbol)) return { ok: false, symbol, reason: REASONS.UNKNOWN_SYMBOL };
        const key = keyStore.read();
        if (!key) return { ok: false, symbol, reason: REASONS.WAITING_FOR_KEY };
        await pace();
        lastStart = now();
        const startDate = minusDays(newYorkDate(lastStart), HISTORY_DAYS);
        let response;
        let text;
        try {
          response = await fetchImpl(buildUrl(symbol, startDate, baseUrl), {
            method: 'GET',
            headers: { Authorization: `Token ${key}`, Accept: 'application/json' },
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'error',
            cache: 'no-store',
            signal: timeoutSignal(),
          });
          if (response.status === 401 || response.status === 403) {
            return { ok: false, symbol, reason: REASONS.KEY_NOT_ACCEPTED };
          }
          if (response.status === 404) return { ok: false, symbol, reason: REASONS.UNKNOWN_SYMBOL };
          if (response.status === 429) return { ok: false, symbol, reason: REASONS.LIMIT_REACHED };
          // The body is read only to parse prices or match limit text; never shown or logged.
          text = await response.text();
        } catch (error) {
          return classifyRejection(symbol, error);
        }
        let payload = null;
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
        if (response.ok && Array.isArray(payload)) return parseSeries(symbol, payload);
        if (LIMIT_TEXT.test(String(text))) {
          return { ok: false, symbol, reason: REASONS.LIMIT_REACHED };
        }
        return { ok: false, symbol, reason: REASONS.UNREADABLE };
      } catch {
        return { ok: false, symbol, reason: REASONS.UNREADABLE };
      }
    }

    return { fetchSeries, minIntervalMs };
  }

  return {
    PriceServiceAdapter: { create: createPriceService },
    createPriceService,
    newYorkDate,
    minusDays,
    tiingoSymbol,
    buildUrl,
    priceServiceBase,
    parseSeries,
    PRICE_REASONS: REASONS,
    LIMIT_TEXT,
    TIMEOUT_MS,
    HISTORY_DAYS,
    TIINGO_BASE: BASE,
  };
});
