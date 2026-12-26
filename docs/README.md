# Galactic Library documentation

Start with the [project overview](../README.md) and [privacy policy](../PRIVACY.md).

## Using the extension

- [Library browsing, search, filters and sorting](user-guide/library-browsing.md)
- [Loading, saving and backup feedback](user-guide/loading-and-operation-feedback.md)
- [Library item details and enrichment](user-guide/item-details.md)
- [Contents workspace](user-guide/contents-workspace.md)
- [Providers and saved accounts](user-guide/providers-and-accounts.md)
- [Library tools, ownership review and reading](user-guide/library-tools.md)
- [Comic/manga enrichment and metadata review](user-guide/comic-manga-enrichment.md)
- [Kindle contents discovery](user-guide/kindle-contents-discovery.md)
- [Ownership display overrides](user-guide/ownership-overrides.md)
- [Firefox setup](user-guide/firefox.md)

- [Appearance](user-guide/appearance.md)
- [Automatic saved-purchase sync](user-guide/purchase-sharing.md)
- [Amazon Product Details and offline category recovery](user-guide/product-details-and-category-recovery.md)

## Architecture

- [Matching policy](architecture/matching-policy.md) and [matching philosophy](../MATCHING_PHILOSOPHY.md)
- [Shared browsing context and draft protection](architecture/browsing-context.md)
- [Operation feedback architecture and inventory](architecture/operation-feedback.md)
- [Contents evidence and identity boundaries](architecture/contents-evidence.md)
- [Companion API](architecture/companion-api.md)
- [Metadata validation](architecture/metadata-validation.md)
- [Phase 3 requirements](architecture/phase3-requirements.md)
- [Phase 3A storage architecture and migration design](architecture/phase3a/README.md)
- [Phase 3B IndexedDB storage adapter](architecture/phase3b-indexeddb-adapter.md)
- [Phase 3B migration, recovery, restore and way back](architecture/phase3b-migration.md)
- [Phase 3B personal changes](architecture/phase3b-personal-changes.md)
- [Phase 3B reading, search and matching](architecture/phase3b-reading.md)
- [Phase 3B scans, imports and background jobs](architecture/phase3b-scans-and-jobs.md)
- [Phase 3B activation of the new storage](architecture/phase3b-activation.md)
- [Phase 3B acceptance register](architecture/phase3b-acceptance-register.md)
- [Maintenance backlog](development/maintenance-backlog.md)
- [Provider profiles and sync reliability](architecture/sync-reliability.md)
- [Empty provider checks and persistence recovery](architecture/empty-provider-checks.md)
- [Cross-provider sync parity baseline and pending freshness design](architecture/provider-sync-parity.md)
- [Committed database validation certificates](architecture/query-validation-certificate.md)
- [Phase 2A architecture and data contracts summary](architecture/phase2-architecture-and-contracts.md)
- [Phase 2B unified logical storage interface](architecture/phase2b-logical-storage-interface.md)
- [Phase 2C entitlements, Presumption of Ownership, and hybrid account binding](architecture/phase2c-entitlements-and-account-binding.md)
- [Phase 2D provider metadata acquisition and legacy console continuity](architecture/phase2d-provider-metadata.md)
- [Phase 2E negotiated MATCH_ITEMS v2 and cross-extension integration](architecture/phase2e-match-items-v2.md)

## Development

- [Provider integration checklist](development/provider-integration-checklist.md)
- [Release packaging and validation](development/release-packaging.md)
- [Artifacts, audits and fixture policy](development/artifacts-and-audits.md)
- [Audit tooling and private-input reproduction](development/audit-tooling.md)
- [PlayStation/Nintendo signed-in web validation](development/console-web-validation.md)
- [Provider performance and Steam outcome diagnostics](development/steam-outcome-diagnostics.md)
- [Deferred importer resilience hardening](development/importer-resilience-hardening.md)
- [Provider profiling and cold-worker benchmarks](development/provider-performance.md)
- [Selected historical engineering investigations](audits/README.md)

Generated results belong in ignored `audit-artifacts/`, not this documentation tree.
