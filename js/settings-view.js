/*
 * SettingsView: the API key form (mockup M9; interaction-spec.md Settings Form;
 * functional-spec.md FRU-8 to FRU-10; NFR6.12).
 *
 * The key is read only in open(), to fill the masked field. It is never written to the
 * console, the address bar, a status message or any page text.
 */
(function (root, factory) {
  const api = factory(root.PortfolioWeb || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  /** options: { doc, keys (ApiKeyStore), kit (DisplayKit) } */
  function createSettingsView(options) {
    const opts = options || {};
    const doc = opts.doc;
    const keys = opts.keys;
    const kit = opts.kit || deps.DisplayKit;
    if (!doc || !keys || !kit) throw new Error('SettingsView needs doc, keys and kit');

    const byId = (id) => doc.getElementById(id);
    const form = byId('key-form');
    const input = byId('key-input');
    const toggle = byId('key-toggle');
    const clearButton = byId('key-clear');
    const status = byId('key-status');
    const error = byId('key-error');
    let revealed = false;

    function setRevealed(value) {
      revealed = value;
      input.type = revealed ? 'text' : 'password';
      toggle.textContent = revealed ? 'Hide' : 'Show';
      toggle.setAttribute('aria-pressed', revealed ? 'true' : 'false');
    }

    function showError(message) {
      if (message) {
        error.replaceChildren(
          kit.el(doc, 'span', {
            className: 'error-icon',
            text: '⚠',
            attrs: { 'aria-hidden': 'true' },
          }),
          kit.el(doc, 'span', { text: ` ${message}` }),
        );
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', 'key-help key-error');
      } else {
        error.replaceChildren();
        error.hidden = true;
        input.removeAttribute('aria-invalid');
        input.setAttribute('aria-describedby', 'key-help');
      }
    }

    function open() {
      setRevealed(false);
      showError(null);
      status.textContent = '';
      input.value = keys.read() || '';
    }

    /** Leaving Settings empties the field, so the key is not left in the page. */
    function close() {
      setRevealed(false);
      showError(null);
      status.textContent = '';
      input.value = '';
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const result = keys.save(input.value);
      if (result.ok) {
        input.value = input.value.trim();
        showError(null);
        status.textContent = result.message;
      } else if (result.code === 'empty' || result.code === 'invalid') {
        status.textContent = '';
        showError(result.message);
      } else {
        showError(null);
        status.textContent = result.message;
      }
    });
    toggle.addEventListener('click', () => setRevealed(!revealed));
    clearButton.addEventListener('click', () => {
      const result = keys.clear();
      input.value = '';
      showError(null);
      status.textContent = result.message;
    });
    input.addEventListener('input', () => {
      if (!error.hidden) showError(null);
    });

    return { open, close, focusField: () => input.focus(), isRevealed: () => revealed };
  }

  return { SettingsView: { create: createSettingsView }, createSettingsView };
});
