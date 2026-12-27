# Performance targets and benchmark method

Part of the [Phase 3A design package](README.md). Labels: **Measured**, **Required**, **Target**, **Assumed**.

"Storage" is the time inside the database. "End to end" is the time from the message sent by the page to the received answer, including the worker. Drawing the page comes on top and is included only in the rows that say so.

## 1. Main result

**Measured:** time to save a reading status, end to end, median. Released versions and prototype ran on the same computer and day.

| Titles | Chrome 1.2.0 | Chrome 1.3.0 | Chrome prototype | Firefox 1.2.0 | Firefox 1.3.0 | Firefox prototype |
|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 212 ms | 317 ms | 5 ms | 92 ms | 87 ms | 7 ms |
| 10,000 | 3,004 ms | 3,640 ms | 5 ms | 537 ms | 826 ms | 7 ms |
| 50,000 | 15,996 ms | 19,614 ms | 6 ms | no result | 4,467 ms | 7 ms |
| 100,000 | 30,659 ms | 45,329 ms | 5 ms | not run | not run | 6 ms |

The duration of this change does not follow the size of the library. This holds for the change of a single record only, not for opening, searching, matching, imports or purchases; the [final measurements](../phase3b-activation.md#6-measurements) show how those grow. The slowest of 40 changes took at most 61 ms at any size. **Less than 100 ms end to end is a realistic target for ordinary edits.** The prototype does less checking than the final code will, so the target keeps a margin.

## 2. Targets

### Single records (approved as preliminary targets)

For ordinary changes to one record, in Chrome and Firefox:

- Median time from the request to the confirmed, saved answer: **below 50 ms**.
- Until the person sees the change: **below 100 ms** under normal conditions.
- The time is largely independent of the size of the library.
- No check, protection or durability is given up for this.

Median and 95% are always reported, from at least 100 changes per run and three separate browser runs at 1,000 and 10,000 titles. The spread between runs is shown, so that a difference between versions can be told from the variation of the computer.

### All operations

Each target applies to both browsers. The prototype column gives the range over both. **No operation may be slower than in 1.2.0 (Required).** The only exception is a complete backup restore (D12). This includes every slowdown measured in 1.3.0. Targets other than those for single records are still proposals.

**Results in the real pages** are in the [milestone 4 record](../phase3b-reading.md#targets). Reading, search, matching, export and visible changes reach these targets, except the start with 100,000 titles. **The final values with the finished packages**, and the exceptions requested from these targets, are in the [milestone 6 record](../phase3b-activation.md#6-measurements).

| Operation | 1.3.0 in Chrome, 10,000 / 100,000 | Prototype, 10,000 / 100,000 | Target, median | Target, 95% |
|---|---:|---:|---:|---:|
| Reading, reminder, review, alias: end to end | 3.6 s / 45 s | 5–7 ms / 5–6 ms | 50 ms | 100 ms |
| The same including the visible change | not measured | not measured | 100 ms | to be set with the real page |
| Title, ownership or match decision with regrouping | not measured separately | 7–10 ms / 9–13 ms | 50 ms | 100 ms |
| Read one title | none; the whole library is read | below 1 ms | 5 ms | 20 ms |
| Start until the first titles are visible | 1.8 s / 23 s | storage part 50–75 ms / 0.6–0.9 s | 0.7 s / 2 s | 1.2 s / 3 s |
| Search | 104 ms / 1.6 s | storage part 2 ms / 50 ms | 50 ms / 150 ms | 100 ms / 300 ms |
| Filter and sort | not measured | 3–4 ms / 47–140 ms | 50 ms / 200 ms | 100 ms / 400 ms |
| 50 titles from any position | not measured | 3–5 ms / 7 ms | 20 ms | 50 ms |
| Matching 20 titles, new worker | 3.1 s / 34 s | 0.4 s / 3.3 s | 0.5 s / 2 s | 1 s / 3 s |
| Matching 20 titles, running worker | 0.4 s / 3.4 s | 0.2 s / 2.2 s | 0.15 s / 1 s | 0.3 s / 1.5 s |
| Matching 500 titles, running worker | 15 s / 148 s | 4–6 s / about 60 s in the worker | 3 s / 20 s | 5 s / 30 s |
| Unchanged scan of 10% of the library | not measured | 22–46 ms / 0.3–0.7 s | 0.1 s / 0.7 s | 0.2 s / 1 s |
| 1,000 new titles | not measured | 1.1–2.2 s / 1.9–4.0 s | 2 s / 4 s | 3 s / 6 s |
| Longest single transaction | whole library | 1 to 4 s for 1,000 titles | 0.4 s | 0.8 s |
| Export a backup | 1.4 s / 18 s | 0.2–0.5 s / 2.4–6.1 s | 1 s / 8 s | 2 s / 12 s |
| Restore a backup | 2.4 s / 29 s | see [milestone 2](../phase3b-migration.md#6-restore-compared-with-released-versions) | at most 1.7 times (Chrome) and 4.5 times (Firefox) the time of 1.2.0 | not set |

**The matching targets at 100,000 titles, and those for 500 titles at any size, are not reached by the new storage alone.** See section 3.

Two targets from Phase 0 are lowered on the basis of these results. "100 ms per transaction of 200 to 1,000 titles" is not realistic while keys and editions are kept consistent; 200 titles in 400 ms is. "100,000 titles in 60 seconds" is replaced by the restore and migration targets.

**Also required:** no message above 1 MiB in normal use, no record write after an unchanged scan, and no work that occupies the worker for more than 50 ms without a pause.

## 3. Companion matching

| **Measured** in Chrome | 1.2.0 | 1.3.0 | Prototype |
|---|---:|---:|---:|
| 20 titles, new worker, 10,000 | 2.8 s | 3.1 s | 0.4 s |
| 20 titles, new worker, 50,000 | 13.5 s | 13.9 s | 1.0–1.4 s |
| 20 titles, new worker, 100,000 | 27.8 s | 34.4 s | 3.3–4.0 s |
| 20 titles, first request after an edit, 10,000 | 1.3 s | 1.5 s | not measured; expected as with a running worker |
| 20 titles, running worker, 100,000 | 3.6 s | 3.4 s | 2.2–3.1 s |

The first request after a start or an edit improves most, because there is no complete index to rebuild. In Firefox, 20 titles with a new worker took 1.2 s in 1.3.0 and 0.4 s in the prototype at 10,000 titles.

What remains is not storage. For each requested title, the "possible match" rules compare hundreds to thousands of titles that share a word, and prepare both titles again each time. **Measured** at 20,000 titles: about 730 comparisons and 25 ms per requested title. Preparing every title once made this 1.5 to 2.5 times faster in a quick test. That is not enough for the targets at 100,000 titles. Milestone 4 therefore contains its own work item: store prepared titles in the blocks and turn rules that test equality into key lookups. At 100,000 titles the uninterrupted comparison of 500 titles also made Chrome stop the prototype's worker, so this work must pause regularly.

**Not everything became faster.** With a running worker, small libraries gain nothing, and in Firefox the prototype was sometimes slower:

| Firefox, running worker, median | 1.3.0 | Prototype |
|---|---:|---:|
| 20 titles, 1,000 in the library | 25 ms | 38–39 ms |
| 20 titles, 10,000 | 171 ms | 146–227 ms |
| 500 titles, 1,000 | 0.8 s | 0.9–1.0 s |
| 500 titles, 10,000 | 6.0 s | 3.9–5.9 s |

The prototype checks titles once to choose candidates and the matcher checks them again. The work item must remove this double work, because no operation may become slower.

**Storing suggestion words in a database index** was compared at 10,000 titles. Writing took 10.9 s instead of 7.0 s, and the first request was not faster than with words from blocks (0.43 s against 0.40–0.48 s).

## 4. Library list

| **Measured**, reading only | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|
| One compact row per title | 114 ms | 1,556 ms | 111 ms | 1,156 ms |
| Blocks of 500 | 38 ms | 426 ms | 53 ms | 560 ms |
| Sort | 7 ms | 134 ms | 13 ms | 338 ms |

Changing one title rewrites its block, which took 10 to 20 ms at every size. Blocks are the better choice because the list opens often and titles change rarely.

## 5. Migration and space

| **Measured** | Chrome 10,000 | Chrome 100,000 | Firefox 10,000 | Firefox 100,000 |
|---|---:|---:|---:|---:|
| Read the old library | 0.5 s | 8–10 s | 0.2 s | 2.4 s |
| Validate it with the existing code | 0.7 s | 14 s | 0.7 s | 8 s |
| Write everything, including all derived stores | 7.0 s | 94–101 s | 7.1 s | 132 s |
| Read back and compare every title | 0.3 s | 3.9 s | 0.2 s | 2.2 s |
| Compress the previous library | 0.3 s | 3 s | 0.2 s | 2 s |
| Write the library back for an older version | 1.7 s | 25–31 s | 0.4 s | 4.7 s |
| New database, estimated by the browser | 19–50 MB | 200 MB | 32–49 MB | 359 MB |

- Without the lookup keys and the rejected row store, titles alone take about 1.7 s for 10,000. The keys take about the same again. They are therefore built after activation.
- **Target for the pause in which changes wait:** 10 s for 10,000 titles and 120 s for 100,000. Reading continues during that time.
- **Target for memory:** at most three times the library's JSON size while the old value is being read, and below 100 MB of additional memory afterwards. The prototype reached 767 MB at 100,000 titles, but it held a second copy only for the test. Reading the old single value cannot be avoided once.
- **Space:** about 2 to 4 times the JSON size during migration. The compressed previous copy was 11 MB for a 93 MB library. Synthetic titles compress unusually well. **Assumed** for real libraries: a quarter to a third of the size.

**Restore** may take longer than in 1.2.0, as the only exception from the rule in section 2: at most 1.7 times in Chrome and 4.5 times in Firefox (D12). These are ceilings for acceptance, not goals. The [conditions](../phase3b-migration.md#approved-exception) and the reasons are in the milestone 2 record.

## 6. Method

```text
node scripts/benchmark-phase3a-storage.mjs --package=dist/GalacticLibrary-1.3.0.zip --size=10000 [--firefox]
node scripts/benchmark-phase3a-storage.mjs --prototype --size=10000 [--firefox]
```

The script installs a released archive or the prototype in a new browser profile, creates a synthetic library, measures and deletes the profile. It is not part of any release archive. Results belong in `audit-artifacts/`.

- **Library:** repeatable random titles from ten stores, about 1 KB each, 15% owned in more than one store, a vocabulary of 8,000 words with a few common ones. `--dense` uses 40 words as a worst case for matching.
- **Sizes:** 1,000 and 10,000 for each milestone; 50,000 and 100,000 before activation and release. 250,000 is an optional stress run without a target.
- **Repetitions:** at least three runs in alternating order for 1,000 and 10,000 titles. Single operations report median, 95% and maximum.
- **New worker:** the background is stopped before the request and not only left idle.
- **Correctness first:** a run counts only if matching answers, record counts and content are correct.
- **Comparison:** always with released 1.2.0 and 1.3.0 archives, on the same computer and day.

### Limits of these measurements

- One computer, headless browsers, two at a time. Values at 1,000 and 10,000 titles are medians of three runs, or a range. Values at 50,000 and 100,000 are single runs, or the range of two.
- Released Firefox 1.2.0 gave no result at 50,000 titles in three attempts: once the background did not answer, twice the time limit of ten minutes was reached. Released Firefox versions were not run at 100,000.
- Prototype Firefox runs at 50,000 and 100,000 titles failed several times because the background did not accept a message after long work in the page. Each size also completed at least once. The final design avoids such long work, and milestone 1 includes a test for it.
- The prototype has no quarantine, no contents and no history, and holds 1 KB titles only.
- The 1.3.0 values differ from [earlier ones](../phase3-requirements.md#storage-performance-to-recover) because library and script differ. Compare only within one table.
