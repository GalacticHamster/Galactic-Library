# Phase 2E — Negotiated `MATCH_ITEMS` v2, Fanatical `steam.id` Resolution & Cross-Extension Integration

Implements negotiated `MATCH_ITEMS` v2 across Galactic Library (GL), Humble Library (HB), and Fanatical Library (FAN), resolves Fanatical `steam.id` ambiguity (`F-P2-11`), and enforces Phase 2D metadata trust constraints while keeping `MATCH_ITEMS` v1 byte-compatible with finalized older releases (`GL 1.2.0`, `HB 1.2.2`, `FAN 1.1.1`).

## 1. Implemented Capability Matrix (Advertised via `GET_STATUS` & `PING`)

Only implemented, tested capabilities are advertised. Speculative or unverified identifiers (`steamPackageId`, `gogProductId`, `epicCatalogItemId`, `epicNamespace`, `psnProductId`) and unimplemented media types (`comic`, `music`, `bundle`) are **not** advertised.

| Surface | Field | Advertised Value | Notes |
|---|---|---|---|
| `PING` | `apiVersions` | `[1, 2]` | Preserves `apiVersion: 1` for legacy callers; lets HB negotiate v2 on zero extra round-trips |
| `GET_STATUS` | `apiVersions` | `[1, 2]` | Preserves `apiVersion: 1` for legacy callers |
| `GET_STATUS` | `capabilities.mediaTypes` | `['game', 'book', 'audiobook', 'software']` | Legacy v1 media types preserved unchanged |
| `GET_STATUS` | `capabilities.v2MediaTypes` | `['game', 'game-addon', 'book', 'audiobook', 'software', 'movie', 'tv']` | All media types validated and matched in v2 |
| `GET_STATUS` | `capabilities.identifiers` | `['isbn', 'asin', 'workId', 'steamAppId']` | Verified matching identifiers only |
| `GET_STATUS` | `capabilities.attributes` | `['authors', 'developers', 'directors', 'narrators', 'translators', 'abridgement', 'language', 'edition', 'series', 'run', 'volume', 'issue', 'publicationDate', 'containsIssues']` | Missing attributes remain strictly neutral |
| `GET_STATUS` | `capabilities.perItemErrors` | `true` | One malformed/unsupported item returns `status: 'error'` at its index without invalidating valid siblings |
| `GET_STATUS` | `capabilities.separatedEntitlement` | `true` | v2 results separate `identity`, `ownership`, `indicator`, and `badgeOwned` while keeping v1 compatibility fields |

## 2. Metadata Trust Matrix (Phase 2D Constraints Enforced)

| Metadata Field | Source(s) | Eligible for Identity / Contradiction? | Guardrail |
|---|---|---|---|
| `steamAppId` | Steam (`providerItemId`, excluding DLC), Humble, Fanatical (`steam.type === 'app'` + `steamAppIdVerified: true`), v2 requests | **Yes** (identity + Steam AppID conflict) | Untyped, package (`sub`/`package`), and historical unverified Fanatical `steamAppId` values are inert (preserved in storage, never match/merge/contradict) |
| `developers` | Steam (`basic_info.developers`), v2 request `attributes.developers` | **Yes** (developer contradiction) | Missing developers remain neutral |
| `publisher` | Steam (`basic_info.publishers`), bibliographic | **No** (display/metadata only) | Never independently establishes a contradiction |
| Steam / GOG store release dates | Not mapped to `publicationDate` (removed in Phase 2D `a525b1b`) | **No** | Store release dates never feed original release-year contradictions |
| `detailUrl`, `acquiredAt`, `epicNamespace` | GOG, Kindle, Epic | **No** (display/storage only) | Never used as identity or contradiction evidence |
| Verified bibliographic (`isbn`, `asin`, `authors`, `directors`, `narrators`, `translators`, `abridgement`, `edition`, `series`, `run`, `volume`, `issue`, `containsIssues`) | Books, audiobooks, movies, TV | **Yes** (existing validated rules; `movie`/`tv` director match added to `sameEditionEvidence`) | Missing metadata stays neutral; user corrections retain precedence |

## 3. Fanatical `steam.id` Ambiguity Resolution (`F-P2-11`)

- **Authoritative shared engine (`shared/fanatical-acquisition.js`, mirrored to `FAN src/order-importer.mjs` and `GL src/providers/fanatical-scan.js`):** Accepts `leaf.steam.id` as `steamAppId` (with `steamAppIdVerified: true`) **only** when `leaf.steam.type` is `'app'` and `id` is 1–16 digits. Package (`sub`/`package`) and untyped IDs emit no `steamAppId`.
- **Historical records preserved without destructive migration:** Both GL (`src/lib/identity.js`) and FAN (`src/shared.js`, `src/library-data.mjs`, `src/options.js`, `src/planning.js`) retain existing saved `steamAppId`, ownership, `recordRef`, and purchase history untouched while treating unverified Fanatical `steamAppId` values as inert for identity matching, canonical grouping, and contradictions. Title-based matching continues uninterrupted.
- **Purchase-handoff wire compatibility preserved:** `shared/purchase-snapshot.js` and `shared/purchase-adapters.js` remain byte-identical and v1-compatible with finalized `GL 1.2.0`, `HB 1.2.2`, and `FAN 1.1.1`.

## 4. Mixed-Version Compatibility & Companion Integration

| GL Version | Companion Version | Negotiated Protocol | Behavior |
|---|---|---|---|
| GL `1.2.0` (finalized) | New HB / FAN (Phase 2E) | v1 | `PING`/`GET_STATUS` omit `apiVersions: [1, 2]`; companions send exact v1 requests (no `steamAppId` or v2 attributes) |
| New GL (Phase 2E) | Finalized `HB 1.2.2` / `FAN 1.1.1` | v1 | GL serves exact v1 contract; companions ignore additive `apiVersions` field |
| New GL (Phase 2E) | New HB / FAN (Phase 2E) | v2 | Automatic v2 negotiation with zero user setup; FAN storefront catalog products with `steam.type === 'app'` send verified `identifiers.steamAppId`; per-item v2 errors isolate to the failing item without downgrading the batch to v1 |

## 5. Preserved Phase 2F Release Gates

Phase 2E does not alter or bypass any Phase 2F release gate:
- Interactive Options UI for `confirmAccountReplace` / `confirmedProfileSelection` (required before activating new provider `accountIdentity` mismatch detection).
- Legacy console `sourceAccountFingerprint` migration to HMAC (`F-P2-02`).
- HB backup account-ID privacy (`F-P2-10` / `D11`).
- Removal or relabeling of obsolete Kobo `assumeUnconfirmedOwned` UI control.
- Unified sync completeness verdicts, shrink-hold, retry parity, and `S5` realistic-library sampling.
