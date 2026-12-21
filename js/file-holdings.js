/*
 * FileHoldings: adds the symbols from the holdings CSV files to the saved holdings at
 * page load.
 *
 * The page is opened from disk, so it cannot read the CSV files itself. Run
 *   .venv/bin/python scripts/make_web_holdings.py
 * to turn every holdings*.csv file in this folder into holdings-data.js (also
 * git-ignored), which index.html loads before this file. That script sets
 * PortfolioWeb.FILE_HOLDINGS = { sources: [...], symbols: [...] }.
 *
 * Only symbols that are new since the last import are added, so a file symbol you
 * remove in the page stays removed until it leaves the file and comes back. The
 * symbols from the last import are kept under portfolioAnalyzer.fileHoldings.
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  const STORAGE_NAME = 'fileHoldings';
  const VERSION = 1;

  function previousImport(storage) {
    const stored = storage.readJson(STORAGE_NAME);
    const value = stored.status === 'ok' ? stored.value : null;
    if (
      value &&
      typeof value === 'object' &&
      value.version === VERSION &&
      Array.isArray(value.symbols)
    ) {
      return new Set(value.symbols.filter((s) => typeof s === 'string'));
    }
    return new Set();
  }

  /**
   * options: { holdings, storage, data, normalise, isValid }
   *   data: PortfolioWeb.FILE_HOLDINGS, or undefined when holdings-data.js is missing.
   * Returns { added: [...], invalid: [...], failed: [...] }. Never throws.
   */
  function importFileHoldings(options) {
    const opts = options || {};
    const { holdings, storage, data } = opts;
    const normalise = opts.normalise || deps.normaliseSymbol;
    const isValid = opts.isValid || deps.isValidSymbol;
    const result = { added: [], invalid: [], failed: [] };
    if (typeof normalise !== 'function' || typeof isValid !== 'function') return result;
    if (!holdings || !storage || !data || !Array.isArray(data.symbols)) return result;

    const wanted = [];
    for (const raw of data.symbols) {
      const symbol = normalise(raw);
      if (!isValid(symbol)) result.invalid.push(String(raw));
      else if (!wanted.includes(symbol)) wanted.push(symbol);
    }

    const before = previousImport(storage);
    holdings.load();
    for (const symbol of wanted) {
      if (before.has(symbol) || holdings.has(symbol)) continue;
      const added = holdings.add(symbol);
      if (added.ok) result.added.push(symbol);
      else result.failed.push(symbol);
    }
    // Symbols that failed to save are left out, so the next load tries them again.
    const imported = wanted.filter((s) => !result.failed.includes(s));
    storage.writeJson(STORAGE_NAME, { version: VERSION, symbols: imported });
    return result;
  }

  /**
   * One group per holdings file, for one table each: [{ name, symbols }], in file order,
   * with each file's symbols normalised, valid and de-duplicated. Empty when the data has
   * no per-file lists (holdings-data.js missing or made by an older script).
   */
  function fileHoldingGroups(data, normalise, isValid) {
    if (!data || !Array.isArray(data.files)) return [];
    if (typeof normalise !== 'function' || typeof isValid !== 'function') return [];
    const groups = [];
    for (const file of data.files) {
      if (!file || typeof file.name !== 'string' || !Array.isArray(file.symbols)) continue;
      const symbols = [];
      for (const raw of file.symbols) {
        const symbol = normalise(raw);
        if (isValid(symbol) && !symbols.includes(symbol)) symbols.push(symbol);
      }
      groups.push({ name: file.name, symbols });
    }
    return groups;
  }

  return { importFileHoldings, fileHoldingGroups, FILE_HOLDINGS_STORAGE_NAME: STORAGE_NAME };
});
