# Phase 3B, milestone 4: reading, search and matching

**Status: accepted.** Since [milestone 6](phase3b-activation.md) the production code uses it. This record describes the state of milestone 4 unless it says otherwise. The design is in [Recommended storage design](phase3a/storage-design.md), the previous step in the [milestone 3 record](phase3b-personal-changes.md).

## 1. Summary

- **The real pages, the popup and companion matching now read the new storage.** They show and answer the same as 1.3.0.
- **A change is visible in the real page within 100 ms** in 95% of cases, up to 100,000 titles in both browsers. The page is not reloaded.
- **Matching found no difference** from the complete calculation, and 500 titles take less than a second at every size instead of up to a minute.
- **Target missed:** the start with 100,000 titles takes 2.2 to 2.4 s in the median, the target is 2 s.
- **Slower than 1.2.0, which the rules do not allow:** the background wakes 17 to 80 ms later, and in Chrome the library page opens 5 to 16 ms later with 1,000 titles while the background is running. The final values and the requested exceptions are in the [milestone 6 record](phase3b-activation.md#7-requested-exceptions).
- **A defect of the released versions was found:** they save more reading orders and reminder reviews than their complete check accepts. The new storage opens them. A correction of the released line, 1.3.1, is prepared.

## 2. What exists now

| File | Content |
|---|---|
| [library-pages.js](../../src/ui/library-pages.js) | What the real pages import instead of `lib/storage.js`: reading, following changes, export |
| [library-rows.js](../../src/ui/library-rows.js) | The library list, which keeps its results and updates only what a change concerns |
| [library-blocks.js](../../src/lib/library-blocks.js) | Prepared data for the list and for matching, in blocks of about 256 titles |
| [library-summary.js](../../src/ui/library-summary.js) | The numbers in the popup, without the code of the library page |
| [title-lookup.js](../../src/lib/title-lookup.js) | Finds every record that a comparison can depend on |
| [library-matching.js](../../src/background/library-matching.js) | Answers companions, comparisons and reminders from the records found |
| [library-export.js](../../src/lib/library-export.js) | The same backup as before, written in pieces |

The rules for rows, search, sorting, matching and ownership are unchanged. `matcher.js` remains the only place that decides about ownership. The ordinary package does not contain these files, and its own files are identical to the released 1.3.0. The development build connects the new files with exact text replacements in [package-development.mjs](../../scripts/package-development.mjs). A build stops if a replaced text no longer exists.

### Connected operations

| Area | How it reads now |
|---|---|
| Start, all workspaces, title details | The page reads the records directly, in one consistent view |
| Search, filters, sorting, pages, counts | In memory, with prepared search data |
| Changes of the same page | From the short answer of the change |
| Changes of other pages | From a notice that names the changed records. Only those are read |
| `MATCH_ITEMS` v1 and v2, comparisons in the page | Candidates from blocks, then the unchanged matcher |
| `GET_STATUS`, summary in the popup | Counts from blocks and accounts, answered by the background |
| `GET_REMINDERS`, reminder notice | Only titles that can have a reminder |
| Backup, backup for older versions | All records, in pieces |

### Operations that need the whole library

They cannot be answered from an index without changing their result:

- **Backup and restore**, because they contain everything.
- **Comic Coverage and overlaps**, because they compare all books. They are calculated when their view is opened.
- **The list itself** is sorted and grouped in the memory of the page. The page therefore reads all records once at the start, and never again for a change.

### What still uses the old storage

| Path | Milestone |
|---|---|
| Scans, imports, purchases, companion feeds, account names and removal, metadata, Kindle, evidence and enrichment reviews | 5 |
| Restore, clear, move and repair in the real Settings page. Today they have their own development page | 6 |
| All operations while a library has not been moved, or a move failed | Until the old storage is removed (D6) |

Everything in this table except the fallback was connected in milestones 5 and 6. Before that, such an operation was refused after the move and changed nothing.

### Differences from the design

- **The page keeps complete records, not only blocks.** The design was to load 50 records per page of the list. Details, Comic Coverage and the reviews need many more, and reading them later made every step slower. The cost was examined in milestone 5: see [Memory](#memory).
- **Matching does not use the lookup keys.** Its numbers are in the blocks, which are loaded once per background. The lookup keys serve changes that regroup editions.

## 3. Behavior worth knowing

### Following changes

- A notice carries the revision and the names of changed records. Notices may arrive in any order or twice.
- If a notice is missing for 1.5 seconds, the page reads the library once. It also compares the revision when it becomes visible again.
- If another library becomes current, by a move, a restore or a clear, every open page switches to it.
- Rows that look the same keep their element, so open details, focus and scroll position stay.

### Matching without losing accuracy

The lookup only chooses which records the matcher sees. Each rule is a condition the matcher itself cannot do without. **A record too many costs time, a record too few would be a wrong answer**, so an uncertain title is always included.

Candidates come from equal titles and aliases, shortened titles, title words, spelling variants, verified identifiers, contents, and numbered volumes. Edition members, saved decisions, separations, reviews and earlier ownership records are added. If the small library cannot be put together in one consistent state, the complete one is used.

### Missing, outdated or damaged lookup data

| State | Browsing and editing | Matching |
|---|---|---|
| Being built after a move | Works, the list is prepared from the records | Works. The first request prepares the missing part itself and takes longer |
| Missing, outdated or damaged block | The same | The same. Damaged blocks are detected and ignored |
| Background ended while building | Continues where it stopped | The same |

Nothing waits for the blocks. **Joining and separating editions still waits for the lookup keys**, as described in the [milestone 3 record](phase3b-personal-changes.md#3-behavior-worth-knowing). The blocks are built first, so this wait became longer: see [Measurements](#5-measurements).

### Pages that cannot open the database

In a private window of Firefox a page cannot open the database. It then reads through the background, in parts of at most 500,000 characters, and shows the same. Since milestone 5 it follows a change by asking the background for the changed records only. Before, it read everything again after each change.

### Damaged records

A page shows the library without records that cannot be read, and says so. Nothing is deleted.

## 4. Limits for reading orders and reminder reviews

**The released versions 1.2.0 and 1.3.0 have a defect.** They save up to 10,000 reading orders and 500,000 reminder reviews, but their complete check accepts at most 1,000 and 100,000.

| | Save | Complete check |
|---|---:|---:|
| Reading orders | 10,000 | 1,000 |
| Entries in all reading orders | not limited | 100,000 |
| Reminder reviews | 500,000 | 100,000 |

**Origin.** The lower numbers are from 1 October 2026, when every save ran the complete check. On 19 December 2026 saving a personal change stopped running the complete check and received its own, higher limits. The complete check kept the old ones. No reason in the code, the tests or the notes makes the lower numbers necessary: they protect neither correctness nor security, and the measured libraries at the higher limits stay small (8 MB with 10,000 orders, 35 MB with 250,000 reviews).

**Effect in 1.2.0 and 1.3.0.** After the 1,001st reading order, scans, matching decisions and export fail at once. The library itself still opens, and ordinary personal changes still work, while its saved confirmation of the last complete check applies. It is lost when the browser restarts or the extension is updated; from then on the library cannot be opened. The message is "Too many reading orders." The data itself stays complete.

**Resolution in the new storage.** The complete check accepts what saving accepts, and up to 5,000,000 entries in reading orders, which is the product of the two existing save limits (10,000 orders with 500 titles). No limit became lower, and nothing is discarded.

**Way back.** 1.3.0 may not open such a library. Preparing for 1.3.0 and the backup for older versions are therefore refused with a message that names the number, and nothing is changed. Since milestone 5 the preparation offers version 1.3.1 instead, which opens it. An ordinary backup above the lower numbers is complete, but only 1.3.1 and the new version can restore it.

| Tested in Chrome and Firefox: open before and after the move, change, export, restore, prepare for 1.3.0 | Result |
|---|---|
| 1,000 orders, 100,000 reviews | Everything works, 1.3.0 receives the library |
| 1,001 orders, 100,001 reviews | Everything works, preparation refused |
| 10,000 orders | Everything works, one more order is refused as before, preparation refused |
| 250,000 reviews | Everything works, preparation refused |

**Correction of the released line.** Version 1.3.1 changes only these limits. Libraries prepared by the development build with 5,000 orders or 150,000 reviews opened, could be edited and matched in its candidate, and could be updated again, in both browsers. See the [milestone 5 record](phase3b-scans-and-jobs.md).

## 5. Measurements

Development build against the released archives, in the real pages, with the same synthetic library and the same actions. Times run from the action to the drawn result. "Background asleep" means that it was stopped before.

**Chrome, median: new / 1.3.0 / 1.2.0**

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Start, background asleep | **190 ms** / 270 ms / 250 ms | **350 ms** / 1.0 s / 900 ms | **1.1 s** / 4.8 s / 4.1 s | **2.2 s** / 9.5 s / 9.5 s |
| Start, background running | **190 ms** / 180 ms / 180 ms | **330 ms** / 580 ms / 550 ms | **1.1 s** / 2.5 s / 2.4 s | **2.1 s** / 7.6 s / 6.0 s |
| Search | **5 ms** / 12 ms / 13 ms | **12 ms** / 39 ms / 37 ms | **37 ms** / 230 ms / 230 ms | **94 ms** / 680 ms / 560 ms |
| Provider filter | **19 ms** / 19 ms / 19 ms | **19 ms** / 44 ms / 41 ms | **25 ms** / 220 ms / 220 ms | **57 ms** / 600 ms / 560 ms |
| Sort | **19 ms** / 19 ms / 19 ms | **19 ms** / 100 ms / 100 ms | **41 ms** / 720 ms / 720 ms | **96 ms** / 2.1 s / 1.9 s |
| Next page | **5 ms** / 4 ms / 4 ms | **11 ms** / 98 ms / 97 ms | **13 ms** / 580 ms / 570 ms | **21 ms** / 1.6 s / 1.4 s |
| Edit until visible | **19 ms** / 230 ms / 170 ms | **20 ms** / 2.1 s / 1.7 s | **34 ms** / 12 s / 9.2 s | **62 ms** / 32 s / 23 s |
| Wake the background | **83 ms** / 71 ms / 66 ms | **90 ms** / 74 ms / 66 ms | **110 ms** / 83 ms / 71 ms | **140 ms** / 80 ms / 60 ms |
| Match 20, background asleep | **110 ms** / 160 ms / 150 ms | **130 ms** / 850 ms / 730 ms | **210 ms** / 4.2 s / 3.6 s | **280 ms** / 8.6 s / 8.6 s |
| Match 20, background running | **6 ms** / 17 ms / 17 ms | **9 ms** / 150 ms / 140 ms | **18 ms** / 840 ms / 750 ms | **33 ms** / 1.9 s / 2.1 s |
| Match 500 | **100 ms** / 390 ms / 380 ms | **150 ms** / 3.7 s / 3.6 s | **320 ms** / 21 s / 20 s | **500 ms** / 46 s / 52 s |
| Popup | **86 ms** / 97 ms / 97 ms | **89 ms** / 230 ms / 190 ms | **130 ms** / 830 ms / 730 ms | **210 ms** / 1.9 s / 1.7 s |
| Export a backup | **130 ms** / 150 ms / 140 ms | **410 ms** / 780 ms / 630 ms | **1.9 s** / 3.7 s / 3.1 s | **3.7 s** / 8.7 s / 7.5 s |

Chrome, new version, 95%:

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Start, background asleep | 220 ms | 450 ms | 1.2 s | 2.4 s |
| Search | 19 ms | 21 ms | 44 ms | 120 ms |
| Sort | 20 ms | 22 ms | 81 ms | 190 ms |
| Next page | 16 ms | 17 ms | 18 ms | 24 ms |
| Edit until visible | 29 ms | 28 ms | 48 ms | 78 ms |
| Match 20, background asleep | 130 ms | 150 ms | 230 ms | 330 ms |
| Match 500 | 110 ms | 150 ms | 340 ms | 620 ms |

**Firefox, median: new / 1.3.0 / 1.2.0**

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Start, background asleep | **280 ms** / 340 ms / 330 ms | **440 ms** / 920 ms / 840 ms | **1.3 s** / 4.3 s / 3.7 s | **2.4 s** / 8.3 s / 7.7 s |
| Start, background running | **240 ms** / 300 ms / 270 ms | **400 ms** / 650 ms / 660 ms | **1.3 s** / 2.8 s / 2.7 s | **2.6 s** / 6.1 s / 6.2 s |
| Search | **29 ms** / 30 ms / 29 ms | **24 ms** / 26 ms / 26 ms | **31 ms** / 100 ms / 100 ms | **62 ms** / 230 ms / 230 ms |
| Provider filter | **31 ms** / 29 ms / 30 ms | **30 ms** / 30 ms / 32 ms | **32 ms** / 110 ms / 98 ms | **48 ms** / 260 ms / 240 ms |
| Sort | **31 ms** / 30 ms / 29 ms | **28 ms** / 110 ms / 120 ms | **64 ms** / 1.0 s / 910 ms | **140 ms** / 2.1 s / 2.0 s |
| Next page | **0 ms** / 0 ms / 0 ms | **11 ms** / 100 ms / 110 ms | **12 ms** / 640 ms / 700 ms | **12 ms** / 1.2 s / 1.2 s |
| Edit until visible | **29 ms** / 130 ms / 120 ms | **29 ms** / 1.1 s / 1.0 s | **35 ms** / 5.7 s / 6.4 s | **54 ms** / 14 s / 7.6 s |
| Wake the background | **65 ms** / 54 ms / 46 ms | **79 ms** / 59 ms / 53 ms | **140 ms** / 53 ms / 63 ms | **180 ms** / – / – |
| Match 20, background asleep | **110 ms** / 180 ms / 150 ms | **150 ms** / 740 ms / 740 ms | **330 ms** / 3.8 s / 3.6 s | **470 ms** / – / – |
| Match 20, background running | **9 ms** / 19 ms / 20 ms | **13 ms** / 200 ms / 190 ms | **26 ms** / 960 ms / 920 ms | **41 ms** / – / – |
| Match 500 | **170 ms** / 510 ms / 500 ms | **290 ms** / 4.4 s / 4.2 s | **570 ms** / 25 s / 26 s | **710 ms** / – / – |
| Popup | **86 ms** / 150 ms / 120 ms | **92 ms** / 200 ms / 190 ms | **160 ms** / 1.6 s / 1.5 s | **260 ms** / 2.5 s / 2.9 s |
| Export a backup | **200 ms** / 250 ms / 220 ms | **480 ms** / 600 ms / 490 ms | **1.9 s** / 4.9 s / 4.9 s | **3.5 s** / 4.0 s / 3.7 s |

Firefox, new version, 95%:

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Start, background asleep | 310 ms | 510 ms | 2.8 s | 2.5 s |
| Search | 34 ms | 38 ms | 55 ms | 94 ms |
| Sort | 35 ms | 35 ms | 110 ms | 200 ms |
| Next page | 28 ms | 30 ms | 33 ms | 31 ms |
| Edit until visible | 46 ms | 46 ms | 46 ms | 85 ms |
| Match 20, background asleep | 130 ms | 340 ms | 450 ms | 490 ms |
| Match 500 | 180 ms | 390 ms | 740 ms | 800 ms |

**How it was measured.** One browser at a time, mains power. The new version made 60 actions per browser run in small libraries, 20 to 30 in large ones. The released versions made 3 to 60, because one change takes up to half a minute there. 1,000 and 10,000 titles: two browser runs. 50,000 and 100,000: one. With 3 actions, no 95% is given for the released versions.

- **Released versions in Firefox at 100,000 titles:** the matching part gave no result within 10 minutes. The reason was not investigated.
- **Screen of the computer.** While the screen was off, about one action in twenty took some 400 ms longer in Chrome, in all three versions. All Chrome values above come from a repetition with the screen kept on, where this did not occur. A few earlier runs with the screen off did not show it either, so the exact cause is not known. The Firefox runs did not show it.

### Targets

| Target from the [design](phase3a/performance.md#2-targets), 10,000 / 100,000 titles | Result |
|---|---|
| Change visible within 100 ms | Reached, also for 95% |
| Start 0.7 s / 2 s | Reached / **missed: 2.2 s in Chrome, 2.4 s in Firefox** |
| Search 50 / 150 ms, filter and sort 50 / 200 ms, next page 20 / 20 ms | Reached, except next page in Chrome at 100,000: 21 ms |
| Matching 20 titles, new background 0.5 s / 2 s, running 0.15 s / 1 s | Reached |
| Matching 500 titles 3 s / 20 s | Reached |
| Export 1 s / 8 s | Reached |
| Nothing slower than in 1.2.0 | **Two exceptions**, below |

**Start at 100,000 titles.** In an earlier run of about 2.6 s, reading took 1.3 s and preparing the list 0.55 s. Below 2 s the page would have to show a first part before it has read everything. Search, counts and filters would then be incomplete for a moment. This was not done without a decision.

**Exceptions from "nothing slower".** The first answer of a sleeping background takes 17 to 80 ms longer than in 1.2.0. In Chrome, with 1,000 titles and a running background, the page needed 183 and 196 ms in two runs, against 178 and 180 ms. The development build loads the code of both storages. This is the likely cause, but it was not measured separately. The background therefore answers its first request later. The first comparison after waking is still faster than in 1.2.0 at every size, because it no longer loads the library. The difference should shrink when the old storage is removed.

### Finding candidates and comparing titles

Measured separately in the page with the code of the background, running background, median:

| | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|
| Load lookup data, once per background | 10 ms | 87 ms | 23 ms | 95 ms |
| 20 titles: find / compare | 6 / 2 ms | 34 / 2 ms | 9 / 3 ms | 37 / 3 ms |
| 500 titles: find / compare | 98 / 44 ms | 466 / 46 ms | 146 / 45 ms | 676 / 79 ms |

**The earlier bottleneck was the comparison, not the storage.** Every requested title was compared with hundreds to thousands of titles that share a word, and both were prepared again each time. Now every title is prepared once, and only 17 records on average reach the matcher for 20 titles. The comparison no longer grows with the library; finding candidates does.

### While lookup data is built

Right after a move, one browser run each:

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| First comparison of 20 titles, Chrome | 0.1 s | 0.6 s | 3.3 s | 7.0 s |
| The next one, Chrome | 12 ms | 11 ms | 23 ms | 150 ms |
| First comparison of 20 titles, Firefox | 0.1 s | 0.7 s | 4.8 s | 8.7 s |
| Start, Chrome | 0.2 s | 0.5 s | 2.0 s | 4.3 s |
| Changes until visible, slowest of 3, both browsers | 47 ms | 68 ms | 48 ms | 95 ms |

Joining and separating editions waits for the lookup keys. With 10,000 titles this takes 2.0 to 2.7 s in Chrome and 3.0 to 4.0 s in Firefox after the library is active, with 100,000 titles 26 and 46 s. The same script gave 1.0 to 1.2 s with the milestone 3 code at 10,000 titles. The time of the move itself varied from 7.4 to 9.9 s in Chrome, against 7.6 to 8.2 s with that code.

### Memory

Private memory of the whole browser after ten starts of the page. It includes the browser itself, varies strongly between runs, and only shows the order of magnitude:

| | 1,000 | 10,000 | 50,000 | 100,000 |
|---|---:|---:|---:|---:|
| Chrome, new / 1.3.0 | 0.5 / 0.4 GB | 0.8 / 0.6 GB | 1.2 / 1.1 GB | 2.2 / 1.4 GB |
| Firefox, new / 1.3.0 | 1.0 / 1.0 GB | 1.3 / 1.4 GB | 2.4 / 2.1 GB | 1.9 / 2.6 GB |

In Chrome the page itself used about 1 GB with 100,000 titles, against 0.4 GB in 1.3.0. **Milestone 5 found that most of this was memory the browser had not yet freed**, not data the page keeps: see [Memory in the milestone 5 record](phase3b-scans-and-jobs.md#memory). The background no longer holds the library.

## 6. Tests

Synthetic data and disposable profiles only. Chrome 158 and Firefox 162.

| Command | What it shows |
|---|---|
| `npm run test:storage:reading` (`:firefox`) | Everything below except the 60,000 titles |
| `LIBRARY_MATCHING_TITLES=60000 node --test tests/library-matching.test.mjs` | The complete matching comparison |
| `node scripts/benchmark-phase3b-reading.mjs [--firefox] --size=10000 [--subject=1.3.0]` | The measurements above |

### Matching

60,000 altered titles were compared with the complete existing calculation: order, reasons, coverage and earlier ownership. **No difference.**

| Answer | Titles |
|---|---:|
| Possible match | 24,856 |
| Owned or access found | 8,564 |
| Contents coverage | 6,709 |
| Earlier ownership | 3,976 |
| Partial match | 1,334 |

A title can appear in several rows. The titles include misspellings, abbreviations, aliases, other editions, volumes, bundles, comics, verified and unverified Steam numbers and missing information. The libraries contain contradicting decisions and separations. The matcher received 3.4 records per requested title on average.

These libraries have 60 to 500 titles, so that the complete calculation stays possible. Larger ones were compared with fewer requests: 1,600 against 4,000 similar titles and 600 against 20,000 titles. No difference either.

### Real pages

| Case | Result, both browsers |
|---|---|
| Same text as 1.3.0 | 52 views over two libraries: list with searches, filters, sorting and pages, details, and all workspaces |
| Popup, backup, backup for older versions | Same content as 1.3.0. The popup also before the move and without lookup data |
| Changes of another page | Shown without reading the library again. Afterwards the page equals a newly opened one |
| Notices reordered or repeated | The same |
| Missed notice, return to a page | One complete read, then equal |
| Own change | One drawing. 49 of 50 rows keep their element |
| Background ended before a change | Change saved and shown |
| Restored, cleared and returned library | Open pages switch to it |
| Lookup data missing, outdated, partly missing, damaged, unfinished; background ended five times while building | Answers and list unchanged |
| Page without access to the database | Same text, same backups, follows changes |
| Library moved by the previous development version | Gains its lookup data, records unchanged |

### Humble Library and Fanatical Library

The archives of the released Humble Library 1.3.0 and Fanatical Library 1.2.0 were installed next to Galactic Library 1.3.0 and next to the development build. In a copy, only the store address and the test identity were changed. On a synthetic store page with 45 offers each, badges, summary and the details of 12 offers were equal. 640 titles in requests of both API versions, status and reminders were answered equally.

### Earlier milestones

The tests of the adapter, move, interruption, way back and personal changes pass in both browsers, as do all unit tests and the core test suite. The list function of milestone 3 was replaced by `library-rows.js`, and the milestone 3 comparison now checks that one.

Under heavy load, with several browsers at once, two checks that count changes per second failed and passed when repeated alone.

## 7. Limits

- **Synthetic libraries**, one computer, headless browsers.
- **A private window was simulated** by refusing access to the database. The refusal itself was measured in a real private window in Phase 3A. Milestone 6 tested a [real private window](phase3b-activation.md#5-finished-packages).
- **Live store pages were not used.**
- **Memory with a real library** is unknown (R6).

Open points up to the release are in the [acceptance register](phase3b-acceptance-register.md).
