# PlayStation legacy acquisition coverage

Milestone E, 2026-12-29. Runtime baseline `e96d078`.

The [Duet follow-up](CONSOLE_ACQUISITION_RECONCILIATION.md#playstation) supplies the later authenticated platform-filter results and closes the legacy acquisition decision. It also records the deferred PS Plus and page-size opportunities.

## Decision

**NO-GO for adding legacy acquisition on the verified evidence.** The current PlayStation importer continues to cover the active PS4/PS5 Purchased listing. Sony documents ways to view transaction records and console download lists. A browser source that supplies stable acquisition identities and usable current entitlement evidence for legacy products remains unverified. No importer, schema, permissions, account binding, or reconciliation behavior changed.

## Current acquisition contract

- The importer uses the normal signed-in Purchased page. It observes the page's current `getProfileOracle` and `getPurchasedGameList` operations. The subsequent reads run in the page's browser session. The source account is verified before and after acquisition and before the worker's profile-bound commit. The worker stores a keyed binding. Page views and backups omit its identifying values.
- Both actions read active PS4/PS5 rows, in activation-date order, in pages of up to 24. GL validates the requested offsets, rejects duplicate composite identities, requires `pageInfo.isLast`, and rereads the first page to detect changing results. There is no independent advertised total in GL's coverage proof. An empty listing without an explicit zero total cannot be admitted as a full snapshot. A failed or inconsistent traversal leaves earlier records available.
- Both **Quick Update** and **Full Rescan** acquire the complete supported view. The network path uses *P* listing pages, one first-page reread and four profile reads, for *P* + 5 importer requests. This excludes the site's normal startup traffic. Quick Update can use a different storage admission path, but it has no network checkpoint. No separate historical traversal runs during either action.
- A holding uses `productId`, `titleId` and platform as its composite native identity. The parser retains the title and optional concept and edition metadata. All rows project as games. It does not derive purchase dates from activation order, or infer DLC, bundle contents, cross-buy relationships, regional aliases or other platforms from a shared title or concept. A product may have multiple legitimate title rows.
- An active Purchased row with explicit non-subscription evidence admits Owned. Recognized subscription markings yield subscription access, and trial or inconclusive access evidence stays unconfirmed. Missing acquisition dates, prices or receipts do not block this classification. Sony distinguishes purchases made at a Plus discount from monthly Plus claims and catalog access, which can expire. There was no new evidence separating monthly claims from rotating catalog access inside GL's projection, or identifying permanent promotions by price alone. An explicit refund or revocation would require a verified link to the affected entitlement. Absence never archives or downgrades a saved PlayStation record. [PlayStation Plus cancellation](https://www.playstation.com/en-us/support/subscriptions/cancel-playstation-plus/) and [PlayStation Plus usage terms](https://www.playstation.com/en-us/legal/ps-plus-usage-terms/).

Implementation references are the [page capture](../../../src/providers/playstation-capture.js), [console parser](../../../src/providers/console-library.js), [import controller](../../../src/providers/playstation-content.js), [snapshot validator](../../../src/providers/provider-snapshot.js), and [storage writer](../../../src/background/storage-writer.js).

## First-party sources and boundaries

| Source | What it can establish | Import decision |
| --- | --- | --- |
| [PlayStation Purchased](https://library.playstation.com/recently-purchased) | Account-bound active PS4/PS5 game rows with stable native identities and terminal paging. | Continue the current additive importer. Missing modern products, inactive content and lifetime ownership require independent evidence. |
| [Sony web Account Management and Transaction History](https://www.playstation.com/en-us/support/store/check-ps-store-transaction-subscription-service/) | Sony documents selectable date ranges and a transaction detail view. Two years is the initial display range. Retention, older platform coverage, pagination, line-item identifiers, refunds, grants and linkage to present entitlements require authenticated evidence. | A transaction can support historical acquisition or a date if it has a trustworthy item link. Wallet funding, order totals, a zero charge or a display name alone cannot establish ownership. |
| [PS3 Transaction Management](https://manuals.playstation.net/document/en/ps3/current/store/purchasehistory.html), [PS Vita Store history](https://manuals.playstation.net/document/en/psvita/store/history.html) and [PSP Download List](https://www.playstation.com/en-us/support/important-notice/) | First-party console surfaces for earlier downloaded content and services. Sony says redownloads of previous purchases will remain available for the foreseeable future after the announced PS3/Vita storefront closures. [Sony closure announcement](https://blog.playstation.com/2026/07/01/an-update-on-playstation-store-for-ps3-and-ps-vita/). | The documented device access does not establish an equivalent browser-session route. PS3, Vita, PSP and legacy PS1/PS2 Classics are outside the verified web importer. A modern Classics edition can qualify on its own evidence in the existing listing. |
| [PS4/PS5 Service List](https://www.playstation.com/en-us/support/store/check-ps-store-transaction-subscription-service/) | Account-applied products such as season passes and currency can appear even if there is nothing to download. | No supported browser acquisition path was established for legacy DLC or expansion entitlements. Do not infer them from a base title. |
| [Public PlayStation Store](https://store.playstation.com/) and official product descriptions | Product metadata where Sony still publishes it. | A matching native identifier could enrich authenticated evidence. Listing presence, listing disappearance, trophies, play history, or installs cannot establish ownership. Delisted SKUs, old editions, bundles, cross-buy grants and missing product metadata remain unresolved without an authoritative identity or explicit relationship. |

The historical investigations located older GraphQL hashes and desktop or mobile client paths. The modern importer discovers current query metadata from the native web view. Historic hashes and different platform filters do not establish a current, authorized legacy source. No historical endpoint was probed with guessed requests. [Initial feasibility investigation](PLAYSTATION_INTEGRATION_AUDIT.md).

## Permission and follow-up gates

The existing `https://library.playstation.com/*` content script works from the native page and its observed requests to `https://web.np.playstation.com`. Sony's public Account Management link reached `https://id.sonyentertainmentnetwork.com` in the validation browser. That origin is outside the current PlayStation content script. An optional grant for account pages would expose a new privacy boundary and currently has no verified acquisition benefit. Verify where transaction content is actually served and establish the identity bridge before proposing any grant. Keep payment fields, credentials, raw order references and unrelated account data outside any future projection.

The minimum evidence to reopen legacy acquisition is one first-party authenticated row carrying a stable regional product or entitlement ID and explicit acquisition eligibility for a known legacy item. Also verify account affinity, a repeated read, safe pagination, and how a refund or time-limited access appears. If that succeeds, add a separate additive historical scan. Checkpoint only verified complete units, retry unresolved units, retain independent verified additions, and leave ordinary modern Quick Updates independent of old transaction ranges. A missing public title or metadata record is a metadata gap, not proof against an independently verified entitlement.

## Live and synthetic validation

The [October live record](PLAYSTATION_NINTENDO_WEB_VALIDATION.md) reports a production Full Rescan of 60 title rows and 59 products, with all 60 added. On December 29, the signed-in Chrome validation tab ran the production page capture and parser through identification, acquisition and verification twice, following the sequences used by Full and Quick. No extension import was committed in the live validation browser. Timings cover account and listing reads and parsing. They exclude page startup, the worker lease and local persistence.

| Live measure | Full acquisition | Quick acquisition |
| --- | ---: | ---: |
| Title rows / products | 60 / 59 | 60 / 59 |
| PS4 / PS5 rows | 58 / 2 | 58 / 2 |
| Product type and access | 60 games, 60 Owned | 60 games, 60 Owned |
| Listing pages / end evidence | 3 / explicit terminal marker | 3 / explicit terminal marker |
| Listing GETs / account GETs | 4 / 4 | 4 / 4 |
| Acquisition elapsed | 2.827 s | 2.024 s |
| Rows with a projected edition, concept ID or acquisition date | 0 for each field | 0 for each field |

The live runs returned the same 60 composite IDs. Neither returned acquisitions beyond PS4/PS5. The aggregate agrees with the earlier accepted record. The present contents of the owner's GL database and any modern holdings absent from the source or database were not independently compared. Delisted, edition-specific and other historical coverage cannot be derived from matching totals.

The signed-in Account Management page offered Transaction History and opened its native route. The bounded visit and one reload yielded no visible transaction rows, date controls or identified transaction response. As a result, an older date range, line-item identifiers and any overlap with the active Purchased list could not be validated. The observation does not establish that Sony has no older records. No console access, token extraction, new host grant or provider-side change was needed for the checks completed.

Installed synthetic PlayStation checks in Chrome and Firefox confirmed three-page Full and Quick traversal, eight requests per action, account switch rejection, retention after a smaller rescan, stable record references, the committed keyed binding, redacted page and backup views, and backup round-trip. Full source coverage was 2,102 core tests, 485 contents tests and 1,294 passing module tests with four marked TODO. The standalone console and parity subset passed 45 tests. Installed provider parity passed four checks per browser. Upgrade from the archived 1.4.0 packages passed seven checks per browser. Chrome and Firefox packaging checks each validated 285 runtime files.

The wider packaged UI fixture stopped at its missing Reading details assertion in both browsers. The wider packaged importer fixture stopped at its generic `succeeded` assertion for Libro.fm in both browsers. The current Libro.fm writer intentionally reports limited coverage. The older offline performance audit stops at its fixed 26-mode expectation against the current 35 cases. These failures occurred with the Milestone D runtime and remain outside this PlayStation change. They prevent claiming a clean broader release battery.

For manual acceptance, open the signed-in PlayStation Purchased page and let its titles finish loading. Run **Full rescan**, then **Quick update** on the same page. Compare the checked title and distinct product counts, confirm both complete for the supported listing, and check that previously saved items and ownership corrections remain in the library. A discrepancy can be investigated from aggregate counts and the affected coverage scope without exporting a private purchase list.
