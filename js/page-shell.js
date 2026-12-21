/*
 * PageShell: page entry point; switches between the main view and Settings by the
 * address fragment (#settings), moves focus, and starts or re-checks AnalysisRun
 * (functional-spec.md W1 step 1, W4; interaction-spec.md Views and Navigation).
 *
 * The key is never put in the address: the only fragment used is "#settings".
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const TITLES = Object.freeze({
    main: { heading: 'Portfolio Analyzer', document: 'Portfolio Analyzer' },
    settings: {
      heading: 'Portfolio Analyzer — Settings',
      document: 'Settings — Portfolio Analyzer',
    },
  });

  /** options: { doc, win, run, mainView, settingsView } */
  function createPageShell(options) {
    const opts = options || {};
    const { doc, win, run, mainView, settingsView } = opts;
    if (!doc || !win || !run || !mainView || !settingsView) {
      throw new Error('PageShell needs doc, win, run, mainView and settingsView');
    }
    const byId = (id) => doc.getElementById(id);
    const heading = byId('page-title');
    const settingsLink = byId('settings-link');
    const backLink = byId('back-link');
    const mainSection = byId('main-view');
    const settingsSection = byId('settings-view');
    let current = null;
    let settingsOpenedInPage = false;

    function viewFromAddress() {
      return win.location.hash === '#settings' ? 'settings' : 'main';
    }

    function show(name, initial) {
      if (name === current) return;
      const previous = current;
      current = name;
      const settings = name === 'settings';
      mainSection.hidden = settings;
      settingsSection.hidden = !settings;
      settingsLink.hidden = settings;
      backLink.hidden = !settings;
      heading.textContent = TITLES[name].heading;
      doc.title = TITLES[name].document;
      if (settings) {
        settingsView.open();
        settingsView.focusField();
      } else {
        settingsView.close();
        if (previous === 'settings') {
          settingsLink.focus();
          run.recheckKey();
        }
      }
      if (initial) settingsOpenedInPage = false;
    }

    function openSettings() {
      settingsOpenedInPage = true;
      win.location.hash = 'settings';
    }

    function goBack() {
      if (settingsOpenedInPage && win.history && typeof win.history.back === 'function') {
        settingsOpenedInPage = false;
        win.history.back();
      } else {
        win.location.hash = '';
      }
    }

    function start() {
      settingsLink.addEventListener('click', (event) => {
        event.preventDefault();
        openSettings();
      });
      backLink.addEventListener('click', (event) => {
        event.preventDefault();
        goBack();
      });
      win.addEventListener('hashchange', () => show(viewFromAddress(), false));
      mainView.mount();
      show(viewFromAddress(), true);
      return run.start();
    }

    return { start, show, openSettings, goBack, currentView: () => current };
  }

  /** Build every component from the page namespace and start (W1). */
  function startPage(win) {
    const ns = win.PortfolioWeb;
    const doc = win.document;
    const storage = ns.createStorage(() => win.localStorage);
    const holdings = ns.createHoldings({ storage });
    if (typeof ns.importFileHoldings === 'function') {
      ns.importFileHoldings({
        holdings,
        storage,
        data: ns.FILE_HOLDINGS,
        normalise: ns.normaliseSymbol,
        isValid: ns.isValidSymbol,
      });
    }
    const keys = ns.createApiKeyStore({ storage });
    const priceService = ns.createPriceService({
      keyStore: keys,
      isRequestable: ns.isRequestable,
      baseUrl: ns.priceServiceBase(win.location),
    });
    const kept = ns.createKeptPrices({ storage, priceService, newYorkDate: ns.newYorkDate });
    const run = ns.createAnalysisRun({
      holdings,
      keys,
      kept,
      calculator: ns.SigmaCalculator,
      isRequestable: ns.isRequestable,
    });
    let shell = null;
    let mainView = null;
    const fileGroups =
      typeof ns.fileHoldingGroups === 'function'
        ? ns.fileHoldingGroups(ns.FILE_HOLDINGS, ns.normaliseSymbol, ns.isValidSymbol)
        : [];
    const uploads =
      typeof ns.createUploadedHoldings === 'function'
        ? ns.createUploadedHoldings({
            storage,
            normalise: ns.normaliseSymbol,
            isValid: ns.isValidSymbol,
          })
        : null;
    const groups = () => (uploads ? ns.mergeGroups(fileGroups, uploads.load()) : fileGroups);
    async function onUpload(files) {
      const results = await ns.importUploads({
        files,
        store: uploads,
        run,
        normalise: ns.normaliseSymbol,
        isValid: ns.isValidSymbol,
      });
      mainView.setGroups(groups());
      return ns.summaryText(results);
    }
    mainView = ns.createMainView({
      doc,
      run,
      kit: ns.DisplayKit,
      tiers: ns.TIERS,
      onOpenSettings: () => shell.openSettings(),
      groups: groups(),
      onUpload: uploads ? onUpload : null,
    });
    const settingsView = ns.createSettingsView({ doc, keys, kit: ns.DisplayKit });
    shell = createPageShell({ doc, win, run, mainView, settingsView });
    return { shell, run, started: shell.start() };
  }

  const isNode = typeof module === 'object' && module.exports;
  if (!isNode && root && root.document && typeof root.addEventListener === 'function') {
    if (root.document.readyState === 'loading') {
      root.addEventListener('DOMContentLoaded', () => startPage(root));
    } else {
      startPage(root);
    }
  }

  return {
    PageShell: { create: createPageShell },
    createPageShell,
    startPage,
    PAGE_TITLES: TITLES,
  };
});
