/*
 * DisplayKit: tier badge, notice banner and remove dialog (frontend-components.md;
 * security-design.md SD2; interaction-spec.md Tier Badge, Notice Banner, Remove Dialog).
 *
 * Every node is built with createElement, and text is set with textContent or
 * setAttribute only. No markup string is ever parsed, and no style attribute is set.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PortfolioWeb = Object.assign(root.PortfolioWeb || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const NOTICES = Object.freeze({
    'no-key': {
      text: 'Prices need a price-service API key.',
      role: 'alert',
      action: 'settings',
    },
    'key-not-accepted': {
      text: 'The price service did not accept your API key.',
      role: 'alert',
      action: 'settings',
    },
    offline: {
      text: 'Prices could not be reached. Check your network connection, then reload the page.',
      role: 'alert',
      action: null,
    },
    unreadable: {
      text: 'Your saved holdings could not be read, so the list starts empty. Add your symbols again.',
      role: 'alert',
      action: 'dismiss',
    },
    'storage-full': {
      text: "The browser's storage is full, so today's prices could not be kept. Your holdings are still saved.",
      role: 'status',
      action: 'dismiss',
    },
  });

  /** createElement with a class, plain text and attributes. */
  function el(doc, tag, options) {
    const node = doc.createElement(tag);
    const opts = options || {};
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
    if (opts.attrs) {
      for (const [name, value] of Object.entries(opts.attrs)) {
        if (name === 'style') throw new Error('DisplayKit never sets a style attribute');
        node.setAttribute(name, String(value));
      }
    }
    return node;
  }

  /** Tier badge: colour (by class), arrow mark (aria-hidden) and text label (FR5.3). */
  function createTierBadge(doc, tier) {
    const badge = el(doc, 'span', {
      className: `tier-badge tier-${tier.code.toLowerCase().replace('_', '-')}`,
      attrs: { 'data-tier': tier.code },
    });
    badge.appendChild(
      el(doc, 'span', {
        className: 'tier-mark',
        text: tier.mark,
        attrs: { 'aria-hidden': 'true' },
      }),
    );
    badge.appendChild(el(doc, 'span', { className: 'tier-label', text: tier.label }));
    return badge;
  }

  /**
   * Notice banner. handlers: { onOpenSettings(), onDismiss(id) }.
   */
  function createNotice(doc, id, handlers) {
    const spec = NOTICES[id];
    if (!spec) throw new Error(`unknown notice ${id}`);
    const box = el(doc, 'div', {
      className: `notice notice-${id}`,
      attrs: { role: spec.role, 'data-notice': id, 'data-testid': `notice-${id}` },
    });
    box.appendChild(
      el(doc, 'span', { className: 'notice-icon', text: '!', attrs: { 'aria-hidden': 'true' } }),
    );
    box.appendChild(el(doc, 'p', { className: 'notice-text', text: spec.text }));
    if (spec.action === 'settings') {
      const link = el(doc, 'a', {
        className: 'notice-action',
        text: 'Open Settings',
        attrs: { href: '#settings', 'data-testid': `notice-${id}-settings` },
      });
      if (handlers && handlers.onOpenSettings) {
        link.addEventListener('click', (event) => {
          event.preventDefault();
          handlers.onOpenSettings();
        });
      }
      box.appendChild(link);
    } else if (spec.action === 'dismiss') {
      const button = el(doc, 'button', {
        className: 'notice-action',
        text: 'Dismiss',
        attrs: { type: 'button', 'data-testid': `notice-${id}-dismiss` },
      });
      button.addEventListener('click', () => {
        if (handlers && handlers.onDismiss) handlers.onDismiss(id);
      });
      box.appendChild(button);
    }
    return box;
  }

  /**
   * The one remove dialog (W3; accessibility-checklist.md A2, A11).
   * parts: { dialog, title, cancel, confirm }; onConfirm(symbol, opener).
   */
  function createRemoveDialog(parts, onConfirm) {
    const { dialog, title, cancel, confirm } = parts;
    let current = null; // { symbol, opener }

    function isOpen() {
      return current !== null;
    }

    function hide() {
      if (typeof dialog.close === 'function' && dialog.open) dialog.close();
      else dialog.removeAttribute('open');
    }

    function open(symbol, opener) {
      current = { symbol, opener };
      title.textContent = `Remove ${symbol} from your holdings?`;
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
      cancel.focus();
    }

    function doCancel() {
      if (!current) return;
      const { opener } = current;
      current = null;
      hide();
      if (opener && opener.isConnected) opener.focus();
    }

    function doConfirm() {
      if (!current) return;
      const { symbol, opener } = current;
      current = null;
      hide();
      onConfirm(symbol, opener);
    }

    cancel.addEventListener('click', doCancel);
    confirm.addEventListener('click', doConfirm);
    // The browser's own Escape handling closes the dialog; route it through Cancel.
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      doCancel();
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        doCancel();
        return;
      }
      if (event.key !== 'Tab') return;
      // Tab cycles Cancel and Remove only.
      event.preventDefault();
      const active = dialog.ownerDocument.activeElement;
      if (active === cancel) confirm.focus();
      else cancel.focus();
    });

    return { open, cancel: doCancel, confirm: doConfirm, isOpen };
  }

  return {
    DisplayKit: { el, createTierBadge, createNotice, createRemoveDialog },
    NOTICE_TEXT: NOTICES,
  };
});
