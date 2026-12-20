// Cross-repository shared matching policy version & LF-SHA-256 parity check (Phase 1D S1).
// Usage: node scripts/check-matching-policy.mjs [--hb=<path>] [--fan=<path>] [--optional-peers]
import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const START = '// BEGIN SHARED MATCHING POLICY';
const END = '// END SHARED MATCHING POLICY';
const args = process.argv.slice(2);
const argVal = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const optionalPeers = args.includes('--optional-peers');

const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'matching-policy-pin.json'), 'utf8'));

function inspectPolicy(label, filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  const s = raw.indexOf(START);
  const e = raw.indexOf(END);
  if (s < 0 || e <= s) throw new Error(`${label}: missing shared matching policy markers in ${filePath}`);
  const block = raw.slice(s, e + END.length);
  const sha256 = crypto.createHash('sha256').update(block).digest('hex');
  const ctx = vm.createContext({});
  vm.runInContext(block, ctx);
  const p = ctx.LibraryMatchingPolicy;
  return { label, sha256, policyVersion: p?.POLICY_VERSION ?? null, normalizerVersion: p?.NORMALIZER_VERSION ?? null };
}

const checks = [inspectPolicy('GL', path.join(ROOT, 'src', 'lib', 'matching-policy.js'))];
const hbRoot = argVal('hb') ?? process.env.MATCHING_PEER_HB ?? path.resolve(ROOT, '..', 'HB');
const fanRoot = argVal('fan') ?? process.env.MATCHING_PEER_FAN ?? path.resolve(ROOT, '..', 'Fanatical');
for (const [label, file] of [['HB', path.join(hbRoot, 'shared.js')], ['FAN', path.join(fanRoot, 'src', 'shared.js')]]) {
  if (fs.existsSync(file)) checks.push(inspectPolicy(label, file));
  else if (!optionalPeers) throw new Error(`${label}: peer file not found`);
}

let failed = false;
for (const c of checks) {
  const ok = c.sha256 === pin.sha256 && c.policyVersion === pin.policyVersion && c.normalizerVersion === pin.normalizerVersion;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.label}: policy=${c.policyVersion} normalizer=${c.normalizerVersion} sha256=${c.sha256.slice(0, 16)}`);
  if (!ok) failed = true;
}
if (failed) {
  console.error(`Expected policy=${pin.policyVersion} normalizer=${pin.normalizerVersion} sha256=${pin.sha256.slice(0, 16)}`);
  process.exit(1);
}
