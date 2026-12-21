/*
 * SigmaCalculator (functional-spec.md FRU-26 to FRU-32; PD2).
 *
 * Pure maths with the terminal app's exact rules (src/portfolio_analyzer/sigma.py):
 * the window is the last 50 closes, today's included; the average is their mean;
 * sigma is the sample standard deviation (n - 1); the distance is
 * (latest close - average) / sigma, and 0 when sigma is exactly 0. The percent from
 * average is (latest close - average) / average * 100 (the average is always > 0 because
 * every close is). No I/O, no clock, no DOM.
 *
 * Sums use numpy's pairwise summation order (8 running partial sums, then combined in
 * pairs), so for the same closes the average, sigma and distance are bit-for-bit what
 * numpy computes. A plain left-to-right sum can differ in the last bit, which moves the
 * distance of a near-flat series by a large amount.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const WINDOW = 50;
  const MIN_CLOSES = WINDOW + 1;

  const REASONS = Object.freeze({
    NOT_ENOUGH_HISTORY: 'not enough price history',
    UNREADABLE: 'price data could not be read',
  });

  const TIER_CODES = Object.freeze([
    'ABOVE_3',
    'ABOVE_2',
    'ABOVE_1',
    'NORMAL',
    'BELOW_1',
    'BELOW_2',
    'BELOW_3',
  ]);

  const TIERS = Object.freeze({
    ABOVE_3: Object.freeze({ code: 'ABOVE_3', label: '3 sigma above', mark: '▲▲▲' }),
    ABOVE_2: Object.freeze({ code: 'ABOVE_2', label: '2 sigma above', mark: '▲▲' }),
    ABOVE_1: Object.freeze({ code: 'ABOVE_1', label: '1 sigma above', mark: '▲' }),
    NORMAL: Object.freeze({ code: 'NORMAL', label: 'Normal', mark: '●' }),
    BELOW_1: Object.freeze({ code: 'BELOW_1', label: '1 sigma below', mark: '▼' }),
    BELOW_2: Object.freeze({ code: 'BELOW_2', label: '2 sigma below', mark: '▼▼' }),
    BELOW_3: Object.freeze({ code: 'BELOW_3', label: '3 sigma below', mark: '▼▼▼' }),
  });

  /** numpy's pairwise sum for float64 (numpy/_core/src/umath/loops_utils.h.src). */
  function pairwiseSum(values, start, count) {
    if (count < 8) {
      let sum = -0;
      for (let i = 0; i < count; i += 1) sum += values[start + i];
      return sum;
    }
    if (count <= 128) {
      const r = [];
      for (let j = 0; j < 8; j += 1) r.push(values[start + j]);
      const blockEnd = count - (count % 8);
      let i = 8;
      for (; i < blockEnd; i += 8) {
        for (let j = 0; j < 8; j += 1) r[j] += values[start + i + j];
      }
      let sum = r[0] + r[1] + (r[2] + r[3]) + (r[4] + r[5] + (r[6] + r[7]));
      for (; i < count; i += 1) sum += values[start + i];
      return sum;
    }
    let half = Math.floor(count / 2);
    half -= half % 8;
    return pairwiseSum(values, start, half) + pairwiseSum(values, start + half, count - half);
  }

  function isGoodClose(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }

  /** Map an unrounded distance to its tier code (FRU-30). */
  function classifyTier(distance) {
    if (distance >= 3) return 'ABOVE_3';
    if (distance >= 2) return 'ABOVE_2';
    if (distance >= 1) return 'ABOVE_1';
    if (distance > -1) return 'NORMAL';
    if (distance > -2) return 'BELOW_1';
    if (distance > -3) return 'BELOW_2';
    return 'BELOW_3';
  }

  /**
   * Compute one row from a series of adjusted closes, oldest first.
   * Returns { ok: true, row } or { ok: false, reason }.
   */
  function computeSigma(closes, symbol, asOf) {
    if (!Array.isArray(closes) || closes.length < MIN_CLOSES) {
      return { ok: false, reason: REASONS.NOT_ENOUGH_HISTORY };
    }
    const window = closes.slice(closes.length - WINDOW);
    if (!window.every(isGoodClose)) {
      return { ok: false, reason: REASONS.UNREADABLE };
    }
    const latest = window[WINDOW - 1];
    // Pass 1: the mean. Pass 2: squared deviations from that mean (as np.std does).
    const average = pairwiseSum(window, 0, WINDOW) / WINDOW;
    const squares = window.map((value) => {
      const deviation = value - average;
      return deviation * deviation;
    });
    const sigma = Math.sqrt(pairwiseSum(squares, 0, WINDOW) / (WINDOW - 1));
    const sigmaDistance = sigma === 0 ? 0 : (latest - average) / sigma;
    const percentFromAverage = ((latest - average) / average) * 100;
    return {
      ok: true,
      row: {
        symbol,
        asOf,
        close: latest,
        average,
        percentFromAverage,
        sigma,
        sigmaDistance,
        tier: classifyTier(sigmaDistance),
      },
    };
  }

  function compareCodePoints(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  /** Distance highest first; ties by symbol in code-point order (FRU-31). */
  function sortRows(rows) {
    return rows
      .slice()
      .sort((a, b) => b.sigmaDistance - a.sigmaDistance || compareCodePoints(a.symbol, b.symbol));
  }

  return {
    SigmaCalculator: { computeSigma, classifyTier, sortRows },
    computeSigma,
    classifyTier,
    sortRows,
    compareCodePoints,
    REASONS,
    TIERS,
    TIER_CODES,
    WINDOW,
  };
});
