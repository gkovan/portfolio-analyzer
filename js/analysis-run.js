/*
 * AnalysisRun: the page-load and add/remove sequence, and the one state the main page
 * shows (functional-spec.md W1-W4, FRU-20 to FRU-25, S1, S2; performance-design.md PD1).
 *
 * It never touches the DOM. Views subscribe to the state; every change, including add
 * and remove, is published synchronously before any await (NFR5.1).
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  // The eight could-not-price reasons (functional-spec.md "Reason list").
  const REASONS = Object.freeze({
    UNKNOWN_SYMBOL: 'unknown symbol',
    LIMIT_REACHED: 'request limit reached',
    NO_RESPONSE: 'no response from the price service',
    NOT_ENOUGH_HISTORY: 'not enough price history',
    UNREADABLE: 'price data could not be read',
    NO_NETWORK: 'no network',
    WAITING_FOR_KEY: 'waiting for an API key',
    KEY_NOT_ACCEPTED: 'key not accepted',
  });

  // Reasons after which no more requests are sent in this load (FRU-20, FRU-21).
  const STOP_REASONS = new Set([
    REASONS.KEY_NOT_ACCEPTED,
    REASONS.LIMIT_REACHED,
    REASONS.WAITING_FOR_KEY,
  ]);

  // Page notices, in the order they stack (interaction-spec.md Notice Banner).
  const NOTICE_ORDER = ['no-key', 'key-not-accepted', 'offline', 'unreadable', 'storage-full'];
  const DISMISSIBLE = new Set(['unreadable', 'storage-full']);

  function compareCodePoints(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  /**
   * options:
   *   holdings       Holdings instance (load, list, has, add, remove)
   *   keys           ApiKeyStore (only has() and stamp() are used here)
   *   kept           KeptPrices instance (cleanUp, peek, get, forget)
   *   calculator     { computeSigma, sortRows } (SigmaCalculator)
   *   isRequestable  Holdings rule FRU-2a
   */
  function createAnalysisRun(options) {
    const opts = options || {};
    const { holdings, keys, kept } = opts;
    const calculator = opts.calculator || deps.SigmaCalculator;
    const isRequestable = opts.isRequestable || (deps.Holdings && deps.Holdings.isRequestable);
    if (!holdings || !keys || !kept || !calculator || typeof isRequestable !== 'function') {
      throw new Error('AnalysisRun needs holdings, keys, kept, calculator and isRequestable');
    }

    const listeners = new Set();
    const entries = new Map(); // symbol -> { status: 'pending'|'row'|'unpriced', row?, reason? }
    let queue = [];
    let running = false;
    let idle = Promise.resolve();
    let started = false;
    let inFlight = null;
    const removedInFlight = new Set();
    let stopReason = null;
    let rejectedStamp = null; // keys.stamp() when the load stopped on "key not accepted"
    let keyNotice = null; // 'no-key' | 'key-not-accepted' | null
    const flags = { offline: false, unreadable: false, 'storage-full': false };
    let progress = { done: 0, total: 0 };
    let loadFlags = { firstFailureSeen: false, storageFullRaised: false };
    let addError = null;

    function snapshot() {
      const rows = [];
      const unpriced = [];
      const pending = [];
      for (const [symbol, entry] of entries) {
        if (entry.status === 'row') rows.push(entry.row);
        else if (entry.status === 'unpriced') unpriced.push({ symbol, reason: entry.reason });
        else pending.push(symbol);
      }
      const sortedRows = calculator.sortRows(rows);
      unpriced.sort((a, b) => compareCodePoints(a.symbol, b.symbol));
      pending.sort(compareCodePoints);
      const dates = new Set(sortedRows.map((r) => r.asOf));
      const notices = NOTICE_ORDER.filter((id) => id === keyNotice || flags[id] === true).map(
        (id) => ({ id, dismissible: DISMISSIBLE.has(id) }),
      );
      const symbols = holdings.list();
      return {
        symbols,
        empty: symbols.length === 0,
        rows: sortedRows,
        pending,
        unpriced,
        loading: running,
        progress: { done: progress.done, total: progress.total },
        notices,
        pricesAsOf: dates.size === 1 ? sortedRows[0].asOf : null,
        showDates: dates.size > 1,
        addError,
      };
    }

    function publish() {
      const state = snapshot();
      for (const listener of Array.from(listeners)) listener(state);
    }

    function subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    }

    function setRow(symbol, series) {
      const calc = calculator.computeSigma(series.closes, symbol, series.asOf);
      if (calc.ok) entries.set(symbol, { status: 'row', row: calc.row });
      else entries.set(symbol, { status: 'unpriced', reason: calc.reason });
    }

    function setUnpriced(symbol, reason) {
      entries.set(symbol, { status: 'unpriced', reason });
    }

    function enqueue(symbol) {
      entries.set(symbol, { status: 'pending' });
      if (!queue.includes(symbol)) {
        queue.push(symbol);
        if (running) progress.total += 1;
      }
    }

    function noteKeyReason(reason) {
      if (reason === REASONS.KEY_NOT_ACCEPTED) keyNotice = 'key-not-accepted';
      else if (reason === REASONS.WAITING_FOR_KEY && keyNotice === null) keyNotice = 'no-key';
    }

    /** FRU-20: mark every symbol still waiting with the stop reason; send nothing more. */
    function stop(reason) {
      stopReason = reason;
      if (reason === REASONS.KEY_NOT_ACCEPTED) rejectedStamp = keys.stamp(); // review R-03
      noteKeyReason(reason);
      for (const symbol of queue) {
        const entry = entries.get(symbol);
        if (entry && entry.status === 'pending') setUnpriced(symbol, reason);
      }
      progress.total -= queue.length;
      queue = [];
    }

    function handleOutcome(symbol, outcome) {
      if (outcome.ok) {
        if (outcome.kept === false && !loadFlags.storageFullRaised) {
          loadFlags.storageFullRaised = true;
          flags['storage-full'] = true; // FRU-19: once per load
        }
        setRow(symbol, outcome.series);
        return;
      }
      if (!loadFlags.firstFailureSeen) {
        loadFlags.firstFailureSeen = true;
        if (outcome.reason === REASONS.NO_NETWORK) flags.offline = true; // FRU-22
      }
      setUnpriced(symbol, outcome.reason);
      if (STOP_REASONS.has(outcome.reason)) stop(outcome.reason);
    }

    /** W1 steps 5-7: fetch the queue one symbol at a time (FRU-15). */
    async function drain() {
      running = true;
      progress = { done: 0, total: queue.length };
      loadFlags = { firstFailureSeen: false, storageFullRaised: false };
      publish();
      try {
        while (queue.length > 0) {
          const symbol = queue.shift();
          const entry = entries.get(symbol);
          if (!entry || entry.status !== 'pending') {
            progress.total -= 1;
            continue;
          }
          if (stopReason) {
            setUnpriced(symbol, stopReason);
            progress.total -= 1;
            continue;
          }
          inFlight = symbol;
          let outcome;
          try {
            outcome = await kept.get(symbol);
          } catch {
            outcome = { ok: false, symbol, reason: REASONS.UNREADABLE };
          }
          inFlight = null;
          progress.done += 1;
          if (removedInFlight.has(symbol) || !holdings.has(symbol)) {
            // FRU-23: a late arrival for a removed symbol is ignored and leaves nothing kept.
            removedInFlight.delete(symbol);
            kept.forget(symbol);
          } else {
            handleOutcome(symbol, outcome);
          }
          publish();
        }
      } finally {
        running = false;
        inFlight = null;
        publish();
      }
    }

    function startDrain() {
      if (running || queue.length === 0) return idle;
      idle = drain();
      return idle;
    }

    /** W1: page load. Resolves when the load has finished. */
    function start() {
      if (started) return idle;
      started = true;
      const loaded = holdings.load();
      flags.unreadable = loaded.unreadable;
      kept.cleanUp(loaded.symbols);
      const hasKey = keys.has();
      if (!hasKey) keyNotice = 'no-key'; // FRU-21
      for (const symbol of loaded.symbols) {
        if (!isRequestable(symbol)) {
          setUnpriced(symbol, REASONS.UNKNOWN_SYMBOL);
          continue;
        }
        const series = kept.peek(symbol);
        if (series) setRow(symbol, series);
        else if (hasKey) enqueue(symbol);
        else setUnpriced(symbol, REASONS.WAITING_FOR_KEY);
      }
      publish(); // kept rows show before the first request (NFR5.3)
      return startDrain();
    }

    /** W2. Returns the Holdings result: { ok, symbol, message? }. */
    function add(text) {
      const result = holdings.add(text);
      if (!result.ok) {
        addError = result.message;
        publish();
        return result;
      }
      addError = null;
      admit(result.symbol);
      publish();
      startDrain();
      return result;
    }

    /**
     * Add several symbols at once (an uploaded holdings file). Symbols already held are
     * skipped quietly; the add field's error is left alone. One publish for the batch.
     * Returns { added, already, failed }.
     */
    function addMany(list) {
      const outcome = { added: [], already: [], failed: [] };
      for (const text of Array.isArray(list) ? list : []) {
        const result = holdings.add(text);
        if (result.ok) {
          admit(result.symbol);
          outcome.added.push(result.symbol);
        } else if (result.code === 'duplicate') outcome.already.push(result.symbol);
        else outcome.failed.push(result.symbol);
      }
      if (outcome.added.length > 0) {
        publish();
        startDrain();
      }
      return outcome;
    }

    /** Put a newly held symbol on the table: kept prices, unpriced, or the queue. */
    function admit(symbol) {
      removedInFlight.delete(symbol);
      const series = isRequestable(symbol) ? kept.peek(symbol) : null;
      if (!isRequestable(symbol)) setUnpriced(symbol, REASONS.UNKNOWN_SYMBOL);
      else if (series) setRow(symbol, series);
      else if (stopReason) setUnpriced(symbol, stopReason);
      else if (!keys.has()) {
        setUnpriced(symbol, REASONS.WAITING_FOR_KEY);
        noteKeyReason(REASONS.WAITING_FOR_KEY);
      } else enqueue(symbol);
    }

    /** W3, FRU-23: the symbol leaves the list, table and queue at once. */
    function remove(symbol) {
      const result = holdings.remove(symbol);
      if (!result.removed) return false;
      entries.delete(symbol);
      const index = queue.indexOf(symbol);
      if (index >= 0) {
        queue.splice(index, 1);
        if (running) progress.total -= 1;
      }
      if (inFlight === symbol) removedInFlight.add(symbol);
      kept.forget(symbol);
      publish();
      return true;
    }

    /**
     * W4 step 3, after Settings: with a key present, symbols waiting for a key are
     * queued again. Symbols whose key was not accepted are queued again, and that notice
     * clears, only when the key was saved again since (review R-03); the same key leaves
     * them as they are and sends nothing. "request limit reached" stays until the next
     * page load (PD1).
     */
    function recheckKey() {
      if (!keys.has()) return idle;
      const keyChanged = keys.stamp() !== rejectedStamp;
      if (keyNotice === 'no-key' || keyChanged) keyNotice = null;
      if (
        stopReason === REASONS.WAITING_FOR_KEY ||
        (stopReason === REASONS.KEY_NOT_ACCEPTED && keyChanged)
      ) {
        stopReason = null;
      }
      for (const symbol of holdings.list()) {
        const entry = entries.get(symbol);
        if (
          entry &&
          entry.status === 'unpriced' &&
          (entry.reason === REASONS.WAITING_FOR_KEY ||
            (entry.reason === REASONS.KEY_NOT_ACCEPTED && keyChanged))
        ) {
          enqueue(symbol);
        }
      }
      publish();
      return startDrain();
    }

    function dismissNotice(id) {
      if (!DISMISSIBLE.has(id) || !flags[id]) return;
      flags[id] = false;
      publish();
    }

    function clearAddError() {
      if (addError === null) return;
      addError = null;
      publish();
    }

    return {
      start,
      add,
      addMany,
      remove,
      recheckKey,
      dismissNotice,
      clearAddError,
      subscribe,
      getState: snapshot,
      whenIdle: () => idle,
    };
  }

  return {
    AnalysisRun: { create: createAnalysisRun },
    createAnalysisRun,
    RUN_REASONS: REASONS,
    NOTICE_ORDER,
  };
});
