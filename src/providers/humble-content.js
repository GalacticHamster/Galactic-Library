(function attachHumbleSync() {
  'use strict';
  if (document.querySelector('#galactic-library-humble-importer') || !globalThis.GalacticHumble) return;

  const host = document.createElement('div');
  host.id = 'galactic-library-humble-importer';

  const shadow = host.attachShadow({ mode: 'closed' });
  globalThis.GalacticFloatingPanel.render(shadow,'humble',{onImport:sync});
  const buttons = [...shadow.querySelectorAll('button[data-mode]')];
  const status = shadow.querySelector('.status');
  let importing=false,ownership;

  const HUMBLE_LEGACY_API_RETIRED_MESSAGE = 'Direct Humble importing is paused because Humble retired its legacy purchase API (/api/v1). Your existing Humble library and history are preserved. Install or open Humble Library to share new purchases with Galactic Library.';

  async function sync(mode) {
    if(importing||ownership&&!await ownership.check())return;
    if(importing)return;
    void mode;
    status.textContent = HUMBLE_LEGACY_API_RETIRED_MESSAGE;
    ownership?.present();
  }

  globalThis.GalacticFloatingPanel?.attach(shadow, 'humble');
  document.documentElement.append(host);
  ownership=globalThis.GalacticFloatingPanel.importerOwnership(host,'humble',()=>importing);
}());
