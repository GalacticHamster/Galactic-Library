// SPDX-License-Identifier: GPL-3.0-or-later
// Added to the real library page and to an empty page by scripts/benchmark-phase3b-reading.mjs. Times
// run from the action to the frame that shows its result. Synthetic library in a disposable profile only.
const round = value => +value.toFixed(1), one = selector => document.querySelector(selector), wait = ms => new Promise(done => setTimeout(done, ms));
/** After the browser has drawn: a message sent from the frame callback arrives once the frame is done. */
const drawn = () => new Promise(done => requestAnimationFrame(() => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => done(performance.now()); port2.postMessage(0); }));
const until = async test => { for (const from = performance.now(); !test(); await wait(4)) if (performance.now() - from > 120000) throw Error(`Waited too long: ${test}`); };
const first = (async () => { if (!one('#library-items')) return null; await new Promise(done => { const look = () => one('#library-items').children.length && done(); new MutationObserver(look).observe(one('#library-items'), { childList: true }); look(); }); return drawn(); })();
const complete = (async () => { if (!one('#library-load-status')) return null; await until(() => one('#library-load-status').hidden && one('#library-items').children.length); return drawn(); })();
async function action(work) { await wait(30); const from = performance.now(); work(); return await drawn() - from; }
const set = (id, value) => () => { const field = one(id); field.value = value; field.dispatchEvent(new Event(field.matches('input') ? 'input' : 'change', { bubbles: true })); };
const all = async (count, make) => { const times = []; for (let n = 0; n < count; n++) times.push(round(await action(make(n)))); return times; };
globalThis.bench = {
  start: async () => { const [shown, done] = [await first, await complete]; return { first: round(shown), complete: round(done), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }; },
  async browse(count, words) {
    const out = {}; out.search = await all(count, n => set('#search', words[n % words.length])); await action(set('#search', ''));
    out.filter = await all(count, n => set('#provider-filter', ['humble', 'steam', 'all'][n % 3])); await action(set('#provider-filter', 'all')); out.mediaFilter = await all(count, n => set('#media-type-filter', ['book', 'game', 'all'][n % 3])); await action(set('#media-type-filter', 'all'));
    out.sort = await all(count, n => set('#library-sort', ['added', 'creator', 'series', 'title-desc', 'updated', 'title-asc'][n % 6])); await action(set('#library-sort', 'title-asc')); out.nextPage = await all(count, () => () => one('#library-next').click()); await action(set('#search', '')); return out;
  },
  /** Changes the access of one title after another with the controls of the page, until the row shows it. */
  async edit(count) {
    const times = []; await action(set('#search', 'a')); await action(set('#search', ''));
    for (let n = 0; n < count; n++) {
      const at = n % 12, row = () => one('#library-items').children[at], details = () => row().querySelector('details');
      // The released versions can draw the list once more after a change, which replaces the row: it is then opened again. This part is not measured.
      await until(() => { if (one('dialog[open]')) return true; if (!details().open) details().open = true; [...row().querySelectorAll('.library-access-actions button')].find(button => button.textContent === 'Change access')?.click(); return one('dialog[open]'); }); details().open = false; await wait(40);
      const badge = () => row().querySelector('.library-compact-access')?.dataset.access, before = badge(), choice = one('dialog[open] select'), next = before === 'returned' ? 'owned' : 'returned'; for (const box of document.querySelectorAll('dialog[open] [data-access-record]')) if (!box.checked) box.click(); choice.value = next; choice.dispatchEvent(new Event('change', { bubbles: true }));
      const save = [...document.querySelectorAll('dialog[open] button')].find(button => button.textContent === 'Save'), from = performance.now(); save.click(); for (;;) { const now = await drawn(); if (badge() === next) { times.push(round(now - from)); break; } if (now - from > 60000) throw Error(`The change did not appear: ${document.querySelector('dialog')?.innerText ?? badge()}`); }
    }
    return times;
  },
  async match(titles, count, offset = 0) { const { items } = await (await fetch('/bench-request.json')).json(), times = []; for (let n = 0; n < count; n++) { const from = performance.now(), answer = await chrome.runtime.sendMessage({ type: 'MATCH_ITEMS', apiVersion: 1, items: Array.from({ length: titles }, (_, index) => items[(offset + n * titles + index) % items.length]) }); if (!answer.ok) throw Error(answer.error); times.push(round(performance.now() - from)); } return times; },
  async wake() { const from = performance.now(), answer = await chrome.runtime.sendMessage({ type: 'LIBRARY_STORAGE_OPERATION', operation: 'getUiPreferences', args: [] }); if (!answer.ok) throw Error(answer.error); return round(performance.now() - from); },
  async popup() { await until(() => one('#summary').getAttribute('aria-busy') === 'false'); return { ms: round(await drawn()), text: one('#summary').textContent }; },
  async export() { let done; const click = HTMLAnchorElement.prototype.click, finished = new Promise(resolve => { done = resolve; }); HTMLAnchorElement.prototype.click = function () { done(performance.now()); }; const from = performance.now(); one('#export').click(); const at = await finished; HTMLAnchorElement.prototype.click = click; return round(at - from); },
};
globalThis.ready = true;
