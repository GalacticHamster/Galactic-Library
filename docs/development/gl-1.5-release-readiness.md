# Galactic Library 1.5.0 — Release-Readiness Report

**Branch & baseline:** `feat/gl15-provider-expansion-foundations` (built on finalized GL 1.4.0 `v1.4.0`).  
**Companion baselines (unchanged):** Humble Library 1.3.0 (`v1.3.0`), Fanatical Library 1.2.1 (`v1.2.1`).  
**Status:** Release-readiness preparation complete (no version bump, release archive, tag, push, or store submission performed).

---

## 1. Final Proposed GL 1.5.0 Scope

GL 1.5.0 is the **provider expansion and acquisition coverage release**, incorporating:

- **Milestone A — Optional provider host permissions & i18n foundations:** 15 explicit `optional_host_permissions` origins (`manifest.json`), zero new mandatory host permissions or install-time permission escalations, dynamic content-script registration/revocation (`src/lib/optional-provider-hosts.js`), and shared marketplace/locale parsing (`src/lib/provider-i18n.js`).
- **Milestone B — Audible International & Libro.fm:** Marketplace-aware Audible support across all 11 marketplaces (prioritizing `audible.fr`) with marketplace isolation; Libro.fm authenticated session importer plus zero-permission local `export.csv` import (`src/providers/libro-fm.js`, `src/lib/libro-fm-csv.js`).
- **Milestone C — StoryBundle, Neon Ichiban, and Izneo:** Additive importers, Quick Import parity, local brand icons, and post-login navigation continuation (`src/background/provider-navigation.js`); StoryBundle resolves all 95 books across 31/31 purchases including multi-book Newsletter Bonus pages via public `/books/{id}` fallback and per-purchase completion checkpoints.
- **Milestone D — Steam & GOG coverage improvements:**
  - **Steam:** Owned package resolution (`rgOwnedPackages`, allowing built-in package `0`), expanded media types (software `6`, video `7`, soundtracks `11`, parent-linked expansions `14`), non-fatal `/account/licenses/` date enrichment, and opt-in first-party Steam Community fallback (`https://steamcommunity.com/*`, verified SteamID64 continuity, zero repeat requests on unchanged Quick Update).
  - **GOG:** `/user/data/games` cross-check and credential-free `api.gog.com` catalog lookup recovering owned DLCs (linked to parent games) and unlisted games without duplicating packs, distinguishing `knownPackIds` from `unlistedOwnedIds` with zero `api.gog.com` calls on unchanged Quick Update.
- **Milestone E — PlayStation legacy coverage assessment:** Live variant investigation accepted as no-go for legacy PS3/Vita/PSP on the tested browser path; active PS4/PS5 Purchased importer retained and verified.
- **Consolidation & stability fixes:** Migration active-scan lease race fix (`d0547cb`), full installed Chrome/Firefox provider expansion parity (`5bd8a06`), and updated privacy/user documentation (`PRIVACY.md`, `README.md`, `gl-1.5-provider-acceptance.md`).
- **Explicitly deferred out of GL 1.5.0:** S7/S8 media identity (assigned to GL 1.6.0), Milestone F Xbox consumer feasibility (non-blocking), companion maintenance `PS-1`/`PS-2`/`PS-3` + accessible badge palette (separate coordinated GL/HB/FAN maintenance workstream).

---

## 2. Outstanding Manual Acceptance Checklist

Run these remaining interactive checks before authorizing the GL 1.5.0 version bump and release packaging:

1. **Native browser permission prompts (Chrome & Firefox, disposable profiles):** Follow [provider-expansion-investigation-guide.md §3](provider-expansion-investigation-guide.md#3-manual-checklist-for-native-permission-prompts-chrome--firefox):
   - Upgrade from archived 1.4.0 build and confirm zero new mandatory permission warnings and intact saved data.
   - Deny optional site access on `audible.fr` (and/or Steam Community) and verify clear non-destructive feedback.
   - Grant optional site access with an already-open provider tab and verify panel injection and persistence across browser restart.
   - Revoke optional site access and verify future scans stop while saved records remain intact.
   - Import a Libro.fm `export.csv` without granting any website permission.
2. **Steam & GOG UI workflow acceptance (normal unpacked extension, after backing up your library):**
   - **Steam:** Run Full Rescan and unchanged Quick Update without optional Steam Community access, then grant optional Steam Community access from **Providers → Steam** and run Quick Update + Full Rescan. Confirm delisted games are recovered, auxiliary test clients stay separate from catalog media, earlier dates and manual corrections remain intact, and unchanged Quick Update issues zero redundant Community fetches.
   - **GOG:** Run Full Rescan and unchanged Quick Update. Confirm owned DLCs appear linked to their parent games, packs are not duplicated, unlisted/unresolved IDs remain separate from named holdings, and manual corrections survive.

---

## 3. Store Compliance Findings & Required Actions

### Verified Chrome Web Store Policy Requirement
- Official Chrome Web Store program policies ([Privacy Policies](https://developer.chrome.com/docs/webstore/program-policies/privacy-policies), [Fill out the privacy fields](https://developer.chrome.com/docs/webstore/fill-out-privacy-fields/), [User Data FAQ](https://developer.chrome.com/docs/webstore/user-data-faq/)) and the December 2026 CWS rollout enforce a **mandatory, publicly accessible HTTPS privacy-policy URL for every extension submission and update starting January 2027**, even when declaring *"I do not collect any user data"*. Broken links, login walls, or mismatches between manifest permissions, dashboard declarations, and hosted policy text cause automatic review rejection.

### Audit Across GL, HB, and FAN

| Item | Galactic Library (GL) | Humble Library (HB) | Fanatical Library (FAN) |
|---|---|---|---|
| **Repository `LICENSE` & `package.json`** | GNU GPL v3 / `GPL-3.0-or-later` | GNU GPL v3 / `GPL-3.0-or-later` | GNU GPL v3 / `GPL-3.0-or-later` |
| **AMO listed license (observed)** | `GPL v3.0 only` (**mismatch**) | `GPL v3.0 only` (**mismatch**) | `GPL v3.0 only` (**mismatch**) |
| **`PRIVACY.md` accuracy** | Updated in this branch (`PRIVACY.md`) to cover Steam packages/licenses/Community fallback, GOG public catalog lookup, Audible International, Libro.fm, StoryBundle, Neon Ichiban, and Izneo. | Accurate for HB 1.3.0 (updated Dec 22, 2026). | Accurate for FAN 1.2.1 (dated Dec 13, 2026; practices unchanged). |
| **`README.md` store links** | Missing CWS & AMO links (providers list updated in this branch). | Missing CWS & AMO links. | Missing CWS & AMO links. |
| **AMO support URL** | Missing on AMO (`homepage` set, `support URL` blank). | Set on AMO. | Set on AMO. |
| **CWS privacy-policy URL** | Must be populated before any Jan 2027+ submission. | Must be populated before any Jan 2027+ submission. | Must be populated before any Jan 2027+ submission. |

### Exact Maintainer Actions (Store Consoles & Companion Repos)

*No live store listings, external policy hosts, or HB/FAN files were modified during this audit.*

1. **Public HTTPS privacy-policy URL (CWS Developer Dashboard — GL, HB, FAN):**
   - Ensure each extension's public `PRIVACY.md` (or a dedicated public HTTPS page on the project website) is reachable without login and returns HTTP 200 HTML.
   - In **Chrome Web Store Developer Dashboard → Package → Privacy practices**, enter that HTTPS URL for **GL**, **HB**, and **FAN**, and confirm the permission justifications cover GL's 15 `optional_host_permissions` origins (explicitly noting user-initiated opt-in and local-only storage).
2. **Firefox Add-ons (AMO Developer Hub — GL, HB, FAN):**
   - Under **Manage Status & Versions / Edit Product Page**, change the license from `GNU General Public License v3.0 only` to **`GNU General Public License v3.0 or later`** (`GPL-3.0-or-later`) for all three extensions.
   - For **Galactic Library**, set the **Support URL** (e.g., to the public GitHub issues/support page) to match HB and FAN.
   - Leave AMO contributions unconfigured until separately approved.
3. **HB & FAN repository follow-ups (for their next authorized commits):**
   - Add official Chrome Web Store and Firefox Add-ons listing links to `HB/README.md` and `Fanatical/README.md` (and `GL/README.md` once authorized).
   - No `HB/PRIVACY.md` or `Fanatical/PRIVACY.md` data-practice rewrites are required unless new functionality changes data handling.

---

## 4. Accurate Provider Validation Limitations

Document these exact validation tiers in GL 1.5.0 release documentation:

- **Live-account validated & manually accepted:** StoryBundle (95 books, 31/31 purchases), Neon Ichiban, Izneo (53 albums), Audible US, and previously shipped GL 1.4.0 providers.
- **Live-account read-only validated (maintainer UI acceptance pending):** Steam (1,002 holdings without optional Community access; 1,010 holdings with optional Community access recovering 8 delisted base games; 82 hidden/delisted/promotional DLCs remain preserved as owned-ID evidence only) and GOG (263 holdings including 8 linked DLCs; 160 catalog-omitted IDs tracked in `unlistedOwnedIds`).
- **Accepted no-go (legacy scope):** PlayStation legacy PS3/Vita/PSP on the tested browser operation; active PS4/PS5 Purchased importer remains supported and verified.
- **Synthetic-validated only (live-account validation open):** Audible France (`audible.fr`) and Libro.fm website session scanning, plus Libro.fm `export.csv` (verified against documented CSV layout and synthetic fixtures).
- **Infrastructure-tested only (live-account validation open):** Other international Audible marketplaces (`.co.uk`, `.de`, `.ca`, `.com.au`, `.co.jp`, `.it`, `.es`, `.in`, `.com.br`).
- **Deferred / non-blocking:** Xbox consumer acquisition feasibility (Milestone F); shipped `play.xbox.com` web Owned importer remains unchanged.

---

## 5. Proposed User-Facing Release Notes (GL 1.5.0)

> **Galactic Library 1.5.0**
>
> **New providers and international Audible support**
>
> - **Audible International:** Connect your Audible library across 11 regional marketplaces (including Audible.fr, Audible.co.uk, Audible.de, and more), with each marketplace kept separate so your existing US library stays untouched. *(Note: international Audible marketplaces are newly added and have been tested against synthetic fixtures; please report any regional layout quirks.)*
> - **Libro.fm:** Import your DRM-free audiobooks directly from your signed-in Libro.fm library, or import an official Libro.fm `export.csv` file locally without granting any website access.
> - **StoryBundle:** Import your purchased ebook bundles and Newsletter Bonus books, with Quick Update automatically skipping purchases you have already imported.
> - **Neon Ichiban & Izneo:** Import your digital comics, manga, and European *bandes dessinées* libraries with Quick Update support and clear separation of purchased titles from subscription access.
>
> **Better Steam and GOG coverage**
>
> - **Steam:** Now discovers games owned through Steam packages, imports owned software, videos, soundtracks, and expansions, and enriches acquisition dates from your Steam licenses page. You can also turn on optional **Steam Community** access in **Providers → Steam** to recover delisted Steam games that are no longer listed on the Steam Store.
> - **GOG:** Now finds owned DLCs and unlisted games from your GOG account and links DLCs to their base games without creating duplicate bundle entries.
>
> **Optional permissions — no surprise prompts on update**
>
> - Galactic Library 1.5.0 requires **no new permissions** when you update. Access to new providers, international Audible marketplaces, and Steam Community is strictly optional: you are only asked when you choose to enable a site, and you can revoke access anytime from **Providers** without losing saved items.
>
> **Reliability improvements**
>
> - Fixed a rare startup race where an import started during automatic storage migration could lose its active scan state.
> - Improved direct library navigation and post-login return handling for StoryBundle and Izneo.
>
> Your library stays local in your browser with no account or cloud service required. We recommend exporting a backup before updating.

---

## 6. Versioning & Release Packaging Plan (Pending Authorization)

When manual acceptance is complete and release packaging is separately authorized:

1. Bump `version` from `1.4.0` to `1.5.0` in `manifest.json`, `package.json`, and any version-specific tests/docs.
2. Run the full verification battery (`npm test`, module/Contents suites, Chrome & Firefox installed browser checks, `npm run check:repository`, and 1.4.0 → 1.5.0 upgrade checks).
3. Generate reproducible Chrome and Firefox release candidates (`node scripts/package-release.mjs` and `--firefox`), verify byte-reproducibility and SHA-256 checksums, and preserve all archived 1.4.0 and earlier packages.
4. Fast-forward `master`, create annotated tag `v1.5.0`, and promote accepted archives to `dist/` only after final sign-off.

---

## 7. Remaining Research Inventory Gaps

Audit of all 11 unavailable research package references (`#3, #4, #11, #14, #24, #25, #26, #27, #29, #30, #34`) established (see [gl-1.5-roadmap-reconciliation.md §2](gl-1.5-roadmap-reconciliation.md#2-complete-duet-research-backlog-reconciliation)):

- **Recommended to recover before relevant future milestones:**
  - **#27 — Cross-platform local data portability** *(high relevance before Streaming Backup v2 or cross-device portability)*.
  - **#24 — Galactic Hamster low-cost software distribution infrastructure** *(moderate relevance before website/privacy-policy hosting or optional S11 catalog packs)*.
  - **#29 — Software supply-chain security** *(moderate relevance before signed S11 data packs or automated release pipelines)*.
- **Not GL-technical / superseded (no recovery needed for GL engineering):** `#3` (superseded by `market-opportunity-research`), `#4` (HB/FAN archival companion), `#11` (Crypto Canon incentives), `#14` (proof of personhood), `#25` (indie marketing), `#26` (monetization, superseded), `#30` (adjacent product discovery), and `#34` (P2P messaging).

---

## 8. Confirmed GL 1.6.0 S7 / S8 Implementation Sequence

- **Phase 1 — S7 (Typed Relations & Enhanced Identity):**
  - Sequential first phase using additive `userData` extensions and `LOOKUP_KEYS_VERSION = 2` (preserving existing record identities, computing automatic typed relations on demand, persisting manual decisions).
  - Remaining S3 platform identifiers (`steamPackageId`, `gogProductId`, `epicOfferId`) strictly namespaced: a shared `steamPackageId` must **never** automatically equate two different constituent games as the same product; distinguish product identity from package membership, redemption links, and component relationships.
  - Include BD/manga normalization (`Tome`, `Intégrale`, `Hors-série`), Neon Ichiban variant/remarque handling, cross-format (`book`↔`audiobook`) candidate generation, cross-language work linking, and actionable explanations for `Possible` matches.
  - Preserve practical ownership policy (missing metadata stays neutral; no systematic downgrading of reasonable `Owned` matches or `Possible` fatigue). Validate against **G4** plus expanded realistic held-out fixtures, separately measuring false-negative and unnecessary-downgrade regressions.
- **Phase 2 — S8 (Generalized Unit-Based Coverage Beyond Comics):**
  - Builds on S7's typed edges to generalize `contents.js` and `MATCH_ITEMS` v2 `contents[]` to `app`/`game`/`book`/`season`/`episode` unit sets with honest count-based `Partial` display (`contentsComplete` required for `full`).
  - Run 50k–100k Chrome/Firefox benchmarks before introducing any dedicated derived `units` store.
  - Design S8's typed companion coverage response to support future Stage 1 local surplus discovery without later protocol redesign. Validate against **G5** and 1.4.0/1.5.0 upgrade & downgrade safety.

---

## 9. Separate Companion Maintenance & Future Provider Roadmap

- **Coordinated Companion Maintenance Workstream (GL + HB + FAN, separate from GL 1.5/1.6):**
  - Fix `PS-1`, `PS-2`, and `PS-3` in shared `purchase-sync.js` with mixed-version Chrome/Firefox verification.
  - Add an optional accessible/colour-blind badge palette while preserving clear text and non-colour distinctions between ownership states.
- **Stage 1 Local Surplus Key Discovery (planned after S8):**
  - Strictly local inside HB/FAN paired with GL's S8 typed coverage response — zero centralized service, zero network discovery, zero key custody, and zero additional key-string storage.
  - Explicitly distinguish *potential surplus* from *verified safe-to-give-away or transferable keys* (ownership elsewhere alone never establishes transferability or redistribution permission).
- **Provisional Deferred Provider Investigation Order:**
  1. **Xbox — Microsoft Order History** depth, stable identity, and purchase evidence feasibility *(independently schedulable and non-blocking; not gated on S7/S8; retain unverified consumer Collections v7 authorization question separately)*.
  2. **Kindle International.**
  3. **Google Play Books** (OAuth or Takeout acquisition).
  4. **itch.io** (OAuth PKCE).
  5. **Remaining deferred providers** (Apple Books/TV privacy export, Battle.net, YouTube/Google TV).
