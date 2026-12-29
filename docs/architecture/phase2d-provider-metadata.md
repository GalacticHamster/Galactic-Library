# Phase 2D — Provider Metadata Acquisition & Legacy Console Continuity

Phase 2D extracts provider metadata that existing requests already return. It also reconciles the legacy console (`nintendo`, `playstation`, `xbox`) account-continuity checks with the **Presumption of Account Continuity**. It adds no requests, permissions, or migrations.

## 1. Extracted Metadata and Evidence Status

Each field is omitted when it is missing or malformed. Missing metadata is neutral: it never blocks Owned and never creates a contradiction.

| Provider | Field (source) | Evidence | Production effect today | Phase 2E use |
|---|---|---|---|---|
| **Steam** | `developers` (`basic_info.developers[].name`), `publisher` (`basic_info.publishers[0].name`) | **Live verified**: the exact `IStoreBrowseService/GetItems` request GL sends (`include_basic_info: true`) returns both | Saved, backed up, restored and shown. They can separate two owned Steam records in Library grouping; they cannot change storefront badges because `MATCH_ITEMS` v1 requests carry no developers | Ready as offer-vs-library contradiction evidence once v2 requests carry developers; compare names with the existing creator normalization |
| **Steam** | Release date | **Live verified as not delivered**: `release` is returned only with `include_release: true`, which GL does not send. When requested, `steam_release_date` is the Steam store release, which differs from the original release for re-released games | None. The Phase 2D mapping to `publicationDate` was removed at closure | Not a work release year. If needed, request it explicitly and store it under a separate store-release field |
| **Steam** | `steamAppType`, `steamPackageIds`, `acquiredAt` / `licenseAcquisitionMethod` (GL 1.5 Milestone D) | **Live verified**: `rgOwnedPackages` (allowing built-in package `0`) resolves constituent package-only base games omitted from `rgOwnedApps` and records package provenance; `GetItems` already returns types `6` (software), `7` (movie), `11` (soundtracks), and parent-linked `14` (expansions/editions) with zero extra requests; same-origin `/account/licenses/` enriches unambiguous acquisition dates and methods | Saved, backed up, restored, and skipped on unchanged Quick Updates via `packageIds`/`packageAppIds` checkpoints | Display, provenance, and broader catalog coverage; never fabricates dates or overwrites earlier saved `acquiredAt` |
| **GOG** | `detailUrl`, `slug`, `isHidden`, `gogDiscoverySource`, and DLC `parentProviderItemId`, `developers`, `publisher` (GL 1.5 Milestone D) | **Live verified**: `/account/getFilteredProducts` omits owned DLCs (`dlcCount: 0`) while `/user/data/games` exposes the complete owned product-ID index; credential-free `api.gog.com/products?ids=...` separates owned DLCs (`game_type: "dlc"`) and unlisted games from affirmatively typed packs (`game_type: "pack"` -> `knownPackIds`) and catalog-omitted entries (`unlistedOwnedIds`), and `api.gog.com/v2/games/<id>` supplies `_links.requiresGames` parent IDs (stripping `?locale=...`), developers, and publishers | Saved, backed up, restored, and linked to owned base games; affirmatively typed packs (`knownPackIds`) and catalog-omitted IDs (`unlistedOwnedIds`) are tracked separately from transient failures (`unresolvedOwnedIds`) so unchanged Quick Updates issue zero `api.gog.com` requests while Full Rescan always re-evaluates all owned IDs fresh. `/account/settings/orders/data` was intentionally excluded from interactive scans because live measurement showed ~12.6 s across 9 pages with zero new games/DLCs and mostly pack-ID orders | Display, DLC coverage, and parent linkage; no new host permissions required |
| **GOG** | Release date (`releaseDate`) | Unverified: presence and meaning (store or original release) are unknown | None. The Phase 2D mapping to `publicationDate` was removed at closure because it would feed release-year contradictions | Not usable until observed on a real library |
| **Epic Games** | `epicNamespace` (`record.namespace`, already in `USER_LIBRARY_QUERY`, ≤128 chars) | Field is requested by the existing query; values unverified live | Stored only | Candidate `epicNamespace` identifier for v2 after a live check confirms values |
| **Kindle** | `acquiredAt` fallback from `acquiredTime` (epoch seconds or milliseconds) | Unverified (`KIN-a` open; no captured payload contains `acquiredTime`) | Acquisition date display only; never matching evidence | Not matching evidence |

All saved fields pass `metadata-validation.js`, survive `normalizeProviderItem`, persistence, `createBackup` and restore (`tests/phase2d-metadata-roundtrip.test.mjs`).

### Fanatical `steam.id`

- **Order details carry no Steam identifiers.** A bounded read-only check (December 2026) read one order list and three order details from an authorized validation session. None of the 11 Steam-DRM game items had a `steam` object or any Steam application or package field. This matches the earlier observed-shape fixture (`observed-steam-games.json` in FAN).
- **The public catalog does.** Product records from `/api/products-group/<slug>/en` carry `steam: { type, id, packages, dlc, ... }`. For three products `type` was `app`, and Steam's public `appdetails` confirmed each `id` as that product's application ID. A product with any other `type` value was not observed.
- **Current exposure:** GL and FAN read `leaf.steam.id` only from order details, so live scans store no Fanatical `steamAppId`. If a package ID were ever stored as `steamAppId`, it could only affect Library grouping between owned records. Storefront ownership badges are unaffected: `MATCH_ITEMS` v1 rejects request AppIDs, and GL's own overlays send none.
- **Conservative treatment (proposed, not implemented):** do not migrate or rewrite stored values. If Fanatical Steam identifiers are added later (catalog enrichment or a changed order payload), accept them as `steamAppId` only when the same object declares `type: 'app'`. Any other or missing `type` keeps the record title-matched with its existing ownership. The change belongs to the shared Fanatical engine (`fanatical-v1`), so it needs a coordinated FAN and GL engine revision.

### Live Probes Not Run (Authentication)

The available authorized validation profiles at Phase 2D closure held Fanatical and Humble sessions only. Steam (`rgOwnedPackages`, `/account/licenses/`, types `6`/`7`/`11`/`14`) and GOG (`/user/data/games` DLC separation and `api.gog.com` metadata) were subsequently live-verified and implemented in GL 1.5 Milestone D. These probes remain open:

- Steam: `E-S7` (`rgOwnedApps ∩ rgMasterSubApps` on an active EA Play / master-subscription account). GL keeps the `subscription` precedence.
- Audible: Plus structural marker.
- Kobo: purchase and subscription label survey (`E-K1..4`).
- Manning: first live record and pagination (`MAN-1`).
- Kindle: `KIN-a..e`.
- Fandango at Home: rental and purchase labels.

The Fandango at Home domain (`FAH-0`) was checked without signing in: `athome.fandango.com` and its `/content/browse/mylibrary` path serve directly. `vudu.com` and `fandangoathome.com` redirect permanently (`301`) to `athome.fandango.com`. GL's host permission and page checks are current.

## 2. Legacy Console Account-Continuity Reconciliation (`nintendo`, `playstation`, `xbox`)

Reviewed `beginProviderScan` and `commitProviderScan` in `src/background/storage-writer.js`:

- **Preserved mid-scan account-change protection:** If a console scan starts with a `sourceAccountFingerprint`, `commitProviderScan` still requires the exact matching 64-hex fingerprint and aborts cleanly on any mid-scan account change.
- **Removed historical continuity blocks:**
  1. A saved single-account console profile that has items but no `sourceAccountFingerprint` (restored or legacy) now syncs and binds.
  2. A later single-account scan without a fingerprint (`null`) keeps the saved fingerprint instead of failing.
  3. Affirmative evidence of a different console account returns structured, user-resolvable metadata (`code: 'account-mismatch' | 'matched-other-profile'`, `userResolvable: true`, `resolutionOptions`), and `confirmAccountReplace` performs an intentional reassociation. This replaces the earlier unconditional error for the same condition; no new detection was added.

## 3. Account Identity and Release Gates

- Account identity acquisition remains opportunistic, never a prerequisite for provider support or normal single-account synchronization.
- Phase 2D activates no new provider `accountIdentity` mismatch detection; ordinary single-account workflows are unchanged from GL `1.2.0` with no added prompts.
- **Phase 2F release gates:** a user-facing Options flow for `confirmAccountReplace` and `confirmedProfileSelection` (required before any provider activates `accountIdentity` mismatch detection) and HMAC migration of the remaining legacy console `sourceAccountFingerprint` values. Phase 2F also carries the HB `F-P2-10` (`D11`) backup-ID privacy follow-up and the sync completeness, shrink-hold and retry hardening.
- **Phase 2F UI cleanup:** the Kobo "assume owned" account preference (`assumeUnconfirmedOwned`) is still saved and shown in Options. Since Phase 2C no ownership code reads it, because ordinary library presence is Owned by default. The control text still describes an effect. Remove or relabel it; keep the saved preference readable for backup compatibility.
