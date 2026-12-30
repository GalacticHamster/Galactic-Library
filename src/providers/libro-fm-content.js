(function attachLibroFmSync() {
  'use strict';
  if (document.querySelector('#galactic-library-libro-fm-importer') || !globalThis.GalacticLibroFm) return;

  const host = document.createElement('div');
  host.id = 'galactic-library-libro-fm-importer';
  const shadow = host.attachShadow({ mode: 'closed' });
  globalThis.GalacticFloatingPanel.render(shadow, 'libro-fm', {
    onImport: sync,
    diagnostics: '<details><summary>Scan diagnostics</summary><p>Export a privacy-safe structural check of this page (counts and field/pagination shapes only; no titles, ISBNs, URLs or credentials).</p><button type="button" data-libro-diag="1">Export structural check report</button></details>'
  });
  const buttons = [...shadow.querySelectorAll('button[data-mode]')];
  const status = shadow.querySelector('.status');

  shadow.querySelector('button[data-libro-diag]')?.addEventListener('click', () => {
    const report = globalThis.GalacticLibroFm.inspectLibraryPage(document, location.href);
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'GL-libro-fm-structural-check.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = `Exported privacy-safe structural check (${report.parsedItems} audiobooks detected on this page; no titles, ISBNs or credentials included).`;
  });

  async function sync(mode) {
    buttons.forEach((button) => { button.disabled = true; });
    status.dataset.busy = 'true';
    try {
      const state = await globalThis.GalacticSync.send({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'libro-fm' });
      if (!state?.ok) throw new Error(state?.error ?? 'Could not read the local Libro.fm sync state.');
      const fullRescan = mode === 'full' || state.forceFull === true || !state.hasFullBaseline;
      status.textContent = fullRescan ? 'Scanning your Libro.fm library...' : 'Checking for new Libro.fm audiobooks...';
      const { items, pagesRead } = await globalThis.GalacticLibroFm.fetchLibroFmLibrary(({ pagesRead: p, audiobooks }) => {
        status.textContent = `Reading Libro.fm library: ${p} page${p === 1 ? '' : 's'} checked; ${audiobooks} audiobooks found.`;
      });
      if(!items.length)throw Error('No readable Libro.fm audiobooks were found. Confirm that your signed-in library is loaded. Earlier records were kept.');
      status.textContent = `Saving ${items.length} Libro.fm audiobook${items.length === 1 ? '' : 's'} locally...`;
      const response = await globalThis.GalacticSync.send({ type: 'IMPORT_PROVIDER_ITEMS', provider: 'libro-fm', mode: fullRescan ? 'full' : 'incremental', items, scanDiagnostics: { incomplete: true } });
      if (!response?.ok) throw new Error(response?.error ?? 'Libro.fm import did not complete.');
      status.textContent = `Checked ${pagesRead} page${pagesRead === 1 ? '' : 's'}. ${response.audiobookCount} Libro.fm audiobook${response.audiobookCount === 1 ? '' : 's'} stored locally. Complete library coverage is unverified. Earlier records were kept.`;
    } catch (error) {
      await globalThis.GalacticSync.failed('libro-fm', error);
      status.textContent = error.message;
    } finally {
      delete status.dataset.busy;
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  globalThis.GalacticFloatingPanel?.attach(shadow, 'libro-fm', { optionalSiteAccess: true });
  document.documentElement.append(host);
}());
