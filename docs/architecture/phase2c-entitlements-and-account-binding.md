# Phase 2C — Entitlements, Presumption of Ownership & Hybrid Account Binding

Implements the approved three-axis entitlement representation (`v13 → v14` additive migration), the **Presumption of Ownership** product requirement, and **hybrid soft account binding** (`installSecret` + HMAC-SHA-256) built directly on `storageWriter.logicalStorage`.

## 1. Presumption of Ownership Policy

Galactic Library exists primarily to prevent accidental duplicate purchases, not to act as a DRM or access-authorization engine. Presence in a user's personal library establishes a rebuttable presumption of ownership; affirmative evidence of non-ownership is required to override it.

### Before-and-After Runtime Decision Matrix

| # | Scenario | Internal `access / status / method` | `legacyState` (Before: GL `1.2.0`) | `legacyState` / Badge (Phase 2C) | Changed? |
|---|---|---|---|---|---|
| 1 | Direct permanent purchase (Steam, GOG, Epic, HB, FAN, Manning, Xbox) | `permanent / active / purchase\|unknown` | `owned` (**Owned**) | `owned` (`badgeOwned: true`) | No |
| 2 | Purchased **unredeemed** key (HB/FAN `keyStatus: 'unrevealed'`, not expired) | `permanent / unredeemed / key` | `owned` (**Owned**) | `owned` (`badgeOwned: true`) | No |
| 3 | **Revealed** key with unknown external activation and **passed `expiresAt`** | `permanent / redeemed-unknown-activation / key` | `unknown` (**Not Owned**) | `owned` (`badgeOwned: true`) | **Yes** — passed deadline never invalidates previously obtained/revealed key |
| 4 | Confirmed **expired unclaimed** key (`keyStatus: 'expired'\|'unavailable'` or `unrevealed` + `expiresAt <= now`) | `permanent / expired / key` | `unknown` (**Not Owned**) | `expired` (`badgeOwned: false`) | **Label clarity** (`D3`) — still Not Owned; `allOwned` does not override |
| 5 | Kobo personal library (`library-presence-only`, no opt-in) | `permanent / active / catalog-presence` | `unknown` (required `assumeUnconfirmedOwned`) | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership without opt-in |
| 6 | Kobo explicit `kobo-plus-availability` (even with legacy `assumeUnconfirmedOwned`) | `unknown / unknown / catalog-presence` (`kobo-plus`) | `unknown` (or `owned` with opt-in) | `unknown` (`badgeOwned: false`) | **Yes (`D3`)** — subscription catalog availability alone never implies purchase |
| 7 | Kobo Plus / Steam Master / KU / Audible Plus / PS Plus / Prime subscription | `subscription / active / unknown` | `subscription` | `subscription` (`badgeOwned: false`) | No |
| 8 | Rental / Borrowed (Fandango, Kindle, Kobo, Nintendo lending) | `rental\|borrowed / active / unknown` | `rental` / `borrowed` | `rental` / `borrowed` (`badgeOwned: false`) | No |
| 9 | Trial / Sample (PlayStation `isTrial`, Kindle `originType: 'Sample'`) | `trial / active / promo` | `unknown` | `unknown` (`badgeOwned: false`) | No |
| 10 | Fandango verified `My Movies`/`My TV Shows` vs. ambiguous storefront card | `permanent / active / locker` vs. `unknown / unknown / unknown` | `owned` vs. `unknown` | `owned` vs. `unknown` | No (Phase 0 storefront guard preserved) |
| 11 | Kindle personal library (`amazon-kindle-content-library`, empty `originType`, not sample) | `permanent / active / catalog-presence` | `unknown` | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership |
| 12 | Audible personal library (`audible-library-page`, no Plus/expired/refund marker) | `permanent / active / catalog-presence` | `unknown` | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership |
| 13 | Multiple independent entitlements (subscription + independent purchase) | `permanent / active / purchase` wins | `subscription` or `owned` | `owned` (`badgeOwned: true`) | **Guaranteed** — subscription never negates purchase |
| 14 | Returned / Revoked / Explicit user correction (`ownershipReviews`) | `returned\|revoked` or `manual-override` | Preserved / user choice | Preserved / user choice | No — user corrections retain precedence |

### Provider-by-Provider Ownership Audit (All 15 Providers)

- **Kobo (`src/providers/kobo-ownership.js`):** `library-presence-only` defaults to `owned` without opt-in; `kobo-plus-availability`, `kobo-plus-subscription`, `borrowed`, `rental`, `not-purchased`, `free-availability`, `conflicting-evidence` stay non-owned. Legacy `assumeUnconfirmedOwned` remains schema-accepted on old profiles/backups without promoting `kobo-plus-availability`.
- **Kindle (`src/providers/kindle-ownership.js`, `src/lib/ownership.js`):** Personal library records with empty `originType` (excluding `Sample`, KU/Prime, rentals, loans, and terminal/conflicting states) presume `owned` via `ownershipInference`.
- **Audible (`src/providers/audible.js`, `src/lib/ownership.js`):** Personal library entries without Plus `Remove` action, `unavailable`/expired status, or refund dates presume `owned` via `ownershipInference` while retaining raw observation provenance.
- **Fandango at Home (`src/providers/fandango-at-home.js`):** Verified `My Movies`/`My TV Shows` collections default to `owned`; ambiguous storefront cards remain `unknown` (Phase 0 protection preserved).
- **Humble & Fanatical (`src/lib/ownership.js`, `src/lib/entitlement.js`):** Unredeemed keys and revealed keys (even past `expiresAt`) count as `owned`; confirmed `expired`/`unavailable` keys or `unrevealed` keys past `expiresAt` classify as `expired` (`badgeOwned: false`).
- **Steam (`src/providers/steam-store.js`):** `owned-app-index` → `owned`, `master-subscription` → `subscription`, `auto-grant` → `unknown` (explicit non-purchase auto-grant).
- **Amazon Games (`src/providers/amazon-games.js`):** Direct delivered claims → `owned`; `undeliverable`/`pending` stay `unknown` (affirmative non-delivery).
- **Amazon Video (`src/providers/amazon-video.js`):** Purchase + Prime coexistence already resolves to `owned`; explicit rentals/subscriptions/unconfirmed cards preserved.
- **GOG, Epic, Manning, Xbox:** Already default to `owned` for personal library entries.
- **PlayStation & Nintendo (`src/providers/console-library.js`):** Active non-subscription / account-owned cards → `owned`; trials, subscriptions, borrowed cards, inactive entries, and unconfirmed card scopes stay non-owned.

## 2. Three-Axis Entitlement Schema & `v13 → v14` Migration

- **Module:** `src/lib/entitlement.js` defines `ENTITLEMENT_ACCESS`, `ENTITLEMENT_STATUS`, `ENTITLEMENT_METHOD`, `ENTITLEMENT_CONFIDENCE`, `SUBSCRIPTION_SERVICES`, `validateEntitlement`, `validateEntitlements`, `deriveStoredEntitlement`, `resolveMultipleEntitlements`, `resolveEffectiveEntitlement`, `isBadgeOwned`, and `entitlementToLegacyOwnership`.
- **Additive `v13 → v14` migration (`src/lib/constants.js`, `src/lib/models.js`, `src/lib/validation-certificate.js`):**
  - `DATABASE_SCHEMA_VERSION` bumped `13 → 14`; `VALIDATION_ALGORITHM_VERSION` bumped to `database-validation-2026-12-20-phase2c-entitlements-v1`.
  - Every `v1..v13` database and backup migrates additively, preserving all `recordRef` UUIDs, `canonicalItems`, `providerProfiles`, `providerHistory`, `ownershipReviews`, `manualMatchDecisions`, `titleAliases`, `reminderReviews`, and `companionFeeds`.
  - Never invents acquisition methods, activation status, or provenance (`method: 'unknown'` when unverified; `entitlement.observedAt: null` unless independently recorded so unchanged rescans keep zero false updates).
  - `MATCH_ITEMS` v1 stays byte-compatible while reflecting Presumption of Ownership in its `owned` results.

## 3. Hybrid Soft Account Binding & `logicalStorage` Transaction Safety

- **Module:** `src/lib/account-binding.js`, exposed on `storageWriter.accountBinding` (`ensureInstallSecret`, `evaluate`, `bind`, `clear`) and built **100% on `storageWriter.logicalStorage`** (`meta` + `accounts` stores, using `tx.getAll('accounts')` to stay deadlock-free inside `runExclusive`).
- **Privacy:** `galacticLibraryInstallSecret` (256-bit random secret + `secretId` UUID) lives in external `'meta'` storage, is cleared on `clearDatabase()` (registered in `observation-transactions.js` `metadataKeys`), and is **excluded** from portable backups, diagnostics, and companion payloads. `createBackup()` strips `accountBinding.hmac` and `accountBinding.secretId`, setting `status: 'needs-reverify'` so restored ownership stays immediately visible with zero linkable identifiers.
- **UX & Isolation:**
  - Ordinary single-account users bind and sync silently with zero prompts.
  - Overlapping purchases alone (`purchaseOverlapCount`) **never** establish account identity or authorize silent rebinding.
  - Restored or secret-lost profiles (`secretId` mismatch) keep restored ownership immediately visible and allow additive single-account sync, while blocking destructive replacement until reliable identity is verified.
  - Multi-account mismatches and duplicate HMACs across profiles are blocked atomically (`storage-conflict`).
- **Monolith Atomicity Mitigation (Phase 2B limitation resolved for binding):**
  1. `ensureInstallSecret` commits `installSecret` to `'meta'` alone first (idempotent; zero DB mutation).
  2. `bindProfileAccount` writes `profile.accountBinding` in a single atomic `accounts` transaction (`expectedRevision` guard + single `storageArea.set` of `DATABASE_STORAGE_KEY`).
  3. `clearProfileBinding` writes `status: 'unbound'` inside a single atomic `accounts` transaction — never relying on cross-key `storageArea.set` + `storageArea.remove` atomicity.
