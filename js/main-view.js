/*
 * MainPageView: add form, analysis table, could-not-price list, status line and notices
 * (frontend-components.md; interaction-spec.md; mockups M1-M8).
 *
 * Two tabs show the same rows: "By account" (one table per holdings file) and "All
 * holdings" (one table, each symbol once, in the run's order: sigma distance highest
 * first).
 *
 * It renders AnalysisState and decides nothing (ADR-006). Rows are kept per symbol and
 * moved into their sorted place, so a focused Remove button keeps its focus while prices
 * arrive (NFR5). All text is plain text (FRU-34).
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  const MINUS = '−';
  const ANNOUNCE_EVERY = 5;

  /** FRU-33: 2 decimals. */
  function formatPrice(value) {
    return value.toFixed(2);
  }

  /** FRU-33: 1 decimal, always signed, with a true minus sign (+3.2, −2.4, +0.0). */
  function formatDistance(value) {
    const digits = Math.abs(value).toFixed(1);
    const sign = value < 0 && digits !== '0.0' ? MINUS : '+';
    return sign + digits;
  }

  /** 1 decimal, always signed, with a true minus sign and a percent sign (+15.8%, −2.6%). */
  function formatPercent(value) {
    return `${formatDistance(value)}%`;
  }

  function statusText(state) {
    if (state.loading) return `Loading prices... ${state.progress.done} of ${state.progress.total}`;
    if (state.rows.length === 0) return '';
    return state.pricesAsOf
      ? `Prices as of ${state.pricesAsOf} close`
      : 'Prices as of several dates';
  }

  const OTHER_HEADING = 'Other holdings';

  /**
   * The tables to show: one per holdings file, in file order, each with the file name as
   * its heading, then one for symbols in no file. With no files there is one table and
   * no heading. A symbol in two files is shown in both tables.
   * groups: [{ name, symbols }]. Returns [{ key, heading, has(symbol) }].
   */
  function tableDefinitions(groups) {
    const list = Array.isArray(groups) ? groups : [];
    const inFiles = new Set();
    const defs = list.map((group, index) => {
      const symbols = new Set(group.symbols);
      for (const s of symbols) inFiles.add(s);
      return { key: `file-${index}`, heading: String(group.name), has: (s) => symbols.has(s) };
    });
    defs.push({
      key: 'other',
      heading: list.length > 0 ? OTHER_HEADING : null,
      has: (s) => !inFiles.has(s),
    });
    return defs;
  }

  /**
   * options: { doc, run, kit (DisplayKit), tiers (TIERS), onOpenSettings(), groups, onUpload }
   *   groups: [{ name, symbols }], one per holdings file (optional).
   *   onUpload(files): reads picked CSV files; resolves to the status text to show
   *     (optional; without it the upload form is hidden).
   */
  function createMainView(options) {
    const opts = options || {};
    const doc = opts.doc;
    const run = opts.run;
    const kit = opts.kit || deps.DisplayKit;
    const tiers = opts.tiers || deps.TIERS;
    const onOpenSettings = opts.onOpenSettings || (() => {});
    const onUpload = typeof opts.onUpload === 'function' ? opts.onUpload : null;
    if (!doc || !run || !kit || !tiers) throw new Error('MainPageView needs doc, run, kit, tiers');

    const byId = (id) => doc.getElementById(id);
    const form = byId('add-form');
    const input = byId('symbol-input');
    const addError = byId('add-error');
    const notices = byId('notices');
    const statusLine = byId('status-line');
    const announcer = byId('announcer');
    const emptyMessage = byId('empty-message');
    const panels = {
      accounts: { tab: byId('tab-accounts'), box: byId('holdings-tables') },
      all: { tab: byId('tab-all'), box: byId('all-holdings') },
    };
    const TAB_ORDER = ['accounts', 'all'];
    const tableTemplate = byId('holdings-table-template');
    const tableHelp = byId('table-help');
    const uploadForm = byId('upload-form');
    const uploadInput = byId('upload-input');
    const uploadStatus = byId('upload-status');
    const ALL_DEF = {
      key: 'all',
      heading: null,
      label: 'All holdings',
      has: () => true,
      panel: 'all',
    };
    function buildDefs(groups) {
      return [...tableDefinitions(groups).map((def) => ({ ...def, panel: 'accounts' })), ALL_DEF];
    }
    let tableDefs = buildDefs(opts.groups);
    let activeTab = 'accounts';
    let lastState = null;
    const unpricedBox = byId('unpriced');
    const unpricedHeading = byId('unpriced-heading');
    const unpricedList = byId('unpriced-list');

    const tableNodes = new Map(); // table key -> { section, tbody, dateHeader }
    const rowNodes = new Map(); // table key + symbol -> { tr, cells, button }
    const unpricedNodes = new Map(); // symbol -> { li, text, button }
    const noticeNodes = new Map(); // id -> node
    let lastAnnouncedDone = -1;
    let wasLoading = false;
    let unsubscribe = null;

    function announce(text) {
      announcer.textContent = text;
    }

    function removeButton(symbol) {
      const button = kit.el(doc, 'button', {
        className: 'remove-button',
        text: 'Remove',
        attrs: {
          type: 'button',
          'aria-label': `Remove ${symbol}`,
          'data-symbol': symbol,
          'data-testid': `remove-${symbol}`,
        },
      });
      button.addEventListener('click', () => dialog.open(symbol, button));
      return button;
    }

    /** The Remove buttons a person can see: the open tab's tables, then the unpriced list. */
    function allRemoveButtons() {
      return Array.from(
        doc.querySelectorAll(
          '#holdings-tables .analysis-rows .remove-button, ' +
            '#all-holdings .analysis-rows .remove-button, #unpriced-list .remove-button',
        ),
      ).filter((b) => !b.closest('[role="tabpanel"][hidden]'));
    }

    function focusAfterRemove(symbol, opener) {
      const buttons = allRemoveButtons();
      const index = buttons.indexOf(opener);
      const others = buttons.filter((b) => b.getAttribute('data-symbol') !== symbol);
      let target = null;
      if (index >= 0) {
        const after = buttons.slice(index + 1).find((b) => b !== opener);
        const before = buttons.slice(0, index).reverse()[0];
        target = after || before || null;
      } else if (others.length > 0) {
        target = others[0];
      }
      const targetSymbol = target ? target.getAttribute('data-symbol') : null;
      run.remove(symbol);
      announce(`${symbol} removed.`);
      const next = targetSymbol
        ? allRemoveButtons().find((b) => b.getAttribute('data-symbol') === targetSymbol)
        : null;
      (next || input).focus();
    }

    const dialog = kit.createRemoveDialog(
      {
        dialog: byId('remove-dialog'),
        title: byId('remove-dialog-title'),
        cancel: byId('remove-cancel'),
        confirm: byId('remove-confirm'),
      },
      focusAfterRemove,
    );

    /**
     * A data cell. The class places it in the narrow-screen card layout and data-label is
     * the label shown beside the value there (css/styles.css). role="cell" keeps the table
     * meaning for screen readers when the narrow layout changes how cells are displayed.
     */
    function cell(part, label, numeric) {
      const attrs = { role: 'cell' };
      if (label) attrs['data-label'] = label;
      return kit.el(doc, 'td', { className: `cell-${part}${numeric ? ' num' : ''}`, attrs });
    }

    function makeRow(symbol) {
      const tr = kit.el(doc, 'tr', { attrs: { role: 'row' } });
      tr.setAttribute('data-symbol', symbol);
      const symbolCell = kit.el(doc, 'th', {
        className: 'cell-symbol',
        text: symbol,
        attrs: { scope: 'row', role: 'rowheader' },
      });
      const close = cell('close', 'Last close', true);
      const average = cell('average', '50-day avg', true);
      const percent = cell('percent', '% from avg', true);
      const distance = cell('distance', 'Sigma', true);
      const tier = cell('tier', null, false);
      const date = cell('date', 'Date', false);
      const action = cell('action', null, false);
      const button = removeButton(symbol);
      action.appendChild(button);
      for (const cell of [symbolCell, close, average, percent, distance, tier, date, action]) {
        tr.appendChild(cell);
      }
      return { tr, cells: { close, average, percent, distance, tier, date }, button, shown: null };
    }

    function fillRow(node, row, showDates) {
      const key = row
        ? `${row.close}|${row.average}|${row.sigmaDistance}|${row.tier}|${row.asOf}`
        : 'pending';
      if (node.shown !== key) {
        node.shown = key;
        const { cells } = node;
        cells.close.textContent = row ? formatPrice(row.close) : '…';
        cells.average.textContent = row ? formatPrice(row.average) : '…';
        cells.percent.textContent = row ? formatPercent(row.percentFromAverage) : '…';
        cells.distance.textContent = row ? formatDistance(row.sigmaDistance) : '…';
        cells.tier.replaceChildren(
          row
            ? kit.createTierBadge(doc, tiers[row.tier])
            : kit.el(doc, 'span', { className: 'loading', text: 'Loading…' }),
        );
        cells.date.textContent = row ? row.asOf : '';
      }
      node.cells.date.hidden = !showDates;
    }

    /** Put nodes into parent in the given order, keeping the focused element focused. */
    function placeInOrder(parent, nodes) {
      const active = doc.activeElement;
      nodes.forEach((node, i) => {
        if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
      });
      while (parent.children.length > nodes.length) parent.removeChild(parent.lastChild);
      if (active && active !== doc.activeElement && active.isConnected) {
        active.focus({ preventScroll: true });
      }
    }

    function tableNode(def, index) {
      let node = tableNodes.get(def.key);
      if (node) return node;
      const section = tableTemplate.content.firstElementChild.cloneNode(true);
      section.setAttribute('data-table', def.key);
      const heading = section.querySelector('.table-heading');
      const table = section.querySelector('table');
      if (def.heading === null) {
        heading.remove();
        table.setAttribute('aria-label', def.label || 'Holdings');
      } else {
        const headingId = `holdings-table-${index}-heading`;
        heading.id = headingId;
        heading.textContent = def.heading;
        section.setAttribute('aria-labelledby', headingId);
        table.setAttribute('aria-labelledby', headingId);
      }
      node = {
        section,
        tbody: section.querySelector('.analysis-rows'),
        dateHeader: section.querySelector('.date-header'),
      };
      tableNodes.set(def.key, node);
      panels[def.panel].box.appendChild(section);
      return node;
    }

    function renderTables(state) {
      const keep = new Set();
      let shown = 0;
      tableDefs.forEach((def, index) => {
        const node = tableNode(def, index);
        const wanted = [
          ...state.rows
            .filter((row) => def.has(row.symbol))
            .map((row) => ({ row, symbol: row.symbol })),
          ...state.pending.filter((s) => def.has(s)).map((symbol) => ({ row: null, symbol })),
        ];
        const ordered = wanted.map(({ symbol, row }) => {
          const key = `${def.key}\u0000${symbol}`;
          keep.add(key);
          let rowNode = rowNodes.get(key);
          if (!rowNode) {
            rowNode = makeRow(symbol);
            rowNodes.set(key, rowNode);
          }
          fillRow(rowNode, row, state.showDates);
          return rowNode.tr;
        });
        placeInOrder(node.tbody, ordered);
        node.section.hidden = wanted.length === 0;
        node.dateHeader.hidden = !state.showDates;
        if (wanted.length > 0 && def.panel === activeTab) shown += 1;
      });
      for (const key of Array.from(rowNodes.keys())) {
        if (!keep.has(key)) rowNodes.delete(key);
      }
      tableHelp.hidden = shown === 0;
    }

    function renderUnpriced(state) {
      const keep = new Set(state.unpriced.map((u) => u.symbol));
      for (const symbol of Array.from(unpricedNodes.keys())) {
        if (!keep.has(symbol)) unpricedNodes.delete(symbol);
      }
      const ordered = state.unpriced.map(({ symbol, reason }) => {
        let node = unpricedNodes.get(symbol);
        if (!node) {
          const li = kit.el(doc, 'li', { attrs: { 'data-symbol': symbol } });
          const text = kit.el(doc, 'span', { className: 'unpriced-text' });
          const button = removeButton(symbol);
          li.appendChild(text);
          li.appendChild(button);
          node = { li, text, button };
          unpricedNodes.set(symbol, node);
        }
        node.text.textContent = `${symbol} — ${reason}`;
        return node.li;
      });
      placeInOrder(unpricedList, ordered);
      unpricedHeading.textContent = `Could not price (${state.unpriced.length})`;
      unpricedBox.hidden = state.unpriced.length === 0;
    }

    function renderNotices(state) {
      const ids = state.notices.map((n) => n.id);
      for (const [id, node] of Array.from(noticeNodes)) {
        if (!ids.includes(id)) {
          node.remove();
          noticeNodes.delete(id);
        }
      }
      const ordered = ids.map((id) => {
        let node = noticeNodes.get(id);
        if (!node) {
          node = kit.createNotice(doc, id, {
            onOpenSettings,
            onDismiss: (noticeId) => run.dismissNotice(noticeId),
          });
          noticeNodes.set(id, node);
        }
        return node;
      });
      placeInOrder(notices, ordered);
    }

    function renderAddError(state) {
      if (state.addError) {
        addError.replaceChildren(
          kit.el(doc, 'span', {
            className: 'error-icon',
            text: '⚠',
            attrs: { 'aria-hidden': 'true' },
          }),
          kit.el(doc, 'span', { text: ` ${state.addError}` }),
        );
        addError.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', 'add-error');
      } else {
        addError.replaceChildren();
        addError.hidden = true;
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    }

    function renderStatus(state) {
      statusLine.textContent = statusText(state);
      const { done, total } = state.progress;
      if (state.loading) {
        if (!wasLoading) lastAnnouncedDone = -1;
        if (
          done > 0 &&
          done !== lastAnnouncedDone &&
          (done % ANNOUNCE_EVERY === 0 || done === total)
        ) {
          lastAnnouncedDone = done;
          announce(statusText(state));
        }
      } else if (wasLoading && state.rows.length > 0) {
        announce(statusText(state));
      }
      wasLoading = state.loading;
    }

    /** Replace the per-file tables (after an upload); the All holdings table is kept. */
    function setGroups(groups) {
      for (const def of tableDefs) {
        if (def.panel !== 'accounts') continue;
        const node = tableNodes.get(def.key);
        if (node) node.section.remove();
        tableNodes.delete(def.key);
        for (const key of Array.from(rowNodes.keys())) {
          if (key.startsWith(`${def.key}\u0000`)) rowNodes.delete(key);
        }
      }
      tableDefs = buildDefs(groups);
      if (lastState) renderTables(lastState);
    }

    function selectTab(name, moveFocus) {
      if (!panels[name]) return;
      activeTab = name;
      for (const [key, { tab, box }] of Object.entries(panels)) {
        const selected = key === name;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        box.hidden = !selected;
      }
      if (moveFocus) panels[name].tab.focus();
      if (lastState) renderTables(lastState);
    }

    for (const [name, { tab }] of Object.entries(panels)) {
      tab.addEventListener('click', () => selectTab(name, false));
      tab.addEventListener('keydown', (event) => {
        const index = TAB_ORDER.indexOf(name);
        const last = TAB_ORDER.length - 1;
        const moves = {
          ArrowRight: index === last ? 0 : index + 1,
          ArrowLeft: index === 0 ? last : index - 1,
          Home: 0,
          End: last,
        };
        if (!(event.key in moves)) return;
        event.preventDefault();
        selectTab(TAB_ORDER[moves[event.key]], true);
      });
    }

    function render(state) {
      lastState = state;
      renderNotices(state);
      renderAddError(state);
      emptyMessage.hidden = !state.empty;
      renderStatus(state);
      renderTables(state);
      renderUnpriced(state);
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const result = run.add(input.value);
      if (result.ok) {
        input.value = '';
        announce(`${result.symbol} added.`);
      }
      input.focus();
    });
    input.addEventListener('input', () => run.clearAddError());

    if (!onUpload) uploadForm.hidden = true;
    uploadForm.addEventListener('submit', (event) => event.preventDefault());
    uploadInput.addEventListener('change', () => {
      const files = Array.from(uploadInput.files || []);
      if (!onUpload || files.length === 0) return Promise.resolve();
      uploadStatus.textContent = `Reading ${files.length === 1 ? 'file' : 'files'}…`;
      return Promise.resolve()
        .then(() => onUpload(files))
        .then(
          (text) => {
            uploadStatus.textContent = String(text || '');
          },
          () => {
            uploadStatus.textContent = 'The file could not be read.';
          },
        )
        .finally(() => {
          // Clear the picker so the same file can be picked again after it changes.
          uploadInput.value = '';
        });
    });

    function mount() {
      if (!unsubscribe) unsubscribe = run.subscribe(render);
    }

    function unmount() {
      if (unsubscribe) unsubscribe();
      unsubscribe = null;
    }

    return {
      mount,
      unmount,
      render,
      dialog,
      selectTab: (name) => selectTab(name, false),
      setGroups,
      activeTab: () => activeTab,
      focusAddField: () => input.focus(),
    };
  }

  return {
    MainPageView: { create: createMainView },
    createMainView,
    formatPrice,
    formatDistance,
    formatPercent,
    statusText,
    tableDefinitions,
  };
});
