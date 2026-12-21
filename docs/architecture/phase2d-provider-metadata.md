# Phase 2D — Provider Metadata Acquisition & Legacy Console Continuity

Implements verified, zero-extra-request metadata acquisition across existing provider payloads and reconciles legacy console (`nintendo`, `playstation`, `xbox`) historical account-continuity checks with the **Presumption of Account Continuity** policy.

## 1. Verified Provider Metadata Improvements (Zero New Requests or Permissions)

All changes extract strictly verified fields already present in existing provider responses, omitting missing or malformed values rather than inventing metadata:

| Provider | File(s) | Extracted Verified Fields | Duplicate-Purchase & Phase 2E Benefit |
|---|---|---|---|
| **Steam** | `src/providers/steam-store.js` | `developers` (`basic_info.developers`), `publisher` (`basic_info.publishers`), `publicationDate` (`release.steam_release_date`, Unix seconds → `YYYY-MM-DD`) | Immediately feeds Phase 1D S4 developer and release-year contradiction detection on Steam games with zero extra requests (`include_basic_info: true` was already requested) |
| **GOG** | `src/providers/gog.js` | `publicationDate` (`releaseDate` Unix seconds, `{ date }`, or ISO string), `detailUrl` (`url`, strictly bounded to `https://gog.com` / `https://www.gog.com`) | Adds release-year contradiction evidence and verified storefront links when present |
| **Epic Games** | `src/providers/epic.js`, `src/lib/metadata-validation.js` | `epicNamespace` (from `record.namespace`, already queried in `USER_LIBRARY_QUERY`, bounded to 128 chars) | Preserves Epic catalog namespace for Phase 2E `MATCH_ITEMS` v2 without altering the GraphQL query |
| **Kindle** | `src/providers/kindle.js` | `acquiredAt` fallback adds `acquiredTime` (epoch ms) | Captures epoch-ms acquisition timestamps when `acquiredDate` is absent |

### Unverified Fields Explicitly Deferred (No Speculation)

- **Fanatical `steam.id` app-vs-package semantics:** Local fixtures do not contain a live `steam` object; no speculative reinterpretation or migration is active. Bounded live verification (≤5 orders on an authorized session) remains required before storing `steamPackageId` separately or relying on Fanatical AppID conflicts for grouping.
- **Additional live provider probes:** Steam `rgOwnedPackages` / `E-S7`, GOG `/user/data/games` DLC separation, Audible Plus structural marker, Kobo live label survey, Manning pagination, and Fandango post-July-2026 domain check remain gated on live authorized sessions and are not fabricated offline.

## 2. Legacy Console Account-Continuity Reconciliation (`nintendo`, `playstation`, `xbox`)

Reviewed `beginProviderScan` and `commitProviderScan` in `src/background/storage-writer.js`:

- **Preserved mid-scan account-change protection:** If a console scan starts with a `sourceAccountFingerprint`, `commitProviderScan` still requires the exact matching 64-hex fingerprint and aborts cleanly on any mid-scan account change.
- **Removed historical continuity blocks:**
  1. Removed the restriction that forbade syncing a saved single-account console profile containing items but lacking a `sourceAccountFingerprint` (restored/legacy profiles now sync and associate cleanly).
  2. Allowed subsequent single-account scans when `sourceAccountFingerprint` is omitted (`null`), preserving the existing saved fingerprint without requiring historical verification solely because identity was previously supplied.
  3. Added structured user-resolvable metadata (`code: 'account-mismatch' | 'matched-other-profile'`, `userResolvable: true`, `resolutionOptions`) and intentional `confirmAccountReplace` reassociation when affirmative evidence identifies a different console account.

## 3. Account Identity Acquisition & UI Resolution Boundary

- Account identity acquisition remains opportunistic, never a prerequisite for provider support or normal single-account synchronization.
- Phase 2D does **not** activate new provider `accountIdentity` mismatch detection; ordinary single-account workflows remain identical to GL `1.2.0` with zero added prompts.
- **Scheduled for Phase 2F:** Interactive Options UI dialogs for `confirmAccountReplace` / `confirmedProfileSelection` (paired with any future provider that activates `accountIdentity` mismatch detection), legacy console `sourceAccountFingerprint` HMAC migration, HB `F-P2-10` (`D11`) backup ID privacy follow-up, and unified sync completeness / shrink-hold / retry hardening.
