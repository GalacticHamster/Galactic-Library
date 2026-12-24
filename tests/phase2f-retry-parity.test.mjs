// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 2F (F-P2-03): GOG, Epic and Kobo share one retry/backoff policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providerContext } from './provider-snapshots.js';

const helper = file => { const s = readFileSync(new URL('../src/providers/' + file, import.meta.url), 'utf8').replace(/\r\n/gu, '\n'); const a = s.indexOf('  const RETRY='), b = s.indexOf('\n  }\n', s.indexOf('async function retryingFetch', a)); return s.slice(a, b); };
const product = id => ({ id, title: `Synthetic retry game ${id}` });
const page = (ids, totalPages = 1) => ({ ok: true, status: 200, json: async () => ({ products: ids.map(product), totalPages, totalProducts: ids.length }) });
async function gog(replies) {
  let requests = 0; const delays = [];
  const c = providerContext('gog', async () => { const r = replies[Math.min(requests++, replies.length - 1)]; if (r instanceof Error) throw r; return r; }, { setTimeout: (cb, ms) => { delays.push(ms); cb(); return 0; } });
  try { return { result: await c.GalacticGog.fetchGogGames(() => {}), requests, delays }; } catch (error) { return { error, requests, delays }; }
}

test('Phase 2F: GOG, Epic and Kobo use an identical retry helper', () => {
  const [g, e, k] = ['gog.js', 'epic.js', 'kobo.js'].map(helper);
  assert(g.includes('maxRetries:3,baseBackoffMs:200,maxRetryAfterMs:30000'));
  assert.equal(e, g); assert.equal(k, g);
});

test('Phase 2F: GOG retries transient failures with backoff and stops on authentication', async () => {
  const transient = await gog([{ ok: false, status: 503, headers: { get: () => null } }, Error('network'), page([1, 2])]);
  assert.equal(transient.error, undefined); assert.equal(transient.result.items.length, 2); assert.equal(transient.result.retries, 2);
  assert.deepEqual(transient.delays, [200, 400]);
  const limited = await gog([{ ok: false, status: 429, headers: { get: name => name === 'retry-after' ? '2' : null } }, page([1])]);
  assert.equal(limited.result.items.length, 1); assert.deepEqual(limited.delays, [2000], 'Retry-After is honoured');
  const tooLong = await gog([{ ok: false, status: 429, headers: { get: () => '120' } }, page([1])]);
  assert(tooLong.error, 'A Retry-After beyond 30 s is not waited for'); assert.equal(tooLong.requests, 1);
  const persistent = await gog([{ ok: false, status: 503, headers: { get: () => null } }]);
  assert(persistent.error); assert.equal(persistent.requests, 4); assert.deepEqual(persistent.delays, [200, 400, 800]);
  const auth = await gog([{ ok: false, status: 401, headers: { get: () => null } }, page([1])]);
  assert.match(auth.error.message, /authorize/); assert.equal(auth.requests, 1, 'Authentication failures are never retried');
});
