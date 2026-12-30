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
  const buttons = [...shadow.querySelectorAll('button[data-mode], [data-import-action]')], status = shadow.querySelector('[data-import-status]');
  async function run(requestedMode = 'full') {
    for (const button of buttons) button.disabled = true;
    status.dataset.busy = 'true';
    try {
      if (!target.path.test(location.pathname)) throw Error(`Open the signed-in ${store} library first.`);
      const start = await GalacticSync.send({ type: 'GET_PROVIDER_SYNC_STATE', provider });
      if (!start?.ok) throw Error(start?.error ?? `Could not check the saved ${store} account.`);
      const hasBaseline = provider === 'storybundle'
        ? (start.hasFullBaseline === true || start.hasAcquisitionBaseline === true)
        : start.hasFullBaseline === true;
      const effectiveMode = requestedMode === 'full' || start.forceFull === true || !hasBaseline ? 'full' : 'incremental';
      const knownProviderItemIds = effectiveMode === 'incremental' ? (start.syncState?.knownProviderItemIds ?? []) : [];
      const completedPurchaseKeys = effectiveMode === 'incremental' ? (start.syncState?.completedPurchaseKeys ?? start.syncState?.knownBundleKeys ?? []) : [];
      const scan = await acquire(
        (checked, total, detail) => {
          if (provider === 'storybundle' && detail) {
            status.textContent = effectiveMode === 'incremental'
              ? `Quick update: examined ${detail.examined} purchases (${detail.skipped} previously completed skipped); fetching ${detail.fetched} of ${detail.totalToFetch} purchase pages (${detail.newBooks} books read).`
              : `Full rescan: examined ${detail.examined} purchases; fetching ${detail.fetched} of ${detail.totalToFetch} purchase pages (${detail.newBooks} books read).`;
            return;
          }
          status.textContent = `${effectiveMode === 'incremental' ? 'Quick update: checking' : 'Checking'} ${store} ${unit}: ${checked} of ${total}.`;
        },
        { mode: effectiveMode, knownProviderItemIds, completedPurchaseKeys, knownBundleKeys: completedPurchaseKeys }
      );
      if (effectiveMode === 'full' && !scan.items.length) throw Error('No readable purchased books were found. Earlier records were kept.');
      const incomplete = Boolean(scan.incomplete || scan.unresolved > 0 || (effectiveMode === 'full' && scan.checked < scan.total));
      const syncState = provider === 'storybundle' && (Array.isArray(scan.completedPurchaseKeys) || Array.isArray(scan.unresolvedPurchaseKeys))
        ? { completedPurchaseKeys: scan.completedPurchaseKeys ?? [], unresolvedPurchaseKeys: scan.unresolvedPurchaseKeys ?? [] }
        : undefined;
      const result = await GalacticSync.send({ type: 'IMPORT_PROVIDER_ITEMS', provider, mode: effectiveMode, items: scan.items, ...(syncState ? { syncState } : {}), scanDiagnostics: { incomplete } });
      if (!result?.ok) throw Error(result?.error ?? `Could not save ${store} books.`);
      if (provider === 'storybundle') {
        const examined = scan.examined ?? scan.listedTotal ?? (scan.checked + (scan.skipped ?? 0));
        const skipped = scan.skipped ?? 0;
        const unresolvedCount = Array.isArray(scan.unresolvedPurchaseKeys) ? scan.unresolvedPurchaseKeys.length : 0;
        status.textContent = effectiveMode === 'incremental'
          ? `Quick update: examined ${examined} purchases, skipped ${skipped} previously completed, fetched ${scan.checked} purchase page${scan.checked === 1 ? '' : 's'}, discovered ${scan.items.length} book${scan.items.length === 1 ? '' : 's'}. ${result.bookCount} ${store} books are stored locally. Earlier records were kept.`
          : `Full rescan: examined ${examined} purchases, fetched ${scan.checked} purchase page${scan.checked === 1 ? '' : 's'}, read ${scan.items.length} book${scan.items.length === 1 ? '' : 's'}. ${result.bookCount} ${store} books are stored locally. Earlier records were kept.`;
        if (incomplete) status.textContent += unresolvedCount
          ? ` ${unresolvedCount} purchase${unresolvedCount === 1 ? '' : 's'} could not be fully read and will be retried on the next update.`
          : ' Some records could not be checked.';
      } else if (effectiveMode === 'incremental') {
        const skippedNote = scan.skipped ? ` (${scan.skipped} already saved)` : '';
        status.textContent = scan.items.length
          ? `Quick update checked ${scan.checked} ${unit}${skippedNote} and saved ${scan.items.length} new ${store} book${scan.items.length === 1 ? '' : 's'}. ${result.bookCount} ${store} books are stored locally. Earlier records were kept.`
          : `Quick update checked ${scan.checked} ${unit}${skippedNote}. No new ${store} books found; ${result.bookCount} ${store} books are stored locally. Earlier records were kept.`;
        if (incomplete) status.textContent += ' Some records could not be checked.';
      } else {
        status.textContent = `Checked ${scan.checked} of ${scan.total} listed ${unit}. ${result.bookCount} ${store} books are stored locally. Earlier records were kept.`;
        if (incomplete) status.textContent += ' Some records could not be checked.';
      }
    } catch (error) {
      await GalacticSync.failed(provider, error);
      status.textContent = error.message;
    } finally {
      for (const button of buttons) button.disabled = false;
      delete status.dataset.busy;
    }
  }
  GalacticFloatingPanel.attach(shadow, provider, { optionalSiteAccess: true });
  document.documentElement.append(host);
}());
