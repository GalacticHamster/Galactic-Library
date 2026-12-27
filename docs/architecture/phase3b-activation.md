# Phase 3B, milestone 6: activation

**Status: implemented, waiting for review. Not released.** The production code uses the new storage. Finished packages of 1.4.0 exist for disposable validation profiles only. The previous step is the [milestone 5 record](phase3b-scans-and-jobs.md), open points are in the [acceptance register](phase3b-acceptance-register.md).

## 1. Summary

- **The library moves by itself after the update.** If it cannot, everything continues in the existing storage, and Settings says why and what to do.
- **All 104 storage operations are accounted for:** 89 follow the library to the new storage, 15 are settings that intentionally stay where they are.
- **A power failure can no longer leave a person without a library** (R1). Nothing is deleted before its replacement is certainly on the disk.
- **The real Settings page controls the new storage** (R12). After Clear or Restore no replaced database with titles is left.
- **Removing an account and importing into large libraries are now about as fast as in 1.2.0 or faster.** Smaller slowdowns remain, mainly in Firefox. [Section 7](#7-requested-exceptions) asks for specific exceptions.
- **Not everything is explained.** [Section 8](#8-open-observations) names what was seen and not resolved.

## 2. How an operation finds the library

[library-service.js](../../src/background/library-service.js) is the only connection between the background and both storages. The library key alone decides: it holds either the library or the marker that names the database.

| Group | Count | Where it goes |
|---|---:|---|
| Personal changes | 22 | The current library |
| Scans, jobs, accounts | 48 | The current library |
| Reading | 5 | The current library |
| Restore, clear, recovery, preparation, revision check | 14 | The new lifecycle after the move, the existing code before it |
| Settings: appearance, notices, permitted companions, API key, diagnostics | 15 | Always extension storage. They are not part of the library |
| **Total** | **104** | |

`tests/library-service.test.mjs` fails if an operation is added without a place.

**The existing storage stays as a complete fallback** until it is removed (D6). It is used before the move, after a failed one, and in a browser without a database.

**A reading follows a library that moves meanwhile.** If the library moves, is restored or cleared while it is read, the reading starts again in the new place. Without this, an import page in Firefox could refuse imports after Clear until it was reloaded, with the message "Unsupported database schema version: 15." This was found with the finished package and is corrected.

**The automatic move** starts after an update and at each start of the background. It waits for a running scan, checks the free space, asks the browser to protect the storage, compares every record, and only then writes the marker. After three failures it no longer starts by itself; **Move now** in Settings still works. A library whose saved details could not be verified is never moved.

## 3. Power failure

**The problem (R1).** Chrome confirms a value in extension storage before it is on the disk. A database could therefore be deleted, and the value that made it unnecessary be lost with the power. Neither would remain.

**The order now**, for move, restore, clear, repair and preparation:

1. Write the new library, compare it, and complete it. In the database every write is durable when it is confirmed.
2. Write the deciding value.
3. **Make sure that this value is on the disk.**
4. Only then note the new database as used, and delete the replaced one.

If power is lost before step 3, the former library is current, as before. After it, the new one is. Clear and account removal secure their notes in the same way, so that deleted titles cannot return.

**How step 3 works** ([storage-flush.js](../../src/background/storage-flush.js)). In Firefox the private storage is a database, and one strict transaction writes everything before it. Chrome offers no such call. Its storage writes a synchronized file whenever 4 MB have been collected, so two writes of 4.4 MB and a small one return only after everything earlier is on the disk.

**This relies on how Chrome works, not on a promise of its interface.** `node scripts/check-power-loss-browser.mjs` therefore proves it with the installed browser: it ends Chrome during and after each step, removes everything that was not synchronized, and reads the library again. It passes for move, restore, clear, preparation and account removal. With `--without-flush` it must fail, and does. **It belongs to the checks of every release.**

**Not tested:** a real power failure with real hardware. A drive that reports data as saved while it is not cannot be compensated by an extension.

## 4. Settings

Settings has a new part, **Library storage**. Restore, Clear and the preparation for an older version keep their places and use the new lifecycle.

| Situation | What a person sees |
|---|---|
| Moved | That everything is in order, whether lookup data is still built, and the earlier copy with its date |
| Moving | Progress. Browsing works, changes wait |
| Move failed | The reason, that everything keeps working, and **Move now** |
| Not enough space for the earlier copy | **Continue without a copy**, only with a selected backup that equals the library |
| Damaged records | **Check and repair**: damaged records are set aside, not deleted |
| Database missing or damaged | **Try again**, **Use the earlier copy**, **Restore backup**, **Clear local library**. It is never replaced by an empty library |
| Earlier copy or another library kept | **Save as file**, **Use this copy**, **Delete now** |
| Preparation for 1.3.1 (recommended), 1.3.0 or 1.2.0 | A current backup is required first. For 1.3.1 and 1.3.0 nothing is left out |

**Clear** removes the library, the replaced databases, the earlier copy, copies set aside, plans, receipts and lookup data. **Removing an account** also removes its titles from all of these. Both continue at the next start if they were interrupted.

**Companions after a restore.** A restore renews the connection to each companion. This now happens before the restored library is secured, as early as in 1.3.1, and nothing waits for a companion that does not answer.

## 5. Finished packages

Candidate 1.4.0-rc4, built from commit `356402b`. Later commits change only tests, scripts and documents.

| Package | Bytes | SHA-256 |
|---|---:|---|
| Chrome | 3,314,367 | `98bcba22d6e16f3b28ed26e63458875fb2b93d7b2b6da7f768edca2c6c7f2116` |
| Firefox | 3,315,025 | `74d3552f06c2d8fd739db52038f908954882be8449eb3e2c730d93c62ef795f1` |

Synthetic libraries and disposable profiles only. Chrome 158, Firefox 162. Humble Library 1.3.0 and Fanatical Library 1.2.0 are the released archives, unchanged except for the store address and the test identity.

| Area | Result with these packages |
|---|---|
| Direct updates from 1.0.7, 1.0.8, 1.1.0, 1.2.0, 1.3.0 and 1.3.1, both browsers | Moved by themselves. Every saved value, account, purchase, correction and connection kept |
| Failed move, then work in the existing storage, then **Move now** | Everything carried over |
| Settings: restore, clear, repair, recovery, earlier copy, preparation | Passed, both browsers. 1.2.0, 1.3.0 and 1.3.1 open the prepared library, and the next update keeps their changes |
| Interruptions at every write, and with the browser really killed | Exactly one complete library |
| Power failure | Passed, see [section 3](#3-power-failure) |
| Libraries above the limits of 1.3.0 | Moved, used, backed up, prepared for 1.3.1 |
| Humble Library and Fanatical Library, separately and together, through move, restore, way back and renewed update | All purchases exactly once |
| **A real private window in Firefox** | Shows the same library, reads only changed records, saves changes in both directions |
| Scans, imports, purchases, metadata, personal changes and two pages at the same time | No change lost, results equal to the released rules |

Of 89 runs, 86 passed. The other three:

| Run | Finding |
|---|---|
| Preparation for an older version, Firefox | A mistake of the test, which chose the next file before the page had finished. Corrected, 16 of 16 repetitions passed |
| Simultaneous automatic and manual connection, Firefox | The known defect [PS-1](../development/maintenance-backlog.md), also in 1.3.1. See below |
| Repeated restores with purchases in the same moment | The known defect [PS-3](../development/maintenance-backlog.md). See below |

### Companion failures compared with released versions

Single companion checks fail now and then, also with the released versions. **None of these failures was put aside because a repetition passed.** Each was compared with 1.3.1 under the same load:

| Check | Candidate | 1.3.1 | Cause |
|---|---:|---:|---|
| Manual and automatic connection at the same moment, Firefox | 2 of 16 failed | 1 of 16 failed | PS-1. The recorded connection shows both setups running and `mapping-conflict` |
| Restore while the companions save a purchase, Chrome | 1 of 256 lost the connection | 0 of 230 | PS-3. The recorded states are exactly those of the defect: Galactic Library holds the new connection, the companion the former one. All restores since the renewal was moved forward are counted, also with earlier candidates |
| Automatic sharing, Chrome, with the earlier rc3 | 1 failed, 5 passed | 4 of 4 passed | **Not proven.** Sharing was still "pending" when the check ended |

In both defects saved purchases stay complete, and **Repair connection** restores sharing. One failure in 256 against none in 230 does not show a difference between the versions, but does not rule one out either.

**A finding about Chrome, not about the extension:** if the background is stopped within about 0.1 s of the installation, Chrome never starts it again. This happened in 14 of 53 attempts with the new version and in 14 of 68 with 1.3.1, and in none of 263 when the tests waited 1.5 s. The tests wait now.

**Two older check modes were left out.** `ho-readable` and `ho-guided` expect texts that no longer exist and fail in the same way with the released 1.3.1.

## 6. Measurements

The packages above against the released 1.2.0, with the same synthetic library and the same actions, one browser after the other. The laptop was in use by other programs, which affected all versions. Medians of single runs; "–" was not measured. How each value is measured is described in the [milestone 4](phase3b-reading.md#5-measurements) and [milestone 5](phase3b-scans-and-jobs.md#6-measurements) records.

### Everyday use

**New / 1.2.0**

| | Chrome 1,000 | Chrome 10,000 | Chrome 100,000 | Firefox 1,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|---:|---:|
| Start, background asleep | 230–250 / 240–320 ms | 330–430 / 890–1,080 ms | 2.2–2.4 / 14 s | 270–300 / 280–300 ms | 420–450 / 690–700 ms | 3.0–4.8 / 7.6 s |
| Start, background running | 206–214 / 177–213 ms | 310–400 / 560–650 ms | 2.1–2.2 / 5.2 s | 230–251 / 214–241 ms | 363–378 / 500–530 ms | 3.7–5.5 / 5.9 s |
| Search | 3–18 / 10–18 ms | 14 / 40–43 ms | 90–98 / 610 ms | 3 / 4–5 ms | 7–9 / 17–19 ms | 36–101 / 230 ms |
| Next page | 8–18 / 15–16 ms | 10–18 / 109 ms | **20–21** / 1,650 ms | 6 / 13–14 ms | 6–8 / 91–94 ms | 11 / 1,330 ms |
| Change until visible | 16–18 / 180–190 ms | 19–22 ms / 1.7–2.2 s | 54–60 ms / 35 s | 18–19 / 140–150 ms | 19 / 820–1,000 ms | 44–77 ms / 8.4 s |
| Wake the background | **89–92** / 76–78 ms | **89–96** / 68–81 ms | 102–113 / – ms | **55–64** / 38–43 ms | **50–57** / 40–44 ms | 66 / – ms |
| First comparison after waking | 120–128 / 182–185 ms | 137–147 / 740–1,060 ms | 370–380 ms / – | 99–128 / 122–153 ms | 113–122 / 577–643 ms | 480–510 ms / – |
| Compare 500 titles | 110–130 / 420–470 ms | 180 ms / 3.6–5.0 s | 0.7–0.8 s / – | 160–170 / 410–560 ms | 280–330 ms / 3.8–4.6 s | 0.8–1.2 s / – |
| Popup | 81 / 81–98 ms | 81 / 180–210 ms | 190–210 ms / 1.6 s | 62–63 / 97–113 ms | 63–73 / 114–123 ms | 290–330 ms / 2.3 s |

**Bold: slower than 1.2.0, or above the target.** Saving a single change takes 2 to 6 ms in Chrome from the message to the confirmed answer, with 10,000 and with 100,000 titles. In Firefox it takes 5 to 19 ms and 5 to 43 ms. No single change reads a complete store.

**Why the background wakes later.** It loads the code of both storages: 141 files with 1.97 MB, against 108 files with 1.35 MB. The fallback needs this code. The first real answer after waking is nevertheless faster at every size, because the library is no longer loaded.

**Why the start with 100,000 titles stays above 2 s.** The page reads and prepares every record once; turning them into objects alone takes 0.8 to 1.2 s. Showing a part earlier would show incomplete counts and results, which was excluded. The milestone 5 build, measured again in turns with this one, was not faster: 3.2 to 6.8 s against 3.0 to 4.4 s in Firefox.

### Scans, imports and accounts

**New / 1.2.0.** The import brings 5,000 titles (500 at 1,000 titles, 20,000 at 100,000).

| | Chrome 1,000 | Chrome 10,000 | Chrome 100,000 | Firefox 1,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|---:|---:|
| Quick scan, 3 new titles | 36–39 / 203–216 ms | 40–53 ms / 2.0 s | 0.4–0.5 / 29 s ¹ | 22–29 / 68–76 ms | 42–49 / 655–715 ms | 0.5–0.7 / 12 s |
| One purchase | 38–39 / 220–225 ms | 100–113 ms / 2.0–2.2 s | 1.4–2.1 / 26 s ¹ | 23–26 / 80–86 ms | 82–111 / 630–770 ms | 1.6–1.9 / 11 s |
| First complete scan | 97–107 / 320–350 ms | 1.2 / 3.6–4.0 s | 11 / 48 s ¹ | 100–110 / 130 ms | **1.1–1.4** / 1.0–1.2 s | **12–19** / 11 s |
| Import, person changes titles meanwhile | 330–350 / 450–540 ms | 2.2–2.3 / 4.3–4.6 s | 12–13 / 60 s ¹ | **250–300** / 160–250 ms | **1.6–2.3** / 1.3–1.7 s | 10–17 / 19 s |
| The same, no other change | – | 2.7–3.1 / 3.2–3.4 s | – | – | **1.6–1.8** / 1.0–1.2 s | – |
| Change of the person meanwhile | 9–16 / 230–260 ms | 170–200 ms / 4.8–5.3 s | 0.6 / 66 s ¹ | 17–21 / 130–240 ms | 74–118 ms / 1.4–1.7 s | 0.1–0.3 / 20 s |
| Remove an account: preview | 49–85 / 48–70 ms | **0.7** / 0.5 s | 4.7 s / – | 40–42 / 35–40 ms | **0.4–0.5** / 0.2–0.3 s | 2.2–2.6 / 2.1 s |
| Remove an account | **330–400** / 220–260 ms | 1.5–1.6 / 2.2–2.3 s | 12–14 / 30 s ¹ | **120** / 80–120 ms | **1.2–1.3** / 0.8 s | 8–11 / 10 s |

¹ 1.2.0 from milestone 5. In this series it did not finish within the time limit of the measurement.

**What made removal and import faster (R16).** In milestone 5 a removal took 40 s in Chrome and 30 s in Firefox with 100,000 titles. Both operations now work on the affected titles, their editions and their keys instead of on the whole library, and rebuild search data only for the affected blocks. **A removal is still one transaction:** nobody ever sees a half removed account, and a failure at any point leaves the account complete or gone.

**What remains slower in Firefox** is the number of records: the old storage writes one value, the new one every title with its search data and keys. **One purchase** became slower with the size of the library because of the duplicates check over all purchases; it stays far below 1.2.0.

### Restore

| | 1.2.0 | New | Ratio | Ceiling |
|---|---:|---:|---:|---:|
| Chrome, 10,000, into an empty library | 1.3–1.4 s | 2.7–3.1 s | **1.9–2.4** | 1.7 |
| Chrome, 10,000, over a library | 1.8–2.0 s | 2.8–3.0 s | 1.4–1.6 | 1.7 |
| Chrome, 100,000, into an empty library | 23 s | 33 s | 1.4 | 1.7 |
| Chrome, 100,000, over a library | 32 s | 31 s | 1.0 | 1.7 |
| Firefox, 10,000 | 0.6–0.7 s | 1.5–1.8 s | 2.1–2.9 | 4.5 |
| Firefox, 100,000 | 5.7–5.8 s | 15 s | 2.5–2.7 | 4.5 |

**One value in Chrome is above the approved ceiling.** The protection against a power failure causes it: without it the restore takes 0.3 to 0.9 s less, with it activation takes 0.24 to 0.42 s instead of 0.01 to 0.03 s, and in about half of the runs another 0.4 to 0.6 s passes before the answer. This time does not grow with the library. It also means that a restore reported as finished survives a power failure, which 1.2.0 did not guarantee.

### Move and lookup data

| | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|
| Move, once after the update | 5–12 s | 55–130 s | 2.3–3.3 s | 26–49 s |
| Joining and separating editions possible afterwards | + 2–3 s | + 17–38 s | + 2 s | + 26 s |
| Other changes while lookup data is built, median | 75–90 ms | 160–170 ms | 70–80 ms | 110–150 ms |
| The slowest of them | 0.3 s | 0.3 s after a move, 2.3 s after a restore | 0.4 s | 0.4 s |

The Chrome values were measured without another library page. **Pages of one extension share a thread in Chrome.** With a second library page open and 100,000 titles, a change took about 50 ms, because that page draws it as well, and one change right after the move waited 5 to 12 s while that page read the moved library again. The milestone 5 build behaves in the same way (5 s).

### Memory

Private memory of the whole browser in MB with 0 / 1 / 2 / 3 library pages open, and the largest peak of a single process:

| | 10,000 | Peak | 100,000 | Peak |
|---|---:|---:|---:|---:|
| Chrome, new | 320 / 389 / 435 / 476 | 224 | 864 / 1,013 / 1,299 / 1,493 | 950 |
| Chrome, 1.3.1 | 373 / 490 / 386 / 412 | 282 | 680 / 1,174 / 1,150 / 1,638 | 1,794 |
| Chrome, 1.2.0 | 348 / 440 / 367 / 387 | 254 | 617 / 1,241 / 1,079 / 1,545 | 1,316 |
| Firefox, new ² | 649 / 638 / 698 / 704 | 484 | 533 / 921 / 1,274 / 1,649 | 1,399 |
| Firefox, 1.3.1 | 567 / 629 / 779 / 739 | 479 | 649 / 1,639 / 1,863 / 2,555 | 2,123 |
| Firefox, 1.2.0 | 610 / 646 / 670 / 723 | 449 | 578 / 1,250 / 1,879 / 2,031 | 1,875 |

² Measured with an earlier build of this milestone. The values of single runs vary by about 100 MB.

- **Every page keeps its own library**, about 17 to 19 MB with 10,000 titles and 156 to 169 MB with 100,000 in Chrome. In 1.3.1 it was about 200 MB with 100,000.
- **The move needs the most memory:** the whole browser reached 1.0 GB with 10,000 titles and 5.6 GB with 100,000 in Chrome, 2.6 GB in Firefox. A restore in 1.2.0 reached 5.7 GB in Chrome. A restore in the new storage needs 1.4 to 1.7 GB.

## 7. Requested exceptions

Every value was measured several times and has a known cause. **None is needed for correctness; each could be refused at the cost named.**

| # | Slower | Requested limit | Why, and the alternative |
|---|---|---|---|
| E1 | Background wakes 12 to 24 ms later, and about 50 ms later with 100,000 titles in Chrome; pages with 1,000 titles and a running background open up to 30 ms later | At most 60 ms more than 1.2.0 | Code of the fallback. It can shrink when the old storage is removed (D6). The first useful answer is already faster |
| E2 | Start with 100,000 titles | 3 s in Chrome and 6 s in Firefox instead of 2 s, and never slower than 1.2.0 | Below 2 s only with incomplete counts and results, or with another redesign of the page. 1.2.0 needs 5 to 14 s |
| E3 | Next page with 100,000 titles in Chrome | 25 ms instead of 20 ms | 1 ms above the target. 1.2.0 needs 1.6 s |
| E4 | Firefox: import, first complete scan and account removal. Chrome: account removal with 1,000 titles, and its preview with 10,000 | At most 2.5 times 1.2.0, and at most 1 s more with up to 10,000 titles. Measured: up to 2.1 times | Every title is a record of its own. The library stays usable meanwhile: a change waits about 0.1 s instead of 1.4 s |
| E5 | Restore into an empty library in Chrome with up to 10,000 titles | 2.5 times 1.2.0 instead of 1.7, at most 2 s more. Larger libraries keep 1.7 | Protection against a power failure. Without waiting for it, a restore could be reported as finished and still be lost |

## 8. Open observations

| Observation | What is known | Consequence for a person |
|---|---|---|
| **A move that did not finish within ten minutes**, Chrome, 100,000 titles | Once in 24 moves of this size. Not reproduced in 16 further moves with recording, nor in 270 moves and 270 restores with 2,500 and 8,000 titles. The process of the extension reached 4.1 to 5.3 GB there, near the limit at which Chrome ends a process. **This is a plausible cause, not a proven one:** the test could not recognize an ended process at that time. Now it can | The library stays current in the old place and is complete. The move starts again with the next start of the background. If memory is the cause, it could fail again |
| **Clear followed by a move did not finish**, Chrome, 2,500 titles, with the earlier rc2 | Once. Not reproduced since, see the numbers above. Too small for a lack of memory, so probably a different cause | The same |
| **One failure of automatic sharing**, see [above](#companion-failures-compared-with-released-versions) | Once with rc3 | None known |

These points are R17 in the register. The checks can now record what the background waits for (`RECORD_HANGS`), so that another occurrence can be explained.

## 9. Limits

- **Synthetic libraries**, one computer, headless browsers. Real libraries follow in the trial by the owner (R6).
- **Live store pages were not used.** Provider and network time is not part of any number.
- **The complete release test run** and the acceptance with a real library are milestone 7.
