# Phase 2B — Unified Logical Storage Interface

Implements `src/lib/storage-interface.js` and exposes `storageWriter.logicalStorage` (`monolith-v1` adapter) over the existing `storage.local` monolith (`galacticLibraryDatabase`, schema `v13`). Physical IndexedDB migration remains in Phase 3.

## Design Boundaries

- **Contract:** `LogicalStoreAdapter` (`15` methods) and `LogicalTransaction` (`get`, `put`, `delete`, `getMany`, `putMany`, `stageBatch`, `commitStagedScan`, `abortStagedScan`) with structured `StorageInterfaceError` codes (`storage-conflict`, `storage-quota`, `storage-validation`, `storage-corrupt`, `storage-aborted`, `storage-not-found`).
- **Logical stores (`13`):** `meta`, `accounts`, `providerItems`, `acquisitions`, `targets`, `units`, `relations`, `userData`, `history`, `scanRuns`, `canonical`, `syncStaging`, `settings`.
- **Operation coverage (`98 / 98`):** `STORAGE_OPERATION_MATRIX` classifies every operation in `src/lib/storage-protocol.js`:
  - `logical-store` — direct logical store reads/writes
  - `staging-ipc` — chunked reads, restore session staging, companion feed staging
  - `settings-auxiliary` — small O(1) `storage.local` preferences/keys outside the hot DB blob
  - `orchestration` — workflow/job coordination calling logical stores underneath
- **Preserved Phase 1 guarantees:** `storageWriter.runExclusive` FIFO serialization, persistent validation certificates, `responseMode: 'delta'` compact mutation responses, chunked reads/exports/backup restoration, restart idempotence (`equalDatabaseData` / `equalStoredJson`), and `MATCH_ITEMS` v1.
- **Zero extra read overhead:** `monolith-v1` read methods reuse `storageWriter`'s detached `querySnapshot` with zero extra `storageArea.get`/`set` calls and zero extra full-database cloning.
- **Intentional backend-specific responsibilities (remaining inside `storage-writer.js` until Phase 3):**
  - `DATABASE_STORAGE_KEY` observation journaling (`observation-overlays.js` / `observation-transactions.js`)
  - Whole-database validation certificate digest verification (`validation-certificate.js`)
  - Monolith raw-JSON chunked backup export/restore framing
  - Single-value atomic swap on `restoreDatabase` / `clearDatabase`

## Contract Verification

`tests/phase2b-storage-interface.js` executes the same backend-independent contract suite against both:

1. `monolith-v1` (backed by real `createStorageWriter`)
2. `memory-records-v1` (independent record-oriented in-memory adapter simulating Phase 3 object stores)

This demonstrates that a future native IndexedDB backend can implement the contract cleanly without exposing monolithic blob representation assumptions to callers. Incremental caller migration inside `storage-writer.js` can proceed alongside Phase 3 without claiming zero caller rework before all 98 handlers are ported off internal helper functions.
