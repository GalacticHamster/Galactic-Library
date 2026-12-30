# Provider Expansion Investigation Guide (GL 1.5+)

This guide defines two repeatable, privacy-safe investigation workflows for upcoming Galactic Library providers:

1. **Bounded live-account investigations** for providers where a maintainer test library is available (**StoryBundle**, **Neon Ichiban**, and **Izneo**).
2. **Public evidence & privacy-safe user diagnostic collection** for providers requested by users where the maintainer does not hold an account (**Audible.fr** / international Audible marketplaces and **Libro.fm**).

## Provider expansion sequence

- **Milestone B:** International Audible and Libro.fm. Live-account validation remains open.
- **Milestone C:** StoryBundle, Neon Ichiban, and Izneo. Basic comics acquisition proceeds independently of the S7/S8 matching and coverage work.
- **Milestone D:** Steam and GOG coverage improvements.
- **Milestone E:** [PlayStation legacy coverage assessment](../audits/console-integration-2026-10-15/PLAYSTATION_LEGACY_COVERAGE.md) and [Duet experiment results](../audits/console-integration-2026-10-15/CONSOLE_ACQUISITION_RECONCILIATION.md#playstation). Legacy acquisition is an accepted no-go for the tested browser path. The active PS4/PS5 Purchased importer remains supported. Inactive PS Plus discovery and larger pages remain deferred.
- **Milestone F — Xbox Consumer Acquisition Feasibility:** Deferred and non-blocking. Investigate, in order, the depth, pagination, native product identifiers and purchase status in Microsoft Order History, public-client eligibility for consumer Collections v7 and orders, the Android library source, and access to Xbox 360 download lists. Preserve the [Duet X1 and X1b experiments and authorization findings](../audits/console-integration-2026-10-15/CONSOLE_ACQUISITION_RECONCILIATION.md#xbox).

Companion maintenance is a separate workstream.

## Strict Privacy & Non-Collection Rules (All Providers)

Never collect, log, persist, or export any of the following during live inspection or user diagnostics:

- Cookies, `Authorization` headers, bearer tokens, session IDs, CSRF tokens, or `localStorage`/`sessionStorage` secrets.
- Account email addresses, real names, billing addresses, payment methods, or raw order/invoice numbers.
- Private download URLs, signed CDN links, redemption keys, or DRM license blobs.
- Unsanitized personal library lists in tracked repository files.

All captured fixtures must use synthetic titles, synthetic IDs, and allowlisted structural fields only.

---

## 1. Bounded Live-Account Investigations (Maintainer Test Libraries)

When authenticating in a disposable validation browser profile, perform all DOM/network inspection, capture sanitization, and fixture creation directly rather than relying on ad-hoc manual HTML/JSON extraction.

### Standard Investigation Procedure

1. Confirm sign-in to the target site in the dedicated validation browser profile.
2. Perform **read-only** observation only: inspect the loaded library page DOM and passive network responses (no write/claim/redemption requests, no broad endpoint probing, no rate-limit loops).
3. Record only structural findings:
   - Exact library URL path(s) and origin(s).
   - Data source: same-origin JSON/GraphQL API vs. SSR HTML vs. SPA hydrated state.
   - Pagination / completeness contract (reported total, page count, cursor, `isLast`, or single-array response).
   - Item identity fields (stable provider ID, ISBN/EAN, slug, series/volume/issue numbers).
   - Ownership / entitlement signals (permanent purchase vs. subscription pass vs. resold/promo/free item).
4. Produce a sanitized synthetic fixture in `tests/` before implementing the provider parser.

Keep the dedicated validation browser and authenticated tabs open between investigations. Use separate disposable profiles for synthetic tests that write extension data. Restrict interactive steps to sign-in or challenge completion, then perform inspection directly. Limit recorded inspection output to the structural summary above, with names and identifier values replaced by synthetic examples in fixtures.

### Provider-Specific Verification Checklists

#### StoryBundle (`storybundle.com`)
- **Establish:** Authenticated account/downloads URL path; whether all purchased bundles appear on one page or require per-bundle subpage fetches.
- **Verify:** Per-book metadata exposed (title, author, bundle name, purchase date, formats such as EPUB/PDF/MOBI, ISBN if any) and pagination behavior for accounts with many bundles.
- **Guard:** Strip all personal download tokens and signed S3/CDN links during inspection.

#### Neon Ichiban (`neonichiban.com`)
- **Establish:** Authenticated web library URL; whether library data loads via JSON/GraphQL XHR/fetch (preferred for passive capture or same-origin read) or DOM.
- **Verify:** Single-issue vs. collected edition vs. manga volume representation; variant cover / Digital Remarque metadata; whether resold items disappear cleanly from active library; pagination completeness.
- **Guard:** Never read or export auth tokens or marketplace wallet/payment details.

#### Izneo (`izneo.com`)
- **Establish:** Authenticated "My Library / Ma bibliothèque" URL and language route handling.
- **Verify:** Exact structural distinction between **purchased albums** (`owned`) and **izneo Pass** subscription reads (`subscription`); series/tome/*Intégrale* numbering; language code; internal album ID and any ISBN/EAN exposure.
- **Guard:** Respect Presumption of Ownership when viewing a purchases-only list; never treat general catalog or Pass browsing pages as owned items.

### Milestone C acquisition evidence

| Provider | Status | Authenticated contract and limits |
|---|---|---|
| StoryBundle | Implemented, live-account validated, and manually accepted | The account purchase index is server-rendered at `/users/{account}`. Rows expose a bundle title, a date where available, and a capability link to an HTML purchase page. The importer visits only those HTML pages (plus public same-origin `/books/{id}` metadata pages when multi-book Newsletter Bonus pages omit inline book titles) and uses the numeric segment of each individual book link as the source identity. It never requests the book download link or saves capability URLs. Live-account validation and manual acceptance in the unpacked extension resolved **95 books across 31/31 completed purchases** (including regular bundles, 20 single-book Newsletter Bonus pages, and 4 multi-book Newsletter Bonus pages via the public `/books/{id}` fallback) with `0` unresolved purchases. Per-purchase completion checkpoints (`completedPurchaseKeys`) allow Quick update to skip independently verified completed purchases (`0` purchase-page fetches when unchanged) while retrying any unresolved or newly added purchases. The scan is bounded to 60 listed purchases and three minutes of traversal, with a final account-index check. It never reconciles absence. |
| Neon Ichiban | Basic acquisition implemented and live-account validated | **My Collection → Items** sends a same-origin GET to `/api/ni/collection/library/books`, with page number, page size and ordering. A two-page collection matched its reported item count without duplicate UUIDs, and repeated acquisition returned the same UUIDs. Positive `owned_editions_count` provides ownership for the returned book UUID. Explicit volume and issue designators, series, creators, public covers, variant identifiers and the presence of a remarqued edition are kept when supplied. There was no positive remarque in the live sample. Separate copies within an edition count and collected contents are not inferred. A missing entry never implies resale or independently confirmed non-ownership. A scan is limited to 100 pages and rechecks the first page before saving. |
| Izneo | Basic acquisition implemented and live-account validated | Second live investigation resolved all earlier blockers. The prior HTTP 400 on direct replay of `POST /{lang}/api/web/library-v2` was caused by omitting the required `"itemType":"albums"` parameter (`{"error":"Unknown item type"}`); the exact native payload paginated cleanly across 53 unique albums (`30 + 23`, matching `totalAlbums: 53` and `GET /fr/api/web/user/purchase/list/0/50` showing 4 orders totaling `19 + 15 + 12 + 7 = 53`). Nuxt bundle inspection confirmed numeric `banner` values (`1–7`, including `4 = Subscription` and `6 = EazyComics`) and `urlAbo` are storefront catalog badges/links, not user entitlements. Authoritative per-album entitlement is exposed by `GET /{lang}/api/web/album/{id}` (`userOwnsAlbum`, `inUserSubscription`, `inUserLibrary`, `onlyRead`, `isFree`), confirmed on sampled `banner: 4`, `banner: 6`, and `banner: null` library albums (`userOwnsAlbum: true`, `inUserSubscription: false`) and negative-control unowned catalog albums (`userOwnsAlbum: false`, `inUserLibrary: false`). Account continuity is verified before and after scanning via `GET /{lang}/api/web/user` (`id` checked in memory only; never persisted). Saves are additive and never reconcile absence. |

The new providers use per-site optional permissions and account-scoped additive saves. Regular backups retain the new records. Preparing for an older version is refused while a library contains a new provider that release cannot read.

---

## 2. Public Evidence & Privacy-Safe User Diagnostics (Audible.fr & Libro.fm)

Because the maintainer may not hold accounts on **Audible.fr** or **Libro.fm**, implementation relies first on public documentation, existing code/research, and synthetic fixtures, followed by minimal privacy-safe structural verification from requesting users.

### Validation Tiers (Tracked Explicitly per Marketplace/Provider)

1. **`infrastructure-only`** — Origin registered in `optional_host_permissions`, marketplace/locale metadata and date/currency parsers implemented and unit-tested; live DOM not yet verified.
2. **`synthetic-validated`** — Parser verified against realistic synthetic HTML/CSV fixtures matching known storefront structure.
3. **`live-account-validated`** — Verified against a real authenticated account (or privacy-safe structural diagnostic report from a real account) confirming selectors, pagination termination, and entitlement markers.

| Acquisition path | Evidence |
|---|---|
| Audible US | Previously live-account validated |
| Audible France | Synthetic marketplace partition, ownership labels, localized dates and purchase evidence. Live selectors, pagination and history labels remain open |
| Other international Audible marketplaces | Infrastructure and locale parsing tested. Authenticated listing and history structure remain open |
| Libro.fm CSV | Publicly documented column layout and synthetic parser, repeated import and reconciliation tests |
| Libro.fm session | Infrastructure and synthetic field/URL probes. Authenticated purchased-library selectors, acquisition order and pagination remain open |

International Audible and Libro.fm listings do not authorize retirement of unseen records. Libro.fm retains the saved record ID when a later scan can identify its edition unambiguously. Conflicting narration, conflicting publication dates or multiple plausible copies leave records separate. CSV import remains available without granting website access. Revoking website access blocks new scans and commits from pages that already loaded the panel.

### Audible.fr — Minimum Remaining Structural Unknowns

`src/providers/audible.js` already uses `location.origin` and structural selectors (`.adbl-library-content-row`, `a[href*="/pd/"]`, ASINs, `.bc-pagination`) for library scanning. The remaining unknowns for `audible.fr` are strictly structural/linguistic:

1. **Library total count element:** Exact French wording/format (e.g., `123 titres` vs. `123 livres audio`).
2. **Plus Catalog removal control:** Exact French button/action label or structural class distinguishing included Plus Catalog titles from purchased titles.
3. **Purchase/refund/gift history:** Column header names (`Titre`, `Acheté`, `Total`, `Options`), view dropdown labels (`Vos commandes`, `Historique des remboursements`, `Cadeaux reçus`), date format (`DD/MM/YYYY` vs. `DD-MM-YYYY`), and empty-refund sentence.

**Privacy-safe collection mechanism:** Reuse GL's existing allowlisted structural diagnostic pattern (`headerShapes`, `navigationShapes`, `countCandidates`, `viewOptions` — counts and fixed enum/shape labels only; **zero** titles, ASINs, order IDs, dates, or account details) exposed through an opt-in "Copy structural diagnostic report" button on the Audible panel once the Audible International parser is wired up.

### Libro.fm — Minimum Remaining Structural Unknowns

Public documentation confirms `https://libro.fm/user/library/export.csv` exports `Audiobook name, Author(s), Narrator(s), Publication date, Purchase date` (omitting ISBNs). The remaining unknowns for automatic session scanning of `https://libro.fm/user/library` are:

1. Whether audiobook links on `libro.fm/user/library` contain 13-digit ISBNs in their URL path (e.g., `/audiobooks/978...`).
2. Pagination mechanism (query parameter `?page=N`, cursor, infinite scroll, or single page).
3. Whether narrators, authors, and purchase dates are present on the library page or only in `export.csv`.

**Privacy-safe collection mechanism:** Requesting users can share either (a) a 2-row synthetic/redacted CSV header+example, or (b) a privacy-safe structural summary (count of audiobook links, whether links match `/audiobooks/\d{13}`, and pagination control type — zero titles, ISBNs, or account info).

---

## 3. Manual Checklist for Native Permission Prompts (Chrome & Firefox)

Automated headless tests cannot click native browser `permissions.request` confirmation dialogs. Run this short 5-minute manual check in both Chrome and Firefox when accepting Milestone B:

1. **Upgrade from 1.4.0:** In a disposable profile, upgrade an installed archived 1.4.0 build to the candidate. Check for permission warnings and verify the existing provider records and account bindings. Local test installs establish functional upgrade compatibility. Store-managed update behavior needs separate evidence.
2. **Deny permission:** Open **Providers → Audible**, select `audible.fr (FR)`, click **Open Audible to import**, and click **Deny / Cancel** in the browser prompt. Confirm a clear non-destructive status message appears and existing library items remain untouched and browsable.
3. **Grant permission + existing open tab:** Open `https://www.audible.fr/library/titles` (or `https://libro.fm/user/library`) in a tab first; then in GL **Providers**, grant the permission on click. Confirm the floating GL panel appears on the already-open tab and persists after browser restart.
4. **Revoke permission:** Click **Revoke site access** on the Audible (`audible.fr`) or Libro.fm card. Confirm the dynamic content script stops injecting on new tabs while all previously imported holdings remain intact in Library.
5. **Libro.fm CSV without permissions:** Without granting `libro.fm` site access, click **Import Libro.fm CSV** and import an official `export.csv`. Confirm audiobooks appear in Library with zero host-permission prompts.

