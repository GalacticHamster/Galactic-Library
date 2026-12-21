// Report-only media identity benchmark harness (Phase 1D S0).
// Never packaged in release archives; zero network calls; zero personal paths.
// Usage: node scripts/benchmark-identity.mjs [--mode=baseline|phase1d|current|v2-full] [--out=<json-path>]
// v2-full supplies the phase1d fields on both sides but sends the offer through the
// negotiated MATCH_ITEMS v2 request path (handleExternalApiRequest, apiVersion 2).
// phase1d supplies every benchmark field on both sides and calls the matcher
// directly; it measures the policy's capability, including request fields that
// MATCH_ITEMS v1 does not accept. current restricts saved records to fields
// that GL providers and companions store today and sends each offer through
// the validated MATCH_ITEMS v1 request path, as HB and FAN do.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeProviderItem } from '../src/lib/models.js';
import { matchItems } from '../src/lib/matcher.js';
import { handleExternalApiRequest } from '../src/lib/external-api.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BENCH_PATH = path.join(ROOT, 'tests', 'benchmarks', 'media-identity-benchmark.jsonl');
const VERIF_PATH = path.join(ROOT, 'tests', 'benchmarks', 'benchmark-verification.json');
const POLICY_PATH = path.join(ROOT, 'src', 'lib', 'matching-policy.js');
const args = process.argv.slice(2);
const mode = args.find(a => a.startsWith('--mode='))?.split('=')[1] ?? 'phase1d';
const outPath = args.find(a => a.startsWith('--out='))?.slice(6) ?? null;
if (!['baseline', 'phase1d', 'current', 'v2-full'].includes(mode)) throw new Error('Invalid --mode: use baseline, phase1d, current or v2-full');
const adapter = mode === 'v2-full' ? 'phase1d' : mode;

const MEDIA = { game: 'game', ebook: 'book', comic: 'book', audiobook: 'audiobook', movie: 'movie', tv: 'tv', software: 'software', music: 'game-addon' };
const PROVIDER = { comixology: 'kindle', library: 'humble' };
const OWN = {
  permanent: 'owned', 'free-to-play': 'owned', 'redeemed-key': 'owned', sample: 'owned',
  subscription: 'subscription', borrowed: 'borrowed', rental: 'rental', refunded: 'returned',
  'gifted-away': 'revoked', 'unredeemed-key': 'unknown', 'expired-key': 'expired',
  'family-sharing': 'unknown', 'historical-unverified': 'unknown'
};

// Designated 31 reliable contradiction cases from Phase 0 / Phase 1D roadmap:
// 23 remake/reboot games + 6 Steam AppID conflicts + 1 narrator conflict + 1 comic printing conflict.
const RELIABLE_CONTRADICTION_IDS = new Set([
  'GLB-0001','GLB-0003','GLB-0005','GLB-0007','GLB-0009','GLB-0011','GLB-0013','GLB-0015',
  'GLB-0017','GLB-0019','GLB-0021','GLB-0023','GLB-0025','GLB-0027','GLB-0029','GLB-0031',
  'GLB-0033','GLB-0035','GLB-0037','GLB-0039','GLB-0041','GLB-0043','GLB-0045',
  'GLB-0157','GLB-0159','GLB-0161','GLB-0163','GLB-0165','GLB-0167',
  'GLB-0303','GLB-0403'
]);

// Fields stored today: Kindle publication dates and collected-issue ranges,
// Audible narrators, Steam AppIDs from Steam's own IDs and Fanatical orders.
function mapCurrentMeta(r) {
  const m = r.metadata ?? {}, ids = r.identifiers ?? {}, out = {}, provider = PROVIDER[r.provider] ?? r.provider;
  if (m.authors) out.authors = m.authors;
  if (ids.isbn) out.isbns = ids.isbn;
  if (ids.asin) out.asin = ids.asin;
  if (m.series) out.series = [m.series];
  if (m.run) out.run = String(m.run);
  if (m.contains_issues && /^\d+$/.test(m.contains_issues)) out.issue = m.contains_issues;
  const y = m.release_year ?? m.publication_year ?? m.first_aired;
  if (y && provider === 'kindle') out.publicationDate = String(y);
  if (m.contains_issues && provider === 'kindle' && /^\d+(?:-\d+|,\s*\d+)*$/.test(m.contains_issues)) out.collects = String(m.contains_issues);
  if (m.narrator && provider === 'audible') out.narrators = [m.narrator];
  if (ids.steam_app_id && provider === 'fanatical') out.steamAppId = String(ids.steam_app_id);
  return out;
}

function mapMeta(r, adapterMode) {
  if (adapterMode === 'current') return mapCurrentMeta(r);
  const m = r.metadata ?? {}, ids = r.identifiers ?? {}, out = {};
  if (m.authors) out.authors = m.authors;
  if (ids.isbn) out.isbns = ids.isbn;
  if (ids.asin) out.asin = ids.asin;
  if (m.series) out.series = [m.series];
  if (m.run) out.run = String(m.run);
  if (m.contains_issues && /^\d+$/.test(m.contains_issues)) out.issue = m.contains_issues;
  const y = m.release_year ?? m.publication_year ?? m.first_aired;
  if (y) out.publicationDate = String(y);
  if (m.narrator && (adapterMode === 'phase1d' || r.provider === 'audible')) out.narrators = [m.narrator];
  if (ids.steam_app_id && (adapterMode === 'phase1d' ? ['steam', 'humble', 'fanatical'].includes(PROVIDER[r.provider] ?? r.provider) : r.provider === 'fanatical')) {
    out.steamAppId = String(ids.steam_app_id);
  }
  if (adapterMode === 'phase1d') {
    if (m.developer) out.developers = [m.developer];
    if (m.director) out.directors = [m.director];
    if (m.translator) out.translators = [m.translator];
    if (m.abridgement) out.abridgement = String(m.abridgement);
    if (m.contains_issues && /^\d+(?:-\d+|,\s*\d+)*$/.test(m.contains_issues)) out.containsIssues = String(m.contains_issues);
  }
  return out;
}

function toItem(r, idx, titleOverride, adapterMode) {
  const provider = PROVIDER[r.provider] ?? r.provider;
  const providerItemId = provider === 'steam' && r.identifiers?.steam_app_id ? String(r.identifiers.steam_app_id) : `bench-${idx}`;
  return normalizeProviderItem({
    provider, providerItemId, title: titleOverride ?? r.title,
    mediaType: MEDIA[r.media_type] ?? r.media_type,
    ownership: OWN[r.entitlement] ?? 'owned',
    metadata: mapMeta(r, adapterMode)
  });
}

// The MATCH_ITEMS v1 fields HB and FAN send: no years, creators other than
// authors, or Steam AppIDs; series and run are strings.
function toCurrentRequest(r) {
  const m = r.metadata ?? {}, ids = r.identifiers ?? {}, identifiers = {};
  if (ids.isbn) identifiers.isbn = ids.isbn[0];
  if (ids.asin) identifiers.asin = ids.asin;
  return {
    title: r.title,
    mediaType: MEDIA[r.media_type] ?? r.media_type,
    ...(m.authors ? { authors: m.authors } : {}),
    ...(m.series ? { series: String(m.series) } : {}),
    ...(m.run ? { run: String(m.run) } : {}),
    ...(Object.keys(identifiers).length ? { identifiers } : {})
  };
}

function toRequest(r, adapterMode) {
  const m = r.metadata ?? {}, ids = r.identifiers ?? {}, identifiers = {};
  if (ids.isbn) identifiers.isbn = ids.isbn[0];
  if (ids.asin) identifiers.asin = ids.asin;
  if (ids.steam_app_id) identifiers.steamAppId = String(ids.steam_app_id);
  const y = m.release_year ?? m.publication_year ?? m.first_aired;
  const extra = adapterMode === 'phase1d' ? {
    ...(y ? { publicationDate: String(y) } : {}),
    ...(m.developer ? { developers: [m.developer] } : {}),
    ...(m.director ? { directors: [m.director] } : {}),
    ...(m.translator ? { translators: [m.translator] } : {}),
    ...(m.narrator ? { narrators: [m.narrator] } : {}),
    ...(m.abridgement ? { abridgement: String(m.abridgement) } : {}),
    ...(m.contains_issues ? { containsIssues: String(m.contains_issues) } : {})
  } : {};
  return {
    title: r.title,
    mediaType: MEDIA[r.media_type] ?? r.media_type,
    ...(m.authors ? { authors: m.authors } : {}),
    ...(m.series ? { series: [m.series] } : {}),
    ...(m.run ? { run: String(m.run) } : {}),
    ...extra,
    ...(Object.keys(identifiers).length ? { identifiers } : {})
  };
}

const expectedClass = ind => ['Owned', 'Owned elsewhere'].includes(ind) ? 'owned' : ind === 'New' ? 'new' : 'possible';
const glClass = res => res.owned ? 'owned' : (res.matches.length || res.possibleMatches.length || res.partialMatches.length) ? 'possible' : 'new';
// S5 counterfactual (report only, F-P2-09): an Owned decision supported solely by
// title-only exact matches (no identifier hit, no reviewed or compatible-creator
// evidence) would become Possible under a title-only homonym downgrade.
const TITLE_ONLY_REASONS = new Set(['Matching full book title with no conflicting identity evidence.', 'Exact normalized title with no conflicting edition evidence.']);
const titleOnlyOwned = res => Boolean(res.owned) && res.matches.length > 0 && res.matches.every(m => TITLE_ONLY_REASONS.has(m.reason) && !(m.evidence?.authors?.length));

const policySrc = fs.readFileSync(POLICY_PATH, 'utf8').replace(/\r\n/g, '\n');
const s = policySrc.indexOf('// BEGIN SHARED MATCHING POLICY');
const e = policySrc.indexOf('// END SHARED MATCHING POLICY') + '// END SHARED MATCHING POLICY'.length;
const policySha256 = crypto.createHash('sha256').update(policySrc.slice(s, e)).digest('hex').slice(0, 16);

const benchRaw = fs.readFileSync(BENCH_PATH, 'utf8');
const benchSha256 = crypto.createHash('sha256').update(benchRaw.replace(/\r\n/g, '\n')).digest('hex');
const rows = benchRaw.trim().split('\n').map(JSON.parse);
const verification = fs.existsSync(VERIF_PATH) ? JSON.parse(fs.readFileSync(VERIF_PATH, 'utf8')) : { cases: {} };

const results = [];
let skipped = 0;
const t0 = performance.now();
for (const c of rows) {
  if (c.media_type === 'bundle') { skipped++; continue; }
  let out, error = null, s5 = null;
  try {
    const recs = [toItem(c.library_record, 0, undefined, adapter)];
    const md = c.library_record.metadata ?? {};
    (md.also_owned ?? []).forEach((t, i) => recs.push(toItem(c.library_record, i + 1, t, adapter)));
    (md.also_in_library ?? []).forEach((x, i) => recs.push(toItem({ ...c.library_record, metadata: { release_year: x.release_year } }, 100 + i, x.title, adapter)));
    const items = Object.fromEntries(recs.map(x => [x.id, x]));
    if (mode === 'current') {
      const request = toCurrentRequest(c.offered_record);
      if (!['game', 'book', 'audiobook', 'software'].includes(request.mediaType)) out = 'unsupported';
      else {
        const response = handleExternalApiRequest({ providerItems: items, providers: {}, providerProfiles: {} }, { type: 'MATCH_ITEMS', apiVersion: 1, items: [request] });
        if (!response.ok) throw new Error(response.error);
        out = glClass(response.results[0]); s5 = titleOnlyOwned(response.results[0]) ? 'possible' : out;
      }
    } else if (mode === 'v2-full') {
      const { title, mediaType, identifiers, ...attributes } = toRequest(c.offered_record, 'phase1d');
      // v2 carries series as a single string attribute (as HB and FAN send it).
      if (Array.isArray(attributes.series)) attributes.series = attributes.series.join(', ');
      const response = handleExternalApiRequest({ providerItems: items, providers: {}, providerProfiles: {} }, { type: 'MATCH_ITEMS', apiVersion: 2, items: [{ title, mediaType, ...(identifiers ? { identifiers } : {}), attributes }] });
      if (!response.ok) throw new Error(response.error);
      const result = response.results[0];
      if (result.status === 'error') throw new Error(result.errorCode + ': ' + result.error);
      out = glClass(result); s5 = titleOnlyOwned(result) ? 'possible' : out;
    } else { const result = matchItems(items, [toRequest(c.offered_record, mode)])[0]; out = glClass(result); s5 = titleOnlyOwned(result) ? 'possible' : out; }
  } catch (err) { error = String(err.message ?? err); out = 'error'; }
  const ver = verification.cases?.[c.case_id]?.status ?? (c.case_origin === 'synthetic' ? 'synthetic-by-construction' : 'unverified-domain-knowledge');
  results.push({
    case_id: c.case_id, split: c.split, media_type: c.media_type, tags: c.scenario_tags ?? [],
    relationship: c.expected_identity_relationship, expected_indicator: c.expected_indicator,
    expected: expectedClass(c.expected_indicator), gl: out, s5_gl: s5 ?? out, error, origin: c.case_origin,
    verification: ver, reliable_contradiction: RELIABLE_CONTRADICTION_IDS.has(c.case_id)
  });
}
const totalMs = +(performance.now() - t0).toFixed(1);

function summarize(rs) {
  rs = rs.filter(r => r.gl !== 'unsupported');
  const cls = ['owned', 'possible', 'new', 'error'];
  const cm = Object.fromEntries(['owned', 'possible', 'new'].map(ex => [ex, Object.fromEntries(cls.map(g => [g, 0]))]));
  for (const r of rs) cm[r.expected][r.gl]++;
  const n = rs.length;
  const agree = rs.filter(r => r.expected === r.gl).length;
  const predOwned = rs.filter(r => r.gl === 'owned');
  const falseOwned = predOwned.filter(r => r.expected !== 'owned');
  const expOwned = rs.filter(r => r.expected === 'owned');
  const falseNew = rs.filter(r => r.gl === 'new' && r.expected !== 'new');
  const possible = rs.filter(r => r.gl === 'possible').length;
  return {
    n,
    agreement: n ? +(agree / n).toFixed(4) : null,
    owned_precision: predOwned.length ? +(1 - falseOwned.length / predOwned.length).toFixed(4) : null,
    owned_recall: expOwned.length ? +(expOwned.filter(r => r.gl === 'owned').length / expOwned.length).toFixed(4) : null,
    false_owned: falseOwned.length,
    false_new: falseNew.length,
    possible,
    errors: rs.filter(r => r.gl === 'error').length,
    confusion: cm
  };
}

// Run S2 normalization probes.
const policy = globalThis.LibraryMatchingPolicy;
const s2Probes = [
  { id: 'trademark-before-nfkc', pass: policy.presentationTitle('DOOM™', 'game') === policy.presentationTitle('Doom', 'game') && policy.presentationTitle('Example® Book©', 'book') === policy.presentationTitle('Example Book', 'book') && policy.presentationTitle('Brand℠ App', 'software') === policy.presentationTitle('Brand App', 'software') },
  { id: 'particle-surname-le-guin', pass: policy.authorRelation(['Ursula K. Le Guin'], ['Le Guin, Ursula K.']) === 'same' && policy.authorRelation(['U. K. Le Guin'], ['Ursula K. Le Guin']) === 'variant' && policy.authorRelation(['Vincent van Gogh'], ['V. van Gogh']) === 'variant' && policy.authorRelation(['Ludwig von Mises'], ['L. von Mises']) === 'variant' && policy.authorRelation(['Gabriel de la Torre'], ['G. de la Torre']) === 'variant' },
  { id: 'dotted-acronym-with-subtitle', pass: (() => {
    const item = normalizeProviderItem({ provider: 'steam', providerItemId: '21090', title: 'F.E.A.R. 2: Project Origin', mediaType: 'game', ownership: 'owned' });
    return matchItems({ [item.id]: item }, [{ title: 'FEAR 2: Project Origin', mediaType: 'game' }])[0].owned === true;
  })() },
  { id: 'normalized-idempotence', pass: ['DOOM™: Eternal® (Deluxe)', 'F.E.A.R. 2: Project Origin', 'The Sandman Vol. 02 (Digital)'].every(t => policy.presentationTitle(policy.presentationTitle(t, 'book'), 'book') === policy.presentationTitle(t, 'book')) }
];

const tagBreakdown = {};
for (const r of results) {
  for (const t of r.tags) {
    (tagBreakdown[t] ??= []).push(r);
  }
}

const summary = {
  generated_at: new Date().toISOString(),
  node: process.version,
  mode,
  policy_version: policy.POLICY_VERSION ?? 'unversioned',
  policy_sha256: policySha256,
  benchmark_sha256: benchSha256,
  cases_run: results.length,
  unsupported_media_cases: results.filter(r => r.gl === 'unsupported').length,
  bundles_skipped: skipped,
  total_ms: totalMs,
  overall: summarize(results),
  s5_title_only_downgrade: summarize(results.map(r => ({ ...r, gl: r.s5_gl }))),
  reliable_contradictions_31: summarize(results.filter(r => r.reliable_contradiction)),
  reliable_contradiction_false_owned: results.filter(r => r.reliable_contradiction && r.gl === 'owned').map(r => r.case_id),
  by_split: Object.fromEntries(['dev', 'heldout'].map(sp => [sp, summarize(results.filter(r => r.split === sp))])),
  by_media: Object.fromEntries([...new Set(results.map(r => r.media_type))].map(m => [m, summarize(results.filter(r => r.media_type === m))])),
  by_verification: Object.fromEntries([...new Set(results.map(r => r.verification))].map(v => [v, summarize(results.filter(r => r.verification === v))])),
  by_tag: Object.fromEntries(Object.entries(tagBreakdown).filter(([, arr]) => arr.length >= 2).map(([t, arr]) => [t, summarize(arr)])),
  s2_probes: s2Probes,
  false_owned_cases: results.filter(r => r.gl === 'owned' && r.expected !== 'owned').map(r => r.case_id),
  false_new_cases: results.filter(r => r.gl === 'new' && r.expected !== 'new').map(r => r.case_id),
  error_messages: [...new Set(results.filter(r => r.error).map(r => r.error))]
};

if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(summary, null, 2) + '\n');
}
console.log(JSON.stringify({
  mode: summary.mode,
  policy_version: summary.policy_version,
  policy_sha256: summary.policy_sha256,
  overall: summary.overall,
  reliable_contradictions_31: {
    n: summary.reliable_contradictions_31.n,
    false_owned: summary.reliable_contradictions_31.false_owned,
    false_owned_ids: summary.reliable_contradiction_false_owned
  },
  by_media: Object.fromEntries(Object.entries(summary.by_media).map(([k, v]) => [k, { n: v.n, agreement: v.agreement, owned_precision: v.owned_precision, owned_recall: v.owned_recall, false_owned: v.false_owned, false_new: v.false_new, possible: v.possible }])),
  s2_probes: summary.s2_probes,
  errors: summary.error_messages
}, null, 2));
