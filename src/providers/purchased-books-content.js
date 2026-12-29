// SPDX-License-Identifier: GPL-3.0-or-later
(function attachPurchasedBooks() {
  'use strict';
  const targets = {
    'https://storybundle.com': { provider:'storybundle', store:'StoryBundle', path:/^\/users\/\d+\/?$/u, unit:'purchases', acquire:globalThis.GalacticStoryBundle?.acquire },
    'https://neonichiban.com': { provider:'neon-ichiban', store:'Neon Ichiban', path:/^\/mycollection$/u, unit:'collection pages', acquire:globalThis.GalacticNeonIchiban?.acquire },
    'https://www.izneo.com': { provider:'izneo', store:'Izneo', path:/^\/(?:fr|en|de|nl|it)\/(?:bibliotheque|library|bibliothek|bibliotheek|libreria)(?:\/|$)/u, unit:'albums', acquire:globalThis.GalacticIzneo?.acquire }
  };
  const target = targets[location.origin];
  if (!target?.acquire || !target.path.test(location.pathname)) return;
  const {provider,store,unit,acquire} = target, id = `galactic-library-${provider}-importer`;
  if (document.getElementById(id)) return;
  const host = document.createElement('div');
  host.id = id;
  const shadow = host.attachShadow({ mode: 'closed' });
  GalacticFloatingPanel.render(shadow, provider, { onImport: run });
  const button = shadow.querySelector('[data-import-action]'), status = shadow.querySelector('[data-import-status]');
  async function run() {
    button.disabled = true;
    status.dataset.busy = 'true';
    try {
      if (!target.path.test(location.pathname)) throw Error(`Open the signed-in ${store} library first.`);
      const start = await GalacticSync.send({ type: 'GET_PROVIDER_SYNC_STATE', provider });
      if (!start?.ok) throw Error(start?.error ?? `Could not check the saved ${store} account.`);
      const scan = await acquire((checked, total) => { status.textContent = `Checking ${store} ${unit}: ${checked} of ${total}.`; });
      if (!scan.items.length) throw Error('No readable purchased books were found. Earlier records were kept.');
      const incomplete = scan.incomplete || scan.unresolved > 0 || scan.checked < scan.total;
      const result = await GalacticSync.send({ type: 'IMPORT_PROVIDER_ITEMS', provider, mode: 'full', items: scan.items, scanDiagnostics: { incomplete } });
      if (!result?.ok) throw Error(result?.error ?? `Could not save ${store} books.`);
      status.textContent = `Checked ${scan.checked} of ${scan.total} listed ${unit}. ${result.bookCount} ${store} books are stored locally. Earlier records were kept.`;
      if (incomplete) status.textContent += ' Some records could not be checked.';
    } catch (error) {
      await GalacticSync.failed(provider, error);
      status.textContent = error.message;
    } finally {
      button.disabled = false;
      delete status.dataset.busy;
    }
  }
  GalacticFloatingPanel.attach(shadow, provider);
  document.documentElement.append(host);
}());
