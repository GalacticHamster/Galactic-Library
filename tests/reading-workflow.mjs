// SPDX-License-Identifier: GPL-3.0-or-later
// Installed extension, synthetic library and disposable profile only.
// node tests/reading-workflow.mjs [--firefox] [--baseline=<archive>]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRelease, readRuntimeZip } from '../scripts/release.mjs';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { extensionBrowser } from './helpers/extension-browser.mjs';

const firefox = process.argv.includes('--firefox');
const baseline = process.argv.find(arg => arg.startsWith('--baseline='))?.slice('--baseline='.length);
const files = baseline ? readRuntimeZip(await readFile(baseline)) : new Map((await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).files);
const manifest = JSON.parse(files.get('manifest.json'));
if (files.has('src/background/library-service.js')) {
  const path = 'src/background/library-service.js', source = files.get(path).toString();
  const pages = "const STORAGE_PAGES = ['/options.html'];";
  assert.ok(source.includes(pages));
  files.set(path, Buffer.from(source.replace(pages, "const STORAGE_PAGES = ['/options.html', '/test-setup.html'];")));
}
const database = createEmptyDatabase(), order = randomUUID(), updatedAt = '2026-12-01T00:00:00.000Z';
const titles = Array.from({ length: 58 }, (_, index) => normalizeProviderItem({
  provider: 'kindle', providerItemId: 'test-reading-' + index, title: 'Reading fixture ' + String(index).padStart(2, '0'),
  mediaType: 'book', ownership: 'owned'
}));
database.providerItems = Object.fromEntries(titles.map(item => [item.id, item]));
database.readingOrders[order] = { title: 'Fixture order', recordRefs: titles.map(item => item.recordRef), updatedAt, revisionRef: randomUUID() };
const ref = titles[50].recordRef;
files.set('test-reading.json', Buffer.from(JSON.stringify(validateDatabase(database))));
files.set('test-setup.html', Buffer.from('<!doctype html><script type="module" src="test-setup.js"></script>'));
const setup = baseline && manifest.version === '1.3.0'
  ? Buffer.from(`import {libraryStorageArea} from './src/background/private-storage.js';
    globalThis.seed=async()=>{await libraryStorageArea(chrome,indexedDB).set({galacticLibraryDatabase:await (await fetch('/test-reading.json')).json()});return true;};`)
  : Buffer.concat([await readFile(new URL('./personal-changes-background-page.js', import.meta.url)), Buffer.from(`
    globalThis.seed=async()=>{await area.set({[KEY]:await file('reading')});await patient(()=>call('migrate'));await patient(()=>call('finishLookupKeys'));return true;};`)]);
files.set('test-setup.js', Buffer.concat([setup, Buffer.from('\nglobalThis.ready=true;')]));
files.set('src/ui/options.js', Buffer.concat([files.get('src/ui/options.js'), Buffer.from('\nglobalThis.ready=true;')]));

const browser = await extensionBrowser({ files, firefox, geckoId: manifest.browser_specific_settings?.gecko.id, timeoutMs: 30000 });
const helpers = `
  const $=selector=>document.querySelector(selector);
  const tab=name=>$('[data-workspace="'+name+'"]').click();
  const button=(root,text)=>[...root.querySelectorAll('button')].find(value=>value.textContent===text);
  const field=label=>$('#reading-workbench [aria-label="'+label+'"]');
  const choose=(label,value,event='change')=>{const el=field(label);el.value=value;el.dispatchEvent(new Event(event,{bubbles:true}));};
  const wait=async predicate=>{for(let n=0;n<200;n++){const result=await predicate();if(result)return result;await new Promise(done=>setTimeout(done,50));}throw Error('Reading workflow did not settle.');};
  const work=()=>$('#reading-workbench');
  const context=()=>({search:field('Reading library search').value,filter:field('Reading progress filter').value,order:field('Selected reading order').value,open:work().open,
    orderPage:work().querySelector('ol').start,itemsPreviousDisabled:button(work(),'Previous reading items').disabled,scroll:scrollY});
  const editor=()=>$('[data-reading-record="${ref}"]');
  const openReading=async()=>{tab('reading');await wait(()=>field('Selected reading order'));};
`;
const run = (evaluate, code) => evaluate(helpers + code);
try {
  let evaluate = await browser.open('test-setup.html');
  await evaluate('return await seed();');
  evaluate = await browser.open('options.html');
  const before = await run(evaluate, `
    await wait(()=>$('#library-items').children.length);
    await openReading();
    choose('Selected reading order', ${JSON.stringify(order)});
    choose('Reading library search','Reading fixture','input');
    choose('Reading progress filter','not-saved');
    button(work(),'Next order entries').click();
    button(work(),'Next reading items').click();
    scrollTo(0,700);
    const before=context();
    button(work().querySelector('ol li'),'Review reading state').click();
    return {before, opened: Boolean(editor()?.closest('.reading-tools')?.open), focused: document.activeElement===editor()?.querySelector('select'),
      visible: Boolean(editor()?.querySelector('select')?.getClientRects().length), state: editor()?.textContent};
  `);
  assert.equal(before.before.orderPage, 51);
  assert.equal(before.before.itemsPreviousDisabled, false);
  assert.ok(before.before.scroll > 0);
  if (baseline) {
    assert.equal(before.opened, false, 'baseline unexpectedly opened the editor');
    const after = await run(evaluate, 'await openReading(); return context();');
    assert.equal(after.order, order);
    assert.equal(after.search, '');
    assert.equal(after.filter, 'all');
    assert.equal(after.orderPage, 1);
    console.log(`PASS ${manifest.version}: reproduced the hidden editor and lost Reading context`);
  } else {
    assert.equal(before.opened, true);
    assert.equal(before.focused, true);
    assert.equal(before.visible, true);
    assert.match(before.state, /Reading status not saved/i);
    const after = await run(evaluate, `
      const edit=editor(),reading=edit.querySelector('[aria-label="Reading status"]'),progress=edit.querySelector('[aria-label="Reading percentage"]');
      reading.value='reading';reading.dispatchEvent(new Event('change',{bubbles:true}));
      progress.value='42';progress.dispatchEvent(new Event('input',{bubbles:true}));
      button(edit,'Save reading state').click();
      await wait(()=>editor()?.textContent.includes('42%'));
      await openReading();
      const after=context();
      if(!work().querySelector('ol li').textContent.includes('42%'))throw Error('Saved progress missing from order');
      const result=work().querySelector('article');
      const resultRef=result.dataset.itemRef;
      button(result,'Review reading state').click();
      if(!document.activeElement.closest('[data-reading-record="'+resultRef+'"]'))throw Error('Search result did not open the selected copy');
      history.back();await wait(()=>!$('#reading-workspace').hidden);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const back=context();
      work().open=false;tab('library');tab('reading');
      return {after,back,collapsed:!work().open};
    `);
    for (const restored of [after.after, after.back]) {
      assert.ok(Math.abs(restored.scroll - before.before.scroll) <= 1, JSON.stringify({ before: before.before, ...after }));
      assert.deepEqual({ ...restored, scroll: 0 }, { ...before.before, scroll: 0 });
    }
    assert.equal(after.collapsed, true);
    await browser.stop();
    await browser.start();
    evaluate = await browser.open('test-setup.html');
    const saved = await evaluate(`const {place,library}=await stored();return {place,state:library.readingStates[${JSON.stringify(ref)}],order:library.readingOrders[${JSON.stringify(order)}].recordRefs.length};`);
    assert.equal(saved.place, 'new', 'the active library must be IndexedDB');
    assert.equal(saved.state.status, 'reading');
    assert.equal(saved.state.progress, 42);
    assert.equal(saved.order, titles.length);
    evaluate = await browser.open('options.html');
    const reopened = await run(evaluate, `
      await wait(()=>work()||$('#library-items').children.length);
      if($('#reading-workspace').hidden)await openReading();
      else await wait(()=>field('Selected reading order'));
      choose('Selected reading order', ${JSON.stringify(order)});
      button(work(),'Next order entries').click();
      button(work().querySelector('ol li'),'Review reading state').click();
      const edit=editor();
      return { status:edit.querySelector('[aria-label="Reading status"]').value, progress:edit.querySelector('[aria-label="Reading percentage"]').value };
    `);
    assert.deepEqual(reopened, { status: 'reading', progress: '42' });
    console.log(`PASS ${firefox ? 'Firefox' : 'Chrome'}: exact-copy editor, tab and Back context, and IndexedDB progress after browser restart`);
  }
} finally {
  await browser.dispose();
}
