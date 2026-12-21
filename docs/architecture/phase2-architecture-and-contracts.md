# Phase 2A Architecture & Data Contracts Summary

> **Status:** Design-only specification awaiting Phase 2A acceptance. No runtime code, protocols, release archives, tags, or companion repositories are changed by this document.

## Baseline

- Galactic Library `1.2.0` (`v1.2.0` at `f105abc`, docs closure `3ee8d85`): schema `v13`, `98` operations in `src/lib/storage-protocol.js`.
- Humble Library `1.2.2` (`v1.2.2` at `87f300e`, docs closure `0ffe89a`).
- Fanatical Library `1.1.1` (`v1.1.1` at `ef80a60`, docs closure `3311f45`).
- Shared matching policy `2026-12-19.1` (`NORMALIZER_VERSION: 2`, SHA-256 `f7304c4819a1d7759526c66eecd16b406e37c0da6305742fff8839da008f3c51`), shared purchase files, and `MATCHING_PHILOSOPHY.md` are byte-identical across all three repositories.

## Approved Direction

- Practical duplicate-purchase prevention: purchased unredeemed game keys remain `Owned` / `Purchased` (`badgeOwned = true`); unknown external activation never downgrades reliable ownership; missing metadata is neutral.
- Single-account simplicity: routine account recognition and sync stay automatic; multi-account management remains an advanced workflow.
- Interface-before-physical-migration: Phase `2B` wraps all `98` `STORAGE_OPERATIONS` behind a logical storage interface (`src/lib/storage-interface.js`) backed initially by the existing `storage.local` monolith while keeping `storageWriter.runExclusive`, validation certificates, `responseMode: 'delta'`, and chunked IPC. Physical IndexedDB migration remains in Phase 3.
- `S5` title-only homonym policy remains deferred pending realistic-library sampling.

## Staged Phase 2 Plan (`2A`–`2F`)

- **2A** — Architecture, data contracts, 15-provider metadata audit, decision framing *(complete; awaiting acceptance)*.
- **2B** — Unified logical storage interface (`monolith-v1` adapter) covering all `98` `STORAGE_OPERATIONS`.
- **2C** — Additive 3-axis entitlement representation (`access × status × method`, derived `legacyState` and `badgeOwned`), hybrid HMAC account binding, and HB backup-ID privacy follow-up (`F-P2-10`).
- **2D** *(parallel with `2B`–`2C`)* — Bounded live provider metadata probes (starting with Fanatical `steam.id` app-vs-package semantics, Steam `E-S7`, Kindle `KIN-a..e`, and Fandango `FAH-0`); parser changes strictly for verified fields.
- **2E** — Negotiated `MATCH_ITEMS` v2 (`GET_STATUS.apiVersions: [1, 2]`, per-item validation errors, `epicNamespace` + `epicCatalogItemId`, only `2D`-verified fields), preserving byte-compatible v1.
- **2F** — Sync reliability (completeness verdicts, retry parity, `2-miss`/shrink hold, `CONFIRM`/epoch guard, Firefox `--collision` investigation), realistic-library `S5` sampling, sequential Chrome/Firefox upgrade and companion acceptance, and GL `1.3.0` release candidate.

## Approved Decisions (Reconciled for Phase 2B)

- **Presumption of ownership (established product requirement, superseding earlier opt-in proposals):** Default to ownership unless affirmative evidence establishes otherwise. Presence in a user's personal library is sufficient presumptive evidence of ownership; unknown acquisition methods, incomplete metadata, and unconfirmed activation must not independently weaken ownership. Affirmative evidence of subscription-only access, rental-only access, expired unclaimed entitlements, or other non-ownership conditions is required to override that presumption. Subscription availability never negates independent purchase evidence, general storefront/subscription catalogs stay distinct from personal library membership, and incomplete/ambiguous rescans preserve historical ownership. *(Runtime updates — including reconsidering Kobo `assumeUnconfirmedOwned` opt-in and equivalent conservative defaults such as Fandango — are scheduled for Phase `2C`.)*
- **D1:** Parallel `2D` metadata research approved alongside `2B`–`2C`; runtime parser changes coordinate with storage and entitlement contracts.
- **D3:** Explicit Kobo Plus availability alone is not purchase evidence; confirmed expired, unclaimed keys may be classified `Expired` without invalidating previously obtained or redeemed keys; missing/ambiguous evidence never erases established ownership.
- **D4:** Keep `S5` deferred until realistic-library sampling in `2F`; treat 15% `Possible` rate as an investigation metric rather than a rigid acceptance rule, evaluating precision, recall, and practical duplicate-purchase prevention together.
- **D5:** Hybrid soft account binding approved in direction; restored ownership remains immediately available; automatic rebinding requires reliable identity evidence (**overlapping purchases alone are insufficient**); uncertainty blocks destructive replacement, never access to existing ownership.
- **D7:** Bounded, read-only live provider validation authorized under established safeguards.
- **D11:** Apply the validated hybrid account-binding/privacy approach to HB after the GL implementation is established and reviewed.

The full design tables (98-operation logical-store map, 14-row entitlement/badge decision matrix, 4-option `installSecret` comparison, 15-provider metadata inventory, `MATCH_ITEMS` v2 schemas, mixed-version matrix, and migration/rollback strategy) are maintained in the repository's local Phase 0–2 planning package (`07-phase2a-architecture-and-contracts.md`).
