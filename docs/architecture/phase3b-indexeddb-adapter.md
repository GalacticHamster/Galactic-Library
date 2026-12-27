# Phase 3B, milestone 1: IndexedDB storage adapter

**Status: accepted. Not used by the extension.** Milestone 2 changed the record layout and the way complete libraries are written; both are marked below. The single stored library stays authoritative. The design is in the [Phase 3A package](phase3a/README.md), the next steps in the [roadmap](phase3a/roadmap.md).

## 1. What exists now

| File | Content |
|---|---|
| [library-records.js](../../src/lib/library-records.js) | Record layout, lookup keys, dividing a format 14 library into records and reassembling it. No browser access |
| [indexeddb-library.js](../../src/background/indexeddb-library.js) | The backend `indexeddb-v1` of the [logical storage interface](phase2b-logical-storage-interface.md), |
| [library-database.js](../../src/background/library-database.js) | *Milestone 2:* opening, transactions, errors, and writing, comparing and deleting complete databases |
| [library-check.js](../../src/lib/library-check.js) | *Milestone 2:* the check of single records, shared with the repair |

These files are missing from the packaging list on purpose. No packaged file was changed, so a build of this branch is byte-identical to the released 1.3.0 archives.

There is no second interface. The adapter offers the 15 methods and the transaction calls of the existing one. Four additional functions serve complete libraries and maintenance: `readLibrary`, `checkRecords`, `listQuarantine` and `close`.

### Stores

| Store | Key | Found by |
|---|---|---|
| `meta` | name | |
| `providers`, `accounts` | provider, `profileId` | provider |
| `items` | `recordRef` | `id` (unique), account. *Milestone 2 removed three indexes that are answered in other ways* |
| `editions` | edition ID | member title. *Since milestone 2, an edition that only repeats its single title is implied and not stored* |
| `userData`, `history` | kind and reference | every title, account or record it names |
| `feeds` | client and reminder | reminder, account |
| `work` | kind, ID, batch, part | |
| `quarantine` | number | store |
| `keys` (derived) | `recordRef` | title, ISBN, ASIN, purchase and stored identifiers |

Differences from the design:

- **`blocks` does not exist yet.** It serves listing and matching, which are milestone 4. `keys` holds only what regrouping and identifier queries need.
- **Totals are kept in `meta`,** so that the size limits of format 14 apply without counting the library.
- **`quarantine` uses a running number,** because one record can be damaged more than once.

## 2. Transactions

```text
runTransaction ─► caller's work (reads, own changes visible, may wait for anything)
              ─► load the affected records through indexes
              ─► unchanged format 14 validator and regrouping on these records only
              ─► one short database transaction: nothing changed since? ─► write differences ─► complete
```

| Contract | Behavior |
|---|---|
| Everything or nothing | One database transaction writes all records, totals and the revision |
| Success | Only after the browser reports `complete`, with strict durability |
| Two writers | A change saved in between is detected inside the writing transaction: `storage-conflict`, retryable. Nothing is overwritten |
| `expectedRevision` | Checked at the start, as in the current backend. The revision survives a restart |
| Lost answer | The caller compares the revision before repeating |
| Errors | The six existing codes. Real messages of Chrome and Firefox are mapped to them |
| Validation | `validateDatabase` itself, applied to the affected records. The rules are not implemented a second time |
| Values outside the library | The installation secret stays in extension storage. A transaction that mixes it with library records is refused, because no write covers both places |
| Staged scans | Kept in the database, so they survive a restart. The current backend keeps them in memory |
| Missing or unfinished database | `storage-not-found`. No empty library is ever created |

**Automatic retries.** After a full storage, Firefox allows only deletions in the next write transaction and refuses anything else with `InvalidStateError`. The adapter repeats that transaction once. The same applies when the browser closed an idle connection. In both cases nothing had been saved. A read that already returned records is reported as failed instead, so that no record appears twice.

### Damaged records

- Lists leave out a damaged record and report it. Asking for it directly gives `storage-corrupt`, never "not found".
- A damaged neighbour does not block a change. It moves to `quarantine` with its original content, in the same transaction.
- A damaged account stays in place. Its titles stay readable and only its own changes wait.
- `checkRecords` performs the complete check in small steps. It also finds titles that lost their edition.
- Missing lookup keys are rebuilt before they are used.

## 3. Supported operations

| Level | State |
|---|---|
| Logical interface | All 15 methods and all transaction calls |
| Account links (`bindProfileAccount`, `clearProfileBinding`, `ensureInstallSecret`) | Work unchanged on the new backend. Binding is part of the contract |
| The 104 storage operations of the extension | **None is routed to the new backend.** This is the work of milestones 2 to 5 |

Companion reminders, purchase proposals and metadata history are stored, read and exported, but cannot be changed through the interface. The current backend does not offer that either.

### Deliberate differences from the current backend

| Case | Current | New |
|---|---|---|
| Title whose ID does not fit its account | Silently corrected, together with the whole library | Refused |
| Changing the store or identity of a saved account | May renumber its titles | Refused |
| Title without a valid record reference | Gets a new one | Refused |
| Order of equal records | Chrome by identifier, Firefox by insertion | By identifier ([D8](phase3a/risks-and-decisions.md#1-decisions)) |

Released code never makes the first three requests.

## 4. Tests

| Test | Command | Runs on |
|---|---|---|
| Record layout, detailed contract on the current backend | `node --test tests/library-records.test.mjs` | Node |
| Original contract | `node tests/run.js` | current and in-memory backend |
| Everything below | `npm run test:storage` and `npm run test:storage:firefox` | real Chrome and Firefox |

The [contract](../../tests/storage-contract.js) is one file for all backends and browsers. The in-memory backend runs only its original part, because it does not validate.

Results on 2026-12-24 with Chrome 158 and Firefox 162. All groups pass in both browsers.

| Group | What was shown |
|---|---|
| Contract | The original suite and nine detailed cases, the same file as for the current backend |
| Accumulated libraries | Libraries of 1.1.0, 1.2.0 and the current version come back identical. Every title was changed and restored |
| Random changes | About 2,600 steps in earlier rounds and 900 on the final code. After each step library, error codes, queries and internal rules equal those of the current backend |
| Interrupted writes | One change writes 50 records. Storage full at each of the 50 and an abort at 20 of them: nothing is kept |
| Two writers | No change lost; readers never see half a change |
| Damage | Five damaged records set aside, content kept, about 50 neighbouring titles regrouped |
| Ended background, killed browser, restart | Every batch is complete or absent |
| Real storage limit | A large import is refused, the library is unchanged |

**One unexplained event.** Firefox once refused to open the database with `UnknownError` right after the background had been ended. 75 further openings in the same situation did not repeat it, so its cause is unknown. The adapter had reported it as a damaged library, which was wrong. It now tries to open up to three times within half a second and then reports a retryable error. This reaction is tested with a simulated failure.

**Do the tests notice a broken adapter?** Ten faults were built in on purpose, for example ignoring a key, skipping the conflict check or not updating totals. The first round missed four. Three pointed to rare relationships that random data did not reach, and direct tests were added for them. The fourth has no effect, because the previous edition leads to the same titles. The nine others are now detected.

## 5. Performance

Synthetic libraries, new browser profile per run, request from a page through the background until the strict transaction is complete. 200 reading changes and 100 title changes per run. Four runs at 10,000 titles, two at 100,000. **The computer was busy with other programs,** so the 95% values are higher than on an idle one.

Median (95%) in milliseconds, range over the runs:

| Operation | Chrome, 10,000 | Chrome, 100,000 | Firefox, 10,000 | Firefox, 100,000 |
|---|---:|---:|---:|---:|
| Save a reading state | 6–7 (7–20) | 7–8 (9–20) | 7–8 (9–15) | 6–12 (9–67) |
| Change a title, with regrouping | 13–15 (19–36) | 16–22 (51–53) | 14–16 (19–35) | 14–28 (18–71) |
| Save, read again and show, simple page | 17 (17–20) | 18 (18–39) | 17 (17–34) | 27–31 (32–73) |
| First change after the background was ended | 81–108 (99–173) | 87–193 (99–455) | 61–75 (230–269) | 60–276 (70–662) |
| Read one title | 0.5–0.6 (1–2) | 1 (2–7) | 1 (1–2) | 1 (1–17) |
| List page of 50 titles | 3–4 (4–6) | 3–6 (4–20) | 5–7 (8–9) | 6–14 (8–59) |
| 200 titles in one transaction | 590–1,020 | 750–1,520 | 810–1,030 | 1,420–2,580 |

- **The approved targets are met** with a running background: median below 50 ms saved and below 100 ms visible.
- **They are not met reliably for the first change after the background was ended.** Starting it takes most of that time.
- **The number of records read and written for a single change does not grow with the library.** The time can still grow somewhat, above all in Firefox. Saving a reading state reads 3 records and writes 2. A title change reads 32 to 38 and writes 4. Neither reads a whole store, at any size.
- **Single outliers** reached 0.4 s when saving and 1.1 s until shown. The cause is unknown.
- For comparison, the released 1.3.0 needed 3.7–6.0 s for a reading change in Chrome and 0.8–1.6 s in Firefox at 10,000 titles, measured on the same busy computer. That figure includes the work of the settings page, so it is not the same path.

### Writing a complete library

These are the values of milestone 1. Milestone 2 [reduced them](phase3b-migration.md#5-writing-many-records).

| Titles | Chrome | Firefox |
|---|---:|---:|
| 10,000 | 5–9 s | 9–16 s |
| 50,000 | 56 s | 105 s |
| 100,000 | 112–215 s | 257–290 s |

Restore in 1.2.0 takes 2.0 s and 22 s in Chrome for 10,000 and 100,000 titles. On this busier computer, 1.2.0 needed 2.9 s in Chrome (one usable run) and 1.8–3.8 s in Firefox (two runs) for 10,000. **Writing through the adapter is therefore far too slow for restore,** before reading and checking the file are even counted. In a rough breakdown at 10,000 titles, strict durability and lookup keys each cost about a third. Without both, and with larger groups, 3.5–5 s remain. More optimization is needed.

Reading a complete library takes 0.3–0.6 s at 10,000 and 4–12 s at 100,000 titles.

## 6. Limits

- **Not connected.** The settings page still uses the current storage, so "until the person sees the change" was measured with a simple test page.
- **Edits of many titles at once** cost about 2 to 3 ms per title, because every title is regrouped. The write itself is short and does not block readers for that time.
- **Whole-store reads** (`getAll`) exist because the interface has them. Single changes never use them.
- **Large groups.** A change to one title loads all titles connected with it. Real libraries have small groups; no upper limit is built in yet.
- **Power failure** was not simulated. Killing the browser process was.
- **Protection from automatic removal differs.** Chrome documents it for `unlimitedStorage`. Firefox does not mark the storage as persistent on its own, but grants `navigator.storage.persist()` without a question. The migration must request it in Firefox
- Comments in the packaged interface file still say 100 operations instead of 104. Correcting them would change a packaged file, so it waits for the first milestone that does.
