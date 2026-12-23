# Phase 2A Architecture & Data Contracts Summary

> **Status:** Phase 2A design specification (accepted). Phases 2B, 2C, 2D and 2E are accepted; Phase 2F is at its acceptance review (see [phase2f-sync-account-release.md](phase2f-sync-account-release.md)). Where this summary and a later phase document differ, the later document and `AGENTS.md` take precedence. This document changes no runtime code, protocols, release archives, tags, or companion repositories.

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

- **2A** — Architecture, data contracts, 15-provider metadata audit, decision framing *(accepted)*.
- **2B** — Unified logical storage interface (`monolith-v1` adapter) covering all `98` `STORAGE_OPERATIONS` *(accepted; see [phase2b-logical-storage-interface.md](phase2b-logical-storage-interface.md))*.
- **2C** — Additive 3-axis entitlement representation (`access × status × method`, derived `legacyState` and `badgeOwned`) and hybrid HMAC account binding under the Presumption of Account Continuity *(accepted; see [phase2c-entitlements-and-account-binding.md](phase2c-entitlements-and-account-binding.md))*. The HB backup-ID privacy follow-up (`F-P2-10`) moved to `2F`.
- **2D** *(parallel with `2B`–`2C`)* — Bounded live provider metadata probes (starting with Fanatical `steam.id` app-vs-package semantics, Steam `E-S7`, Kindle `KIN-a..e`, and Fandango `FAH-0`); parser changes strictly for verified fields *(see [phase2d-provider-metadata.md](phase2d-provider-metadata.md))*.
- **2E** — Negotiated `MATCH_ITEMS` v2 (`GET_STATUS.apiVersions: [1, 2]`, per-item validation errors, `epicNamespace` + `epicCatalogItemId`, only `2D`-verified fields), preserving byte-compatible v1.
- **2F** — Sync reliability (completeness verdicts, retry parity, `2-miss`/shrink hold, `CONFIRM`/epoch guard, Firefox `--collision` investigation), realistic-library `S5` sampling, sequential Chrome/Firefox upgrade and companion acceptance, and GL `1.3.0` release candidate. **Release gates:** a user-facing account-resolution flow for the existing user-resolvable outcomes (`confirm-replace`, `switch-profile`, `create-profile`, `select-profile`), migration of the remaining legacy console `sourceAccountFingerprint` values to HMAC bindings, and the HB `F-P2-10` follow-up. No new provider account-mismatch detection is activated before that resolution flow exists.

## Approved Decisions (Reconciled for Phase 2B)

- **Presumption of ownership (established product requirement, superseding earlier opt-in proposals):** Default to ownership unless affirmative evidence establishes otherwise. Presence in a user's personal library is sufficient presumptive evidence of ownership; unknown acquisition methods, incomplete metadata, and unconfirmed activation must not independently weaken ownership. Affirmative evidence of subscription-only access, rental-only access, expired unclaimed entitlements, or other non-ownership conditions is required to override that presumption. Subscription availability never negates independent purchase evidence, general storefront/subscription catalogs stay distinct from personal library membership, and incomplete/ambiguous rescans preserve historical ownership. *(Implemented in Phase `2C`: ordinary personal-library membership, including Kobo `library-presence-only`, is Owned without an opt-in.)*
- **Presumption of Upgrade Recoverability (established product requirement):** every public format change ships with a tested way back to the previous version and never blocks an explicit restore or clear. See [phase3-requirements.md](phase3-requirements.md).
- **D1:** Parallel `2D` metadata research approved alongside `2B`–`2C`; runtime parser changes coordinate with storage and entitlement contracts.
- **D3:** Explicit Kobo Plus availability alone is not purchase evidence; confirmed expired, unclaimed keys may be classified `Expired` without invalidating previously obtained or redeemed keys; missing/ambiguous evidence never erases established ownership.
- **D4:** Keep `S5` deferred until realistic-library sampling in `2F`; treat 15% `Possible` rate as an investigation metric rather than a rigid acceptance rule, evaluating precision, recall, and practical duplicate-purchase prevention together.
- **D5:** Hybrid soft account binding, refined by the **Presumption of Account Continuity** (`AGENTS.md`): restored ownership remains immediately available; automatic rebinding requires reliable identity evidence (overlapping purchases alone are insufficient). Missing, unavailable, or inconclusive account identity never blocks ordinary Quick or Full Updates, including replacing commits; only affirmative evidence of a different account produces a user-resolvable choice. Scan-completeness safety stays separate from account identity. *(Superseded wording: the original D5 text, "uncertainty blocks destructive replacement", no longer applies.)*
- **D7:** Bounded, read-only live provider validation authorized under established safeguards.
- **D11:** Apply the validated hybrid account-binding/privacy approach to HB after the GL implementation is established and reviewed.

The full design tables (98-operation logical-store map, 14-row entitlement/badge decision matrix, 4-option `installSecret` comparison, 15-provider metadata inventory, `MATCH_ITEMS` v2 schemas, mixed-version matrix, and migration/rollback strategy) are maintained in the repository's local Phase 0–2 planning package (`07-phase2a-architecture-and-contracts.md`).
