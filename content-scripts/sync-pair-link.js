// Runs on the pair page only (the manifest's match for this file) and at
// document_start, ahead of every script of the page. A "connect a phone" QR
// code opens that page with a sync code in the fragment; this reads it, takes
// it out of the address bar and the history entry, and hands it to the
// background, which asks the person on the settings page before pairing.
//
// It is its own manifest entry, not part of the content-script bundle, so it
// shares nothing with those scripts and declares nothing at the top level.
(() => {
  const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;
  const fragment = window.location.hash.slice(1);
  if (!fragment) return;

  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);

  // The pair page shows what happened from this mark: received while the
  // settings page opens, failed when the link held no sync code.
  // At document_start the page may not have its <html> element yet.
  const mark = state => {
    const apply = () => { document.documentElement.dataset.marksPair = state; };
    if (document.documentElement) apply();
    else document.addEventListener('DOMContentLoaded', apply, { once: true });
  };
  mark('received');

  Promise.resolve(api.runtime.sendMessage({ action: 'openSyncPairLink', fragment }))
    .then(response => {
      if (!response || !response.success) mark('failed');
    })
    .catch(() => mark('failed'));
})();
