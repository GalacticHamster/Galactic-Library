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
| 4 | Confirmed **expired unclaimed** key (`keyStatus: 'expired'` or `unrevealed` + `expiresAt <= now`) | `permanent / expired / key` | `unknown` (**Not Owned**) | `expired` (`badgeOwned: false`) | **Label clarity** (`D3`) — still Not Owned; `allOwned` does not override |
| 4b | Temporarily **unavailable** key (`keyStatus: 'unavailable'` — inventory shortage, provider error, regional hold) | `permanent / unredeemed / key` (`key-temporarily-unavailable`) | `unknown` (**Not Owned**) | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership: temporary unavailability does not erase purchased ownership |
| 5 | Kobo personal library (`library-presence-only`, no opt-in) | `permanent / active / catalog-presence` | `unknown` (required `assumeUnconfirmedOwned`) | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership without opt-in |
| 6 | Kobo explicit `kobo-plus-availability` (even with legacy `assumeUnconfirmedOwned`) | `unknown / unknown / catalog-presence` (`kobo-plus`) | `unknown` (or `owned` with opt-in) | `unknown` (`badgeOwned: false`) | **Yes (`D3`)** — subscription catalog availability alone never implies purchase |
| 7 | Kobo Plus / Steam Master / KU / Audible Plus / PS Plus / Prime subscription | `subscription / active / unknown` | `subscription` | `subscription` (`badgeOwned: false`) | No |
| 8 | Rental / Borrowed (Fandango, Kindle, Kobo, Nintendo lending) | `rental\|borrowed / active / unknown` | `rental` / `borrowed` | `rental` / `borrowed` (`badgeOwned: false`) | No |
| 9 | Trial / Sample (PlayStation `isTrial`, Kindle `originType: 'Sample'`) | `trial / active / promo` | `unknown` | `unknown` (`badgeOwned: false`) | No |
| 10 | Fandango verified `My Movies`/`My TV Shows` vs. ambiguous storefront card | `permanent / active / locker` vs. `unknown / unknown / unknown` | `owned` vs. `unknown` | `owned` vs. `unknown` | No (Phase 0 storefront guard preserved) |
| 11 | Kindle personal library (`amazon-kindle-content-library`, empty `originType`, not sample) | `permanent / active / catalog-presence` | `unknown` | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership |
| 12 | Audible personal library (`audible-library-page`, no Plus/expired/refund marker) | `permanent / active / catalog-presence` | `unknown` | `owned` (`badgeOwned: true`) | **Yes** — Presumption of Ownership |
| 13 | Multiple independent entitlements (subscription or rental + independent purchase) | `permanent / active / purchase` wins | `subscription`/`rental` or `owned` | `owned` (`badgeOwned: true`) | **Guaranteed** — subscription or rental never negates purchase |
| 14 | Returned / Revoked / Explicit user correction (`ownershipReviews`) | `returned\|revoked` or `manual-override` | Preserved / user choice | Preserved / user choice | No — user corrections retain precedence |

### Provider-by-Provider Ownership Audit (All 15 Providers)

- **Kobo (`src/providers/kobo-ownership.js`):** `library-presence-only` defaults to `owned` without opt-in; `kobo-plus-availability`, `kobo-plus-subscription`, `borrowed`, `rental`, `not-purchased`, `free-availability`, `conflicting-evidence` stay non-owned. Legacy `assumeUnconfirmedOwned` remains schema-accepted on old profiles/backups without promoting `kobo-plus-availability`.
- **Kindle (`src/providers/kindle-ownership.js`, `src/lib/ownership.js`):** Personal library records with empty `originType` (excluding `Sample`, KU/Prime, rentals, loans, and terminal/conflicting states) presume `owned` via `ownershipInference`.
- **Audible (`src/providers/audible.js`, `src/lib/ownership.js`):** Personal library entries without Plus `Remove` action, `unavailable`/expired status, or refund dates presume `owned` via `ownershipInference` while retaining raw observation provenance.
- **Fandango at Home (`src/providers/fandango-at-home.js`):** Verified `My Movies`/`My TV Shows` collections default to `owned`; ambiguous storefront cards remain `unknown` (Phase 0 protection preserved).
- **Humble & Fanatical (`src/lib/ownership.js`, `src/lib/entitlement.js`):** Unredeemed keys, temporarily `unavailable` keys (`key-temporarily-unavailable`), and revealed keys (even past `expiresAt`) count as `owned`; only confirmed `expired` keys or `unrevealed` keys past `expiresAt` classify as `expired` (`badgeOwned: false`).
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
  - Post-migration transitions (`unrevealed → revealed → returned`, `owned → subscription`, Audible history enrichment, and `preserveEnrichment` across providers) keep stored `entitlement` reconciled with `ownership` and `keyStatus` using a single-pass hot path (avoiding double `validateEntitlement` on unchanged backup/read records).
  - `MATCH_ITEMS` v1 stays byte-compatible while reflecting Presumption of Ownership in its `owned` results.

## 3. Hybrid Soft Account Binding, Presumption of Account Continuity & `logicalStorage` Transaction Safety

- **Presumption of Account Continuity (established product requirement):** Unless affirmative, reliable evidence identifies a different provider account, Galactic Library assumes account continuity. Account binding assists with automatic recognition and profile management; it is not an authorization or DRM mechanism. Scan completeness safety (`validateProviderSnapshot`, incomplete-scan rejection, revision/concurrency guards) remains completely separate from account identity.
- **Module & Production Wiring:** `src/lib/account-binding.js`, exposed on `storageWriter.accountBinding` (`ensureInstallSecret`, `evaluate`, `bind`, `clear`) and built **100% on `storageWriter.logicalStorage`** (`meta` + `accounts` stores, using `tx.getAll('accounts')` to stay deadlock-free inside `runExclusive`). Production commits enforce account continuity via `enforceAccountBinding` inside both `replaceIntoDatabase` (`mode: 'replace'`) and `mergeIntoDatabase` (`mode: 'merge'`):
  - Strips transient proof and confirmation inputs (`accountIdentity`, `reliableIdentityProof`, `purchaseOverlapCount`, `confirmAccountReplace`, `confirmedProfileSelection`) before persisting provider state.
  - **Ordinary single-account continuity (zero friction):** Quick and Full Updates succeed immediately without reverification or prompts when a provider exposes no account ID, when previously available identity evidence becomes unavailable (`continuity-assumed-missing-identity`), after backup restoration (`continuity-assumed-reverify`), or after installation-secret loss/regeneration/reinstall. Overlapping purchases alone still **never** trigger automatic rebinding (`needsBind: false`).
  - **Affirmative different-account detection (user-resolvable):** When reliable HMAC evidence identifies a different account (`account-mismatch`), `enforceAccountBinding` returns a user-resolvable error (`code: 'account-mismatch'`, `userResolvable: true`, `resolutionOptions: ['confirm-replace', 'switch-profile', 'create-profile']`). Intentional account replacement (`confirmAccountReplace: true`) succeeds and rebinds the target profile to the new account. When the incoming account already matches a *different* saved profile (`matched-other-profile`), it never silently overwrites that profile and directs the user to switch profiles (`resolutionOptions: ['switch-profile']`).
  - **Advanced multi-account workflows:** Retain automatic profile recognition and profile isolation; when the destination is ambiguous (`ambiguous-multi-account` / multi-account `needs-reverify`), explicit user profile confirmation (`confirmedProfileSelection: true`) resolves uncertainty cleanly.
  - Auto-binds silently on `silent-initial-bind` and `silent-rebind` (reliable identity proof), writing `installSecret` to `'meta'` before committing the profile binding.

### Account Continuity Decision Matrix (Previous vs. Corrected)

| Scenario | Previous (`e34cdc8`) | Corrected (Presumption of Account Continuity) |
|---|---|---|
| Single-account unbound, no `rawAccountId` | Allowed (Quick & Full) | Allowed (Quick & Full) |
| Single-account verified, same `rawAccountId` | Allowed (`verified-match`) | Allowed (`verified-match`) |
| Single-account verified, provider omits `rawAccountId` | Quick OK, **Full blocked** (`missing-identity-on-bound-profile`) | **Quick & Full allowed** (`continuity-assumed-missing-identity`); existing binding preserved |
| Single-account restored backup (`needs-reverify`) or lost/regenerated `installSecret`, no reliable proof | Quick OK, **Full blocked** (`needs-reverify`) | **Quick & Full allowed** (`continuity-assumed-reverify`); overlap alone never rebinds |
| Single-account restored/secret-lost + reliable identity proof | Allowed + silent rebind (`silent-rebind`) | Allowed + silent rebind (`silent-rebind`) |
| Verified profile + different `rawAccountId` (affirmative different account) | Unconditional error (`account-mismatch`) | **User-resolvable** (`confirm-replace`, `switch-profile`, `create-profile`); `confirmAccountReplace: true` rebinds target profile |
| Different saved profile matched by HMAC | Unconditional error (`matched-other-profile`) | **User-resolvable** (`switch-profile`, `matchedProfileId`); never silently overwrites another known profile |
| Multi-account ambiguous destination (`>1` profiles) | Unconditional error (`ambiguous-multi-account`) | **User-resolvable** (`select-profile`); explicit `confirmedProfileSelection: true` resolves ambiguity |
- **Privacy & Surface Isolation:**
  - `galacticLibraryInstallSecret` (256-bit random secret + `secretId` UUID) lives in external `'meta'` storage, is cleared on `clearDatabase()` (registered in `observation-transactions.js` `metadataKeys`), and is filtered out of `PRIVATE_STORAGE_CHANGED` notifications in `src/background/service-worker.js` alongside `VALIDATION_CERTIFICATE_KEY`.
  - `createBackup()` strips `accountBinding.hmac` and `accountBinding.secretId`, setting `status: 'needs-reverify'` so restored ownership stays immediately visible with zero linkable identifiers.
  - `getCommittedLibraryView()` (`sanitizeProfilesForView`) strips `accountBinding.hmac` and `accountBinding.secretId` before returning profiles to UI surfaces (retaining safe `{ version, status, strength, boundAt }`), and `MATCH_ITEMS` / `GET_REMINDERS` never expose binding secrets or raw identities.
- **15-Provider Account-Identity Coverage Matrix:**

| Provider Group | Providers | Identity Evidence Today | Active Enforcement Points | Phase 2D / 2F Follow-Up |
|---|---|---|---|---|
| **Console providers** | Nintendo, PlayStation, Xbox | Reliable `sourceAccountFingerprint` verified at scan begin/commit | `beginProviderScan` / `commitProviderScan` + `enforceAccountBinding` | Migrate legacy unsalted fingerprints to HMAC during Phase 2F |
| **Companion providers** | Humble (`HB 1.2.2`), Fanatical (`FAN 1.1.1`) | Companion-mediated account UUIDs (`galacticPurchaseSync`) + profile binding | `galacticPurchaseSync` account scope + `enforceAccountBinding` | Apply validated HMAC/privacy pattern to HB backups (`F-P2-10` / `D11`) |
| **Direct storefront providers** | Steam, GOG, Epic, Amazon Games, Audible, Kindle, Amazon Video, Fandango at Home, Kobo, Manning | Profile-level enforcement active when bound; content scripts do not yet emit raw `accountIdentity` | `enforceAccountBinding` wired in `replaceIntoDatabase` & `mergeIntoDatabase` (zero friction for unbound or bound single-account users) | Opportunistically emit verified `accountIdentity` where readily available (`2D`/`2F`), never as a prerequisite for provider support or normal sync |

- **Monolith Atomicity Mitigation (Phase 2B limitation resolved for binding):**
  1. `ensureInstallSecret` commits `installSecret` to `'meta'` alone first (idempotent; zero DB mutation).
  2. `bindProfileAccount` writes `profile.accountBinding` in a single atomic `accounts` transaction (`expectedRevision` guard + single `storageArea.set` of `DATABASE_STORAGE_KEY`).
  3. `clearProfileBinding` writes `status: 'unbound'` inside a single atomic `accounts` transaction — never relying on cross-key `storageArea.set` + `storageArea.remove` atomicity.

## 4. Performance & Migration Overhead Summary

- **Schema size growth (inherent to additive `entitlement` object on monolith):** At `10k` items, backup JSON grows from `15.36 MB` (Phase 2B) to `17.31 MB` (`+12.68%`, `~195 B/item`). At `100k` items, backup JSON is `102.16 MiB` and still restores, loads in Options UI, searches, mutates, and exports cleanly in both Chrome (`27.46 s`) and Firefox (`5.41 s`, `maxMsg = 4.52 MiB`).
- **Controlled `10k` Node A/B (`285b775` vs. Phase 2C, post single-pass hot-path fix):**
  - `getDatabase`: `1,019.1 ms → 1,154.7 ms` (`+13.31%`)
  - `saveReadingState`: `1,154.9 ms → 1,341.6 ms` (`+16.17%`)
  - `backupExport`: `1,424.6 ms → 1,585.6 ms` (`+11.31%`, down from `+24.34%` before eliminating double `validateEntitlement`)
  - `backupRestore`: `1,133.7 ms → 1,240.2 ms` (`+9.39%`)
  - `v13 → v14` migration: `3,722.4 ms` vs. `3,332.0 ms` (`+11.7%`)
- **Justified exception:** The `~9%–16%` monolith-v1 latency delta scales linearly with the `+12.68%` JSON payload increase; no throwaway monolith compression or partitioning is introduced ahead of Phase 3 native IndexedDB.
