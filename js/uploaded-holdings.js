/*
 * UploadedHoldings: holdings CSV files the person picks in the page.
 *
 * The file is read in the browser (File.text()); it is never sent anywhere. Only its
 * symbols join the holdings, and from there only the symbols go to the price service.
 * The rules match scripts/make_web_holdings.py: the first CSV column holds the symbol;
 * blank lines and a "ticker" or "symbol" header are skipped; symbols are trimmed,
 * upper-cased, de-duplicated, and anything that is not a valid symbol is left out.
 *
 * Each uploaded file keeps its name and symbol list under portfolioAnalyzer.uploadedHoldings
 * so its table is back after a reload. Uploading a file with the same name again
 * replaces that file's list. File content is untrusted text: it is only ever matched
 * against the symbol pattern and shown with textContent.
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  const STORAGE_NAME = 'uploadedHoldings';
  const VERSION = 1;
  const MAX_BYTES = 1024 * 1024;
  const MAX_NAME_LENGTH = 200;
  const HEADER_WORDS = new Set(['TICKER', 'SYMBOL']);

  /** The first field of every CSV record, with RFC 4180 quoting and a leading BOM handled. */
  function firstColumn(text) {
    const s = String(text).charCodeAt(0) === 0xfeff ? String(text).slice(1) : String(text);
    const out = [];
    let field = '';
    let column = 0;
    let inQuotes = false;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (inQuotes) {
        if (ch === '"' && s[i + 1] === '"') {
          if (column === 0) field += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else if (column === 0) {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        column += 1;
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i += 1;
        out.push(field);
        field = '';
        column = 0;
      } else if (column === 0) {
        field += ch;
      }
    }
    if (field !== '' || column > 0) out.push(field);
    return out;
  }

  /** Returns { symbols, invalid } from CSV text, symbols in file order. */
  function parseHoldingsCsv(text, normalise, isValid) {
    const symbols = [];
    const invalid = [];
    for (const raw of firstColumn(text)) {
      const symbol = normalise(raw);
      if (symbol === '' || HEADER_WORDS.has(symbol)) continue;
      if (!isValid(symbol)) invalid.push(raw.trim());
      else if (!symbols.includes(symbol)) symbols.push(symbol);
    }
    return { symbols, invalid };
  }

  /** options: { storage, normalise, isValid } */
  function createUploadedHoldings(options) {
    const opts = options || {};
    const storage = opts.storage;
    const normalise = opts.normalise || deps.normaliseSymbol;
    const isValid = opts.isValid || deps.isValidSymbol;
    if (!storage || typeof normalise !== 'function' || typeof isValid !== 'function') {
      throw new Error('UploadedHoldings needs storage, normalise and isValid');
    }

    /** [{ name, symbols }] in upload order; anything unreadable is left out. */
    function load() {
      const stored = storage.readJson(STORAGE_NAME);
      const value = stored.status === 'ok' ? stored.value : null;
      if (!value || value.version !== VERSION || !Array.isArray(value.files)) return [];
      const groups = [];
      for (const file of value.files) {
        if (!file || typeof file.name !== 'string' || !Array.isArray(file.symbols)) continue;
        if (groups.some((g) => g.name === file.name)) continue;
        const symbols = [];
        for (const raw of file.symbols) {
          const symbol = normalise(raw);
          if (isValid(symbol) && !symbols.includes(symbol)) symbols.push(symbol);
        }
        groups.push({ name: file.name, symbols });
      }
      return groups;
    }

    /** Add or replace one file's list. Returns the storage write result. */
    function put(name, symbols) {
      const groups = load();
      const index = groups.findIndex((g) => g.name === name);
      const group = { name, symbols: symbols.slice() };
      if (index >= 0) groups[index] = group;
      else groups.push(group);
      return storage.writeJson(STORAGE_NAME, { version: VERSION, files: groups });
    }

    return { load, put };
  }

  /**
   * The tables to show: the holdings-data.js files, each replaced by an uploaded file of
   * the same name, then the other uploaded files in upload order.
   */
  function mergeGroups(fileGroups, uploadedGroups) {
    const uploaded = Array.isArray(uploadedGroups) ? uploadedGroups : [];
    const byName = new Map(uploaded.map((g) => [g.name, g]));
    const merged = (Array.isArray(fileGroups) ? fileGroups : []).map(
      (g) => byName.get(g.name) || g,
    );
    const names = new Set(merged.map((g) => g.name));
    for (const g of uploaded) if (!names.has(g.name)) merged.push(g);
    return merged;
  }

  function cleanName(name) {
    const text = String(name || '').trim() || 'Uploaded file';
    return text.length > MAX_NAME_LENGTH ? `${text.slice(0, MAX_NAME_LENGTH)}…` : text;
  }

  /**
   * Read the picked files and add their symbols.
   * options: { files (FileList or array of File), store (UploadedHoldings), run
   *   (AnalysisRun with addMany), normalise, isValid, maxBytes }
   * Resolves to [{ name, symbols, added, invalid, error }], one per file, never rejects.
   */
  async function importUploads(options) {
    const opts = options || {};
    const files = Array.from(opts.files || []);
    const { store, run } = opts;
    const normalise = opts.normalise || deps.normaliseSymbol;
    const isValid = opts.isValid || deps.isValidSymbol;
    const maxBytes = opts.maxBytes || MAX_BYTES;
    const results = [];
    for (const file of files) {
      const name = cleanName(file && file.name);
      const result = { name, symbols: [], added: [], invalid: [], error: null };
      results.push(result);
      if (!file || typeof file.text !== 'function') {
        result.error = 'could not be read';
        continue;
      }
      if (typeof file.size === 'number' && file.size > maxBytes) {
        result.error = 'is too large (over 1 MB)';
        continue;
      }
      let text;
      try {
        text = await file.text();
      } catch {
        result.error = 'could not be read';
        continue;
      }
      const parsed = parseHoldingsCsv(text, normalise, isValid);
      result.symbols = parsed.symbols;
      result.invalid = parsed.invalid;
      if (parsed.symbols.length === 0) {
        result.error = 'has no stock symbols in its first column';
        continue;
      }
      const saved = store.put(name, parsed.symbols);
      if (!saved.ok) {
        result.error = "could not be saved because the browser's storage is full";
        continue;
      }
      result.added = run.addMany(parsed.symbols).added;
    }
    return results;
  }

  function plural(count, one, many) {
    return `${count} ${count === 1 ? one : many}`;
  }

  /** One plain-text sentence per file for the status line. */
  function summaryText(results) {
    return results
      .map((r) => {
        if (r.error) return `${r.name} ${r.error}.`;
        let text = `${r.name}: ${plural(r.symbols.length, 'symbol', 'symbols')}, ${r.added.length} new.`;
        if (r.invalid.length > 0) {
          const entries = plural(r.invalid.length, 'entry that is', 'entries that are');
          text += ` Skipped ${entries} not a stock symbol.`;
        }
        return text;
      })
      .join(' ');
  }

  return {
    UploadedHoldings: { create: createUploadedHoldings },
    createUploadedHoldings,
    parseHoldingsCsv,
    firstColumn,
    mergeGroups,
    importUploads,
    summaryText,
    UPLOADED_HOLDINGS_STORAGE_NAME: STORAGE_NAME,
    UPLOAD_MAX_BYTES: MAX_BYTES,
  };
});
