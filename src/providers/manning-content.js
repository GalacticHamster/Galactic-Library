(function attachManningImport() {
  'use strict';
  if (!/^\/dashboard(?:\/index)?\/?$/u.test(location.pathname)
    || document.querySelector('#galactic-library-manning-importer')
    || !globalThis.GalacticManning) return;

  const host = document.createElement('div');
  host.id = 'galactic-library-manning-importer';
  const shadow = host.attachShadow({ mode: 'closed' });
  const provider = 'manning';
  globalThis.GalacticFloatingPanel.render(shadow, provider, { onImport: importEbooks });
  const button = shadow.querySelector('[data-import-action]');
  const status = shadow.querySelector('[data-import-status]');

  async function importEbooks() {
    button.disabled = true;
    status.dataset.busy = 'true';
    try {
      const items = globalThis.GalacticManning.readEbooks(document);
      if (!items.length) throw Error('No downloadable ebooks found. Sign in to Manning and wait for Your products to finish loading.');
      const state = await globalThis.GalacticSync.send({ type: 'GET_PROVIDER_SYNC_STATE', provider });
      if (!state?.ok) throw Error(state?.error ?? 'Could not check the Manning account selection.');
      const response = await globalThis.GalacticSync.send({ type: 'IMPORT_PROVIDER_ITEMS', provider, mode: 'full', items });
      if (!response?.ok) throw Error(response?.error ?? 'Could not save Manning ebooks.');
      status.textContent = `Imported ${items.length} Manning ebook titles. ${response.bookCount} saved for this account.`;
    } catch (error) {
      await globalThis.GalacticSync.failed(provider, error);
      status.textContent = error.message;
    } finally {
      delete status.dataset.busy;
      button.disabled = false;
    }
  }

  globalThis.GalacticFloatingPanel.attach(shadow, provider);
  document.documentElement.append(host);
}());
