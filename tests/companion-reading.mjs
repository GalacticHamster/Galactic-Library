// SPDX-License-Identifier: GPL-3.0-or-later
// The released Humble and Fanatical extensions ask the new storage for matches: their store pages must show
// the same as with Galactic Library 1.3.0, and direct requests of both API versions must get equal answers.
// The archives of the released extensions are used as they are. Only a copy in the disposable profile gets a
// local web address and a test page. Synthetic data only.
//   node tests/companion-reading.mjs [--firefox]        HB_PACKAGE, FAN_PACKAGE and GL_PACKAGE choose other archives
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extensionBrowser } from './helpers/extension-browser.mjs';
import { readArchive } from './helpers/read-archive.mjs';
import { matchingLibrary, matchingRequest } from './matching-library.js';
import { random } from './storage-contract.js';
import { developmentFiles } from '../scripts/package-development.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome', ending = firefox ? '-firefox.zip' : '.zip', started = Date.now(), read = path => readFile(new URL(path, import.meta.url));
const keys = JSON.parse(await read('./fixtures/companion-public-keys.json')), PAGE = 'library-storage.html', READY = 'test-ready.html', ready = '<!doctype html><meta charset="utf-8"><title>Test</title><script src="test-ready.js"></script>';
const archive = async (variable, path) => { const bytes = await (process.env[variable] ? readFile(process.env[variable]) : read(path)); return { files: readArchive(bytes), hash: createHash('sha256').update(bytes).digest('hex').slice(0, 8) }; };
const r = random(23), library = matchingLibrary(r, 900), items = Object.values(library.providerItems), requests = [1, 2].flatMap(version => Array.from({ length: 8 }, () => matchingRequest(r, library, 40, version)));
// Half of the offered titles are in the library, the rest only resembles it.
const offers = media => [...new Set([...items.filter(item => item.mediaType === media).map(item => item.title).slice(0, 25), ...matchingRequest(r, library, 40, 1).items.map(item => item.title)].map(title => title.replace(/[<>&"\s]+/gu, ' ').trim()).filter(Boolean))].slice(0, 45);
const books = offers('book'), games = offers('game'), humble = { bundleData: { tier_order: ['all'], tier_pricing_data: { all: { 'price|money': { amount: 5 } } }, tier_item_data: Object.fromEntries(books.map((title, n) => [`offer-${n}`, { human_name: title }])), tier_display_data: { all: { tier_item_machine_names: books.map((_, n) => `offer-${n}`) } } } };
const products = games.map((title, n) => ({ _id: `synthetic-product-${n}`, name: title, type: 'game' })), bundle = { _id: 'synthetic-bundle', name: 'Synthetic Bundle', slug: 'synthetic', bundles: [{ price: { USD: 500 }, games: products }] };
const page = (heading, cards, extra = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${heading}</title></head><body><h1>${heading}</h1><main><section class="catalogue" data-tier="5"><h2>Pay $5</h2>${cards}</section></main>${extra}<script>globalThis.ready=true;</script></body></html>`;
const pages = {
  '/books/synthetic': ['text/html', page('Humble Books Bundle: Synthetic', books.map((title, n) => `<article class="product" data-index="${n}"><img class="item-image" alt="${title}"><h3>${title}</h3></article>`).join(''), `<script id="webpack-bundle-page-data" type="application/json">${JSON.stringify(humble)}</script>`)],
  '/en/bundle/synthetic': ['text/html', page('Synthetic Games Bundle', products.map((product, n) => `<article class="bundle-product-card" data-index="${n}" data-product-id="${product._id}"><div class="cover-container"><img alt="${product.name}"></div><h2 class="card-product-name">${product.name}</h2></article>`).join(''))],
  '/api/products-group/synthetic/en': ['application/json', JSON.stringify(bundle)],
};
const server = createServer((request, response) => { const [type, body] = pages[new URL(request.url, 'http://127.0.0.1').pathname] ?? ['text/plain', '']; response.writeHead(body ? 200 : 404, { 'content-type': `${type}; charset=utf-8` }); response.end(body); }); await new Promise(done => server.listen(0, '127.0.0.1', done)); const origin = `http://127.0.0.1:${server.address().port}`;

function companion({ files, hash }, role, geckoId, site) {
  const copy = new Map(files), manifest = JSON.parse(copy.get('manifest.json')); if (!firefox) manifest.key = keys[role].publicKeyBase64;
  const local = value => value.startsWith(site) ? 'http://127.0.0.1/*' : value; manifest.host_permissions = [...new Set((manifest.host_permissions ?? []).map(local).concat('http://127.0.0.1/*'))];
  for (const script of manifest.content_scripts) script.matches = [...new Set(script.matches.map(local))].filter(value => value.startsWith('http://127')); manifest.content_scripts = manifest.content_scripts.filter(script => script.matches.length); copy.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  for (const [path, bytes] of copy) if (/\.m?js$/u.test(path)) copy.set(path, Buffer.from(bytes.toString('utf8').replaceAll(site, origin)));
  const content = role === 'HB' ? 'content.js' : 'src/content.js';
  copy.set(content, Buffer.concat([Buffer.from(`
    (() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      const fallback = new URL(location.href).searchParams.has('api-v1');
      const advertised = response => fallback && response?.ok ? {...response, apiVersions:[1]} : response;
      chrome.runtime.sendMessage = function (...args) {
        const message = typeof args[0] === 'string' ? args[1] : null;
        if (message?.type === 'MATCH_ITEMS') {
          const versions = new Set((document.documentElement.dataset.matchApiVersions ?? '').split(',').filter(Boolean));
          versions.add(String(message.apiVersion));
          document.documentElement.dataset.matchApiVersions = [...versions].sort().join(',');
        }
        if (!fallback || !['PING', 'GET_STATUS'].includes(message?.type)) return send(...args);
        if (typeof args.at(-1) !== 'function') return send(...args).then(advertised);
        const callback = args.pop();
        return send(...args, response => callback(advertised(response)));
      };
    })();
  `), copy.get(content)]));
  copy.set(READY, Buffer.from(ready)); copy.set('test-ready.js', Buffer.from('globalThis.ready=true;')); return { files: copy, geckoId, origins: ['http://127.0.0.1/*'], version: manifest.version, hash };
}
const HB = await archive('HB_PACKAGE', `../../HB/dist/Humble-Comic-Library-1.3.0${ending}`), FAN = await archive('FAN_PACKAGE', `../../Fanatical/dist/FanaticalLibrary-1.2.0${ending}`), GL = await archive('GL_PACKAGE', `../dist/Galactic-Library-1.3.0${ending}`).catch(async () => archive('GL_PACKAGE', `../dist/GalacticLibrary-1.3.0${ending}`));
const development = await developmentFiles({ firefox, sameIdentity: true }), released = GL.files;
for (const files of [development, released]) { files.set('test-mixed.json', Buffer.from(JSON.stringify(library))); if (!firefox) files.set('manifest.json', Buffer.from(JSON.stringify({ ...JSON.parse(files.get('manifest.json')), key: keys.GL.publicKeyBase64 }))); }
development.set('personal.js', Buffer.concat([await read('./personal-changes-background-page.js'), await read('./library-reading-storage.js')])); development.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Test</title><script type="module" src="personal.js"></script>'));
released.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Test</title><script type="module" src="personal.js"></script>')); released.set('personal.js', Buffer.from(`import { libraryStorageArea } from './src/background/private-storage.js';\nconst area = libraryStorageArea(chrome, indexedDB); globalThis.place = async name => { await area.set({ galacticLibraryDatabase: await (await fetch('/test-' + name + '.json')).json() }); return true; }; globalThis.ready = true;\n`));

/** What the store page shows (it leaves cards of repeated offers without a badge): every badge with its card, the summary and the details of some titles. */
const SHOWN = { HB: ['.hcl-status-button', '#hcl-summary'], FAN: ['[data-fanatical-library-for]', '[data-fanatical-library-summary]'] };
const shown = role => `const [badge,summary]=${JSON.stringify(SHOWN[role])},count=${role === 'HB' ? books.length : games.length},wait=ms=>new Promise(done=>setTimeout(done,ms)),clean=text=>text.replace(/\\s+/g,' ').trim();
  const labels=()=>[...document.querySelectorAll('[data-index]')].map(card=>[+card.dataset.index,clean(card.querySelector(badge)?.textContent??'')]).sort((a,b)=>a[0]-b[0]);
  let last='',same=0;for(let n=0;n<300&&same<8;n++){await wait(100);const now=JSON.stringify(labels())+clean(document.querySelector(summary)?.textContent??'');same=now===last&&labels().filter(row=>row[1]).length>count*.8&&!/checking|loading/i.test(now)?same+1:0;last=now;}
  if(same<8)throw Error('The page did not settle: '+last.slice(0,1500)+document.body.innerText.slice(0,1500));
  const details=[];for(const [index,label] of labels().filter(row=>row[1]&&row[1]!=='New').slice(0,12)){document.querySelector('[data-index="'+index+'"] '+badge).click();let dialog;for(let n=0;n<40&&!(dialog=document.querySelector('dialog[open]'));n++)await wait(25);if(!dialog)throw Error('No details for '+label);await wait(60);details.push(clean(dialog.textContent));dialog.close();await wait(20);}
  return {labels:labels(),summary:clean(document.querySelector(summary)?.textContent??''),details};`;
const requestsText = JSON.stringify([{ type: 'PING', apiVersion: 1 }, { type: 'GET_STATUS' }, { type: 'GET_STATUS', apiVersion: 1 }, { type: 'GET_REMINDERS', apiVersion: 1 }, ...requests]);
async function run(files, moved) {
  const companions = [companion(HB, 'HB', 'humble-comic-library@galactichamster.com', 'https://www.humblebundle.com'), companion(FAN, 'FAN', 'fanatical-library@galactichamster.com', 'https://www.fanatical.com')], browser = await extensionBrowser({ files, firefox, geckoId: 'galactic-library@galactichamster.com', companions });
  try {
    let evaluate = await browser.open(PAGE); await evaluate(moved ? `await place('mixed');await call('migrate');await patient(()=>call('finishLookupKeys'));return true;` : `return await place('mixed');`); await browser.stopBackground(); const out = {}, target = firefox ? 'galactic-library@galactichamster.com' : keys.GL.id;
    for (const [index, role] of ['HB', 'FAN'].entries()) {
      evaluate = await browser.open(READY, companions[index]); const answers = await evaluate(`const out=[],times=[];for(const request of ${requestsText}){const from=performance.now();out.push(await chrome.runtime.sendMessage(${JSON.stringify(target)},request));times.push(performance.now()-from);}return {out,times};`);
      const url = origin + (role === 'HB' ? '/books/synthetic' : '/en/bundle/synthetic');
      evaluate = await browser.open(url);
      const page = await evaluate(shown(role)), protocol = await evaluate("return document.documentElement.dataset.matchApiVersions;");
      let fallback;
      if (moved) {
        evaluate = await browser.open(url + '?api-v1=1');
        await evaluate(shown(role));
        fallback = await evaluate("return document.documentElement.dataset.matchApiVersions;");
      }
      out[role] = { ...answers, page, protocol, fallback };
    }
    if (moved) {
      // Public Steam catalog identity: https://store.steampowered.com/app/620/Portal_2/
      evaluate = await browser.open(PAGE);
      await evaluate(`const S=await import('./src/lib/storage.js'); await S.mergeProviderItems('steam',[{
        providerItemId:'620',title:'Portal 2',mediaType:'game',ownership:'owned',metadata:{source:'steam-store-browse-items'}
      }]); return true;`);
      for (const [index, role] of ['HB', 'FAN'].entries()) {
        evaluate = await browser.open(READY, companions[index]);
        out[role].identity = await evaluate(`
          const send = message => chrome.runtime.sendMessage(${JSON.stringify(target)}, message);
          const items = [
            {requestId:'id-only', title:'Different fixture label', mediaType:'game', identifiers:{steamAppId:'620'}},
            {requestId:'conflict', title:'Portal 2', mediaType:'game', identifiers:{steamAppId:'400'}},
            {requestId:'title-only', title:'Portal 2', mediaType:'game'}
          ];
          const v2 = await send({type:'MATCH_ITEMS',apiVersion:2,items}), v1 = await send({type:'MATCH_ITEMS',apiVersion:1,items:[items[2]]});
          return {v2, v1};
        `);
      }
    }
    return out;
  } finally { await browser.dispose(); }
}
let failed = 0; const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
try {
  const [now, before] = await Promise.all([run(development, true), run(released, false)]);
  for (const [role, source] of [['HB', HB], ['FAN', FAN]]) try {
    const a = now[role], b = before[role]; for (const [index, answer] of b.out.entries()) { const other = structuredClone(a.out[index]); if (other?.appVersion) { assert.equal(other.appVersion, '1.5.0'); other.appVersion = answer.appVersion; } assert.deepEqual(sorted(other), sorted(answer), `${role}, request ${index}`); }
    const rows = b.out.slice(4).flatMap(answer => answer.results), found = rows.filter(row => ['matches', 'possibleMatches', 'partialMatches'].some(key => row[key]?.length)).length; assert.equal(rows.length, 640); assert.ok(found > 200, `Only ${found} titles have matches.`);
    assert.deepEqual(a.page, b.page, `${role} store page`); const labels = b.page.labels.map(row => row[1]), kinds = new Set(labels); assert.ok(kinds.size >= 3 && b.page.details.length >= 5, JSON.stringify([...kinds]));
    assert.equal(a.protocol, '2', `${role} negotiated MATCH_ITEMS version`);
    assert.equal(a.fallback, '1', `${role} MATCH_ITEMS version for v1-only capability`);
    assert.equal(a.identity.v2.apiVersion, 2);
    const matches = row => [...row.matches, ...row.possibleMatches, ...row.partialMatches];
    const identifierMatch = a.identity.v2.results[0].matches.find(row => row.title === 'Portal 2');
    assert.equal(identifierMatch?.evidence.identityBasis, 'steam-app-id');
    assert.equal(identifierMatch.ownership, 'owned');
    for (const control of a.identity.v2.results.slice(1)) assert(matches(control).every(row => row.evidence.identityBasis !== 'steam-app-id'));
    assert.equal(a.identity.v1.apiVersion, 1);
    assert(a.identity.v1.results[0].matches.some(row => row.title === 'Portal 2' && row.ownership === 'owned'));
    console.log(`PASS ${name}: ${role} (archive ${source.hash}) shows and receives the same as with 1.3.0 ${JSON.stringify({ requests: b.out.length, titles: rows.length, withMatches: found, badges: labels.length, kinds: [...kinds], details: b.page.details.length })}`);
    console.log(`PASS ${name}: ${role} sends negotiated v${a.protocol}, falls back to v${a.fallback} and matches verified Steam AppID 620 with identifier controls`);
  } catch (error) { failed++; console.error(`FAIL ${name}: ${role}\n${error.stack.slice(0, 3000)}`); }
} catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack.slice(0, 3000)}`); } finally { server.close(); }
console.log(`${failed ? failed + ' failed' : 'All passed'} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
