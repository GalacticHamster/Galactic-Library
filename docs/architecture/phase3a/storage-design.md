# Recommended storage design

Part of the [Phase 3A design package](README.md). Labels: **Measured**, **Required** (already established), **Target** (proposed), **Assumed** (not yet proven).

## 1. Overview

The library moves from one stored value to a private IndexedDB database in which every title, account, decision and history entry is its own record. The background worker stays the only writer. Library format 14 stays the format for backups and for validation, so the first release changes where data is kept and not what it means.

```text
 settings page ── reads directly ─────────────┐
      │                                       ▼
      └── changes, by message ──► worker ──► library database (one generation)
 companions ── MATCH_ITEMS ─────► worker ──►   │
                                               └─ named by one marker in the old location
```

Three rules carry the design:

1. **One authority.** The key `galacticLibraryDatabase` holds either a complete library, as today, or a small marker that names the active database. It is one value replaced by one write, so there are never two authoritative copies. See [Migration](migration-and-downgrade.md).
2. **Facts and conclusions are separate.** Lookup keys, listing blocks and title indexes can be deleted and rebuilt from the records. Damage there never affects the library itself.
3. **One user action, one transaction.** Either everything belonging to an action is saved or nothing is.

## 2. Stores

Each complete library is a *generation*: a database named `galactic-library-<id>`. Restore, migration and repair build a new generation next to the active one and then switch.

### Facts

| Store | Key | Indexes | Holds |
|---|---|---|---|
| `meta` | name | | Revision, format, ownership policy, unresolved account state |
| `providers` | provider | | Provider state, active account |
| `accounts` | `profileId` | provider | Saved accounts, bindings, key spaces, older account namespaces |
| `items` | `recordRef` | `id` (unique), account | Provider titles with entitlements, original evidence, provenance |
| `userData` | `[kind, subject]` | subject | Reading states and orders, reminders, aliases, ownership reviews and proposals, contents reviews, matching decisions, edition separations, metadata reviews |
| `history` | `[kind, id]` | subject | Provider history, metadata history |
| `editions` | edition ID | member (one entry per title) | Edition groups and chosen display titles. An edition that only repeats its single title is not stored but implied |
| `feeds` | client, item | client | Companion reminders |
| `work` | `[kind, id]` | | Scan leases, provider checks, uploads, staged scans, Kindle refresh, metadata jobs |
| `quarantine` | store, key | | Records that could not be read or validated, exactly as found |

### Derived and rebuildable

| Store | Key | Purpose |
|---|---|---|
| `keys` | `recordRef` | Exact lookup keys: title, base title, presentation title, ISBN, ASIN, Steam ID, work ID, alias. One index entry per key. Built after activation; the position reached is a row in `work`, and `meta` records completion. Until then nothing reads these keys |
| `blocks` | number | 500 titles each: the compact columns the library list needs, plus wider title words for "possible match" suggestions |
| `derivedState` | store | Matching policy version and revision that the store was built from |

### Identifiers

- **`recordRef` is the primary key.** It is already stable, random and used by companions, history and reviews. **Required.**
- **`id`** (provider, account and store identifier) stays unique. Two damaged records that claim the same `id` do not stop a migration: the second goes to `quarantine` and is reported.
- **Edition IDs are kept.** They are facts and not derived data, because display titles and earlier choices refer to them. This is why `editions` is listed under facts although its membership can be recalculated.
- **Subjects** in `userData` are record or edition references. A decision about two titles is stored once, with both titles in its subject index.

Entitlements, provenance and evidence stay inside the title record. They are always read and written with it, and separate stores would add joins and partial states without a workload that needs them. The logical names `acquisitions`, `targets`, `units` and `relations` in the [logical interface](../phase2b-logical-storage-interface.md) stay projections of it.

### Order

Today the order of equal matches, and in rare conflicts the grouping of editions, follows the order in which the library is stored: identifier order in Chrome, insertion order in Firefox. **Measured:** in a deliberately conflicting test library, shuffling the records changed some groups in 30 of 30 attempts. The new storage always uses identifier order, as Chrome does. In Firefox, equally ranked matches can change places. An existing group stays as it is until one of its members changes.

## 3. Transactions

| Action | Stores written in one transaction | Durability |
|---|---|---|
| Reading, reminder, ownership review, alias | `userData`, `meta` (alias also `keys`) | strict |
| Match decision, separation, display title | `userData`, affected `editions`, `meta` | strict |
| Ownership correction, metadata | `items`, `userData`, `history`, `blocks`, `meta`; `keys` and `editions` when title or identifiers change | strict |
| Unchanged complete scan | `accounts`, `work`, `meta` | strict |
| Scan or import with changes | see below | strict at the end |
| Account removal | everything belonging to the account | strict |
| Companion feed commit | `feeds`, `work`, `meta` | strict |

Rules for every transaction:

- The revision in `meta` is read and increased in the same transaction. A stale `expectedRevision` rejects the action with `storage-conflict`, as the logical interface already specifies.
- Hashing, network access, title processing and extension messages happen before the transaction opens. Waiting for anything other than the database closes a transaction early. The inputs are checked again inside.
- Success is reported on `complete`, never on the last successful request.
- After `abort`, nothing is reported as saved and nothing is retried silently, except where the action is known to be repeatable.

### Editing editions without the whole library

A change can only affect titles that are connected through shared titles or identifiers, a same-edition decision or a current group. The affected set is found through indexes and passed to the existing, unchanged `rebuildCanonicalItems`.

**Measured:** 16 random sequences of 400 changes gave the same groups, names and kept IDs as a complete rebuild in all 6,400 steps. One detail was needed for this: the title that originally gave an edition its ID belongs to the affected set even when it has left the group. The test library was much denser than a real one, with 41 to 69 affected titles on average.

### Scans and imports

1. Scanned records are staged in `work` as they arrive. An interrupted scan leaves the library untouched, as today. **Required.**
2. The comparison with saved records runs outside a write transaction.
3. **Nothing changed:** the account gets a new "last seen" time. No title is written. Titles that need their own time carry an exception.
4. **Up to 200 changed titles:** one transaction.
5. **More:** transactions of up to 200 titles. New and updated titles come first, then retirement of missing titles together with completion of the scan. A saved plan lets a restarted worker continue forward. Until the last step the scan counts as incomplete, so a partial import can never retire titles.

Step 5 differs from today, where a large import becomes visible all at once. Partial visibility is limited to additional and updated titles. The alternative, one long transaction, would block every reader for its whole duration.

This replaces the observation overlay and its journal, which exist only because an unchanged scan would otherwise rewrite the library.

## 4. Reading

### Library list, search and sorting

**Changed in milestone 4:** the page reads all records once and keeps them, together with the list blocks. Reasons and cost are in the [milestone 4 record](../phase3b-reading.md#differences-from-the-design). The original design follows.

The page loads the compact `blocks` once, then searches, filters and sorts in memory, and reads complete records only for the 50 titles it shows. Reading status, reminders and reviews are small and are joined from `userData`, so changing them never rewrites a block.

Database cursors were rejected for the main list. The current search covers many fields, has six orders and combines seven kinds of filter, and results group several records into one row. No practical set of indexes covers that. See [Alternatives](alternatives.md).

Blocks are read in groups of at most 20. **Measured:** with one request for everything, the Chrome prototype lost its worker at 100,000 titles in both attempts. With groups, both attempts succeeded.

A change notice carries the new revision and the changed references. The page reads only those. After a missed revision it reloads the blocks.

Extension pages read the database directly, which removes the 2 MiB message chunks. **Measured:** in a Firefox private window, extension pages cannot open the database (`InvalidStateError`), while the worker still answers messages. The same reading module therefore also runs in the worker, and the page falls back to it. This fallback is part of the first release, not a later addition.

### Companion matching

**Changed in milestone 4:** all candidate rules use the match blocks, including those for contents and earlier ownership. `keys` is not needed for matching. Without blocks, titles are prepared from their records, and only if that is not possible is the complete library used.

1. Exact keys of the requested titles are looked up in `keys`.
2. Wider suggestions come from the title words in `blocks`, kept in memory while the worker lives. Titles alone rule out most of them before any record is read.
3. The remaining candidates are completed with their edition members and decisions.
4. The unchanged matcher runs on this small set.

**Measured:** 9,000 altered titles (misspelled, shortened, renumbered, with subtitles, editions, aliases and saved decisions) gave the same answers as the matcher on the whole library. About 5,300 of them were possible matches. About one record was read per title. **Not yet covered:** contents coverage and earlier ownership history. Both need their own candidate rule and the same proof before the new path is used for them.

`MATCH_ITEMS` v1 and v2, client permissions and response fields do not change. Humble Library and Fanatical Library need no change.

If `keys` or `blocks` is missing, outdated or damaged, matching uses all records, which is slow but complete. An incomplete index is never used to answer "not owned". **Required** by the matching policy.

## 5. Concurrent use, suspension and restart

- All changes go through the existing writer queue. The database adds protection against two workers during an update, because the revision is checked inside the transaction.
- A worker can stop at any moment. Work that lasts longer than one transaction keeps its position in `work` and continues or rolls back at the next start.
- Every connection closes itself on `versionchange`. An upgrade that is blocked by an old page shows a request to close it and does not wait silently.
- Settings used by several extensions or before the library opens stay in the extension's storage area: appearance, companion permissions, purchase-sharing state, installation secret, API key and notification settings. The shared `purchase-sync.js` receives its storage area from outside and is not changed.
- Purchase import and its account link live in two storage areas. The existing check that the relationship still applies runs directly before the transaction, and the import is repeatable by snapshot. This is the same protection as today.

## 6. Failures and containment

| Failure | Effect | What still works |
|---|---|---|
| One damaged title | Moved to `quarantine` with its original content and shown in Settings | Everything else. Its reviews and reading state are kept |
| Damaged account | Its titles stay visible, scanning that account pauses | All other accounts |
| Damaged decision or reading state | Only that record is set aside | The title and all others |
| Damaged history | History is reported incomplete | The library |
| Damaged derived store | Rebuilt in the background | Everything, more slowly |
| Damaged job or upload | Only that job is cancelled | Everything |
| Storage full | The transaction is rejected, the library is unchanged, the message names the action | Reading, matching, export, deletion |
| Database cannot be opened | No empty library is created. Retry, restore and clear stay available, and the previous copy if it is still kept | Settings, restore, clear |

Records are checked when they are written, and lightly when they are read: type, key and required fields. A complete check runs after migration and restore, on request, and in small background steps. This replaces certificates for the whole library.

Writes are refused per action and only when their own inputs are damaged. This continues the rule from [Phase 2F, §8b and §8c](../phase2f-sync-account-release.md#8b-presumption-of-library-accessibility-and-validation-containment).

## 7. Chrome and Firefox

| Topic | Chrome | Firefox | Consequence |
|---|---|---|---|
| Library today | `chrome.storage.local` | private IndexedDB `galactic-library-private` | The marker goes to the respective place. One adapter hides the difference |
| Background | service worker, stops when idle | event page, stops when idle | Same resumable work in both |
| Private window | not tested | pages cannot open the database (**Measured**) | Read through the worker |
| Space | `unlimitedStorage` | `unlimitedStorage` | Chrome documents protection from automatic removal. Firefox needs `navigator.storage.persist()` in addition; it was granted without a question (**Measured**) |
| Durability | relaxed by default, strict on request | strict on request | Always stated explicitly |
| Speed | see [Performance](performance.md) | see [Performance](performance.md) | Targets apply to both |

## 8. What happens to existing mechanisms

| Mechanism | Decision |
|---|---|
| Logical storage interface, stores, error codes, operation matrix | **Keep.** The new backend implements it as `indexeddb-v1` |
| Single writer queue, `runExclusive`, compact change responses | **Keep** |
| `validateDatabase`, `rebuildCanonicalItems`, matcher | **Keep unchanged.** Used on small sets, and on everything during migration and restore |
| Restore, recovery and downgrade operations | **Adapt** to generations |
| Provider checks, scan leases, Kindle and metadata jobs, feed uploads | **Adapt:** same rules, moved to `work` |
| Query snapshots and in-memory match index | **Adapt:** title words only, updated by revision |
| Observation overlay and journal | **Retire** after migration has applied pending observations |
| Whole-library certificates and digests | **Retire** in daily use. Kept for backup and for comparing libraries |
| Chunked library view between worker and page | **Retire** except in the private-window fallback |
| Single-value backend | **Keep for one feature release,** for libraries that could not be moved |
