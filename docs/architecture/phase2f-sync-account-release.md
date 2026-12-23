# Phase 2F — Sync Reliability, Account Safety, Privacy and Release Acceptance

Phase 2F completes the Phase 2 cycle on `feat/phase2f-sync-account-release` in Galactic Library (GL), Humble Library (HB) and Fanatical Library (FAN), based on the accepted Phase 2E checkpoints (GL `69df332`, HB `6dafdc1`, FAN `b56e34c`). It implements the Phase 2F release gates and prepares, but does not perform, coordinated release-candidate preparation. Versions, tags, packages and extension IDs are unchanged.

## 1. Account resolution (release gate)

The account-binding verdicts from Phase 2C (`account-mismatch`, `matched-other-profile`, `ambiguous-multi-account`, `needs-reverify`) are now user-resolvable in the provider panel, where scans start.

- **Before Phase 2F:** the worker dropped `confirmAccountReplace` and replied with only an error message. The console "replace" outcome could not be reached.
- **What the worker replies:** for user-resolvable errors only, `resolution: {code, options, matchedProfileId?, profileLabel?}`. It never includes account identifiers or keyed values. Replacement is forwarded only for explicitly confirmed starts and is stored on that one scan lease.
- **Different account** (`account-mismatch`): the panel offers *Save as a separate account*, *Use "name" for this account* (replace) and *Cancel*.
- **Account already saved under another name** (`matched-other-profile`): the panel offers *Update "name" instead*.
- **Ambiguous destination:** the panel offers *Choose account*, which opens the account selector without starting a scan.
- **How a choice runs:** each choice restarts the same action once, with one explicit change. Cancel changes nothing.
- **Unchanged rules:**
  - Missing identity, restored backups and regenerated secrets assume continuity; ordinary single-account Quick and Full Updates stay automatic.
  - Overlapping purchases never establish identity.
  - An account change between scan start and save always aborts that scan.
- **No new detection:** no new provider mismatch detection was enabled. Only the console providers supply account evidence.

## 2. Console account binding (HMAC migration)

Nintendo, PlayStation and Xbox profiles stored an unsalted SHA-256 account hash (`sourceAccountFingerprint`), and backups exported it.

| Aspect | Phase 2F behavior |
|---|---|
| Saved form | `accountBinding {status: 'verified', strength: 'legacy-console', hmac: HMAC(installSecret, provider, fingerprint), secretId}`; the raw page fingerprint is never persisted |
| Leases, completions, observation entries | Carry the keyed value (`consoleBindingKey`) |
| Migration | Queued writer operation `migrateConsoleAccountBindings` after an extension update and at browser startup. The install secret is persisted first, then one atomic database write. A completion flag is recorded only after that save; a failed or interrupted run leaves the legacy value and retries with the same secret |
| Restore | Older backups that still hold raw fingerprints are keyed under this installation's secret before they reach storage |
| Backups and views | Carry no console account value (backups: `needs-reverify`; views: keyed fields nulled, legacy value omitted) |
| Unknown relation (restored, never bound, or secret regenerated) | Continuity: the scan proceeds and the next commit rebinds |
| Affirmative mismatch | User-resolvable (§1); single-use replacement confirmation |
| Pre-upgrade leases | A lease holding a raw fingerprint still commits for the same account |
| Account-ID binding path | Consoles bypass it, so multi-profile console scans keep their fingerprint guard |

`STORAGE_OPERATIONS` stays at 98: `saveKoboOwnershipAssumption` was removed (§5) and `migrateConsoleAccountBindings` added (logical stores `accounts`, `meta`).

## 3. Sync completeness and retirement (F-P2-03)

`src/lib/retirement-policy.js` defines the shared verdicts `complete | partial | failed | aborted` with reason codes. They are derived from commit diagnostics (`commitCompleteness`) and from saved sync health (`healthCompleteness`), with no stored schema change.

- **Absence evidence:** only a complete, eligible Full scan counts. That means a validated complete snapshot with no failed requests, no reported incompleteness and no coverage limit; the Fanatical array-only index is informational. Partial, failed, capped and reported-incomplete scans and Quick updates never mark or retire records. Before Phase 2F, a Full replace archived omissions even when its diagnostics reported failed requests or a coverage limit.
- **Two-miss retirement:** a record missing from one eligible scan stays active, unchanged, and is marked in provider state as `missingCandidates` (recordRef → `{since, attemptRef}`; validated, bounded, kept in backups). A later, distinct eligible miss moves it to Earlier imports with its first-missed date. Observing the record again in any scan clears the mark.
- **Shrink hold:** a scan that would retire at least 5 records and at least 20% of the account's records retires nothing and counts no misses. It is reported as partial (`coverageLimit: 'shrink-hold'`).
- **Reporting:** `syncHealth.differences.missing` counts records actually retired.
- **Sync details:** they explain every coverage limitation in plain language (previously the Fanatical index text was shown for every provider), the completeness verdict, and pending records.
- **Retry parity:** GOG, Epic and Kobo use one identical helper.
  - Three retries with 200/400/800 ms backoff; `Retry-After` is honoured up to 30 s, and a longer wait is not retried.
  - Only transport errors and HTTP 429/500/502/503/504 are retried; 401/403 never are.
  - Retries are reported with the scan.
- **Steam:** reports its real failed metadata-request count. Steam ownership enumeration remains additive.
- **Page and scroll caps:** these already end scans as incomplete (`limitReached`, `page-limit`) and need no change. **Manning** keeps stripping `fullSyncAt` until pagination is verified live.
- **Known limitation:** a genuine removal of at least 5 records and at least 20% of an account in one step stays held. Those records remain listed as owned until corrected individually.

## 4. Purchase synchronization: CONFIRM, epoch and collisions

The coordinator's existing safeguards were verified and left unchanged:

- a monotonic `epoch` per relationship;
- relationship ID and peer checks on every message;
- `inFlight` recovery that inspects the destination before replaying;
- stale-relationship rejection for DISCONNECT, CONFIRM and APPLY.

Investigation of the intermittent Firefox `--collision` failure (reproduced in 4 of 8 runs) found a production defect, not harness timing:

1. A manual import held the writer lock.
2. The automatic sync's "already importing" failure was classified `operation-failed` (non-retryable). GL stopped with *Needs attention* and cleared the peer confirmation.
3. When the companion re-handshook meanwhile, the next library change moved the state to `confirmation`, which nothing re-confirmed.

The lock collision is now `source-busy` (retryable). The relationship stays confirmed and the sync resumes after the import commits. The harness asserts that automatic sharing is not stopped. Results after the fix:

- Firefox `--collision` passed 5 of 5 runs and Chrome 2 of 2;
- `--native`, `--native-upgrade` and `--automatic` pass in Chrome and Firefox.

The shared file is mirrored byte-identically to HB and FAN.

## 5. Provider reliability (F-P2-06, F-P2-13)

| Item | Disposition |
|---|---|
| Kobo `assumeUnconfirmedOwned` (F-P2-13) | Control, storage operation and misleading panel/guide text removed. Stored preference stays valid and inert for backups |
| Retry parity (GOG, Epic, Kobo) | Implemented (§3) |
| Steam failed-request reporting | Implemented (§3) |
| Nintendo/PlayStation/Xbox account binding | Implemented (§2) |
| Epic `200`-wrapping-`401` | Existing authorization handling verified; not retried |
| Epic removal detection | Not implemented. Epic keeps unseen purchases (no live evidence of removal semantics) |
| Kindle `KIN-a..e`, Steam `rgOwnedPackages`/`E-S7`, Audible `AudibleDiscovery`, Kobo labels `E-K1..4`, Manning `MAN-1`, GOG DLC, Fandango labels, Prime Video background scroll, Nintendo >300 cards | Not changed: no authorized validation session. These remain explicit validation limitations |
| Amazon Games non-Amazon claim contradiction | Not changed: no evidence the current exclusion is wrong |
| Fanatical array-only label, pre-scan switch guard | Array-only is informational in the completeness verdict; account-switch guards are covered by the existing affinity suite |

## 6. Privacy, diagnostics and security

- **HB backup privacy (F-P2-10, D11):** exported HB backups replace Library-entitlement scope identities (scopes and every observation row, including archived accounts) with HMAC-SHA-256 values keyed by a local installation secret that is never exported.
  - Restoring on the same installation maps them back.
  - Keys from another installation map to the same saved account's current scope when one exists. Otherwise the next Library check for that saved account re-establishes them.
  - A same-installation key that does not match the signed-in Library is rejected.
- **Schema contracts and quarantine (F-P2-07):**
  - Unknown response structures are refused before saving.
  - Rows with changed identity fields mark the scan incomplete.
  - A response that validates but silently drops most rows is held by the shrink hold (§3).
  - A structural response fingerprint (`shapeOf`) for diagnostics is not implemented: the per-provider structure checks and the shrink hold already prevent destructive commits.
- **Privacy canaries:** a worker-level test checks backups, committed views, scan replies, `GET_STATUS`, `MATCH_ITEMS` v1/v2 replies, storage-change notifications and all stored keys for raw console fingerprints, the install secret and keyed binding values. HB has equivalent backup canaries for raw Humble account IDs.
- **Page bridges (F-P2-08):** console content scripts now treat a second answer for the same request nonce as interference and save nothing.
- **Optional host permissions (F-P2-08):** not changed. A move of provider hosts to `optional_host_permissions` needs a per-provider grant prompt at first import and a migration for existing installations, which would prompt existing users. It requires separate approval and store-listing updates. No permission or manifest change was made.

## 7. Matching acceptance and S5

- **Benchmark reconciliation:** `scripts/benchmark-identity.mjs --mode=v2-full` sends the full-metadata request through `MATCH_ITEMS` v2. Its decisions equal the direct matcher case for case: 43 false Owned, the identical case set, 0/31 designated contradictions. The 53 reported in Phase 2E came from an uncommitted harness. No request-validation, metadata-filtering or matcher defect exists.
- **Production v2 requests:** HB and FAN send `series` as a single string, which v2 accepts.
- **S5 counterfactual:** each run reports `s5_title_only_downgrade`, the Owned decisions supported only by title-only exact matches, recomputed as Possible.

| Request metadata | Policy | False Owned | Owned recall | Possible |
|---|---|---:|---:|---:|
| Current production (v1, `n = 426`) | current | 81 | 0.627 | 134 |
| Current production (v1, `n = 426`) | title-only downgrade | 8 | 0.427 | 222 |
| Full metadata (v2, `n = 538`) | current | 43 | 0.679 | 241 |
| Full metadata (v2, `n = 538`) | title-only downgrade | 0 | 0.494 | 299 |

The benchmark is deliberately homonym-heavy, so these Possible rates are upper bounds. No consenting realistic library sample was available.

**Recommendation:** keep `S5` deferred. Do not adopt a blanket title-only downgrade.

- It removes about 20 points of Owned recall and raises Possible past half of the cases.
- Both Owned and Possible already warn before a duplicate purchase.
- The measured false-Owned cases need offer-side metadata (developers, verified AppIDs, years), which v2 now carries where providers supply it.

## 8. HB storefront badge placement (issue #3)

On Humble game bundle pages, the ownership badge covered the native Steam review rating and other artwork labels in the upper-left corner.

- **How placement is chosen:** measured per card from visible, non-extension elements in the artwork's upper band.
  - Upper-left when free (unchanged).
  - Upper-right when only the upper-left is used.
  - Otherwise just below the native label row.
- **When it is re-measured:** after late rendering and on resize, without rebuilding badges.
- **Unchanged:** colors, borders, tooltips and matching.
- **Verification:**
  - Fixtures cover Chrome and Firefox; a negative control fails without the fix.
  - With the installed unpacked HB and a synthetic library on a live public bundle, all three labelled tiles overlapped before the fix and none overlapped after, in Chrome and Firefox.
- **FAN:** public Fanatical bundle pages have no corner labels over the artwork, so no confirmed collision exists and FAN is unchanged.

## 8a. Library loading after upgrade (acceptance blocker)

**Symptom.** An existing development library failed to load with "Saved observation information is damaged or does not belong to this library."

**Cause.** `readDatabase` performs a one-time read-time repair when the stored catalog differs from its validated form. Before Phase 2F it called `requireNoObservations()` first, which validates an active format-2 observation envelope against an empty library. Any library holding observation receipts therefore failed whenever it needed such a repair. This was a false rejection of valid data.

**Affected versions and triggers.**
- **Introduced:** Phase 1C (`a1be59c`), shipped in GL 1.1.0 and 1.2.0.
- **Triggers:** the 1.2.0 normalized-title update for libraries last saved by 1.1.x, and the Phase 2C v13→v14 migration for libraries saved by 1.2.0.
- **Narrower case:** the permanent-claims-only repair already used the correct path and was unaffected.

**Correction.**
- **Validation:** the repair validates saved observations against their exact original catalog, so foreign or damaged observations still fail.
- **Pending observations:** they are folded into the repaired catalog, and the repair commits through the ordinary journaled writer. That makes it interruptible and retryable, and it leaves backups usable.
- **Identity repairs:** a repair that changes record identities while observations are pending is still refused with the original-library message.

**Why earlier tests missed it.** Upgrade and migration tests used libraries without an active observation envelope, or only the permanent-claims repair. Observation receipts accumulate only through repeated unchanged scans of a real library.

**Regression coverage.** `tests/phase2f-library-load-regression.test.mjs` uses synthetic v13 libraries. It covers:
- receipts only;
- pending observations;
- a foreign envelope;
- an interrupted repair;
- the identity-repair boundary.

Three of its five cases fail on the unfixed code, which shows the tests detect the defect.

**Data preservation.** An isolated copy of the affected library loaded, migrated to v14 and reloaded idempotently. The following were bit-identical before and after:
- record identities, titles, dates and history;
- profiles, reviews, decisions, reminders, settings, pairing and the remaining saved data.

The only changes were the intended Phase 2C ownership migrations and the Phase 2F console binding migration.

## 8b. Presumption of Library Accessibility and validation containment

Validation of supporting metadata no longer makes valid records unavailable.

**Gate audit (GL, HB, FAN).** "Before" is the Phase 2F behavior before this change.

| Gate | Invariant protected | Before | Now |
|---|---|---|---|
| GL observation journal recovery (`recoverObservations`) | An interrupted save is replayed or undone only against its exact catalog | Every operation failed, including all reads | Reads continue on the committed catalog (`observations-unverified`); writes refused |
| GL observation envelope/overlay validation (`readObservations`) | Observations attach only to the exact catalog and records they describe | Browse, search, matching and backup export failed | Reads serve the committed catalog without the unverified observations; writes refused |
| GL read-time repair or migration (`readDatabase`) | Repairs never detach observations from their base | Valid libraries with receipts were rejected (fixed in `3caa68d`); an uncommittable repair blocked everything | Repairs commit through the journaled writer; an uncommittable repair serves the validated last-saved library read-only (`repair-pending`) |
| GL record validation (`validateDatabase` on read) | Every record satisfies the current model | Whole library unavailable | Unchanged (whole-catalog model). The load-error panel now offers **Export recovery data (not a backup)** (no validation, no write; secrets and account identifiers removed, §8c). Per-record containment is a Phase 3 requirement |
| GL validation certificates | Reuse only exact verified proofs | Falls back to full validation | Unchanged (already contained) |
| GL account binding validation | Profile isolation, no duplicate bindings | Part of record validation | Unchanged; covered by raw export |
| GL backup export | Exports validated data | Blocked whenever reads failed | Uses the readable committed catalog |
| GL companion purchase sync | No commit across unverified relationships | Only synchronization is stopped | Unchanged (already contained) |
| HB entitlement collection on read (`matchingItems`, reminder and order views) | Entitlement rows belong to one valid account scope | One invalid entry stopped storefront matching for every record | Invalid entitlement data contributes nothing; imported purchases still match; writes still validate strictly |
| HB Library browser | Same | Already contained (`nativeScope` try/catch) | Unchanged |
| FAN library and backup validators | Write and backup integrity | Applied to imports, backups and restores | No read-path blocker found in this audit |

**Repair-pending note.** Superseded by §8c: references synthesized by an uncommitted repair are now tracked and never leave the worker as durable references.

**Phase 3 requirements.**

- **Per-record validation containment:** one invalid record must not make the library unreadable. Readers quarantine the invalid record and show the rest.
- **Read-only last-valid-state access:** any migration that cannot safely complete leaves the last valid committed state readable.
- **Accumulated-state upgrade tests:** every storage or migration milestone runs them, with fixtures generated by historical releases (`scripts/generate-upgrade-fixture.mjs`), containment cases and negative controls.
- **Manual acceptance:** read-only validation of the owner's actual development library remains an acceptance gate for significant storage and migration milestones.

## 8c. Independent review corrections

An independent review of GL `530e362`, HB `2d0603d` and FAN `3654314` reproduced four release blockers and two further corrections. Each finding has a reproduction that fails on the reviewed commit and passes now.

| # | Finding | Root cause | Correction |
|---|---|---|---|
| 1 | Recovery export carried the installation secret, Google Books API key and keyed account values | The as-stored export copied the observation sidecar verbatim; an interrupted save journals rollback copies of the metadata it touches, including both secrets | Removal by field name at any depth and redaction of the exact secret and account values wherever else they appear; since §8d an allowlisted projection. The file is a labelled recovery artifact (`restorable: false`); Restore backup refuses it |
| 2 | A valid backup could not replace a library with an unverified observation journal | The Options restore compares revision digests and the journaled writer refuses to build on unverifiable observations | **Recovery replacement**, only in that condition and only after confirmation: independent backup validation; a digest of the damaged source reviewed before and checked at commit; the damaged supporting data set aside in `galacticLibraryRecoveryReplacement` before the catalog is replaced in one write; startup completes or rolls back an interrupted replacement (§8d). Ordinary restore is unchanged |
| 3 | Unstable synthesized record references reached MATCH_ITEMS and ordinary backups when a repair could not commit | The read-only fallback served the validated form of the stored catalog, whose missing identities validation mints anew on every read | One cached provisional view per worker; identities absent from the stored catalog are tracked; MATCH_ITEMS (internal and external) keeps ownership answers with `itemRef: null`; backups taken in this state export the stored catalog (`scope: committed-catalog`), which Restore backup repairs on commit |
| 4 (HB) | A local account UUID could override a same-installation keyed identity mismatch; a refused Library check start still changed account scope | Restore fell through to local-account continuity for keys made by this installation; scan start saved the re-established scope before later checks and lease admission | Same-installation keys that match no held identity stay keyed and are resolved by the user at the next Library check; continuity applies only to keys from another installation or a regenerated or missing secret. The re-established scope is saved only with the admitted check; comparison never creates a secret |
| 5 | A storage write failure during a valid historical repair made Options, matching and backup export unavailable | Only observation faults were contained; any other repair-commit error propagated to every reader | The repair commit is contained for any failure (`repair-pending`, `reason: storage`): reads use the provisional view and retry after 30 s or on a storage change; writes retry the repair and are refused until it commits; a failed catalog write resolves its own journal at once. Also fixed: a write that was the first operation after an upgrade validated its save against the catalog the repair had just replaced |
| 6 (FAN) | Installment-conflict resolution depended on reason text containing "Steam AppID" | `mergeGalactic` matched the human-readable reason, which GL's contradiction wording also contains | GL adds `evidence.identityBasis: 'steam-app-id'` only when the requested AppID equals the record's validated AppID; FAN requires that exact value and its own verified AppID. Older GL, absent or malformed evidence keep the conservative safeguard |
| 7 | Fixtures lacked companion feed state | — | The historical generator commits a reminder feed and leaves an interrupted upload; GL 1.1.0 and 1.2.0 fixtures regenerated |

**Backup kinds.** *Backup* (ordinary, restorable, validated library). *Committed-catalog backup* (restorable; produced by Export backup while the library is degraded; the last saved catalog without unverified or uncommitted supporting data). *Recovery data* (the recognized parts of what is stored, for investigation; secrets, account identifiers and unrecognized fields left out; not a backup and not restorable).

**Browser verification.** `scripts/check-recovery-ui-browser.mjs`, packaged extension in disposable profiles with synthetic data: notice, browsing, matching, both exports, artifact refusal, confirmed recovery and restart. `--quota` (Chrome): a real quota failure during the GL 1.1.0 repair keeps browsing, matching and Export backup available, and the repair commits once space is freed. Current results are in §8d.

**Phase 3 requirements** (in addition to §8b):

- **Operation-specific write containment:** a failure blocks only the write that depends on the failed data, not every write.
- **Stable committed identities:** identities are assigned only by a commit; readers never mint them.
- **Per-record quarantine:** an invalid record is set aside individually with its original value kept.
- **Last-valid-state access:** every migration and repair keeps the last committed state readable and exportable, for any failure.
- **Accumulated-state backend contract tests:** the logical storage contract runs against fixtures generated by historical releases, with negative controls, for every backend including the IndexedDB migration.

## 8d. Recovery transaction, export projection and committed identity

Independent verification of `d09bd77` confirmed four remaining GL defects. Each is corrected at the invariant it broke.

### Recovery transaction

**Defects.** One key held both the last completed quarantine and the unfinished attempt, so a failed second recovery replaced and then removed the first quarantine. Completion was inferred from the catalog digest, so a failed replacement by an identical catalog counted as committed and cleared the active observations.

**Records.**

| Key | Content |
|---|---|
| `galacticLibraryRecoveryPending` | Unfinished transaction: random `transactionId`, source and catalog digests, copies of the supporting data |
| `galacticLibraryRecoveryCommit` | `{transactionId, committedAt}`, written only in the same storage write as the replacement catalog |
| `galacticLibraryRecoveryReplacement` | The last completed quarantine, and nothing else |

**States.** `idle` (no pending record) → `prepared` (pending T, no commit T) → `committed` (pending T and commit T) → `complete` (quarantine T stored, both working records removed).

**Commit point.** The single write that stores the replacement catalog and commit T. Chrome's storage and the Firefox IndexedDB store each apply one `set` as a unit. Catalog equality never establishes a commit. As a second guard, a marker is not accepted if the catalog is still the previous one, unless the replacement equals it or retirement has started.

**Rollback (prepared).** Drop the pending record. The active data and previous quarantine have not been touched.

**Roll-forward (committed).** In order: remove active supporting data that still equals its quarantined copy; store T as the completed quarantine, replacing the previous one; remove the working records. Removing first frees the space the last copy needs. Every step can be repeated.

**Reconciliation.** Runs before the observation journal on every recovery check, including the first read after a restart. The replacement excludes concurrent reconciliation while it runs, since reads do not wait for the write queue. A new replacement is refused until an earlier one is fully settled.

**Reported outcome.** After a rejected write, the stored marker decides: committed continues to success, not committed reports that the library was not changed, and an unreadable store reports that the outcome could not be confirmed. The reviewed source digest includes the last completed `transactionId`, so an earlier confirmation cannot be replayed.

**Development builds.** A `staged` record left by `d09bd77` has no identity. It is completed only if retirement had begun, and otherwise dropped, when every copy is still active.

**Ordinary saves.** The observation journal had the same ambiguity: a save that does not change the catalog could not be told from a committed one and dropped pending observations after a failed write. It is now undone. Success is reported only after the new envelope is stored, so nothing acknowledged is lost.

### Recovery export projection

`src/lib/recovery-artifact.js` replaces passthrough with an allowlist (artifact version 3):

- A property is copied only if named by the specification for its place, with a value of the expected type. Unrecognized properties are omitted with their names; only their number is reported (`projection`).
- Journal `updates` and `previous` accept only the metadata keys a journal may hold, each with its own projection. The active envelope, journal and quarantined copies share one specification.
- Map keys must match the form of their map (record ID, reference, provider, series scope). In the user's library, a record under any other key is kept under `unrecognized-key-N`; in supporting data it is omitted.
- Scan and upload tokens, tab numbers, peer identities and account fingerprints are omitted. Secrets are replaced by a marker that a value existed. Exact-value redaction of known secrets still applies to every copied text and key.

### Committed identity

`src/lib/committed-identity.js` defines one policy, applied to the data rather than to responses. In `committedIdentityView(database)` a record whose reference was never committed has no `recordRef`, so nothing can be derived from it. Committed libraries are returned unchanged.

| Consumer | Behavior while a repair is uncommitted |
|---|---|
| `MATCH_ITEMS` (all versions, internal and external) | Ownership answers stay; `itemRef: null` |
| `GET_REMINDERS` | Reminders of affected records are omitted; all others, including companion feeds, stay. Totals and paging agree |
| Purchase accounts, snapshots, inventory, preview, accounting | An account whose own ID is uncommitted is not offered; account stamps exclude uncommitted references and are stable across restarts |
| Display preferences | Still saved; an account filter or position naming an identity absent from the stored catalog is reset |
| Provider profile hints | Not written |
| Backup | Exports the stored catalog (§8c) |
| Catalog writes, scans, feeds, enrichment and refresh jobs | Refused until the repair commits |

A record moved back from history by a repair keeps its reference, which was already committed. Galactic Library's own pages receive the provisional view for browsing; actions on it are refused.

### Verification

- `tests/phase2f-recovery-transaction.test.mjs`: first and later recoveries, identical and different catalogs, with and without an earlier quarantine; rejection, lost acknowledgement and interruption at every write, and again during restart reconciliation. Assertions read the stored state.
- `tests/phase2f-recovery-artifact.test.mjs`, `tests/phase2f-committed-identity.test.mjs`.
- `scripts/check-recovery-ui-browser.mjs`: Chrome 10/10, Firefox 10/10, `--quota` 5/5. The quota setup writes the library and filler together, sizes the filler from measured usage, and verifies that storage refuses a small write and that the repair reports the quota error.

### Clear library

Quarantined supporting data can contain rollback copies of the API key and installation secret, so Clear library removes all three recovery records.

- **Order.** The records are removed directly, after the journaled library removal has succeeded. They are not journal metadata: journaling them would copy the secrets again. A clear that fails before the library is removed keeps them.
- **Concurrency.** Reconciliation is excluded during the removal, so a concurrent read cannot promote an unfinished recovery and store its quarantine again.
- **Failure.** After a rejected removal the stored records decide. If any remain, or that cannot be read, Clear reports that the library was cleared but the recovery data was not, and asks the user to clear again. An interruption reports no success; clearing again is safe at every step.
- **Unchanged.** Appearance, panel state and automatic-sharing preferences are kept. Restoring a backup keeps the completed quarantine.

Covered by `tests/phase2f-clear-recovery.test.mjs` and the browser check.

## 8e. Returning to schema 13

Schema 14 is the first public format that released versions reject. Schema 14 storage is never labelled as schema 13; both routes below write a real schema 13 library that passes the 1.2.0 validator.

**Projection (`src/lib/legacy-backup.js`).** Removes `entitlements`, `accountBinding`, `missingCandidates`, `epicNamespace` and `steamAppIdVerified`. Ownership states that 1.2.0 would reject for the same evidence become `unknown`. No old account fingerprint is created. The report lists each reduction in plain language. The export adds `legacyExport` metadata and is refused if the projected library is invalid.

**Unsupported newer format.** Restore and Clear no longer read the existing database as a precondition. Restore names the condition in its confirmation and keeps the preferences it can understand. Clear removes the known keys directly. Keys that only a future version knows cannot be cleared by this version.

**In-place preparation.** The writer checks that the selected full backup equals the installed library, that observations are verified, that no scan started in the last ten minutes, and that nothing changed since the check. It then commits the schema 13 library, the reset of incompatible supporting state and the marker `galacticLibraryDowngradePrepared` in one storage write.

- The marker holds a digest of the prepared library, a digest of the full backup that was checked, and the plain-language list of what was left out. It holds no copy of the library. While library and marker match, every library read and write in this version is refused, so it cannot migrate the library again. Settings, Restore and Clear still work. Companions receive a retryable unavailable result.
- A marker without its library is not a commit and is ignored.
- The pause ends when the library changes, is removed, the browser reports an update from an older version, or the user chooses **Keep using this version**. A reload of the same version stays paused.
- **Restore full library** cancels with the backup that was checked. The file must have the recorded digest. The original library and the end of the preparation are one storage write; companion relationships and settings are not touched, because the library is the one they belong to. A rejected write leaves the library prepared. Console account links are not part of any backup and are set again by the next scan, as after every restore.
- **Keep using this version** cancels without the file, after a confirmation that lists what stays missing. It runs the ordinary 13 to 14 migration. Second-scan candidates, detailed access records and verified identifiers then return only through a new scan or the saved backup.
- After an older version used the library, the recorded backup no longer describes it. Only the ordinary confirmed restore accepts the file then.

**Publisher rollback.** Browser stores deliver a rollback as a higher version number, without a preparation step on the user's side. Republishing 1.2.0 code after 1.3.0 is released would leave upgraded users with a library that code cannot open. Correct a published 1.3.0 with a later version that reads schema 14.

**Checks.** `tests/legacy-backup.test.mjs`, `tests/downgrade-recovery.test.mjs`, `scripts/check-legacy-compatibility.mjs` (code from the released packages) and `scripts/check-downgrade-browser.mjs [--firefox]` (released packages installed in disposable profiles).

## 9. Logical storage interface

All 100 operations are classified:

| Category | Operations |
|---|---:|
| `logical-store` | 59 |
| `orchestration` | 18 |
| `settings-auxiliary` | 14 |
| `staging-ipc` | 9 |

The operations are still implemented against the `storage.local` monolith through the writer (direct area access remains in `storage-writer.js`). The logical adapter is used for account-binding helpers. Physical IndexedDB migration and monolith-specific optimizations remain out of scope.

## 10. Known limitations at Phase 2F

- **Authenticated live provider evidence:** still unavailable for the providers in §5 (no authorized validation sessions).
- **Held shrinks:** they are never retired automatically (§3).
- **Nintendo native harness (resolved, test-only):** `tests/nintendo-refresh-native.mjs` failed for two harness reasons, not in diagnostic export. Its test hook no longer matched the reformatted service worker, so it was never installed; and since GL 1.1.0 it compared stored records as ordered text, although Chrome returns object keys sorted. It now passes in Chrome and Firefox. The other native provider harnesses had the same stale hook and were updated to the two-miss, shrink-hold and retry rules in §3.
- **HB `--game` (obsolete usage):** the flag only selects the game page for `--lifecycle`. Used alone, it ran the book-page checks on a game page and failed the same way at HB 1.2.1 and 1.2.2. `--lifecycle --game` passes, and `--game` alone is now rejected.
- **Older companions:** a companion before HB 1.3.0 or FAN 1.2.0 still classifies its own import collision as needing attention.
- **Manual connection during automatic setup (PS-1):** accepted for this release and recorded with its recovery and proposed correction in the [maintenance backlog](../development/maintenance-backlog.md).
- **S5:** remains deferred (§7).
