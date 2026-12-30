# Galactic Library 1.5.0 — Release-Readiness Report

**Branch & baseline:** `feat/gl15-provider-expansion-foundations` (built on finalized GL 1.4.0 `v1.4.0`).  
**Companion baselines (unchanged):** Humble Library 1.3.0 (`v1.3.0`), Fanatical Library 1.2.1 (`v1.2.1`).  
**Status:** Versioned 1.5.0 release candidate. Implementation and maintainer manual acceptance are complete at the validation levels below.

---

## 1. Final Proposed GL 1.5.0 Scope

GL 1.5.0 is the **provider expansion and acquisition coverage release**, incorporating:

- **Milestone A — Optional provider host permissions & i18n foundations:** 15 explicit `optional_host_permissions` origins (`manifest.json`), zero new mandatory host permissions or install-time permission escalations, dynamic content-script registration/revocation (`src/lib/optional-provider-hosts.js`), and shared marketplace/locale parsing (`src/lib/provider-i18n.js`).
- **Milestone B — Audible International & Libro.fm:** Marketplace-aware Audible support across all 11 marketplaces (prioritizing `audible.fr`) with marketplace isolation; Libro.fm authenticated session importer plus zero-permission local `export.csv` import (`src/providers/libro-fm.js`, `src/lib/libro-fm-csv.js`).
- **Milestone C — StoryBundle, Neon Ichiban, and Izneo:** Additive importers, Quick Import parity, local brand icons, and post-login navigation continuation (`src/background/provider-navigation.js`); StoryBundle resolves all 95 books across 31/31 purchases including multi-book Newsletter Bonus pages via public `/books/{id}` fallback and per-purchase completion checkpoints.
- **Milestone D — Steam & GOG coverage improvements:**
  - **Steam:** Owned package resolution (`rgOwnedPackages`, allowing built-in package `0`), expanded media types (software `6`, video `7`, soundtracks `11`, parent-linked expansions `14`), non-fatal `/account/licenses/` date enrichment, and opt-in first-party Steam Community fallback (`https://steamcommunity.com/*`, verified SteamID64 continuity, zero repeat requests on unchanged Quick Update).
  - **GOG:** `/user/data/games` cross-check and credential-free `api.gog.com` lookup recovering owned DLCs linked to parent games. Unlisted IDs are tracked separately from packs and titled holdings. An unchanged Quick Update makes zero `api.gog.com` calls.
- **Milestone E — PlayStation legacy coverage assessment:** Live variant investigation accepted as no-go for legacy PS3/Vita/PSP on the tested browser path; active PS4/PS5 Purchased importer retained and verified.
- **Consolidation & stability fixes:** Migration active-scan lease race fix (`d0547cb`), full installed Chrome/Firefox provider expansion parity (`5bd8a06`), and updated privacy/user documentation (`PRIVACY.md`, `README.md`, `gl-1.5-provider-acceptance.md`).
- **Explicitly deferred out of GL 1.5.0:** S7/S8 media identity (assigned to GL 1.6.0), Milestone F Xbox consumer feasibility (non-blocking), companion maintenance `PS-1`/`PS-2`/`PS-3` + accessible badge palette (separate coordinated GL/HB/FAN maintenance workstream).

---

## 2. Completed Manual Acceptance

- **Steam:** The maintainer accepted Full Rescan and unchanged Quick Update in the permanent unpacked Chrome extension. Both showed 634 games, 372 add-ons, three software titles, one video and 1,010 holdings, with 135 unidentified applications, four separately classified applications and one add-on without a saved parent. Both reported zero new or updated catalog records. Full Rescan recovered the eight delisted games through Steam Community, and Quick Update retained the recovered holdings and auxiliary classifications.
- **Optional site access:** Installed Chrome and Firefox passed native grant and denial, revocation, existing-tab hiding and re-enable. Opening the provider website while access was off left it off. Worker checks also reject submissions from a previously injected importer once access is revoked.
- **StoryBundle:** The Providers card reflects the actual saved checkpoint even when a Full Rescan date is unavailable. The live read-only replay using the maintainer's checkpoint skipped 31 completed purchases and performed one final stability request, with zero purchase or book-detail requests.

All three manual-acceptance defects were corrected in `47542d3`. The [provider acceptance record](gl-1.5-provider-acceptance.md) describes the evidence.

---

## 3. Store Compliance Findings & Required Actions

### Verified Chrome Web Store Policy Requirement
- Chrome has announced a four-week transition after the January 2027 dashboard rollout. After that period, a valid privacy policy URL and completed data disclosure are mandatory for submissions and updates, including extensions whose developers report no collection. Prepare the public HTTPS policy and disclosures before submission. See the [rollout announcement](https://developer.chrome.com/blog/cws-updates-dec-2026) and [privacy dashboard guidance](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy).

### Audit Across GL, HB, and FAN

| Item | Galactic Library (GL) | Humble Library (HB) | Fanatical Library (FAN) |
|---|---|---|---|
| **Repository `LICENSE` & `package.json`** | GNU GPL v3 / `GPL-3.0-or-later` | GNU GPL v3 / `GPL-3.0-or-later` | GNU GPL v3 / `GPL-3.0-or-later` |
| **AMO listed license (observed)** | `GPL v3.0 only` (**mismatch**) | `GPL v3.0 only` (**mismatch**) | `GPL v3.0 only` (**mismatch**) |
| **`PRIVACY.md` accuracy** | Updated in this branch (`PRIVACY.md`) to cover Steam packages/licenses/Community fallback, GOG public catalog lookup, Audible International, Libro.fm, StoryBundle, Neon Ichiban, and Izneo. | Accurate for HB 1.3.0 (updated Dec 22, 2026). | Accurate for FAN 1.2.1 (dated Dec 13, 2026; practices unchanged). |
| **`README.md` store links** | Missing CWS & AMO links (providers list updated in this branch). | Missing CWS & AMO links. | Missing CWS & AMO links. |
| **AMO support URL** | Missing on AMO (`homepage` set, `support URL` blank). | Set on AMO. | Set on AMO. |
| **CWS privacy-policy URL** | [Public policy](https://github.com/GalacticHamster/Galactic-Library/blob/master/PRIVACY.md) | [Public policy](https://github.com/GalacticHamster/Humble-Comic-Library/blob/master/PRIVACY.md) | [Public policy](https://github.com/GalacticHamster/Fanatical-Comic-Library/blob/master/PRIVACY.md) |

### Exact Maintainer Actions (Store Consoles & Companion Repos)

*No live store listings, external policy hosts, or HB/FAN files were modified during this audit.*

1. **Public HTTPS privacy-policy URL (CWS Developer Dashboard — GL, HB, FAN):**
   - The three linked GitHub policies are public. Make the updated GL 1.5.0 policy available at the GL URL before submission. Verify that the page displays the updated text when signed out.
   - In **Chrome Web Store Developer Dashboard → Privacy practices**, verify each policy URL and its corresponding data disclosure. For GL, explain that the ten additional Audible marketplaces and four book/comic sites read the selected authenticated library when the user enables that site. Steam Community is a separate fetch-only permission for identifying certain delisted games on the same signed-in Steam account. The imported data stays in the browser, subject to the exports and user-initiated requests described in the policy. Libro.fm CSV import requires no site permission.
2. **Firefox Add-ons (AMO Developer Hub — GL, HB, FAN):**
   - Under **Manage Status & Versions / Edit Product Page**, change the license from `GNU General Public License v3.0 only` to **`GNU General Public License v3.0 or later`** (`GPL-3.0-or-later`) for all three extensions.
   - For **Galactic Library**, set the **Support URL** to the [public issue tracker](https://github.com/GalacticHamster/Galactic-Library/issues). The existing HB and FAN support URLs already point to their public repositories.
   - Leave AMO contributions unconfigured until separately approved.
3. **HB & FAN repository follow-ups (for their next authorized commits):**
   - Add official Chrome Web Store and Firefox Add-ons listing links to `HB/README.md` and `Fanatical/README.md` (and `GL/README.md` once authorized).
   - No `HB/PRIVACY.md` or `Fanatical/PRIVACY.md` data-practice rewrites are required unless new functionality changes data handling.

---

## 4. Accurate Provider Validation Limitations

Document these exact validation tiers in GL 1.5.0 release documentation:

- **Live-account validated & manually accepted:** StoryBundle (95 books, 31/31 purchases), Neon Ichiban, Izneo (53 albums), Audible US, and previously shipped GL 1.4.0 providers.
- **Maintainer-accepted Full and Quick workflows:** Steam recorded 1,010 holdings after Steam Community recovered eight delisted games (seven added, one updated). GOG recorded 255 games and eight add-ons linked to four parent games, with zero new items on the unchanged Quick Update. GOG preserves catalog-omitted IDs as separate inventory evidence.
- **Accepted no-go (legacy scope):** PlayStation legacy PS3/Vita/PSP on the tested browser operation; active PS4/PS5 Purchased importer remains supported and verified.
- **Synthetic-validated acquisition:** Audible France and Libro.fm website scanning. The maintainer's Audible France session redirects to Audible US, and no Libro.fm account was available. Libro.fm's offline `export.csv` importer was verified using the documented CSV layout and fixtures.
- **Infrastructure-tested only (live-account validation open):** Other international Audible marketplaces (`.co.uk`, `.de`, `.ca`, `.com.au`, `.co.jp`, `.it`, `.es`, `.in`, `.com.br`).
- **Deferred / non-blocking:** Xbox consumer acquisition feasibility (Milestone F); shipped `play.xbox.com` web Owned importer remains unchanged.

---

## 5. Store Release Notes

> **Galactic Library 1.5.0**
>
> **New providers and international Audible support**
>
> - **Audible International:** Choose your marketplace and keep its imports separate from your Audible US library. Audible US was tested with a live account, Audible France with simulated library data, and the other international marketplaces with locale and site-access checks. Live international imports remain unverified.
> - **Libro.fm:** Import audiobooks from your signed-in Libro.fm library or from an official `export.csv` file. CSV import works offline. The website importer was tested with synthetic data.
> - **StoryBundle:** Import your purchased ebook bundles and Newsletter Bonus books, with Quick Update automatically skipping purchases you have already imported.
> - **Neon Ichiban & Izneo:** Import your digital comics, manga, and European *bandes dessinées* libraries with Quick Update support and clear separation of purchased titles from subscription access.
>
> **Better Steam and GOG coverage**
>
> - **Steam:** Now discovers games owned through Steam packages, imports owned software, videos, soundtracks, and expansions, and enriches acquisition dates from your Steam licenses page. You can also turn on optional **Steam Community** access in **Providers → Steam** to recover delisted Steam games that are no longer listed on the Steam Store.
> - **GOG:** Now finds owned DLCs and links them to their base games without creating duplicate bundle entries. GL also tracks owned IDs that are missing from the GOG catalog. These IDs remain separate from named holdings.
>
> **Optional site access**
>
> - Galactic Library 1.5.0 adds **no mandatory permissions**. Enable or revoke optional site access from **Providers**. Revoking access keeps your saved items. Imports reflect the libraries exposed by each provider and can omit older, delisted or otherwise unavailable purchases.
>
> **Reliability improvements**
>
> - Fixed a rare startup race where an import started during automatic storage migration could lose its active scan state.
> - Improved direct library navigation and post-login return handling for StoryBundle and Izneo.
>
> Your library stays local in your browser with no account or cloud service required. We recommend exporting a backup before updating.

---

## 6. Versioning and Packaging

The candidate is version 1.5.0. The repository has no npm lockfile. The versioned Chrome and Firefox ZIPs and their checksums live in `dist/` alongside the earlier archives. Store promotion follows separate maintainer approval.

| Store | Exact upload file | Bytes | SHA-256 |
|---|---|---:|---|
| Chrome Web Store | `dist/GalacticLibrary-1.5.0.zip` | 3,567,120 | `2f532fd8c347892a1c4cee35866f25cccb6f2016fd793a44b85a0022d3781c7b` |
| Firefox Add-ons | `dist/GalacticLibrary-1.5.0-firefox.zip` | 3,567,778 | `8497d88e627d464983be4b09b3b1b2ff661deaa8403c4a7a3a5851a8c2319722` |

Both archives contain 285 runtime files. Two independent builds per browser matched the saved ZIP byte for byte. All files other than the browser-specific manifest match across Chrome and Firefox. Compared with the archived 1.4.0 manifests, mandatory permissions, host permissions, static content-script matches, identities and Firefox data disclosures are unchanged. The candidate adds 15 explicitly listed optional host origins.

The same-identity upgrade from the archived 1.4.0 packages passed seven checks in each browser against the exact 1.5.0 candidates. It preserved saved accounts, purchase evidence, media and ownership corrections, reminder reviews, and the companion relationship. Restart and restores from both versions passed. Chrome also restored the same backup into a separate unpacked installation identity.

Companion tests used the published HB 1.3.0 and FAN 1.2.1 release archives. In Chrome and Firefox both companions sent negotiated `MATCH_ITEMS` v2 and sent v1 when the fixture advertised a v1-only receiver. The installed GL worker matched [Steam AppID 620 (Portal 2)](https://store.steampowered.com/app/620/Portal_2/) using structured identity evidence. The conflicting-ID and title-only controls did not carry that evidence.

Automatic purchase sharing preserved both established companion relationship IDs and account IDs across the GL upgrade. New purchases, opt-out, restart and re-enable passed with the installed companions. The six purchase-handoff modules in the published archives agree with the candidate in both browsers after line-ending normalization. The simultaneous manual and automatic setup control reproduced the known PS-1 setup-attention error against 1.4.0 before upgrade. The PS-1 and PS-3 module controls remain marked TODO for the separate coordinated companion maintenance.

| Candidate verification | Chrome | Firefox |
|---|---:|---:|
| Packaged Options UI | 68 | 68 |
| Packaged importers | 146 | 146 |
| Fresh installed provider parity | 5 | 5 |
| Permission lifecycle and acquisition card checks | 6 | 6 |
| Same-identity upgrade from 1.4.0 | 7 | 7 |
| Steam, GOG/Epic, PlayStation and Audible recovery | 29 | 29 |
| IndexedDB adapter | 13 | 13 |
| Storage lifecycle and migration | 30 | 30 |
| Storage interruption and quota | 4 | 4 |
| Interrupted browser moves | 1 | 1 |
| Storage operations and fault isolation | 32 | 32 |
| Installed personal changes and background operations | 16 | 16 |
| Installed import jobs and concurrent reads | 5 | 5 |
| Reading, backup and large-library limits | 22 | 22 |
| Panel state | 24 | 24 |
| Library settings and recovery UI | 24 | 24 |
| Downgrade, backup and re-upgrade | 12 | 12 |
| Installed tab icons | 8 | 8 |
| Companion matching and protocol controls | 4 | 4 |
| Established companion sharing through upgrade | 15 | 15 |

Source verification passed 2,102 core checks and 485 Contents checks. The module suite recorded 1,295 passes, zero failures, zero skips and four existing TODO cases. The Chrome power-loss suite passed ten checks. Its deliberate no-flush control detected nine failures. Firefox's native metadata permission and private-window suites passed eight checks each, and the installed Firefox GL/HB/FAN scenario passed 61 checks, including reminder isolation and recovery after a lost companion account identity.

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
