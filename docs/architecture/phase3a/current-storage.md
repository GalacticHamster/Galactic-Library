# Current storage and operation inventory

Part of the [Phase 3A design package](README.md). It describes Galactic Library 1.3.0 as released (`ad8c47b`). Everything here was read from the code or, where stated, measured.

## 1. How the library is stored today

The whole library is **one value**, `galacticLibraryDatabase`, in format 14. Chrome keeps it in `chrome.storage.local`, Firefox in a private IndexedDB database that is used as a simple key-value store ([private-storage.js](../../../src/background/private-storage.js)). In Firefox, the library is therefore inside IndexedDB already, but still as one value.

Every change goes through the queue in [storage-writer.js](../../../src/background/storage-writer.js):

```text
read whole library → compare → copy → change → validate and regroup all titles
  → write whole library → copy and freeze a snapshot → certificate of the whole library
```

Three short paths leave out a part of this, but not the complete write:

- Twelve policy, review and reading operations skip the complete validation.
- Five write the library value directly: scan start, metadata batch, companion feed commit and removal, and preparation for an older version. Kindle refresh checks write it directly as well when evidence must be refreshed.
- An unchanged complete scan is saved as a small separate observation, if it has at most 5,000 records and 1 MiB.

The settings page then loads the complete library in 2 MiB messages and searches, filters and sorts in memory. A worker that has just started builds the complete match index before the first companion answer.

## 2. What the logical interface covers

[storage-interface.js](../../../src/lib/storage-interface.js) defines 13 logical stores, typed errors, transactions with an expected revision and a matrix of all operations. Its test adapter already keeps separate records.

- The matrix lists **104 operations**. Comments in the code still say 100.
- **Only the change of console account links uses the logical transactions.** All other library operations call `getDatabase` and `persistDatabase` or write directly.
- Four readers outside the operation list use the whole library: companion matching, the start of a provider scan, purchase-sharing snapshots and the purchase-sync observer.

The interface is therefore the right foundation, but it is a contract and not yet a separation. Moving the operations behind it is the largest part of Phase 3.

## 3. Operation inventory

"Whole" means that the complete library is read or written. Milestones refer to the [roadmap](roadmap.md).

| Group | Operations | Today | New stores | Milestone |
|---|---|---|---|---|
| Library reads | `getDatabase`, `getLibraryRevisionDigest`, `getCommittedLibraryView`, `getProviderProfiles`, `beginChunkedRead`, `readChunkedSlice`, `closeChunkedRead` | whole read | `blocks`, `items`, `userData`, `accounts`; revision from `meta` | 4 |
| Reading and reminders | `saveReadingState`, `removeReadingState`, `saveReadingOrder`, `removeReadingOrder`, `saveReminderReview` | whole read and write, no complete validation | `userData` | 3 |
| Ownership | `saveOwnershipPolicy`, `saveOwnershipReview`, `removeOwnershipReview`, `saveOwnershipCorrections` | whole read and write, no complete validation | `meta`, `userData`, `blocks` | 3 |
| Aliases and matching decisions | `saveTitleAliases`, `saveManualMatchDecision`, `removeManualMatchDecision`, `separateEdition`, `undoEditionSeparation`, `savePreferredDisplayTitle` | whole read and write; decisions also regroup all titles | `userData`, `editions`, `keys` | 3 |
| Contents and coverage | `saveContentReview`, `removeContentReview`, `confirmContentsSuggestions`, `saveCoverageResolutions`, `saveCoverageReferenceDecision` | whole read and write | `userData`, `items` | 3 |
| Coverage merges | `saveComicCoverageMerge`, `removeComicCoverageMerge` | saved in preferences, whole read | unchanged | 3 |
| Accounts | `ensurePurchaseAccount`, `selectProviderProfile`, `renameProviderProfile`, `migrateConsoleAccountBindings`, `resetProviderProfileBaseline`, `previewProviderProfileRemoval`, `removeProviderProfile` | whole read and write | `accounts`, `providers`; removal touches all fact stores | 5 |
| Scans | `beginProviderScan`, `commitProviderScan`, `failProviderScan`, `cancelProviderScan` | whole write at start and commit, observation if unchanged | `work`, `accounts`, `items`, `history`, `editions` | 5 |
| Imports | `importUnscopedProviderItems`, `replaceProviderItems`, `mergeProviderItems`, `importPurchaseSnapshot` | whole read and write | `items`, `history`, `editions`, `keys`, `blocks` | 5 |
| Purchase evidence | `importPurchaseEvidence`, `refreshPurchaseEvidence`, `applyPurchaseEvidence`, `dismissPurchaseEvidence` | whole read and write | `userData`, `items` | 5 |
| Companion feeds | `beginCompanionFeed`, `appendCompanionFeed`, `commitCompanionFeed`, `removeCompanionFeed` | whole read, direct whole write at commit | `work`, `feeds` | 5 |
| Metadata reviews | `saveOpenLibraryEnrichment`, `saveEnrichmentReview`, `dismissEnrichmentReview`, `dismissEnrichmentReviews`, `applyReviewedEnrichments`, `undoEnrichmentSelection`, `undoEnrichmentSelections`, `saveGoogleBooksEnrichments`, `saveGoogleBooksGenreHints` | whole read and write | `items`, `userData`, `history` | 5 |
| Metadata jobs | `getGoogleBooksEnrichmentJob`, `saveGoogleBooksEnrichmentJob`, `clearGoogleBooksEnrichmentJob`, `startGoogleBooksEnrichmentJob`, `acquireEnrichmentRun`, `finishEnrichmentRun`, `commitEnrichmentBatch` | separate key; batches write the whole library directly | `work`, `items` | 5 |
| Kindle contents | `saveKindleComicContents`, `reparseKindleContents`, `getKindleContentsRefresh`, `beginKindleContentsRefresh`, `checkKindleContentsRefreshItem`, `commitKindleContentsRefresh`, `finishKindleContentsRefresh`, `interruptKindleContentsRefresh` | separate key plus whole writes | `work`, `items` | 5 |
| Restore | `beginBackupRestore`, `appendBackupRestoreChunk`, `validateBackupRestore`, `commitBackupRestore`, `abortBackupRestore`, `restoreDatabase`, `getRecoveryReplacementState`, `commitRecoveryReplacement` | whole write, staged recovery | new generation | 2 |
| Clear and way back | `clearDatabase`, `getDowngradeState`, `checkDowngradeBackup`, `prepareLibraryForDowngrade`, `cancelDowngradePreparation` | whole write | generations and marker | 2 |
| Settings | `getUiPreferences`, `saveUiPreferences`, `getShowEnrichmentActions`, `saveShowEnrichmentActions`, `getProviderDiagnosticsEnabled`, `saveProviderDiagnosticsEnabled`, `getAllowedExternalClientIds`, `saveAllowedExternalClientIds`, `addAllowedExternalClientId`, `getGoogleBooksApiKey`, `saveGoogleBooksApiKey`, `getReminderNotificationSettings`, `saveReminderNotificationSettings`, `reserveReminderNotification`, `releaseReminderNotification` | small separate keys | unchanged | none |

## 4. Supporting data outside the library value

| Data | Purpose | Later |
|---|---|---|
| Provider scans, provider checks, account hints | Leases and freshness of scans | Moves to `work` and `accounts` |
| Observations and their head | Avoid a rewrite after unchanged scans | Applied during migration, then retired |
| Feed uploads, Kindle refresh, metadata job | Resumable work | Moves to `work` |
| Recovery records, downgrade note | Interrupted restore, way back | Replaced by generations and marker. Existing ones are settled first |
| Validation certificates (separate database) | Avoid repeated validation of the whole library | Retired |
| Purchase sharing, companion permissions, installation secret, API key, preferences, appearance, notifications, diagnostics | Settings and relationships | Stay where they are |
