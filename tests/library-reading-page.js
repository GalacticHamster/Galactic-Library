// SPDX-License-Identifier: GPL-3.0-or-later
// Added to the real library page in tests/library-reading.mjs. Reads what the page shows and makes
// changes the way a person or another page does. Synthetic data in a disposable profile only.
const wait = ms => new Promise(done => setTimeout(done, ms));
export const PANELS = ['library', 'providers', 'contents', 'books', 'comparisons', 'comic-coverage', 'reading', 'ownership'];
const visible = selector => document.querySelector(selector);
export const until = async (what, test, ms = 20000) => { for (const end = performance.now() + ms; ;) { const value = await test(); if (value) return value; if (performance.now() > end) throw Error(`${what} did not happen: ${document.body.innerText.slice(0, 400)}`); await wait(20); } };
export const loaded = () => until('library load', () => visible('#library-load-status').hidden);
const enter = (id, value) => { const field = visible(id); field.value = value; field.dispatchEvent(new Event(field.matches('input') ? 'input' : 'change', { bubbles: true })); };
/** The views of the list that are compared: searches, filters, sorting and later pages. */
export const VIEWS = [{}, { '#search': 'star' }, { '#search': 'harbor comp' }, { '#provider-filter': 'humble' }, { '#media-type-filter': 'book' }, { '#media-type-filter': 'game', '#dlc-filter': 'with' }, { '#ownership-filter': 'owned', '#search': 'a' }, { '#acquisitions-filter': '2' }, { '#information-filter': 'missing' }, { '#reading-filter': 'reading' }, { '#library-sort': 'title-desc' }, { '#library-sort': 'added' }, { '#library-sort': 'updated' }, { '#library-sort': 'creator' }, { '#library-sort': 'series', '#media-type-filter': 'book' }, { page: 2 }];
export async function show(view) {
  if (!visible('#library-section').hidden && !visible('#clear-filters').hidden) visible('#clear-filters').click(); for (const id of ['#search', '#provider-filter', '#media-type-filter', '#ownership-filter', '#acquisitions-filter', '#dlc-filter', '#reading-filter', '#information-filter', '#library-sort']) { const wanted = view[id] ?? (id === '#search' ? '' : id === '#library-sort' ? 'title-asc' : 'all'); if (visible(id).value !== wanted) enter(id, wanted); }
  await wait(220); for (let n = 0; n < (view.page ?? 0); n++) { visible('#library-next').click(); await wait(30); }
}
// The short message about the change just made is the only difference to a page opened later.
const text = root => root.innerText.replace(/[ \t]+/gu, ' ').replace(/\n*\d+ (?:copy|copies) updated\.\n*/u, '\n').replace(/\n+/gu, '\n').trim();
export async function open(panel) { const button = visible(`[data-workspace="${panel}"]`); button.click(); await wait(60); }
/** Opens a row and everything inside it. */
export async function expand(node) { for (let round = 0; round < 5; round++) { const closed = [...node.querySelectorAll('details:not([open])')]; if (!closed.length) break; for (const box of closed) box.open = true; await wait(40); } }
/** Everything the page shows, view by view. */
export async function picture({ details = 3 } = {}) {
  const out = {}; await open('library');
  for (const view of VIEWS) { await show(view); out[JSON.stringify(view)] = text(visible('#library-section')); }
  await show({}); for (const node of [...document.querySelectorAll('#library-items > li')].slice(0, details)) { await expand(node); out[`details ${Object.keys(out).length}`] = text(node); node.querySelector('details').open = false; await wait(20); }
  for (const panel of PANELS.slice(1)) {
    // Some views calculate in the background first. Their text counts once it is complete and no longer changes.
    await open(panel); const now = () => text(visible(`[data-workspace-panel="${panel}"]`)); let last = ''; await until(`complete ${panel}`, async () => { const seen = now(), same = seen === last && !/(?:Finding|Loading|Preparing|Calculating|Checking)[^\n]*(?:…|\.\.\.)/u.test(seen); last = seen; await wait(80); return same; }); out[panel] = last;
  }
  await open('library'); return out;
}
/** Another page of the extension, for operations only that page may ask for. */
export async function storagePage() { const frame = document.createElement('iframe'); frame.src = '/library-storage.html'; document.body.append(frame); await until('storage page', () => frame.contentWindow.ready); return frame.contentWindow; }
/** A change as another page sends it: this page learns of it only through the notice. */
export async function elsewhere(operation, ...args) { const reply = await chrome.runtime.sendMessage({ type: 'LIBRARY_STORAGE_OPERATION', operation, args, responseMode: 'delta' }); if (!reply?.ok) throw Error(reply?.error); return reply.result; }
/** Notices are held back from here on, and handed out again. Set here: in Firefox the test code itself runs beside the page. */
export const hold = () => { globalThis.testHold = []; };
export const release = order => { const held = globalThis.testHold; globalThis.testHold = null; const list = order(held); for (const notice of list) globalThis.testDeliver(notice); return held.length; };
export const comeBack = () => dispatchEvent(new Event('focus'));
/** Both kinds of backup as the buttons under Settings make them. */
export async function backups() {
  const files = [], { createObjectURL } = URL, { click } = HTMLAnchorElement.prototype; URL.createObjectURL = blob => { files.push(blob); return createObjectURL.call(URL, blob); }; HTMLAnchorElement.prototype.click = function () { if (!this.download) click.call(this); };
  try { visible('#export').click(); await until('backup', () => files.length === 1); await until('export button', () => !visible('#export-legacy').disabled); await wait(100); visible('#export-legacy').click(); await until('backup for older versions', () => files.length === 2); await wait(100); return { backup: await files[0].text(), legacy: await files[1].text(), summary: visible('#legacy-export-limits').innerText }; }
  finally { URL.createObjectURL = createObjectURL; HTMLAnchorElement.prototype.click = click; }
}
export { wait };
