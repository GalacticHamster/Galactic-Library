# Implementation roadmap

Part of the [Phase 3A design package](README.md). Each milestone ends with a stop for review. Until milestone 6 nothing changes for users: the new storage is reachable only in tests and in a development build with a disposable profile.

```text
1 Storage adapter ─► 2 Migration, recovery, way back ─► 3 Personal changes ─► 4 Reading ─► 5 Scans, imports, jobs ─► 6 Activation ─► 7 Release
```

The order follows decision D11: the way back is proven before most of the other work builds on the format. An earlier draft of this page numbered the milestones differently.

## Milestone 1: storage adapter

**Content.** Database, stores, connection handling, transactions with revision and strict durability, quarantine, splitting and reassembling a format 14 library. Correct the operation count in the code comments. Remove assumptions about the current storage from the logical interface where they appear.

**Accepted when**

- One contract test suite passes with the current backend, the in-memory backend and IndexedDB in Chrome and Firefox. It covers accumulated state, conflicts, aborts, full storage and damaged records.
- Every historical test library, split and reassembled, is identical.
- No production code path uses the new backend.

**Status: accepted.** Contracts, results and limits are in the [milestone 1 record](../phase3b-indexeddb-adapter.md).

## Milestone 2: migration, restore, clear and way back

**Content.** Generations, marker, migration, previous copy, preparation for 1.3.0 and older, restore, clear, repair, and the plain-language pages for them.

**Accepted when**

- Every row of the failure table in [Migration](migration-and-downgrade.md#when-something-goes-wrong) is a test, with a stop at every step in both browsers.
- Libraries written by released 1.0.7, 1.1.0, 1.2.0 and 1.3.0 packages are moved without a difference.
- Released 1.3.0 packages open, edit, scan, export and share a returned library, and a second update keeps those changes.
- Space use and memory stay within the targets.
- Restoring a backup stays within the approved exception (D12), measured with the finished path.
- Firefox is asked to protect the database from automatic removal before the old copy is given up. A refusal does not stop the library from working and is shown in the diagnostics.
- Every interruption point in [Migration](migration-and-downgrade.md#8-interruption-points-across-both-storage-places) is a test.

**Status: accepted.** Restore is slower than in 1.2.0, within a specific exception that was approved with the review. Results are in the [milestone 2 record](../phase3b-migration.md).

## Milestone 3: personal changes

**Content.** Reading, reminders, ownership, aliases, matching decisions, contents reviews and settings that belong to the library use logical transactions on both backends. Editions are recalculated for affected titles only.

**Accepted when**

- For each operation, both backends give the same resulting library, answer and error for the same sequence of changes.
- Editions equal a complete calculation in at least 10,000 random steps, including separations and display titles.
- A reading change writes two records, independent of library size.
- The edit targets in [Performance](performance.md) are met.

**Status: accepted.** Results are in the [milestone 3 record](../phase3b-personal-changes.md). The time until a change is visible was measured in milestone 4.

## Milestone 4: reading

**Content.** The real pages apply the change notices and answers of milestone 3. Library list from blocks, direct reading with a fallback through the worker, change notices, companion matching from indexes. A separate work item prepares titles once for the "possible match" comparison, because storage alone does not reach the [matching targets](performance.md#3-companion-matching).

**Accepted when**

- Matching answers equal those of the complete matcher for at least 50,000 altered titles, **including contents coverage and earlier ownership history**. Until then those cases use the complete path.
- Search, filters, sorting and grouping give the same rows in the same order as today. The one accepted difference is the order of equal matches in Firefox.
- Private windows work in Firefox.
- Outdated or missing derived stores never produce a wrong "not owned".

**Status: accepted.** Results, open targets and differences from the design are in the [milestone 4 record](../phase3b-reading.md).

## Milestone 5: scans, imports and jobs

May be split into 5a (accounts, scans), 5b (imports, purchases, feeds) and 5c (metadata, Kindle).

**Accepted when**

- An unchanged scan writes no title.
- Stopping the worker after each transaction of a large import gives the complete result after a restart, and never retires a title too early.
- Account continuity, second-scan retirement and purchase-sharing tests pass unchanged on both backends.
- The observation overlay is not needed on the new backend.

**Status: accepted.** Results and transaction rules are in the [milestone 5 record](../phase3b-scans-and-jobs.md).

## Milestone 6: activation

**Content.** Automatic migration in the released extension, restore and clear from the real library page, the messages and actions of milestone 2 in the real Settings page, support report, the call that deletes the previous copy when an account is removed. All parts are used together for the first time.

**Accepted when**

- All targets are met with complete packages in both browsers at 1,000 to 100,000 titles.
- The comparison with 1.2.0 and 1.3.0 shows no slower operation.
- Humble Library 1.3.0 and Fanatical Library 1.2.0 work unchanged.

**Status: accepted.** Results, the corrections after the independent review and the approved performance exceptions are in the [milestone 6 record](../phase3b-activation.md).

## Milestone 7: release

**Status: accepted for release.** The [Milestone 7 record](../phase3b-acceptance-register.md#milestone-7-release-acceptance) records the real-library comparison, the accepted evidence limits for R6 and R17, and the final validation scope.

1. The owner verified a real-library migration and accepted ordinary use with the Reading and Providers updates.
2. Final verification reuses the accepted lifecycle, browser and performance evidence. Focused checks cover the final UI changes and the exact release archives. The durability check is required again when the Chrome storage behavior under test changes.
3. The final local archives and release tag identify the accepted runtime. Publication is a separate step.

## After the release

- Investigate a [durable journal for the library lifecycle](../../development/maintenance-backlog.md#future-work-a-durable-journal-for-the-library-lifecycle), so that a deletion no longer relies on how Chrome saves extension storage.
- Remove the single-value storage, the overlay and certificates after at least one feature release, and only with evidence that migration and recovery are reliable (D6).
- Backup in a new archive format, if approved, as its own milestone.
- [PS-1 through PS-3](../../development/maintenance-backlog.md) remain separate companion maintenance items.
