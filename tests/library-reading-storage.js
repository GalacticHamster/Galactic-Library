
// Appended to personal-changes-background-page.js by tests/library-reading.mjs: comparisons through the
// background against the complete existing calculation, and lookup data that is changed by force.
import { handleExternalApiRequest } from './src/lib/external-api.js';
import { createIndexedDbStoreAdapter, writeLibraryGeneration } from './src/background/indexeddb-library.js';
import { libraryDatabaseName } from './src/background/library-database.js';
import { exportBackupBlob } from './src/ui/library-pages.js';
import { listEntries } from './src/lib/library-blocks.js';
const generationNow = async () => (await area.get({ [KEY]: null }))[KEY].generation, openNow = generation => new Promise((done, fail) => { const request = indexedDB.open(libraryDatabaseName(generation)); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
Object.assign(globalThis, {
  async sendBackup(token, text, size) { for (let at = 0, index = 0; at < text.length; at += size, index++) await call('appendRestore', token, index, text.slice(at, at + size)); },
  async editBlocks(work) { const database = await openNow(await generationNow()); try { await new Promise((done, fail) => { const tx = database.transaction(['blocks', 'meta'], 'readwrite'); tx.oncomplete = done; tx.onabort = () => fail(tx.error); work(tx.objectStore('blocks'), tx.objectStore('meta')); }); } finally { database.close(); } return true; },
  exportText: async () => (await exportBackupBlob()).text(), equalStoredJson, sorted,
  /** Only the first titles are prepared, as when the browser was closed shortly after the move. */
  async unfinished() { const storage = createIndexedDbStoreAdapter({ indexedDB, generation: await generationNow(), appVersion: chrome.runtime.getManifest().version }); try { await storage.dropBlocks(); await storage.buildBlocks(); } finally { await storage.close(); } return true; },
  async dropBlocks() { const storage = createIndexedDbStoreAdapter({ indexedDB, generation: await generationNow(), appVersion: chrome.runtime.getManifest().version }); try { await storage.dropBlocks(); } finally { await storage.close(); } return true; },
  async compareAnswers(count = 12) {
    const requests = (await (await fetch('/test-requests.json')).json()).slice(0, count), { library } = await stored(), different = [];
    for (const request of requests) { const [now, expected] = [await chrome.runtime.sendMessage(request), handleExternalApiRequest(library, request, {})]; if (JSON.stringify(sorted(now)) !== JSON.stringify(sorted(expected))) different.push([now, expected]); }
    const storage = createIndexedDbStoreAdapter({ indexedDB, generation: await generationNow(), appVersion: chrome.runtime.getManifest().version });
    try { const view = await storage.readView(), items = Object.values(view.library.providerItems), wanted = new Map(listEntries(items.map(item => ({ item, aliases: view.library.titleAliases?.[item.recordRef], review: view.library.contentReviews?.[item.id] }))).map(entry => [entry[0], entry])); return { answers: requests.length, different, list: equalStoredJson(sorted(view.library), sorted(library)) && [...view.entries].every(([ref, entry]) => equalStoredJson(entry, wanted.get(ref))), ready: (await storage.blocksState()).ready }; } finally { await storage.close(); }
  },
  /** A database of version 1 without the store for lookup data. */
  async fromEarlierVersion() {
    await place('mixed'); await call('migrate'); const { library } = await stored(), generation = await generationNow(), name = libraryDatabaseName(generation); await patient(() => call('finishLookupKeys')); await call('clear', { confirmed: true });
    // Open pages look at all databases after a step, which would convert the hand-made one before it is complete.
    await new Promise(done => setTimeout(done, 1000));
    const earlier = { open(path) { const request = indexedDB.open(path, 1); let handler = null; Object.defineProperty(request, 'onupgradeneeded', { get: () => handler, set: value => { handler = value; } }); request.addEventListener('upgradeneeded', event => { handler?.call(request, event); if (request.result.objectStoreNames.contains('blocks')) request.result.deleteObjectStore('blocks'); }); return request; }, deleteDatabase: path => indexedDB.deleteDatabase(path), databases: () => indexedDB.databases(), cmp: (a, b) => indexedDB.cmp(a, b) };
    await writeLibraryGeneration(earlier, generation, library); const versionOf = async () => (await indexedDB.databases()).find(entry => entry.name === name)?.version, before = await versionOf();
    await area.set({ [KEY]: { schemaVersion: 15, storage: 'indexeddb-v1', generation }, galacticLibraryStorageInfo: { generation, activatedAt: new Date().toISOString(), cleanup: [] } }); await patient(() => call('finishLookupKeys')); const answers = await compareAnswers(); return { before, after: await versionOf(), same: answers.different.length === 0 && answers.list && answers.ready, different: answers.different.length, list: answers.list, ready: answers.ready };
  },
});
