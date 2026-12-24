# Alternatives considered

Part of the [Phase 3A design package](README.md).

| Alternative | For | Against | Decision |
|---|---|---|---|
| **One value per title in the extension's storage area** | Small change, no database code | No transactions across keys with conditions, no indexes, no range reads. Firefox already keeps the library elsewhere | Rejected |
| **Split the library into a few large values** | Quick relief for reading status and settings | A title edit still rewrites a large value, and several values need their own consistency protocol. The migration would still follow | Rejected |
| **Append changes to a journal and rewrite occasionally** | Fast small edits | Slow start, periodic long rewrite, complex recovery. The observation journal shows the cost of maintaining this | Rejected |
| **SQLite (WebAssembly) on the private file system** | Real queries | Large dependency, no synchronous file access from a Chrome service worker, new format to recover | Rejected |
| **A library such as Dexie** | Less code | A dependency in the most critical path, for a few hundred lines | Rejected, as decided in Phase 0 |
| **Native IndexedDB, one record per title** | Transactions, indexes, in both browsers, no dependency | Migration and careful transaction handling | **Recommended** |

## Choices inside the recommended design

**Where activation is recorded.** A flag inside the new database was the earlier plan. It needs a second write to retire the old library, with a state in between where both look valid. The marker in the old location needs one write and also stops older versions safely. **Chosen: marker.**

**Separate stores for entitlements, evidence and purchase records.** Cleaner in theory. In the code they are always read and changed with their title, so the split would only add transactions with more stores and new partial states. **Chosen: keep them in the title record.**

**Listing with cursors and indexes.** Fast for one fixed order. It does not cover the current search, the combined filters or grouped rows, and deep pages need cursor walks. **Chosen: compact blocks, processed in memory.**

**One compact row per title instead of blocks.** An edit writes less, but the first load reads one object per title. See the comparison in [Performance](performance.md#4-library-list). **Chosen: blocks of 500.**

**Storing every suggestion word in an index.** Gives matching without memory. It made migration slower and was not faster for matching. See [Performance](performance.md#3-companion-matching). **Chosen: exact keys in an index, words in blocks.**

**Calculating editions again for the whole library after each change.** Simple, but its duration follows the library size. **Chosen: affected titles only,** with the complete calculation kept as a test reference and for migration.

**A shared database for all three extensions.** Browsers isolate extensions from each other. Not possible, and not wanted for privacy.

**Moving the library step by step, some kinds in each release.** Smaller releases, but every intermediate version would have a library in two places and its own way back. **Chosen: build step by step behind the existing interface, activate once.**

**Keeping the old library updated in parallel.** The simplest downgrade. It keeps the full cost of rewriting the library, which is the reason for the migration. **Rejected.**
