
// --- Appended to the page of the development build by tests/library-interruptions.mjs ---
{
  const { createBackup } = await import('../lib/storage.js'), { libraryKind } = await import('../background/library-lifecycle.js'), { listLibraryGenerations } = await import('../background/library-database.js'), { providerCheckDigest } = await import('../lib/provider-scan-checks.js');
  const area = libraryStorageArea(chrome, globalThis.indexedDB), KEY = 'galacticLibraryDatabase', NOTES = 'test-digests'; let phase = null, token = null, begun = null;
  // The library itself must not be asked for its phase by a stopped background, so the last answer is kept here.
  setInterval(() => { void call('state').then(state => { phase = state.progress?.phase ?? null; }, () => {}); }, 60);
  const sorted = value => providerCheckDigest(JSON.parse(JSON.stringify(value)));
  const send = async backup => { const text = JSON.stringify(backup), { token: open, maxChunkBytes } = await call('beginRestore', { totalBytes: text.length }); for (let at = 0, index = 0; at < text.length; at += maxChunkBytes, index++) await call('appendRestore', open, index, text.slice(at, at + maxChunkBytes)); await call('checkRestore', open); return open; };
  const made = new Map(), make = async (size, seed) => { const key = `${size}-${seed}`; if (!made.has(key)) made.set(key, await (await fetch(`/test-${key}.json`)).json()); return structuredClone(made.get(key)); };
  const identical = async () => (await area.get({ [NOTES]: null }))[NOTES];
  let plan = null;
  globalThis.setUp = async (operation, size, moved = operation !== 'move') => {
    await call('clear', YES); const first = await make(size, 1); await area.set({ [KEY]: first });
    const second = await make(size, 2); plan = { size }; await area.set({ [NOTES]: { size, first: await sorted(first), second: await sorted(second) } });
    if (moved) await call('migrate'); return true;
  };
  const stored = async () => { const value = (await area.get({ [KEY]: null }))[KEY], kind = libraryKind(value); if (kind === 'none') return { kind, value: null }; if (kind === 'library') return { kind, value }; const open = await reader.openLibrary(); try { const { library: found, damaged } = await open.readLibrary(); if (damaged.length) throw Error('damaged records'); return { kind, value: found }; } finally { await reader.close(); } };
  const run = async operation => { const { size } = (await identical()) ?? plan; if (operation === 'move') return call('migrate'); if (operation === 'restore') { token = await send(createBackup(await make(size, 2))); return call('restore', token, YES); } token = await send(createBackup(await make(size, 1))); return call('prepareForOlderVersion', token, YES); };
  globalThis.begin = operation => { phase = null; begun = run(operation).catch(() => {}); return true; };
  globalThis.duration = async operation => { const started = performance.now(); await run(operation); return Math.round(performance.now() - started); };
  globalThis.lastPhase = () => phase;
  globalThis.look = async operation => { await begun; begun = null; /* what had not arrived when the background ended runs in the next one */ for (let tries = 0; ; tries++) try { await call('start'); break; } catch (error) { if (tries > 40) throw error; await new Promise(done => setTimeout(done, 250)); }
    const { kind, value } = await stored(), notes = await identical(), digest = await sorted(value ?? {}), state = await call('state'), names = await listLibraryGenerations(globalThis.indexedDB);
    return { kind, library: digest === notes.first ? 'first' : digest === notes.second ? 'second' : value ? `other (${Object.keys(value.providerItems).length} titles)` : 'none', status: state.status, databases: names.length, finished: operation === 'move' ? kind === 'marker' : operation === 'restore' ? digest === notes.second : state.status === 'prepared' }; };
  globalThis.finish = async operation => { if (!(await globalThis.look(operation)).finished) await run(operation); return true; };
  globalThis.attempt = async (operation, titles = null) => { let code = null, message = null; try { if (operation === 'restore') { token = await send(createBackup(await make(titles, 3))); await call('restore', token, YES); } else await run(operation); } catch (error) { code = error.code ?? 'failed'; message = error.message; } const seen = await globalThis.look(operation); return { code, message, kind: seen.kind, library: seen.library, databases: seen.databases }; };
  /** Another database that takes all the space the browser allows, or gives it back. */
  globalThis.ballast = async on => {
    if (!on) { await new Promise((done, stop) => { const request = indexedDB.deleteDatabase('ballast'); request.onsuccess = done; request.onerror = () => stop(request.error); }); return 0; }
    const database = await new Promise((done, stop) => { const request = indexedDB.open('ballast', 1); request.onupgradeneeded = () => request.result.createObjectStore('filling', { autoIncrement: true }); request.onsuccess = () => done(request.result); request.onerror = () => stop(request.error); }); let written = 0;
    try { for (let refused = 0, size = 2 ** 20; refused < 6;) try { await new Promise((done, stop) => { const transaction = database.transaction('filling', 'readwrite'), bytes = new Uint8Array(size); for (let at = 0; at < size; at += 65536) crypto.getRandomValues(bytes.subarray(at, Math.min(size, at + 65536))); transaction.oncomplete = done; transaction.onabort = () => stop(transaction.error); transaction.objectStore('filling').add(bytes); }); written += size; if (written > 400 * 2 ** 20) throw Error('No limit was reached.'); } catch (error) { if (error.message === 'No limit was reached.') throw error; refused++; size = Math.max(4096, size >> 2); } } finally { database.close(); }
    return Math.round(written / 2 ** 20);
  };
  globalThis.ready = true;
}
