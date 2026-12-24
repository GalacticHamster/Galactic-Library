// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic background for the IndexedDB adapter tests. Never packaged.
import { createIndexedDbStoreAdapter } from '../src/background/indexeddb-library.js';
let adapter = null;
const use = generation => adapter ??= createIndexedDbStoreAdapter({ generation });
const operations = {
  open: ({ generation }) => use(generation).getRevision(),
  async write({ generation }) {
    const library = use(generation), { items } = await library.queryItems({}, null, 500);
    for (;;) await library.runTransaction({ stores: ['providerItems', 'meta'] }, async tx => {
      const batch = (await tx.get('meta', 'batch') ?? 0) + 1, from = (batch * 37) % 350;
      for (const item of await tx.getMany('providerItems', items.slice(from, from + 150).map(entry => entry.recordRef))) { const title = item.title.replace(/batch \d+$/u, `batch ${batch}`), normalizedTitle = title.toLowerCase(); await tx.put('providerItems', { ...item, title, normalizedTitle, baseTitle: normalizedTitle }); }
      await tx.put('meta', { key: 'batch', value: batch });
    });
  },
  saveReading: async ({ generation, ref, value }) => (await use(generation).runTransaction({ stores: ['userData'] }, tx => tx.put('userData', { kind: 'readingStates', ref, value }))).revision,
  async saveTitle({ generation, item }) { return (await use(generation).runTransaction({ stores: ['providerItems'] }, tx => tx.put('providerItems', item))).revision; },
};
chrome.runtime.onMessage.addListener((message, sender, reply) => { Promise.resolve().then(() => operations[message.operation](message)).then(value => reply({ ok: true, value }), error => reply({ ok: false, code: error?.code, message: String(error?.message ?? error) })); return true; });
