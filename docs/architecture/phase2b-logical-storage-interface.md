# Phase 2B — Unified Logical Storage Interface

Implements `src/lib/storage-interface.js` and exposes `storageWriter.logicalStorage` (`monolith-v1` adapter) over the existing `storage.local` monolith (`galacticLibraryDatabase`, schema `v13`). Physical IndexedDB migration remains in Phase 3.

## Production Adoption Status (Acceptance Audit)

- **Exported & wired:** `storageWriter.logicalStorage` is constructed once in `src/background/storage-writer.js` using the **wrapped** `storageArea` (preserving `PROFILE_HINTS`, `beginObservationSave`/`finishObservationSave`, `certificates.clear()`, and `publishQuerySnapshot`), shared `querySnapshotEpoch`, deadlock-free `getRevisionDigest(db)` (never re-entering `tail` / `execute()`), and `validateBeforeCommit: db => validateDatabase(db)`.
- **Current production caller adoption:** **`0 / 98`** existing `STORAGE_OPERATIONS` currently route through `storageWriter.logicalStorage`. All `98 / 98` remain implemented through legacy monolith helpers inside `storage-writer.js` (`getDatabase()`, `persistDatabase()`, and wrapped `storageArea` methods). No wholesale rewrite of working legacy operations was undertaken in Phase 2B. *(Phase 2C update: account binding (`storageWriter.accountBinding`) is built on `logicalStorage` and runs inside the replace and merge operations; the operations themselves still use the legacy helpers.)*
- **Direct `DATABASE_STORAGE_KEY` access outside storage layer:**
  - `src/lib/constants.js` (key constant definition)
  - `src/lib/storage-interface.js` & `src/background/storage-writer.js` (storage layer itself)
  - `src/lib/query-diagnostics.js` (diagnostic label mapping)
  - `src/background/service-worker.js` lines `53–54`, `147–148` (storage-change invalidation observer using literal `'galacticLibraryDatabase'` — minor cleanup candidate to import `DATABASE_STORAGE_KEY`)
  - `src/ui/options.js` lines `56`, `1078`, `1093` (UI change invalidation listener)
  - **Zero** callers outside the storage layer read or write the monolith database value directly.
- **Remaining migration before zero-caller-rework IDB swap:** `57` `logical-store` operations, `18` `orchestration` operations, `14` `settings-auxiliary` operations, and `9` `staging-ipc` operations (`98` total; `16` read, `82` write). Recommended sequencing: **new Phase 2C logic** (account binding, `meta` / `installSecret`, entitlement writes, `ownershipPolicy` updates) builds directly on `logicalStorage`, while legacy monolith handlers migrate incrementally ahead of or alongside Phase 3 native IndexedDB.

## Design Boundaries & Contract Hardening

- **Contract:** `LogicalStoreAdapter` (`15` methods) and `LogicalTransaction` (`get`, `put`, `delete`, `getMany`, `putMany`, `stageBatch`, `commitStagedScan`, `abortStagedScan`) with structured `StorageInterfaceError` codes (`storage-conflict`, `storage-quota`, `storage-validation`, `storage-corrupt`, `storage-aborted`, `storage-not-found`).
- **Logical stores (`13`):** `meta`, `accounts`, `providerItems`, `acquisitions`, `targets`, `units`, `relations`, `userData`, `history`, `scanRuns`, `canonical`, `syncStaging`, `settings`.
  - `monolith-v1` transactions support read/write/delete on `accounts`, `providerItems`, `userData`, `canonical`, `history`, `meta` (stored externally in `storageArea` so `meta`-only transactions skip monolith DB rewrites), and `settings` (`ownershipPolicy`).
- **Hardening applied during Phase 2B acceptance review:**
  - Routed through wrapped `storageArea` instead of raw `committedArea` so observation journaling, `PROFILE_HINTS`, validation-certificate invalidation, and `publishQuerySnapshot` run on every `logicalStorage` DB commit.
  - Replaced `getLibraryRevisionDigest()` inside `getRevisionDigest` with direct `checkDigest(db)` + `readObservations(db)` to eliminate a self-deadlock (`EC=13`) when `runTransaction` ran on an unmigrated cold DB inside `runExclusive`.
  - Wired `getEpoch: () => querySnapshotEpoch` so legacy `storageWriter.execute` mutations invalidate stale logical `expectedRevision` checks, and made `expectedRevision.digest` fail closed when missing or mismatched.
  - Added `validateBeforeCommit(working)` returning `StorageInterfaceError('storage-validation')` before writing.
  - Deferred `stagedScans` deletion until after `storageArea.set` succeeds so quota/write failures retain staged batches for retry.
- **Preserved Phase 1 guarantees:** `storageWriter.runExclusive` FIFO serialization, persistent validation certificates, `responseMode: 'delta'` compact mutation responses, chunked reads/exports/backup restoration (`2 MiB`-char step, sender-context isolation), restart idempotence (`equalDatabaseData` / `equalStoredJson`), and `MATCH_ITEMS` v1.
- **Intentional backend-specific responsibilities (remaining inside `storage-writer.js` until Phase 3):**
  - `DATABASE_STORAGE_KEY` observation journaling (`observation-overlays.js` / `observation-transactions.js`)
  - Whole-database validation certificate digest verification (`validation-certificate.js`)
  - Monolith raw-JSON chunked backup export/restore framing
  - Single-value atomic swap on `restoreDatabase` / `clearDatabase`
- **Known limitation in `monolith-v1`:** `meta` deletes run via `storageArea.remove` immediately after `storageArea.set` because `storage.local` has no cross-key `set`+`remove` atomic primitive (cross-key atomicity arrives with Phase 3 native IDB).

## Contract Verification

`tests/phase2b-storage-interface.js` (`10` tests) directly exercises `logicalStorage`:
- Dual-adapter contract suite on both `monolith-v1` (backed by real `createStorageWriter`) and an independent record-oriented `memory-records-v1` adapter.
- `STORAGE_OPERATION_MATRIX` exactness (`98 / 98`).
- Zero-write / zero-extra-read cached snapshot verification.
- `meta`-only transactions (skipping monolith DB rewrite) and delete.
- Stale `expectedRevision` after legacy `storageWriter` mutation and fail-closed missing digest.
- `validateBeforeCommit` atomic rejection and quota failure preserving staged scans.
- Detached reads, wrapped `PROFILE_HINTS` update, simulated worker restart persistence, and concurrent legacy + logical write serialization.
- Phase 1C `abortBackupRestore`/`closeChunkedRead` sender-context isolation and `2 MiB`-char chunk step regression guard.

All other repository, importer, companion, upgrade, and `100k` browser suites validate existing production paths for zero regression.
