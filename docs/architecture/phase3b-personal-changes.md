# Phase 3B, milestone 3: personal changes

**Status: implemented, waiting for review. Not used by the released extension.** It runs only in a development build with a disposable browser profile. The design is in [Recommended storage design](phase3a/storage-design.md), the previous step in the [milestone 2 record](phase3b-migration.md).

## 1. Summary

- All 22 operations with which a person changes their library work on the new storage: reading, reminders, ownership, other titles, matching decisions, editions and contents.
- An ordinary change takes 5 to 15 ms, with 10,000 and with 100,000 titles. In the released 1.3.0 it takes 2.4 to 5.3 s in Chrome and 0.4 to 1.8 s in Firefox with 10,000 titles.
- Both backends gave the same library, answer and error for 11,001 random operations.
- After a move or a restore, ordinary changes work at once. Changes that can regroup editions wait for the lookup keys: 1 to 3 seconds with 10,000 titles, 20 to 27 with 100,000.
- **Not possible yet:** the real library page cannot show a moved library. That is milestone 4, and with it the time until a change is visible.

## 2. What exists now

| File | Content |
|---|---|
| [personal-changes.js](../../src/background/personal-changes.js) | The operations, written once for both backends of the logical storage interface |
| [indexeddb-library.js](../../src/background/indexeddb-library.js) | Regrouping of affected editions, lookup keys in small steps |
| [development-storage.js](../../src/background/development-storage.js) | Sends each operation to the library that is current, and announces saved changes |
| [library-delta.js](../../src/lib/library-delta.js) | Applies an answer to the library a page shows. No page uses it yet |

Matching and ownership rules are unchanged. The ordinary package does not contain these files.

### Operations

| Group | Operations | Records changed |
|---|---|---|
| Reading | `saveReadingState`, `removeReadingState`, `saveReadingOrder`, `removeReadingOrder` | One |
| Reminders | `saveReminderReview` | One, for a game key also its title |
| Ownership | `saveOwnershipPolicy`, `saveOwnershipReview`, `removeOwnershipReview`, `saveOwnershipCorrections` | One; corrections one per selected title |
| Titles | `saveTitleAliases`, `savePreferredDisplayTitle` | One |
| Matching and editions | `saveManualMatchDecision`, `removeManualMatchDecision`, `separateEdition`, `undoEditionSeparation` | One, and the affected editions |
| Contents | `saveContentReview`, `removeContentReview`, `confirmContentsSuggestions`, `saveCoverageReferenceDecision` | One per book |
| Contents, comparing all books | `saveCoverageResolutions`, `saveComicCoverageMerge` | One per book, or one setting |
| Undo a joined series | `removeComicCoverageMerge` | One setting |

Every change also writes the revision of the library.

**Broader work.** Two operations read all books, because their rules compare contents across the collection. They read outside the queue, so other changes continue, and they start again if the library changed meanwhile. `saveCoverageReferenceDecision` does the same only for a book with an annual whose run is not certain. A new ownership policy is one record; no title is rewritten.

### What still uses the old storage

| Path | Milestone |
|---|---|
| Showing, searching, matching, companion requests, export from the library page | 4 |
| Scans, imports, purchases, companion feeds, account names and removal, metadata, Kindle, evidence and enrichment reviews | 5 |
| Settings of the page (`saveUiPreferences`) and other settings | Stay in the extension's storage area |
| **All operations, while a library has not been moved** or a move failed | Until the old storage is removed (D6) |

After the move, an operation that is not connected yet is refused and changes nothing. The new operations were also tested on the old backend, but the development build keeps the released ones there. They already handle unfinished observations of older versions.

## 3. Behavior worth knowing

**Editions.** A change loads only the titles that can be affected: those with a common key, a decision or an edition in common. If that set is not certain, it is widened, not guessed.

- Identifiers of editions and chosen display titles are kept as before.
- **A confirmed "same edition" keeps its effect next to older decisions.** Where several decisions contradict each other, the released code depends on the order in which they were saved. The new storage has no such order, so a new decision is accepted only if all titles of both editions really stay together. The random comparison found this case.

**Lookup keys.** Only changes that can move a title to another edition need them.

| While the keys are being built | |
|---|---|
| Reading, reminders, ownership, other titles, contents, display title, keeping two editions apart | Saved at once |
| Joining and separating editions, and taking that back | The change waits and is then saved. The storage page explains this and shows the progress |

Keys are built for 100 titles at a time. With 1,000 at a time another change had to wait up to 1.2 s; the total time is the same. If the background ends, building continues where it stopped. An incomplete index is never read, so it cannot lead to a wrong group or a wrong "not owned".

**When a change counts as saved.** The answer is sent after the strict transaction has completed. After that, pages receive the new revision and the names of the changed records, not their content. A refused or unnecessary change sends nothing.

**Changes at the same time.** A change is based on the state it read. If another change came first, it is checked again, up to five times. A request made for an outdated state is refused with the same message as today.

**Damaged records.** A change to a damaged record is refused and the record is kept. A damaged neighbour is set aside with its content, and the change is saved. If one book of a selection of confirmed contents is damaged, the whole selection is refused.

**Two limits differ.** The new storage enforces the limits of the complete validation when saving: 1,000 reading orders and 100,000 reminder reviews. The released operations accept 10,000 and 500,000, although such a library would then fail the complete validation.

## 4. Tests

Synthetic data and disposable profiles only. Chrome 158 and Firefox 162.

| Command | What it shows |
|---|---|
| `npm run test:storage:changes` (`:firefox`) | Comparison, targeted cases, and the background of the development build |
| `node scripts/check-storage-return-browser.mjs [--firefox]` | Changes, way back to 1.3.0, changes there, renewed update |
| `node scripts/benchmark-phase3b-changes.mjs [--firefox] --size=10000` | The measurements below |

### Random comparison

Each step sends the same operation to the released code, to the new operations on the old backend and to IndexedDB. Library, answer, error, revision and notices are compared, and the editions with the **complete existing calculation**. Lookup keys were deleted at random in between.

| | Chrome | Firefox |
|---|---:|---:|
| Steps | 7,500 | 3,750 |
| Saved | 5,655 | 2,858 |
| Refused, with the same message | 1,676 | 812 |
| Differences | 0 | 0 |

In the remaining 249 steps the generator found no suitable operation, so 11,001 operations were compared. The libraries contain contradicting decisions, separations, aliases and identifiers that exclude each other. Edition decisions and separations were the most frequent operations. Joined series were rare: saved 11 times.

### Targeted cases

| Case | Result, both browsers |
|---|---|
| Outdated requests | Nine kinds refused, nothing changed |
| Two backgrounds change the same editions | All decisions kept, groups correct |
| Failure at every write of 17 operations, by a full storage and by an aborted transaction | Nothing changed, no notice, repetition works |
| Storage full in the running extension | Refused with a clear message, nothing changed, works again afterwards |
| Damaged titles, books, reviews and aliases | Reported or set aside, all other records identical |
| Background ended or browser killed, 10 rounds per run, three runs in Chrome and two in Firefox | Every confirmed change is there, groups correct |
| Changes during a move | Every confirmed change is there. A move that notices a change stops and leaves the library where it is |
| **Real Settings page after three failed moves** | Ownership preference and reading order are saved, survive the end of the background, and are part of the later successful move |

### There and back

After the move, eleven changes of nine kinds were made through the messages of the real pages. The library was prepared for 1.3.0 and opened by the released package. It held every change. There, eight of them were changed or taken back, a scan and purchases followed, and the renewed update kept all of it.

## 5. Measurements

From the message of the page to the confirmed answer, through the real background. One browser at a time. 10,000 titles: three runs, each operation 100 times per run. 100,000: one run. Ranges are over operations and runs.

| Median (95%) | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 | Target |
|---|---:|---:|---:|---:|---:|
| Change one record | 5–8 ms (6–19) | 5–7 ms (6–12) | 5–9 ms (6–16) | 6–9 ms (8–15) | 50 ms (100) |
| Decide about editions, display title | 7–11 ms (8–18) | 8–12 ms (9–16) | 7–12 ms (11–44) | 8–10 ms (13–21) | 50 ms (100) |
| Correct 20 titles together | 8–14 ms (10–20) | 9 ms (15) | 10–15 ms (16–29) | 12 ms (16) | |
| First change after the background ended | 106–150 ms (116–329) | 131 ms (326) | 73–87 ms (107–116) | 75 ms (104) | none set |
| First edition decision after the background ended | 120–149 ms (194–212) | 159 ms (236) | 84–94 ms (194–280) | 80 ms (183) | none set |

**The released 1.3.0** with the same library of 10,000 titles, on the same computer directly afterwards. Two to five changes per operation, median:

| | Chrome 1.3.0 | Chrome new | Firefox 1.3.0 | Firefox new |
|---|---:|---:|---:|---:|
| Change one record | 2.4–3.4 s | 5–8 ms | 0.4–0.6 s | 5–9 ms |
| Decide about editions, display title | 5.1–5.3 s | 7–11 ms | 1.3–1.8 s | 7–12 ms |
| First change after the background ended | 4.3 s | 0.1–0.2 s | 1.0 s | 0.1 s |
| `saveCoverageResolutions` | 2.9 s | 0.1–0.2 s | 1.7 s | 0.1 s |
| `saveComicCoverageMerge` | 0.6 s | 0.1–0.2 s | 0.2 s | 0.1 s |

Separating an edition was not compared, because 1.3.0 answers in a form the script does not read. At 100,000 titles 1.3.0 needed [45 s for a reading status](phase3a/performance.md#1-main-result) in Chrome.

**Rare longer waits.** 30 of 14,400 changes (0.2%) took between 0.1 and 1.7 s. The cause is the wait until the disk confirms: in an empty extension without any Galactic Library code, 15 of 8,000 smallest strict writes (0.2%) took just as long, up to 1.4 s. Durability was not reduced to avoid this.

### Records

The same at 10,000 and 100,000 titles, except for two reads that depend on whether a setting was already read. No whole store is read.

| | Read | Written |
|---|---:|---:|
| Reading, reminder, ownership, other titles, contents review | 3–7 | 2 |
| Correct 20 titles | 22–24 | 21 |
| Editions and display title | 33–47 | 2–3 |

### Operations that compare all books

| Median (95%), ten times each | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|
| `saveCoverageResolutions` | 128–230 ms (397) | 1.6 s (2.7) | 114–144 ms (1,040) | 1.7 s (1.9) |
| `saveComicCoverageMerge`, continued numbering | 115–173 ms (208) | 1.5 s (2.8) | 104–121 ms (225) | 1.7 s (2.1) |

### After a move or a restore

Times from the start of the activating operation. For a restore, reading and checking the file comes before it.

| | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|
| **Restore:** read and check the file | 0.4–0.5 s | 4.7 s | 0.4–0.6 s | 5.6 s |
| Library active | 1.5–2.2 s | 22.5 s | 1.1–1.2 s | 21.9 s |
| First ordinary change saved | + 0.01–0.02 s | + 0.04 s | + 0.01–0.02 s | + 0.02 s |
| First edition decision saved, keys complete | 3.9–4.0 s | 44.4 s | 2.5–3.5 s | 48.4 s |
| Ordinary changes until then, median (slowest) | 22–26 ms (212) | 22 ms (1,136) | 14 ms (690) | 22 ms (575) |
| **Move:** library active | 5.0–6.4 s | 69.7 s | 2.9–8.9 s | 35.2 s |
| First ordinary change saved | + 0.01–0.11 s | + 0.01 s | + 0.02 s | + 0.02 s |
| First edition decision saved, keys complete | 6.5–8.1 s | 90.1 s | 5.3–10.5 s | 57.9 s |

A restore of 10,000 titles took 2.0 to 2.7 s in Chrome and 1.5 to 1.8 s in Firefox until the library was active. The released 1.2.0 was not measured again with these runs, so this is no new comparison for the [restore exception](phase3b-migration.md#approved-exception).

## 6. Limits

- **The real library page was not used for a moved library,** because it cannot read one yet. Until then the time until a change is visible stays unmeasured. Milestone 4 needs: reading for the pages, and the pages applying `library-delta.js` and the notices.
- **Power failure was not simulated.** Ending the background and killing the browser were.
- **Synthetic libraries** with about 1 KB per title, one computer, headless browsers.
- **Released code cannot be interrupted at the same points,** so interruption was tested for the new storage only.

Open points up to the release are in the [acceptance register](phase3b-acceptance-register.md).
