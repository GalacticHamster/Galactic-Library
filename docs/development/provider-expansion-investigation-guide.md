# Provider Expansion Investigation Guide (GL 1.5+)

This guide defines two repeatable, privacy-safe investigation workflows for upcoming Galactic Library providers:

1. **Agent-driven bounded live-account investigations** for providers where a maintainer test library is available (**StoryBundle**, **Neon Ichiban**, and **Izneo**).
2. **Public evidence & privacy-safe user diagnostic collection** for providers requested by users where the maintainer does not hold an account (**Audible.fr** / international Audible marketplaces and **Libro.fm**).

## Strict Privacy & Non-Collection Rules (All Providers)

Never collect, log, persist, or export any of the following during live inspection or user diagnostics:

- Cookies, `Authorization` headers, bearer tokens, session IDs, CSRF tokens, or `localStorage`/`sessionStorage` secrets.
- Account email addresses, real names, billing addresses, payment methods, or raw order/invoice numbers.
- Private download URLs, signed CDN links, redemption keys, or DRM license blobs.
- Unsanitized personal library lists in tracked repository files.

All captured fixtures must use synthetic titles, synthetic IDs, and allowlisted structural fields only.

---

## 1. Bounded Live-Account Investigations (Maintainer Test Libraries)

When the maintainer authenticates in a disposable validation browser profile, the agent performs all DOM/network inspection, capture sanitization, and fixture creation directly (no manual HTML/JSON extraction by the user).

### Standard Agent Procedure

1. Confirm the user has signed in to the target site in the validation browser profile.
2. Perform **read-only** observation only: inspect the loaded library page DOM and passive network responses (no write/claim/redemption requests, no broad endpoint probing, no rate-limit loops).
3. Record only structural findings:
   - Exact library URL path(s) and origin(s).
   - Data source: same-origin JSON/GraphQL API vs. SSR HTML vs. SPA hydrated state.
   - Pagination / completeness contract (reported total, page count, cursor, `isLast`, or single-array response).
   - Item identity fields (stable provider ID, ISBN/EAN, slug, series/volume/issue numbers).
   - Ownership / entitlement signals (permanent purchase vs. subscription pass vs. resold/promo/free item).
4. Produce a sanitized synthetic fixture in `tests/` before implementing the provider parser.

### Provider-Specific Verification Checklists

#### StoryBundle (`storybundle.com`)
- **Establish:** Authenticated account/downloads URL path; whether all purchased bundles appear on one page or require per-bundle subpage fetches.
- **Verify:** Per-book metadata exposed (title, author, bundle name, purchase date, formats such as EPUB/PDF/MOBI, ISBN if any) and pagination behavior for accounts with many bundles.
- **Guard:** Strip all personal download tokens and signed S3/CDN links during inspection.

#### Neon Ichiban (`neonichiban.com`)
- **Establish:** Authenticated web library URL; whether library data loads via JSON/GraphQL XHR/fetch (preferred for passive capture or same-origin read) or DOM.
- **Verify:** Single-issue vs. collected edition vs. manga volume representation; variant cover / Digital Remarque metadata; whether resold items disappear cleanly from active library; pagination completeness.
- **Guard:** Never read or export auth tokens or marketplace wallet/payment details.

#### Izneo (`izneo.com` — provisional confirmation for French *Valérian* library)
- **Establish:** Confirm platform identity and authenticated "My Library / Ma bibliothèque" URL.
- **Verify:** Exact structural distinction between **purchased albums** (`owned`) and **izneo Pass** subscription reads (`subscription`); series/tome/*Intégrale* numbering; language code; internal album ID and any ISBN/EAN exposure.
- **Guard:** Respect Presumption of Ownership when viewing a purchases-only list; never treat general catalog or Pass browsing pages as owned items.

---

## 2. Public Evidence & Privacy-Safe User Diagnostics (Audible.fr & Libro.fm)

Because the maintainer may not hold accounts on **Audible.fr** or **Libro.fm**, implementation relies first on public documentation, existing code/research, and synthetic fixtures, followed by minimal privacy-safe structural verification from requesting users.

### Validation Tiers (Tracked Explicitly per Marketplace/Provider)

1. **`infrastructure-only`** — Origin registered in `optional_host_permissions`, marketplace/locale metadata and date/currency parsers implemented and unit-tested; live DOM not yet verified.
2. **`synthetic-validated`** — Parser verified against realistic synthetic HTML/CSV fixtures matching known storefront structure.
3. **`live-account-validated`** — Verified against a real authenticated account (or privacy-safe structural diagnostic report from a real account) confirming selectors, pagination termination, and entitlement markers.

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

1. **Upgrade from 1.4.0:** Load the Milestone B build over an existing 1.4.0 profile. Confirm **zero** permission-escalation warnings appear and all 15 existing providers remain functional.
2. **Deny permission:** Open **Providers → Audible**, select `audible.fr (FR)`, click **Open Audible to import**, and click **Deny / Cancel** in the browser prompt. Confirm a clear non-destructive status message appears and existing library items remain untouched and browsable.
3. **Grant permission + existing open tab:** Open `https://www.audible.fr/library/titles` (or `https://libro.fm/user/library`) in a tab first; then in GL **Providers**, grant the permission on click. Confirm the floating GL panel appears on the already-open tab and persists after browser restart.
4. **Revoke permission:** Click **Revoke site access** on the Audible (`audible.fr`) or Libro.fm card. Confirm the dynamic content script stops injecting on new tabs while all previously imported holdings remain intact in Library.
5. **Libro.fm CSV without permissions:** Without granting `libro.fm` site access, click **Import Libro.fm CSV** and import an official `export.csv`. Confirm audiobooks appear in Library with zero host-permission prompts.

