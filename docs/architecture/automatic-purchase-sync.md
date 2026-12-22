# Automatic saved-purchase synchronization

This design extends purchase handoff version 1; it does not replace its transport or merge rules. Galactic Library coordinates an additive round trip for each safely mapped Humble or Fanatical account. No storefront acquisition, ownership inference or deletion propagation is involved.

## Consent and account identity

`galacticPurchaseSharing` stores version 1 of the opt-out model, with provider-specific boolean choices. Missing legacy preferences initialize to on; valid explicit false values, including future version markers, are never reset. Malformed settings fail closed. The preference is outside the library/backup replacement scope and separate from account mappings.

Trusted, provider-scoped `GH_PURCHASE_SYNC_DISCOVER` reports capability, sharing availability and saved account descriptors. GL initiates new-model mappings to avoid reciprocal setup races. A new companion can use the existing handshake with an older GL. The single saved provider account on each side is paired automatically regardless of current or historical occupancy. This is explicit product policy, not independent login verification. Multiple accounts reuse an existing verified mapping or require a decision; a conflicting confirmed mapping is not replaced silently. Setup tickets record the single-account policy and recheck cardinality at the receiver before accepting. Reverse-verified ACCEPT tickets still check the actual initiating peer, both stable IDs and current fingerprints. Unsolicited or stale messages cannot grant a mapping.

GL uses provider-profile UUIDs; companions embed stable UUIDs with active and archived purchase datasets. Renames do not change identity. Restore resets live mappings while preserving the sharing preference. A previously verified mapping may be reconstructed only when its exact dataset IDs remain present and no conflicting live mapping exists; a new/missing ID requires repair. Foreign identities, provider mismatches and duplicate IDs remain rejected.


## Durable state machine

Each provider has at most one automatic relationship per extension in this initial version. Its small persisted state includes relationship UUID, actual authorized peer ID, local/remote stable account IDs, both confirmations, pending intent, completed fingerprint pair, last success, retry count/deadline, and bounded error/skip details. It contains no duplicate purchase library.

States are disconnected, confirmation needed, pending, syncing, synced, waiting for companion, and attention required. Legacy remote proposals alone are not identity evidence; ACCEPT verifies a live local setup ticket at the actual initiating peer before consent can be persisted. Advanced disconnect clears the mapping; only the versioned sharing preference records a persistent opt-out. Disabling sharing blocks raw snapshot/chunk/offer requests and guarded saves, including requests from older peers. Every operation checks consent, actual sender, provider and relationship UUID again; late responses cannot reactivate a disconnected mapping.

GL pulls the mapped companion snapshot through the existing chunk/hash validation and guarded atomic import, then asks the companion to pull GL's committed snapshot through that same importer. Account references/stamps are freshly resolved on each leg. Completion follows both confirmed commits, never an offer or transport acknowledgment alone.

## Changes, fingerprints and recovery

Only meaningful committed provider purchases schedule work. Scans remain protected by existing scan/import guards. Changes coalesce; synchronization's own writes may produce another check but fingerprints suppress an unchanged round trip. Fingerprints cover validated transferable purchases with deterministic key/record ordering, excluding snapshot UUID, capture time and account display labels. Each side's fingerprint is tracked separately because their record representations need not match.

Pending intent is persisted before transfer. A worker restart retries from committed state, not an in-memory cursor. Imports remain idempotent; an uncertain response requires rereading both sides and comparing the last observed pair before replay. Successful merges never append redundant history solely for a check. Durable one-shot alarms provide bounded exponential retry; startup and authenticated reconnect notifications also wake pending work. No continuous polling or keepalive is added. The alarms permission is required solely for this recovery contract.

Conflicts follow existing adapters. Automatic imports additionally skip contradictory known concrete media or native purchase associations instead of overwriting them; manual recovery retains its existing behavior. Richer merges fill missing information and retain existing nonempty facts, rather than choosing a last writer. Supported safe subsets can commit; excluded records remain in their source and appear under Advanced. No automatic identity/category correction is introduced. Manual pending offers remain separate and require their original approval.

The `skipped` counter sums rows the two receiving adapters did not apply during the last transfer round. It is retained when matching fingerprints avoid another transfer. Receiving adapters count unchanged records separately. Source projection can also omit rows before transmission and is measured separately. Causes for receiver skips include unsupported media, conflicting saved media or purchase associations, and a purchase-occurrence limit. An automatic Fanatical receive that holds every row returns its skip count, so the coordinator can still complete the other leg and apply its existing empty-library safeguard.

For a settled Fanatical connection, **Check sync connection → Export connection report** in Galactic Library adds `fanaticalAccounting`. It compares the currently saved FAN records, the validated projected rows and GL provider records in the mapped account and across accounts. `omittedBeforeTransfer` measures the gap between the source and its projection. `sourceProductIdsAlreadyInGl` counts exact native IDs in the mapped account, including IDs whose incoming updates would be held. The `ifAppliedNow` preview separates new, updated, unchanged and skipped rows. The reasons distinguish unsupported wire media, conflicts with a saved record and the occurrence limit. It uses the same receipt rules on a copy of the destination. The report contains counts only and writes no purchase records or checkpoints. If the connection or accounts change during the check, run it again once sharing settles.

`lastBidirectionalSkipped` preserves the historical aggregate for comparison. The current preview checks FAN-to-GL only and cannot recover the direction or cause of a historical skip. GL's provider view counts stored provider records across its saved accounts. Library views can count canonical titles instead. FAN's scan report and either GL view can therefore show different totals even when all eligible purchases are represented.

## Resolved: a manual import during an automatic sync

Resolved in GL 1.3.0, HB 1.3.0 and FAN 1.2.0. This section describes earlier versions.

One transfer service holds a single import lock. If a manual (Advanced) import is running when an automatic sync tries to import, the sync fails with `A purchase handoff is already importing. Wait for it to finish.` `failureKind` in `shared/purchase-sync.js` does not recognize that message, so it is classified `operation-failed`. That code is not retryable: the relationship moves to Needs attention and waits for the user to repair or retry, instead of retrying on the normal backoff.

No purchases are lost. The lock is taken before any write, so the refused import changes nothing, and the manual import completes normally. The next successful sync after a retry or repair transfers any remaining changes, and fingerprints prevent duplicates. The browser suites reproduce this when automatic sync and the manual-handoff checks overlap.

The fix adds `already importing` to the `source-busy` pattern in `failureKind`, which retries with backoff like `still saving`. It is mirrored to all three extensions. Each extension classifies its own failures, so a peer on an older version can still stop with Needs attention. Deferred on 2026-11-13 so that HB 1.1.1 ships without shared-code changes and FAN 1.0.5 (published) is not modified.

In Chrome, `--collision` also times out intermittently in its second phase's recovery step, after every data-integrity assertion has passed: GL's `syncNow` over about 11,000 synthetic records can exceed the harness's 20-second browser-command limit. This is probably harness timing or performance, not lost data; see the GL 1.0.3 release record in `docs/development/1.0-submission.md`.

## Known issue: duplicate after a manual restore

Medium severity; priority for the next release. When a companion's saved purchases are cleared and restored from GL with a manual (Advanced) import, and automatic sharing then runs, GL can end up with a second record (a new item reference, same source) for a purchase it already held. Ownership queries then return both. No purchase is lost. It reproduces in Chrome and Firefox with the published GL 1.0.2, HB 1.0.3 and FAN 1.0.5 as well as the GL 1.0.3 and HB 1.1.1 candidates. The extent across a restored library has not been measured.

The regression test is the default (manual) mode of `scripts/check-purchase-handoff-browser.mjs`: its `afterQuery` assertion compares ownership answers before and after the round trip. Keep it unchanged; it is expected to fail until the defect is fixed. The cause has not been diagnosed. The fix belongs in shared purchase-sync code and should ship as a coordinated GL, HB and FAN update, like the collision fix above.

November 16 investigation isolated the two records to **different GL profiles**:
the automatically mapped unnamed profile and a separately created `Personal`
profile requested by the manual fixture. The native product ID and purchase ID
remain identical through GL → HB → GL; importing back into the same profile is
idempotent. Automatic sharing continues using its existing mapping, rather than
silently adopting the manual destination. The original browser assertion remains
unchanged and failing. Do not deduplicate these records across profiles or alter
an established mapping based on titles or equal purchase tokens alone. A follow-up
must define how manual restore confirms/reuses or explicitly repairs the mapped
destination, including intentional separate-account transfers. No production
identity/reconciliation change has been made for this case.

## UI and validation

Normal UI shows the default-on sharing checkbox, disclosure, status and last success. Account choices, repair, retry and diagnostics are under Advanced. The former direction/preview/offer/import workflow remains under Advanced. Validation covers synthetic account lifecycles, all four propagation directions, replay/no-change storage growth, actual packaged Chrome/Firefox messaging, and restart/retry handling. Real installed extensions and personal backups are never used as test destinations.
