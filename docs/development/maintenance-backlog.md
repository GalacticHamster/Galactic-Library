# Maintenance backlog

Accepted defects that do not block a release. Each entry stays open until its correction is released and its known-failure test passes without the `todo` marker.

## PS-1: manual connection during automatic setup stops purchase sharing

**Status:** open. Accepted as a known, non-blocking defect in the finalized Galactic Library 1.3.0, Humble Library 1.3.0 and Fanatical Library 1.2.0. Correction deferred to a later maintenance release.

**Affected extensions.** Galactic Library with Humble Library or Fanatical Library. All three carry the same `purchase-sync.js`.

**Trigger.** A person connects accounts manually in Humble Library or Fanatical Library (**Connect and sync**) after Galactic Library has saved its own automatic setup and before the companion has accepted it. Automatic setup starts when the companions discover each other, for example after installation or after the first import. It normally finishes within seconds. Automatic setup alone cannot collide, because only Galactic Library starts it.

**Observed behavior.**

1. Each extension saves a relationship with a different identity and rejects the other's request with "The purchase-sync account relationship changed. Review repair again."
2. Sharing stops on both sides. Galactic Library shows "Review the saved account relationship in Advanced. Existing purchases are kept." The companion shows "Needs attention. Connection setup did not complete".
3. Saved purchases, accounts, reviews and reading information are unchanged in both extensions. New purchases are not shared until the connection is repaired.
4. Waiting, restarting the browser, **Retry connection** and **Sync now** do not recover it.

**Recovery.** In either extension, open the purchase connection, then **Advanced: accounts and diagnostics**, choose **Repair connection** and confirm that both accounts are the same store account. One repair is enough. Both extensions then use one relationship and share all purchases, including those saved while sharing was stopped.

**Proposed correction (shared code, all three extensions).** Resolve the collision where `ACCEPT` is handled. When the receiver holds its own unaccepted setup (`setup` present, `previouslyConfirmed` not set) for the same peer and the same two accounts, both sides should choose the same winner, for example the lower relationship identity, and the other side should adopt it instead of rejecting it. Requests for different accounts, or against a relationship that was already verified, must still be refused. A side that is already stopped by this collision should recover on the next discovery by the same rule. The change needs a new version of every extension and mixed-version checks, because an older peer keeps rejecting.

**Tests.**

- `tests/purchase-sync.test.mjs`, "PS-1 known failure": forces the exact order and states the wanted result. It is marked `todo` and fails until the correction exists.
- The same file, "PS-1 observed behavior": proves that nothing is lost, which actions do not help, and that one repair from either side recovers.
- `node scripts/check-purchase-handoff-browser.mjs --pairing-race [--firefox]`: reproduces the collision between the installed extensions and recovers through the visible control. It fails when the collision can no longer be reproduced, so that this entry is reviewed.
- The normal path is covered separately, by `--native-upgrade`, `--native` and `--automatic`. Those checks let automatic setup finish first and say nothing about PS-1.

## PS-2: a disconnected companion is connected again automatically

**Status:** open. The expected behavior is decided; the correction is deferred. Present in the finalized Galactic Library 1.3.0 and 1.3.1. Consider correcting it together with PS-1 in one later maintenance release for reliable companion connections.

**Affected extensions.** Galactic Library with Humble Library or Fanatical Library. The behavior is in the shared `purchase-sync.js`.

**Observed behavior.** Disconnecting removes the relationship in both extensions but leaves automatic sharing on. At its next discovery, for example when its background worker starts again, Galactic Library connects the two accounts again if each extension has exactly one saved account. A discovery within a minute of the previous one is skipped, so the connection sometimes stays removed for a while.

**Effect.** No purchases are lost or assigned to another account. Sharing resumes although the person disconnected it.

**Expected behavior.** Disconnecting also turns automatic sharing off for that companion, and that choice is saved. The extensions do not connect again by themselves, whether after a restart, an update, a new discovery or a restored backup. Sharing resumes only after the person connects the companion again. Purchases that were already shared stay.

**How to stop sharing until then.** Turn off automatic sharing for the store in either extension. That choice is remembered.

**Reproduction evidence.**

- The last step of `node scripts/check-purchase-handoff-browser.mjs --automatic` disconnects the companion and expects no relationship. In Chrome it failed in 3 of 10 runs with 1.3.1 and in none of 8 with 1.3.0. The sharing code is the same in both.
- Run in a controlled order, the released 1.3.0 code connects the two accounts again at the first discovery that is not skipped. The difference between the runs is therefore only whether that discovery happens before the check reads the state.

**Notes for the correction.** The disconnect choice must be saved in the same step as the removed relationship. An older companion can still ask to connect; that request must not undo the choice. Legacy disconnected states from before the opt-out model are not explicit choices and keep their current treatment. The correction needs mixed-version checks, and the check above must pass repeatedly in both browsers.

## PS-3: a purchase saved while the connection is renewed after a restore stops purchase sharing

**Status:** open. Accepted as a known, non-blocking defect; the correction is deferred to a later maintenance release of the companion connections. Found during Phase 3B milestone 6. Present in the finalized Galactic Library 1.3.0 and 1.3.1, Humble Library 1.3.0 and Fanatical Library 1.2.0, which all carry the same `purchase-sync.js`. Consider it together with PS-1 and PS-2.

**Trigger.** Restoring a backup in Galactic Library renews the connection to each companion by itself. That takes well under a second. If the companion saves a purchase in exactly that moment, it refuses the offer because its saved purchases have changed.

**Observed behavior.** Galactic Library keeps its new, unaccepted relationship and the companion its former one. The next attempt compares the two, reports "The purchase-sync account relationship changed. Repair the connection." and stops. Waiting and restarting do not help.

**Effect.** Saved purchases, accounts and reviews are unchanged in both extensions. New purchases are not shared until the connection is repaired.

**Recovery.** In either extension, open the purchase connection, then **Advanced: accounts and diagnostics**, choose **Repair connection** and confirm that both accounts are the same store account. One repair is enough. Restoring the backup again is not needed. All purchases are shared again, including those saved meanwhile.

**Evidence.**

- `tests/purchase-sync.test.mjs`, "PS-3 observed behavior" and "PS-3 known failure" (marked `todo`), force the order with the unchanged sharing code.
- `node scripts/check-phase3b-sharing-browser.mjs --companion=humble,fanatical --restores=15` saves a purchase directly after each restore. With 1.3.1 it did not fail in 110 restores in Chrome. A recorded sequence of messages showed the cause: the companion saved the purchase while it was checking the accounts for the renewal.
- The first builds of the new storage failed in about 1 of 15 restores in Chrome. They renewed the connection only after the restored library had been secured on the disk, about 0.3 s later than 1.3.1. **Corrected in Phase 3B milestone 6:** the renewal now comes first again, and 100 restores passed. The rare case itself remains, as in the released versions.

**Proposed correction.** When the setup of a renewal was not accepted and the companion still holds exactly the relationship that it should replace, for the same two accounts, the next discovery should start the renewal again with current data instead of comparing the two identities.

## Future work: a durable journal for the library lifecycle

**Status:** recorded with the acceptance of 1.4.0-rc5. Not begun. An architectural improvement, not a defect, and not part of 1.4.0.

**Reason.** Moving, restoring, clearing and preparing for an older version each end with a deciding write in extension storage. Chrome confirms that write before it is on the disk. Galactic Library makes sure of it in a way that depends on how Chrome's storage (LevelDB) works inside, proven for named versions only. In other versions it waits two minutes before it deletes a replaced database. **That wait is a mitigation, not a guarantee of durability.** See [what this relies on](../architecture/phase3b-activation.md#what-this-relies-on).

**To investigate.** A journal in IndexedDB whose entries are strictly durable by the standard. Each deciding step is noted there first, and each start completes or reverses a step that extension storage does not show.

**Conditions**

- No dependence on the internal behavior of a browser, no list of proven versions and no waiting.
- One authoritative library at every moment. The journal must not become a second answer to the question which library is current.
- Versions 1.2.0, 1.3.0 and 1.3.1 still recognize a moved library, and the way back to them still works, including after an interruption.
- Removed titles and accounts cannot return.
- All interruption and power failure tests of the lifecycle are repeated, because every deciding step changes.
