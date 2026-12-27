# Phase 3B, milestone 2: migration, recovery, restore and way back

**Status: accepted.** Since [milestone 6](phase3b-activation.md) the production code uses it. This record describes the state of milestone 2 unless it says otherwise. The design is in [Migration, recovery and downgrade](phase3a/migration-and-downgrade.md), the previous step in the [milestone 1 record](phase3b-indexeddb-adapter.md).

## 1. Summary

- A library moves to the new storage by itself, completely, and can return to 1.3.0 with every later change. Both ways were tested with the released packages.
- At every interruption point, one complete library is current afterwards, and the interrupted operation can be repeated.
- Cleared or replaced data does not come back by itself.
- In most measurements a restore is slower than in 1.2.0. An exception for this was approved with the review. Section 6 has the numbers and the conditions.

## 2. What exists now

| File | Content |
|---|---|
| [library-lifecycle.js](../../src/background/library-lifecycle.js) | Decides which library is current: move, restore, clear, repair, previous copy, preparation for an older version |
| [library-database.js](../../src/background/library-database.js) | Writes, compares, completes and deletes one library database |
| [library-repair.js](../../src/background/library-repair.js) | Reads everything that is still usable from a damaged database |
| [library-copy.js](../../src/lib/library-copy.js) | The compressed previous library with its checksum |
| [library-check.js](../../src/lib/library-check.js) | Checks single records with the unchanged validator |
| [library-status.js](../../src/lib/library-status.js) | Every message a person reads, in plain language |
| [library-service.js](../../src/background/library-service.js), [library-storage-panel.js](../../src/ui/library-storage-panel.js) | Since milestone 6: connection to the background and the part of the Settings page. Before, the development build had its own |

```text
node scripts/package-development.mjs [--firefox]
```

This creates a test build in `audit-artifacts/`: the production files and one page that calls every storage operation directly. **Load it only in a disposable profile.** Until milestone 6 the ordinary package did not contain the new storage.

### Values in the old location

| Key | Meaning |
|---|---|
| `galacticLibraryDatabase` | The library, or the marker that names the database. **It decides alone** |
| `galacticLibraryStorageInfo` | Which database was activated, and what is still to be deleted |
| `galacticLibraryMigration` | An unfinished move: database, digest of the source, the open attempt, numbers of failures and interruptions |
| `galacticLibraryPreviousLibrary` | The compressed copy |
| `galacticLibraryReturnPrepared` | Prepared for 1.3.0: do not move again automatically |
| `galacticLibraryClearing` | Clearing has started and must be finished |
| `galacticLibraryCleared` | The last finished clearing, compared with the note in the database `galactic-library-cleared` (Chrome) |
| `galacticLibraryForgetting` | Removed accounts, and the copies they are still in |

## 3. Behavior worth knowing

**Preparing for 1.3.0 deletes the new database,** since milestone 6 only after the library in the old place is certainly on the disk. The approved design kept it, so that cancelling would be immediate. But 1.3.0 cannot see this database, so its Clear library would have left personal data behind. Now the library in the old place is the only one. Cancelling moves it again, which costs the time of a move.

**What an older version did is recognized by what it left behind.**

| Found at the start | Meaning | Reaction |
|---|---|---|
| No library, but the note about the active database | Cleared in 1.3.0 | Clearing is completed |
| Another library, and the old database | Restored in 1.3.0 | That library is current. The database is offered for 30 days |
| Neither library nor note, but a database | The browser lost the extension storage | The database is offered |

**"Cannot be opened now" is not damage.** Opening is tried three times. After that the page offers to try again. Nothing is set aside, repaired or deleted on this ground.

**Repair copies.** Readable records go into a new database. Damaged ones are listed before the person confirms, and are kept there with their original content. The titles of a damaged account stay, under a replacement for the account.

**One operation at a time.** A lock of the browser also covers a second background, which can exist for a moment during an update. During a replacement the former database accepts no changes, so nothing can be saved into a library that is about to disappear.

**A scan that is still running delays the move.** One that stopped more than ten minutes ago is cancelled, as today.

**A scan in progress inside the new storage** has no meaning after a preparation or restore and is marked as cancelled.

## 4. Tests

Synthetic data and disposable profiles only. Chrome 158 and Firefox 162, 2026-12-24. All groups pass in both browsers.

| Command | What it shows |
|---|---|
| `npm run test:storage:lifecycle` (`:firefox`) | Move, restore, clear, repair, preparation, leftovers, refusals |
| `npm run test:storage:interruptions` (`:firefox`) | The background really ended, the browser really killed, storage really full |
| `node scripts/check-storage-return-browser.mjs [--firefox]` | The way there and back with released packages |
| `node --test tests/library-status.test.mjs tests/library-service.test.mjs` | Messages contain no internal terms; every operation is routed |

### Interruption points

Every write of an operation, in extension storage or in the database, was interrupted in four ways: refused, saved without an answer, background ended before it, background ended after it. The next start had to find exactly one complete library, and a repetition had to finish.

| Operation | Steps | Cases per browser |
|---|---:|---:|
| Move | 7 | 28 |
| Restore over the new storage | 9 | 36 |
| Restore over an old library | 6 | 24 |
| Clear | 7 | 28 |
| Prepare for 1.3.0 | 5 | 20 |
| Return to the previous copy | 9 | 36 |
| Repair | 10 | 40 |
| Finish a clearing done in 1.3.0 | 4 | 16 |
| **Total** | | **228** |

Also tested:

- **Ended for real:** 12 times each for a move, a restore and a preparation of 2,500 titles, every fourth time by killing the browser. The moments were spread over the usual duration, so some fell before the first or after the last write.
- **Unknown outcome:** neither the answer nor the stored value could be read. Nothing is claimed or deleted, and the next start decides.
- **Failed verification:** a record stored differently, and a damaged previous copy. The move stops and the old library stays.
- **Full storage:** the browser's own limit during a move and a restore.
- **Blocked deletion:** another page holds the database during a restore, a clear and a preparation.
- **Concurrent use:** another page saves during a restore or preparation; two backgrounds move at once.
- **No answer, missing, emptied, damaged or newer database.**
- **Libraries of 1.0.7, 1.1.0, 1.2.0 and 1.3.0** in the state their code left behind, with pending observations and interrupted work.
- **Same result as today:** restore and clear leave the same library and settings as the existing code. One difference: an advisory hint for the Kobo import is empty after a restore until the library is read again.

These tests found four defects, now corrected:

1. A change that was prepared during the lock of the database and saved after it could bring the lock back.
2. A database waiting for its deletion answers nothing, so a start could wait for ever.
3. A scan with a start time in the future, after a change of the computer's clock, would have delayed the move without end.
4. Two backgrounds could both complete a move. The library was complete, but one database was left over.

### There and back with released packages

| Step | Result |
|---|---|
| 1.3.0 in use, connected to Humble Library 1.3.0; update | Moved by itself. Titles, groups, accounts, corrections, reading states, reminders, history, settings and connection are identical |
| Change, prepare, install 1.3.0 | 1.3.0 opens it with the later change. Editing, a complete scan, export and purchases from Humble Library work over the same connection |
| Update again | Every change made in 1.3.0 is there |
| Install 1.3.0 without preparation | Refused with its existing message, nothing changed. Updating again continues where it was |
| Restore a backup of the new storage in 1.3.0 and edit it | Works. The update uses it and offers the earlier database |
| Clear in 1.3.0 | Nothing comes back. The update deletes the remaining databases |
| Prepare for 1.2.0, install 1.2.0, edit, update | Works, and the change is kept |

## 5. Writing many records

**Where the time goes** (10,000 titles, 9.8 MB):

| Part | Chrome | Firefox |
|---|---:|---:|
| Read and validate the file | 0.5–0.7 s | 0.5–0.9 s |
| Divide into records | 0.07–0.2 s | 0.07–0.2 s |
| Write the records, layout of milestone 1 | 10–13 s | 11–18 s |
| of which lookup keys | about half | more than half |
| Strict instead of relaxed durability, large batches | no clear difference | up to 0.4–0.7 s |
| Compress the previous library | 0.3–0.5 s | 0.2–0.5 s |

The cost depends on the **number of records and index entries**, about 0.1 ms per record and 0.03 to 0.05 ms per index entry, and hardly on their size. More transactions at the same time, text instead of objects, and creating indexes afterwards did not help; the last was slower.

**What was changed**

- Lookup keys are built after activation. Until then only changes to titles wait.
- Three indexes were removed. Their questions are answered through the account or the keys.
- An edition that only repeats its single title is no longer stored. That was most of them.
- Records are written in key order, in batches of 2,500 instead of 1,000.
- The library is validated once. Comparing every stored record with its source replaces a second validation.

**Every batch is written with strict durability.** Nothing relies on a later strict write to save earlier relaxed ones.

Writing 10,000 titles now usually takes 2 to 3.5 s instead of 10 to 18 s, both on a busy computer. On an idle one it is 1 to 2 s, in single runs up to 3.4 s.

### Single changes after these optimizations

Measured as in milestone 1, one run at 10,000 titles. The targets are still met.

| Median (95%) | Chrome | Firefox |
|---|---:|---:|
| Save a reading state | 5 ms (6) | 8 ms (17) |
| Change a title, with regrouping | 11 ms (17) | 10 ms (15) |
| Save, read again and show, simple page | 17 ms (20) | 17 ms (17) |
| List page of 50 titles | 21 ms (25) | 8 ms (17) |

- Saving a reading state reads 3 records and writes 2, a title change reads 31 and writes 3.
- **The very first title change after a move or restore** took 1.1 s, because it waits for the lookup keys.
- **A list page became slower in Chrome,** 21 ms instead of 3 to 4 ms, because it no longer has its own indexes. Milestone 4 replaces this path with the listing blocks.

## 6. Restore compared with released versions

Complete path, from the file's text to the confirmed library: transfer, reading, validation, writing, comparison and activation. Released archives and development build in turns, a new profile for each run. 10,000 titles: median of five runs (range) on a mostly idle computer. Larger sizes: one run each, while other programs were running.

**Over an existing library, the usual case**

| Titles | Chrome 1.2.0 | Chrome 1.3.0 | Chrome new | Firefox 1.2.0 | Firefox 1.3.0 | Firefox new |
|---:|---:|---:|---:|---:|---:|---:|
| 10,000 | 2.1 s (1.9–2.6) | 2.5 s (2.3–2.8) | 2.5 s (2.2–3.0) | 0.7 s (0.7–1.0) | 0.9 s (0.8–3.4) | 3.0 s (2.6–4.0) |
| 50,000 | 16.9 s | 23.2 s | 23.4 s | 8.1 s | 7.4 s | 18.4 s |
| 100,000 | 48.6 s | not run | 45.8 s | 17.0 s | not run | 44.2 s |

**Into an empty library**

| Titles | Chrome 1.2.0 | Chrome 1.3.0 | Chrome new | Firefox 1.2.0 | Firefox 1.3.0 | Firefox new |
|---:|---:|---:|---:|---:|---:|---:|
| 10,000 | 1.5 s (1.3–1.7) | 2.0 s (1.8–2.2) | 2.4 s (2.2–2.7) | 0.8 s (0.7–1.6) | 0.8 s (0.7–1.1) | 1.9 s (1.7–4.2) |
| 50,000 | 14.7 s | 16.0 s | 23.0 s | 10.5 s | 7.1 s | 23.5 s |
| 100,000 | 35.0 s | not run | 43.4 s | 19.9 s | not run | 46.4 s |

An earlier series of three runs on a busy computer gave higher values with the same order: 2.9, 4.3 and 3.8 s in Chrome, 2.0, 1.5 and 4.7 s in Firefox, over an existing library.

The lookup keys follow in the background: 0.8–3.2 s at 10,000 titles and 17–37 s at 100,000. Only changes that can regroup editions wait for them. Since milestone 3 they are built in small steps, so that other changes are not held up.

### Approved exception

> A complete backup restore may take up to 1.7 times as long as in the released 1.2.0 in Chrome, and up to 4.5 times as long in Firefox.

Approved on 2026-12-24, with these conditions:

- It covers **complete backup restore only**. All other performance requirements stay unchanged.
- The numbers are ceilings for acceptance, not goals.
- Medians are compared, with equivalent libraries in comparable environments.
- No packed records and no other temporary storage form are introduced to make a restore faster.
- Three times are reported separately: until the library is **active**, until **ordinary changes** work, and until the **lookup keys** are complete. The exception must not hide further waiting. The [milestone 3 record](phase3b-personal-changes.md#after-a-move-or-a-restore) has these times.

**The highest ratios are 1.6 in Chrome and 4.0 in Firefox.** They follow from the medians in milliseconds, not from the rounded seconds in the tables:

| 10,000 titles, median of five | 1.2.0 | New | Ratio |
|---|---:|---:|---:|
| Chrome, over an existing library | 2,139 ms | 2,542 ms | 1.19 |
| Chrome, into an empty library | 1,542 ms | 2,402 ms | **1.56** |
| Firefox, over an existing library | 741 ms | 2,987 ms | **4.03** |
| Firefox, into an empty library | 824 ms | 1,872 ms | 2.27 |

The rounded values 3.0 s and 0.7 s would give 4.3. That is a rounding error of the table, not a different result. The rest up to the ceilings is room for variation between runs.

- **What it means at 10,000 titles:** 0.4 to 0.9 s more in Chrome, 1 to 2.3 s more in Firefox.
- **What it means at 100,000 titles:** between 3 s less and 8 s more in Chrome, about 27 s more in Firefox.
- **Why:** the old versions write one value, the new one writes and compares every record. That is what makes ordinary changes take milliseconds instead of seconds.
- **What it buys:** the restored library is compared record by record, and in Chrome the memory peak at 100,000 titles falls from 5.6 to 1.0 GB.
- **Alternative:** store the library in packs of 100 titles, activate it, and separate the packs afterwards. In a test, writing the packs took 0.2 to 0.3 s for 10,000 titles, so a restore could become as fast as in 1.2.0. But every change would wait several seconds afterwards, and all reading code would have to understand both forms. **Not recommended** for an operation that people use rarely.

## 7. Space and memory

### Moving a library

| | Chrome 10,000 | Chrome 50,000 | Chrome 100,000 | Firefox 10,000 | Firefox 50,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|---:|---:|
| Complete move | 6.5 s | 50 s | 102 s | 3.3 s | 39 s | 54 s |
| of which changes wait, about | 4 s | 29 s | 62 s | 2 s | 26 s | 34 s |
| Previous copy | 1.5 MB | 7.3 MB | 14.6 MB | 1.5 MB | 7.4 MB | 14.7 MB |
| Memory peak, whole browser | 0.9 GB | 3.0 GB | 4.7 GB | 0.9 GB | 1.9 GB | 2.7 GB |

The browser used 0.6 to 1.6 GB before each move. The pause stays within the [targets](phase3a/performance.md#5-migration-and-space) of 10 s and 120 s.

**Memory during a move is high,** because the old storage delivers the whole library as one value, and it is read several times to notice changes. At 100,000 titles the released 1.2.0 already reaches 5.6 GB in Chrome during a restore.

### Memory peak during a restore over an existing library

| | 1.2.0 | 1.3.0 | New |
|---|---:|---:|---:|
| Chrome, 10,000 / 50,000 / 100,000 | 0.9 / 2.9 / 5.6 GB | 1.0 / 3.9 GB / not run | 0.6 / 0.7 / 1.0 GB |
| Firefox, 10,000 / 50,000 / 100,000 | 0.9 / 1.8 / 2.7 GB | 0.9 / 1.9 GB / not run | 0.9 / 1.9 / 2.2 GB |

### Free space

Additional space at the peak, compared with the size of the library as a file: about 2 times for a move, up to 3.7 times for a restore in Chrome at 10,000 titles. The check before a move therefore asks for **4 times the size**.

Chrome reports a fixed 10 GB of free space to extensions without the permission for unlimited storage, whatever the real limit is. The check cannot be relied on there. A refused write ends in the same way: the unfinished database is deleted and the library stays as it was. Galactic Library has the permission.

## 8. Assumptions and limits

- **Power failure was not simulated in this milestone.** Milestone 6 did so and [corrected the order](phase3b-activation.md#3-power-failure): nothing is deleted before its replacement is certainly on the disk.
- **An unprepared 1.3.0 cannot delete the new database.** After Restore or Clear there, it stays on the computer until the newer version runs again or the extension is removed.
- **Damage was simulated** with changed records and an emptied database, not with damaged files.
- **Compression** was measured with synthetic titles, which compress unusually well.
- **Real libraries** were not used.

### Waiting for later milestones

All of these points are done since [milestone 6](phase3b-activation.md).

- **After a move, the ordinary pages refuse the library** with their message for a newer format, because lists, edits, scans, matching and companion sharing still use the old storage. In the development build only the storage page works. Milestone 3 connected the personal changes in the background; [milestone 4](phase3b-reading.md) connected the pages and matching, scans and imports follow in milestone 5.
- **Purchases from companions wait** in the companion while the library is in the new storage, and arrive after a return to 1.3.0. This was tested with Humble Library. Fanatical Library was not tested separately.
- **"Editing, scanning, exporting and sharing keep working when a move fails"** holds because the old storage is untouched. Editing in the real Settings page after a failed move was tested in milestone 3. Scans, export and sharing after a failed move are in the [acceptance register](phase3b-acceptance-register.md).
- **Deleting the previous copy when an account is removed** needs the account removal of milestone 5.
- **Messages and actions** exist on the development page only. The real Settings page follows in milestone 6.
