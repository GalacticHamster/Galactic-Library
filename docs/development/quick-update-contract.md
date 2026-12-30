# Provider Quick update contract

Quick update brings the selected provider account up to date. On an account
without a completed full-library baseline it runs the existing full importer;
with a usable baseline it uses the existing incremental importer. Full rescan
always requests the full importer. This choice happens before acquisition, not
as an automatic retry after authentication, network, pagination or parsing errors.

The worker admits scans through `beginProviderScan`. The acquisition-only
`providerScanMode` helper reads the selected profile's validated state. A saved
`fullSyncAt` marks completed full coverage; item count does not. A completed empty
library is a baseline. For providers that scan discrete acquisition units
(such as Humble, Fanatical, and StoryBundle), an incomplete acquisition must not
permanently prevent incremental updates for independently verified completed
units: those providers may record an acquisition checkpoint (`acquisitionCheckedAt`
plus validated per-unit completion keys) without falsely advancing `fullSyncAt`,
so Quick update skips independently completed units while retrying unresolved,
partial, and newly discovered units. Humble and Fanatical additionally require their saved
purchase-ID / order-fingerprint arrays (empty arrays are valid). Missing/non-array checkpoints
select a full scan. State validation keeps that absence distinct from a real
empty array instead of certifying a completed empty purchase scan. Supplied
malformed identities still fail validation. Invalid persisted database data still fails the existing
integrity checks; automatic acquisition is not a database-repair mechanism.

The worker returns `forceFull` and `scanReason`, along with account-scoped state.
Existing controllers use this decision to call their normal full path. Xbox and
PlayStation also need `forceFull` to commit their complete view in the admitted
mode. Their Quick and Full actions read the same limited view. Epic and Manning
expose one full-view action, so a separate Quick action is not applicable;
Nintendo exposes both Quick update and Full rescan over its complete loaded view;
the generic storage writer's existing merge operations remain compatible.

The Providers page previously disabled Quick update for every missing full
baseline and for old Amazon Games history, even though the overlay could choose
full acquisition. Those launch restrictions are removed. Inactive-account,
running-scan and single-action-provider restrictions remain. Resetting import
history now explains that the next import automatically checks the full library.

## Provider acquisition inventory

All entry files below are under `src/providers/`. Except the two single-action
providers, Quick update requests incremental admission and Full rescan requests
full admission through the shared panel. Provider authentication, permissions,
source-account checks, snapshot validation and atomic saves are unchanged.

| Provider / entry file | Existing normal Quick method | Baseline and first-run behavior | Full behavior / source requirements |
|---|---|---|---|
| Steam / `steam-store-content.js` | Read `rgOwnedApps` and `rgOwnedPackages`; skip saved App IDs, already-checked `packageIds`, and already-checked `communityCheckedAppIds` (zero package, license, and Steam Community requests when unchanged); identify new and unresolved applications and packages | Profile full marker + catalog stopping IDs + optional `packageIds`/`packageAppIds`/`communityCheckedAppIds` in `syncState.applications`; initial Quick selects full; pre-1.5 libraries resolve packages, newly supported types, and (if granted) optional Steam Community delisted games on first Quick update | Complete `rgOwnedApps` + `rgOwnedPackages` (ignoring built-in package `0`), admitting games (0), DLC (4), software (6), video (7), soundtracks (11), and parent-linked expansions (14), optional non-fatal `/account/licenses/` date enrichment, and optional `https://steamcommunity.com/*` delisted-game metadata fallback gated by strict SteamID64 continuity |
| GOG / `gog-content.js` | Newest-first `getFilteredProducts` until a known page plus 1 `/user/data/games` owned-index check; skips saved items, verified `knownPackIds`, and catalog-omitted `unlistedOwnedIds` (zero `api.gog.com` requests when unchanged); retries `unresolvedOwnedIds` | Profile full marker (or `acquisitionCheckedAt`) + catalog IDs + `knownPackIds`/`unlistedOwnedIds`/`unresolvedOwnedIds`; initial Quick selects full; pre-1.5 libraries discover owned DLCs on first Quick update | Every supported visible/hidden `getFilteredProducts` page plus `/user/data/games` cross-check and public credential-free `api.gog.com/products` + `v2/games/<id>` lookup for owned DLCs and unlisted games without duplicating pack wrappers; Full rescan re-evaluates all owned IDs fresh |
| Epic / `epic-content.js` | No separate Quick button; Sync Epic library reads supported listing each time | No incremental cursor; first Sync already full | Same supported owned listing; authenticated Epic session; retain completeness qualifications |
| Amazon Games / `amazon-games-content.js` | Recent three-month claims window | Profile full marker + successful-sync date; initial Quick already full; missing/invalid age or age over 70 days also selects full | All available calendar years; signed-in My Collection; delivery/claim distinctions unchanged |
| Audible / `audible-content.js` | Date-added library discovery until known page; current and previous calendar-year orders, returns and received gifts | Profile full marker + catalog IDs; **previously rejected initial Quick, now runs full** | Complete library and all available history years; signed-in Audible; partial history remains explicitly incomplete |
| Kindle / `kindle-content.js` | Newest pages until a known page | Profile full marker + catalog IDs; initial Quick already full | Supported library pages/categories; signed-in Manage Content; contents discovery is a separate workflow |
| Amazon Video / `amazon-video-content.js` | Recent additions until a saved group | Profile full marker + catalog IDs; initial Quick already full | Wider movie/TV collection with existing purchase-label and completion checks |
| Fandango / `fandango-at-home-content.js` | Recently Purchased View All until known titles | Profile full marker + catalog IDs; initial overlay Quick already full; missing View All grids now use the normal full reader only with both reported totals; resumable navigation retains account/mode | Full movie/TV traversal against reported counts; signed-in library |
| Kobo / `kobo-content.js` | Newest My Books until a known page | Profile full marker + catalog IDs; initial Quick already full | Archive/Audiobooks when exposed; signed-in library; ownership preference stays separate |
| Manning / `manning-content.js` | No separate Quick button; Import Manning ebooks | First import establishes baseline; additive import safeguards apply | Signed-in Manning dashboard; no pagination assumptions |
| Libro.fm / `libro-fm-content.js` | Reads all readable library pages (pagination coverage currently unverified) | Optional host permission; `forceFull` runs full readable-page check and enriches earlier CSV imports when edition identity agrees | Signed-in `libro.fm/user/library` or manual CSV export; earlier records preserved |
| StoryBundle / `purchased-books-content.js` | Skips unambiguous purchases verified completed (`completedPurchaseKeys`, 0 unresolved items); retries unresolved/partial purchases and checks new purchases plus end-of-scan `/users/<id>` index stability | Profile full marker or `acquisitionCheckedAt` + `completedPurchaseKeys` (no capability URLs stored); clean pre-checkpoint libraries with `fullSyncAt` bootstrap from `storyBundleOrigins`; incomplete pre-checkpoint libraries heal on one pass | Every listed purchase page on `/users/<id>` (up to 60), including regular bundles, single-book Newsletter Bonus pages, and same-origin `/books/<id>` lookup for multi-book bonus entries; signed-in account with optional host permission |
| Neon Ichiban / `purchased-books-content.js` | Inspects all owned My Collection pages (alphabetical order) and saves newly added UUIDs without rewriting unchanged records | Profile full marker + catalog IDs; first run or incomplete prior scan forces Full | Complete owned My Collection listing (`cms_public.books.full_title` asc); signed-in account with optional host permission |
| Izneo / `purchased-books-content.js` | Reads newest-first `library-v2` (`order: "order-date"`), skips `/api/web/album/{id}` detail fetches for known IDs, stops paginating early once an all-known page accounts for `totalAlbums` | Profile full marker + catalog IDs; first run or incomplete prior scan forces Full | Every listed album with per-album entitlement verification (`userOwnsAlbum` / `inUserSubscription`); signed-in account with optional host permission |
| Fanatical / `fanatical-content.js` | Read new completed orders; skip saved order fingerprints | Profile full marker + `knownOrderFingerprints`; initial Quick already full; **missing checkpoint now explicitly selects full** | Existing full order projection; signed-in Orders session and scripting permission |
| Humble / `humble-content.js` | Direct `/api/v1` importing paused (legacy API retired) | Existing Humble records and history preserved; use Humble Library companion hand-off for new purchases | No live `/api/v1` requests issued by Galactic Library; parsing/redaction helpers retained for compatibility tests |
| Nintendo / `nintendo-content.js` | Quick update validates every loaded card and avoids rewriting unchanged records | No incremental cursor; both actions inspect the complete loaded non-hidden list | Loaded non-hidden Virtual Game Cards; verified source-account fingerprint; no lifetime-history claim |
| PlayStation / `playstation-content.js` | Reads every page of the active PS4/PS5 Purchased view and saves additively | Profile full marker selects the first commit mode. No network cursor or historical checkpoint | Same active Purchased view and account checks, including a first-page reread. Neither action reads transaction history or legacy console download lists. [Coverage and request counts](../audits/console-integration-2026-10-15/PLAYSTATION_LEGACY_COVERAGE.md) |
| Xbox / `xbox-content.js` | Reads complete web-visible Owned view, additive save | Profile full marker; **initial Quick previously lacked the worker force-full signal, now commits full** | Same complete supported view; verified account/cache scope and readiness; no complete-console-library claim |

All providers previously rejected incremental admission when switching to a new
alternate account. After explicit account-switch confirmation, that target now
receives a full scan automatically. Identity matching is unchanged: a console
fingerprint cannot be silently rebound to another saved profile. Another
account's baseline, catalog IDs or purchase checkpoints are never reused.

## Safety and regression coverage

`tests/provider-scan-mode.js` exercises all providers' first import, completed
and empty baselines, missing baseline, account switch, explicit Full, failed
acquisition status and rejected complete fallback. It verifies actual committed
state and existing manual corrections. Missing/invalid order checkpoints have
additional tests; real worker replies verify console full-mode signaling.
Full-only provider Quick scenarios use the single full action; their lack of
incremental acquisition is intentional, not a simulated optimization.

Packaged importer fixtures click Quick first for applicable provider controllers,
then verify subsequent incremental behavior using the real writer. Dedicated
Audible fixtures verify complete first-import library/history acquisition and
recent-only established updates, including missing historical reconciliation,
partial history, evidence/date retention, subscription and expired access.
Existing account, source-fingerprint, stale-save, atomic-failure, concurrency,
provider pagination and acquisition suites remain required. The Fandango browser
fixture also verifies the pre-acquisition layout fallback, missing totals and
full-reader network failures; no failed acquisition is retried.

A failed acquisition is not retried as Full. Previously saved data/corrections
remain intact. A damaged or foreign library is not silently repaired or cleared;
use the existing backup/recovery path. Provider pages may still legitimately ask
the user to sign in, finish loading, confirm an account switch, or correct an
unreadable/incomplete listing. Those errors are not baseline failures.
