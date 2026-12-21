import assert from 'node:assert/strict';
// Console profiles keep only a keyed account value; never the raw page fingerprint.
export function assertConsoleBound(profile,fingerprint){
 assert.equal(profile.sourceAccountFingerprint,undefined,'Raw console fingerprint must not be stored');
 assert.equal(profile.accountBinding?.status,'verified');assert.equal(profile.accountBinding.strength,'legacy-console');
 assert.match(profile.accountBinding.hmac,/^[a-f0-9]{64}$/u);assert.notEqual(profile.accountBinding.hmac,fingerprint);
}
// A backup carries no console account value; restore marks it for re-verification.
export function assertConsoleBackupStripped(profile){
 assert.equal(profile.sourceAccountFingerprint,undefined);
 assert.deepEqual(profile.accountBinding&&{status:profile.accountBinding.status,hmac:profile.accountBinding.hmac,secretId:profile.accountBinding.secretId},{status:'needs-reverify',hmac:null,secretId:null});
}
// Backup round trip equals the saved library except for the stripped console binding.
export function withoutConsoleBinding(database){
 const copy=structuredClone(database);
 for(const p of Object.values(copy.providerProfiles))if(['nintendo','playstation','xbox'].includes(p.provider)){delete p.sourceAccountFingerprint;delete p.accountBinding;}
 return copy;
}
