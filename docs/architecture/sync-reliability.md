# Provider profiles and scan ordering

Every importer asks for a local account/profile label and confirmation that it matches the signed-in website account. Labels are user declarations, not automatic account detection. Do not use the same label for different website accounts. No account cookies or authentication tokens are retained.

The first scan for a label establishes a full baseline. A different label requires a full rescan and the explicit profile-switch checkbox. A failed scan keeps the prior active library. A successful switch archives the old profile's records, preserving their original observation dates and enrichment. Old profile records do not participate in current ownership matching. Reviews that reference the replaced records are removed to prevent native IDs shared between accounts from carrying confirmations into another account; review relationships again after switching.

The worker persists a per-provider scan token, bound to the importing tab. Only the latest token can commit. Newer scans, clear, restore, and direct provider replacement invalidate pending scans. Independent providers can scan concurrently. Short reads and mutations use the existing writer queue; network scanning happens outside it. Tokens survive worker restart, but are excluded from backups and the companion API.

Each catalog write checks outstanding scans against its prior committed effective view. If a scan's observation context and Full-scan digest are still current, and its provider's state, account registry/source identity, records and retained history are unchanged, the existing transaction journal advances that lease to the new catalog epoch and digest. This lets a first import, a changed Full result or an incremental update for another provider finish without discarding independent network work. An already stale lease is never revived. Restore and clear never perform this rebasing, even when restored records happen to be identical.

Commit still reads the latest validated database inside the writer queue; it does not replay the catalog captured when network scanning began. Shared manual decisions, aliases and ownership preferences are retained, and canonical indexes are rebuilt from the merged current records. Changed provider source metadata, selected accounts and same-provider writes remain conflicts. The journal replays or rolls back lease changes with the exact corresponding catalog after interruption; no atomicity across native storage keys is assumed. Observation corruption checks, Full-snapshot completeness validation, native identities and durable references are unchanged.

An incremental scan can promote itself to a validated full scan when a provider needs it (for example, an old Amazon Games baseline). A required full scan cannot be downgraded to incremental. Fandango carries the profile context through its tab-local navigation workflow.

Already-open pages running an older importer can import only while the provider remains unassigned. Once a profile is established they must reload and use the confirmed scan protocol. Labels cannot detect switching website accounts while retaining the same declared label: re-check the signed-in account before each import.

## Completeness and retirement (Phase 2F)

Only a complete, eligible Full scan is absence evidence. A record missing from one such scan stays active and is marked; a later distinct eligible miss moves it to Earlier imports. A scan that would retire at least 5 records and 20% of an account is held and reported as partial. Quick updates and partial, failed or capped scans never mark or retire records. See [Phase 2F](phase2f-sync-account-release.md) §3.
