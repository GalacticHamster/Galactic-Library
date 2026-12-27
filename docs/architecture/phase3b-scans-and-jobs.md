# Phase 3B, milestone 5: scans, imports and background jobs

**Status: accepted.** Since [milestone 6](phase3b-activation.md) the production code uses it, and removals and imports are faster than described here. This record describes the state of milestone 5 unless it says otherwise. The design is in [Recommended storage design](phase3a/storage-design.md), the previous step in the [milestone 4 record](phase3b-reading.md).

## 1. Summary

- **Every operation that works on library content now uses the new storage**: 75 of 104 storage operations. The other 29 were settings and operations that replace the whole library, see [Remaining paths](#3-remaining-paths-of-the-existing-storage).
- **Results equal the released rules** in random sequences of operations in both browsers.
- **An interrupted import loses nothing, retires nothing and continues by itself.**
- **Small jobs no longer read or write the whole library.** Their time still grows with its size, but much less: a purchase takes about 0.04 s with 1,000 titles, 0.1 s with 10,000 and 1.4 to 2.1 s with 100,000. With 100,000 titles this milestone measured about 1 s for a purchase instead of 7 to 26 s in 1.2.0, a quick scan 0.3 to 0.4 s instead of 9 to 29 s, and book details about 25 ms instead of 7 to 27 s.
- **Slower than 1.2.0, which the rules do not allow:** removing an account in both browsers, 1.3 to 4.5 times. In Firefox also a complete scan with many new titles, 1.3 to 3.2 times. Milestone 6 [removed most of this difference](phase3b-activation.md#scans-imports-and-accounts).
- **Humble Library 1.3.0 and Fanatical Library 1.2.0 work unchanged**, also through a move, a restore, the way back and a renewed update.

## 2. How it works

The rules are not written a second time. The existing storage writer calculates every result, but on a library that contains only the records the operation concerns. [library-operations.js](../../src/background/library-operations.js) selects those records and saves what changed, together with the state of the job, in one transaction.

| Area | Operations | Records read |
|---|---|---|
| Provider scans, quick and full | Begin, complete, fail, cancel, reset the baseline | One account. A quick scan reads only the titles it returned, when nothing depends on the rest |
| Accounts | Create, select, rename, preview and carry out a removal | Accounts. Removal reads the whole library |
| Imports and purchases | Provider lists, purchase snapshots, evidence and its reviews | The titles named and what was decided about them |
| Companion feeds | Begin, append, complete, remove | The feed and the titles it names |
| Metadata | Google Books, Open Library, reviews, undo | The titles of the batch. Starting a Google Books job reads the whole library |
| Kindle contents | Refresh, resume, complete, parse again | The books of the refresh |

An Amazon Games scan also reads the whole library, because its titles can belong to several accounts.

### Transactions and visibility

| Situation | What is saved together | What a person sees |
|---|---|---|
| Scan with at most 200 changed titles | Titles, history, retirement, account state, receipt and end of the scan, in one transaction | Everything at once |
| Scan with more than 200 changed titles | First a complete plan. Then groups of 200, each in its own transaction. The last one contains retirement, account state, receipt and end of the scan | New and changed titles appear group by group |
| Unchanged scan | The account state and a note of what was seen. **No title is written**, except that up to 20 titles get their new date directly | The new scan date |
| Amazon Games scan, purchases, files, metadata, feeds | One transaction each | Everything at once |
| Account removal | One transaction, whatever its size | Everything at once |

Every transaction is confirmed as durable before it is answered.

**Only the last step may conclude that something is missing.** Until then no title is retired, no ownership is revoked, no access expires and the scan does not count as successful. Checks for completeness, the second missing scan, protection against sudden shrinking and account mismatches are the released code.

### Interruptions

| Event | Result |
|---|---|
| Background or browser ends before the plan is complete | Nothing was changed. The scan can be repeated |
| Background or browser ends between groups | The titles saved so far stay. The next start of the background continues with the saved plan |
| Storage is full | The same. The message says that the received titles are kept and what to do |
| Scan cancelled or replaced by a newer one | The rest of the plan is dropped. Titles already received stay, nothing is retired |
| The same result is sent again | Answered from the receipt, nothing is saved twice. A different result under the same identity is refused |
| Library cleared, restored or replaced meanwhile | The plan belongs to the replaced library and disappears with it |

**Changes at the same time.** Between two groups other changes are saved. If a person changed a title after the scan was calculated, both changes are combined field by field. The store decides about its own fields, the library keeps book details and the reviewed state of a key. Decisions of a person are separate records and are never overwritten by a scan.

### Removing an account

The marker "remove this account everywhere" is saved before the removal and deleted after it. If the background ends in between, the next start finishes the work. The account disappears from the library, from the copy kept after a move, from databases that are no longer current, and from lookup data, plans and receipts. Two things may stay, as in the released versions: an edition name chosen from a removed title, and entries in files the person exported.

### Differences from the released versions

- **A large import becomes visible in groups.** Approved in principle as D7.
- **Editions are decided in stored order.** The released versions use the order in which a store listed the titles. When titles contradict each other, the grouping can differ, but no longer depends on the store.
- **A cancelled quick scan is shown as "cancelled"**, because running scans are now noted in the account.

## 3. Remaining paths of the existing storage

| Path | Count | Classification |
|---|---:|---|
| Settings: reminder notices, API key, permitted companions, appearance, details of metadata and diagnostics | 15 | Intentional. They are not part of the library and do not move |
| Backup restore, replacement after recovery, preparation for an older version, restore, clear, revision check | 14 | **Converted in milestone 6**, with the real Settings page |
| All operations before a move or after a failed one | – | Intentional fallback until the old storage is removed (D6) |

**Old controls on a moved library.** Until milestone 6 the controls of the real Settings page belonged to the existing storage. [They were replaced](phase3b-activation.md#4-settings) (R12) because of these effects:

| Old control | Effect on a moved library |
|---|---|
| Revision check | Refuses, nothing is changed |
| Direct restore | The restored library becomes the only current one, in the old place. The replaced database is no longer used. After the next start of the background it is offered for 30 days as an earlier library |
| Clear | The library is empty. **The database stays on the computer** until the next start of the background, which deletes it |
| Recovery | Offers to replace the library, because it sees a newer format |

A library restored with the older controls is found correctly, but at first every following operation read the whole library again to find that out. It is now read once.

## 4. Companions

Tested with the released archives of Humble Library 1.3.0 and Fanatical Library 1.2.0, unchanged except for the store address and the test identity:

| Step | Result, both companions, both browsers |
|---|---|
| Connection, purchases, automatic sharing | As with 1.3.0 |
| Purchases waiting while a move runs | Arrive afterwards |
| Restore, preparation for an older version, work there, renewed update | Connection stays. All 8 purchases exist exactly once |
| Move that failed | Sharing continues with the existing storage |

The 14 existing companion checks ran several times against the development build, up to five browsers at once. Each of them passed. **Under this load, single runs failed at changing places.** Where a failure could be a defect, the released 1.3.0 was run beside it under the same load:

| Check that failed once | Development build | 1.3.0 |
|---|---:|---:|
| Upgrade of the companions, Firefox | 1 of 6 failed | 1 of 6 failed |
| Automatic sharing after an upgrade, Firefox | 4 of 8 failed | 4 of 8 failed |
| Direct connection, Chrome | 0 of 8 failed | 0 of 8 failed |
| Automatic sharing, Firefox | 0 of 6 failed | 0 of 6 failed |

The last two failures did not occur again. Both messages come from the connection of accounts, which this milestone did not change. One of them also occurred once in the checks of the 1.3.1 candidate.

## 5. Tests

Synthetic data and disposable profiles only. Chrome 158 and Firefox 162.

| Command | What it shows |
|---|---|
| `npm run test:storage:jobs` (`:firefox`) | Everything below except companions |
| `node scripts/check-phase3b-sharing-browser.mjs` | Companions through a move, a restore and the way back |
| `node scripts/benchmark-phase3b-jobs.mjs [--firefox] --size=10000 [--subject=1.3.0] [--alone]` | The measurements below |

| Case | Result, both browsers |
|---|---|
| Random sequences of up to 61 kinds of operations, compared after every step with the released writer | Titles, ownership, accounts, history and answers equal |
| Import stopped after every transaction, before and after the write | Complete after the restart, nothing retired early |
| Write refused or storage full at any step | Complete before or after, never a mixture |
| Results repeated, reordered, outdated or sent by a replaced scan | Nothing twice, nothing retired |
| Large import with quick scans, purchases, metadata, personal changes, matching and two open pages | 1,500 titles arrive once, no change lost, both pages equal the storage |
| Browser killed during imports, six rounds | All titles or none of a group, nothing retired |
| Damaged records next to the ones concerned | Kept and set aside, the job is saved |
| Account removed, with a copy, an old database, a plan and lookup data | No trace of its titles. 52 interruption points |
| Move failed: scans, imports, purchases, metadata, matching and export | Continue with the existing storage. A later move carries everything over |

The tests of the earlier milestones pass as well. The full release test run is reserved for the final acceptance.

## 6. Measurements

Development build against the released archives, the same synthetic library and the same work. **Only local work and saving is measured**, from the delivered titles to the confirmed result. Provider and network time is not included. The large import brings 500, 5,000, 20,000 and 20,000 new titles, while a person changes titles one after the other.

**Chrome: new / 1.3.0 / 1.2.0**

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Repeated complete scan, unchanged | **35 ms** / 80 ms / 64 ms | **210 ms** / 930 ms / 980 ms | **850 ms** / 7.7 s / 3.9 s | **1.6 s** / 12 s / 10 s |
| Quick scan with 3 new titles | **28 ms** / 270 ms / 200 ms | **76 ms** / 2.6 s / 2.3 s | **190 ms** / 26 s / 11 s | **430 ms** / 37 s / 29 s |
| One purchase | **24 ms** / 240 ms / 170 ms | **130 ms** / 2.2 s / 2.0 s | **540 ms** / 18 s / 9.6 s | **1.1 s** / 33 s / 26 s |
| Book details of one title | **11 ms** / 220 ms / 170 ms | **19 ms** / 3.0 s / 2.1 s | **14 ms** / 14 s / 11 s | **23 ms** / 33 s / 27 s |
| First complete scan | **98 ms** / 410 ms / 330 ms | **1.2 s** / 4.2 s / 4.2 s | **5.6 s** / 34 s / 18 s | **13 s** / 61 s / 48 s |
| Large import | **380 ms** / 540 ms / 460 ms | **3.5 s** / 6.9 s / 4.9 s | **15 s** / 38 s / 29 s | **17 s** / 74 s / 60 s |
| Slowest personal change meanwhile | **9 ms** / 250 ms / 210 ms | **230 ms** / 7.4 s / 4.9 s | **510 ms** / 42 s / 33 s | **930 ms** / 80 s / 66 s |
| Remove an account | **590 ms** / 320 ms / 230 ms | **4.1 s** / 4.0 s / 2.8 s | **24 s** / 19 s / 15 s | **40 s** / 38 s / 30 s |

**Firefox: new / 1.3.0 / 1.2.0**

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Repeated complete scan, unchanged | **39 ms** / 75 ms / 42 ms | **130 ms** / 550 ms / 530 ms | **600 ms** / 2.9 s / 2.2 s | **1.2 s** / 5.8 s / 4.4 s |
| Quick scan with 3 new titles | **50 ms** / 120 ms / 98 ms | **67 ms** / 1.1 s / 1.2 s | **160 ms** / 5.4 s / 4.3 s | **260 ms** / 11 s / 8.7 s |
| One purchase | **47 ms** / 130 ms / 89 ms | **110 ms** / 1.0 s / 900 ms | **450 ms** / 4.5 s / 3.7 s | **810 ms** / 9.0 s / 7.1 s |
| Book details of one title | **12 ms** / 100 ms / 93 ms | **18 ms** / 890 ms / 1.2 s | **28 ms** / 4.3 s / 3.5 s | **28 ms** / 9.0 s / 7.4 s |
| First complete scan | **200 ms** / 150 ms / 130 ms | **1.6 s** / 1.2 s / 1.2 s | **8.5 s** / 8.0 s / 6.4 s | **18 s** / 16 s / 12 s |
| Large import | **480 ms** / 230 ms / 230 ms | **4.6 s** / 2.1 s / 3.0 s | **26 s** / 9.1 s / 8.2 s | **33 s** / 19 s / 14 s |
| Slowest personal change meanwhile | **150 ms** / 210 ms / 180 ms | **260 ms** / 2.2 s / 3.1 s | **740 ms** / 9.3 s / 8.1 s | **1.5 s** / 17 s / 13 s |
| Remove an account | **470 ms** / 1.0 s / 300 ms | **4.4 s** / 1.3 s / 1.8 s | **21 s** / 5.5 s / 4.6 s | **30 s** / 10 s / 8.0 s |

**How it was measured.** One browser at a time, one run per value. Small jobs: 8 repetitions, from 50,000 titles 3. Two values of the new version in Chrome were measured again and replaced, because the first run came right after other tests or did not fit its neighbours: the import took 11 s instead of 3.5 s at 10,000 titles, and 28 s instead of 15 s at 50,000. Single values can therefore vary by a factor of two or more. The released versions were not repeated.

### Slower than 1.2.0

| | New | 1.2.0 |
|---|---:|---:|
| Import of 5,000 titles into 10,000 without other changes, Chrome | 4.5 s | 3.0 s |
| The same in Firefox | 8.3 s | 4.3 s |
| Import of 20,000 titles into 100,000 without other changes, Chrome | 17 s | 37 s |
| Remove an account, 10,000 / 100,000 titles, Chrome | 4.1 / 40 s | 2.8 / 30 s |
| Remove an account, 10,000 / 100,000 titles, Firefox | 4.4 / 30 s | 1.8 / 8.0 s |

**Cause.** The old storage writes one value. The new one writes every title, its search data and its keys as separate records. A removal also checks the complete library twice and is one single transaction, so that an account is never half removed.

**Effect.** During an import the library stays usable: the slowest change of a person waited 1.5 s, against 13 to 80 s before. During the saving part of a removal other changes wait.

**Resolved in milestone 6 (R16).** A removal now works on the affected titles instead of on the whole library and is still one transaction. See the [new measurements](phase3b-activation.md#scans-imports-and-accounts).

### Long work in Firefox

Firefox ends a background after 30 seconds without a call to the browser, even while it works. Building lookup data for 100,000 titles was interrupted that way and continued at the next start. Removing an account comes close to this limit and could not have continued. The background now reports activity every 10 seconds during every library operation. The same run then finished without an interruption.

### Memory

Milestone 4 reported about 1 GB for the page with 100,000 titles in Chrome. **Most of that was memory the browser had not freed yet.** After a forced cleanup the page keeps less than in 1.3.0:

| Data kept by the library page, Chrome | New | 1.3.0 |
|---|---:|---:|
| 50,000 titles | 88 MB | 110 MB |
| 100,000 titles | 165 MB | 214 MB |

- **Complete records and prepared search data do not duplicate each other needlessly.** A record is kept once. The prepared data holds what search and sorting need in another form.
- **Every open page has its own copy.** A shared copy would be a larger redesign and is not proposed.
- **The background no longer holds the library.** The whole browser used 1.5 GB before the import with 100,000 titles in Chrome, against 3.8 GB in 1.3.0 and 3.1 GB in 1.2.0. In Firefox it was 1.1 GB, against 2.4 and 2.0 GB.

The cleaned value was measured in Chrome only. [Milestone 6](phase3b-activation.md#memory) measured several pages at once in both browsers. Real libraries are open (R6).

## 7. Limits

- **Synthetic libraries**, one computer, headless browsers.
- **Power failure was not simulated in this milestone** (R1). Milestone 6 [did so](phase3b-activation.md#3-power-failure).
- **Live store pages were not used.** Provider and network time is not part of any number here.
- **One scan holds at most 50,000 titles**, as in the released versions.

Open points up to the release are in the [acceptance register](phase3b-acceptance-register.md).
