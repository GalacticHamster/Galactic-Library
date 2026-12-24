// SPDX-License-Identifier: GPL-3.0-or-later
import { createEmptyDatabase } from './src/lib/models.js';
import { titleKey } from './src/lib/normalization.js';
import { match, saveReading, saveTitle } from './phase3a-store.js';
globalThis.emptyDatabase = createEmptyDatabase; globalThis.normalise = titleKey;
const operations = { saveReading: m => saveReading(m.ref, m.value), saveTitle: m => saveTitle(m.ref, m.title, titleKey(m.title)), match: m => match(m.request, m.route), ping: async () => true };
let tail = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const run = () => operations[message.operation](message), result = message.operation === 'match' ? run() : (tail = tail.then(run, run));
  result.then(value => reply({ ok: true, value }), error => reply({ ok: false, error: String(error?.message ?? error) })); return true;
});
