# Release notes

## 1.5.0

- Adds library imports for StoryBundle, Neon Ichiban and Izneo, with Quick update support.
- Adds international Audible marketplace support and Libro.fm library imports, including an offline CSV option. Audible US was verified with a live account. Audible France and the Libro.fm website importer were exercised with fixtures. Other Audible marketplaces were checked for language and site-access support.
- Finds more owned Steam content, including software, soundtracks and expansions. Optional Steam Community access can recover some delisted games. Quick Update retains previously identified test clients separately from catalog holdings.
- Imports owned GOG add-ons and links them to their base games where available. GOG identifiers missing from the catalog remain separate from named holdings.
- New site access is optional. Enable or revoke it from **Providers**. Opening a provider website does not grant access. Revoking access keeps saved items.
- StoryBundle now shows saved purchase progress even when no Full Rescan date is available. Quick Update skips already completed purchases.
- Imports reflect what each provider exposes through the supported library. They may omit older, delisted or otherwise unavailable purchases.
- Keeps an active provider scan in its current storage when automatic library migration starts at the same time.

## 1.4.0

- **Faster, above all with large libraries:** Every title, account and decision is now stored separately in the browser's built-in database. A change saves only what changed, so an ordinary edit takes about the same short time in a small and in a very large library. Opening, searching, storefront matching, quick updates and purchases still take longer in a larger library, but much less than before. Large imports no longer block the library.
- **Your library moves by itself.** After the update it is copied, compared record by record, and only then used. You can browse meanwhile; changes wait until it has finished. If it cannot move, everything keeps working as before, and Galactic Library says why and what to do. After several failed or interrupted attempts it stops trying by itself; **Move now** stays available. You do not need to restore a backup or scan again.
- **A copy from before the move is kept for 30 days** in this browser. You can save it, use it again or delete it under **Settings → Library storage**. Clear library and account removal include it. A copy that cannot be freed from a removed account at once cannot be used or saved until it is cleaned or deleted.
- **Settings → Library storage (new):** Shows whether everything is in order and helps with a damaged or unreadable library.
- **Large imports appear step by step.** Titles are never marked as removed before the import is complete. Supported background imports can continue after an interruption.
- **Reading:** **Review reading state** opens the selected copy's progress controls directly. When you return to Reading, your order, filters and place in the list are retained.
- **Providers:** Provider cards are now alphabetical by display name. Thanks to Keegan Witt for [PR #3](https://github.com/GalacticHamster/Galactic-Library/pull/3).
- **Going back to an older version:** No older version can open this library directly. **Settings → Backup → Advanced: use an older version of Galactic Library** prepares it for 1.3.1 (recommended), 1.3.0 or 1.2.0. For 1.3.1 and 1.3.0 nothing is left out. Normal backups can still be restored in 1.3.0 and 1.3.1.
- **Slower than before:** Restoring a complete backup takes longer, because every record is saved and compared. In Firefox, large imports and removing an account can take up to about a second longer in small and medium libraries.
- **Compatibility:** Permissions, extension IDs, the backup format and companion connections are unchanged. Works with Humble Library 1.3.0 and Fanatical Library 1.2.0, which need no update. Direct updates from 1.0.7 and later are supported.

## 1.3.1

Finalized as a local recovery version and superseded by 1.4.0 before publication.

- **Libraries with many reading orders or reminder reviews (defect in 1.2.0 and 1.3.0):** Galactic Library saved up to 10,000 reading orders and 500,000 dismissed or snoozed reminders, but accepted only 1,000 and 100,000 when it checked the whole library. The titles in all reading orders together had a similar limit of 100,000. Above these numbers, scans, matching decisions and Export backup stopped with "Too many reading orders", "Reading orders contain too many entries" or "Too many reminder reviews", and the library could stop opening, for example after an update. Both checks now use the same numbers. After updating, such a library opens with everything in it. You do not need to restore a backup, scan again or remove anything.
- **Going back to an older version:** 1.3.0 and earlier cannot open a library above those numbers. **Export for an older version** and **Prepare library for downgrade** now say so and change nothing.
- **Compatibility:** The library format, permissions, extension IDs and companion connections are unchanged. Libraries within the older numbers can still be used with 1.3.0. Works with the same Humble Library and Fanatical Library versions as 1.3.0.

## 1.3.0

- **Library loading after an upgrade (defect in the published 1.1.0 and 1.2.0):** A library that held saved scan receipts could fail to open after an upgrade with "Saved observation information is damaged or does not belong to this library", although nothing was damaged. The one-time upgrade repair now checks those receipts against the library they belong to and completes normally; your records, history, corrections and settings are kept. Receipts that genuinely do not belong to the library are still refused, and pending scan information is never discarded by an upgrade repair.
- **Ownership defaults:** Books in your Kobo, Kindle and Audible libraries now count as Owned unless the store shows otherwise, such as a subscription, loan, rental, sample, refund or expired access. Purchased keys that are temporarily unavailable, or that were revealed before their deadline passed, stay Owned. Keys that expired before they were revealed are shown as expired. Your own corrections always take precedence. More titles can therefore show as Owned after upgrading, in Galactic Library and on storefront pages.
- **Purchase and subscription together:** A title you bought stays Owned even when it is also in a subscription or was rented.
- **More precise storefront matching:** With Humble Library 1.3.0 and Fanatical Library 1.2.0, one storefront item that cannot be checked no longer affects the others, and Fanatical games are also compared by Steam AppID when Fanatical supplies a verified one. Older companion versions keep working as before.
- **Fanatical Steam games:** A Fanatical Steam identifier is used for matching only when Fanatical marks it as an application. Package and unlabelled identifiers are kept but ignored; those games still match by title.
- **Provider details:** Steam updates save developers and publisher, GOG updates save the store page link, and Kindle updates can use a second acquisition date when the first is missing. No additional requests are made.
- **Library stays available:** If saved scan details cannot be verified, or a one-time update cannot be saved (for example because browser storage is full), the library still opens, searches, matches storefront pages and exports backups; changes pause until the problem is resolved, and a notice explains what happened and what to do. A pending update is retried automatically. If the library cannot be opened at all, you can export recovery data.
- **Going back to an older version:** This version saves the library in a newer format that 1.2.0 and earlier cannot open. **Settings → Backup → Advanced: use an older version of Galactic Library** now offers two ways back. **Export for an older version** saves a copy those versions can restore and lists what it leaves out; your library is not changed. **Prepare library for downgrade** converts the library in this browser after checking a saved normal backup and asking for confirmation, so 1.2.0 can be installed over this version with settings and companion links kept. If you change your mind, **Restore full library** brings everything back from that backup, and **Keep using this version** continues without the details that were left out.
- **Known issue:** Connecting accounts manually in Humble Library or Fanatical Library at the same moment as the automatic setup can stop purchase sharing. No purchases are lost. Choose **Repair connection** under Advanced in either extension.
- **Library from a newer version:** Restore backup and Clear library now work when the saved library was written by a newer version that this one cannot read.
- **Recovering a library:** If saved scan details cannot be verified, Restore backup now offers to replace the library with a backup after you confirm. The unverified details are set aside and kept in this browser, and the original library is not changed until the replacement is saved. An interrupted replacement is completed or undone automatically when the extension restarts, and a failed one keeps both your current data and the details set aside by an earlier recovery.
- **Clear library after a recovery:** Clear library now also removes the data set aside by an earlier recovery, which could include the Google Books API key and the installation secret. If that data cannot be removed, Galactic Library says so and Clear library can be used again.
- **Recovery data privacy:** **Export recovery data (not a backup)** never includes the Google Books API key, the installation secret or account identifiers, including copies kept by an interrupted save. It contains only information Galactic Library recognizes; anything else is left out. Restore backup recognizes recovery data and explains that it cannot be restored.
- **Stable record references:** While a one-time update is waiting to be saved, Humble Library and Fanatical Library still receive ownership answers and unaffected reminders, but no record or account references that could change once the update is saved. Backups exported in that state contain the library as last saved.
- **Different console accounts:** When Nintendo, PlayStation or Xbox shows a signed-in account that clearly differs from the saved account, the provider panel now explains that nothing was saved and offers to update the matching saved account, save a separate account, use the saved account for the signed-in account, or cancel. Previously the replace option could not be selected. Missing account information still never blocks an ordinary update.
- **Console account privacy:** Saved console accounts no longer store an unsalted account hash. After the update, each is replaced once by an installation-specific keyed code that is excluded from backups, views and companion messages. Older backups are converted on restore; the first update after restoring a current backup re-establishes the code automatically.
- **Safer Full rescans:** A saved record missing from one complete Full rescan stays saved and owned; it moves to Earlier imports only when the next complete Full rescan also misses it. Quick updates and unfinished scans never move records. A scan missing many saved records at once (at least 5 and a fifth of the account) keeps everything and is reported as incomplete.
- **Automatic retries:** GOG, Epic and Kobo retry a temporarily failed page up to three times, waiting longer each time, before reporting a problem. Sign-in problems are never retried.
- **Purchase sharing:** A manual import running while automatic sharing starts no longer stops sharing with Needs attention; sharing waits and finishes afterwards.
- **Console pages:** If another script on a Nintendo, PlayStation or Xbox page answers GL's request, nothing is saved and the panel asks you to reload.
- **Companion matching evidence:** Storefront answers say explicitly when a match rests on the same validated Steam AppID, so companions no longer need to read explanation text.
- **Kobo:** Removed the obsolete **Ownership preference** control. Library books are now Owned by default; a previously saved preference is kept for backup compatibility and has no effect. Kobo panel and guide text no longer say library presence does not confirm ownership.
- **Upgrade:** The first start after upgrading updates the library format once (schema 14). Direct upgrades from 1.0.7, 1.1.0 and 1.2.0 keep titles, purchases, history, corrections, preferences, reminders, saved accounts and companion pairing. Permissions and extension IDs are unchanged. Export a backup first if you might return to an earlier version, which cannot open the updated library or its backups.
- **Compatibility:** Works with Humble Library 1.2.2 and Fanatical Library 1.1.1 as well as Humble Library 1.3.0 and Fanatical Library 1.2.0. The extensions can be updated in any order.

## 1.2.0

- **Restart idempotence (defect in 1.1.0):** After a Chrome service-worker restart, a companion purchase import treated every unchanged saved record as changed and rewrote it, because Chrome returns stored objects with sorted keys and records were compared as serialized text. Unchanged imports after a restart now report every record as unchanged and save nothing. Re-importing the same purchase evidence file after a restart no longer adds a duplicate proposal. Genuine changes are still detected. Firefox was not affected.
- **Title and name normalization:** Trademark, service-mark, registered and copyright symbols no longer change a title (`DOOM™` now matches `Doom`). Surname particles such as `Le`, `van` and `de` are part of the surname when comparing author names. Dotted game initialisms followed by a colon, comma, dash or bracket match their undotted form (`S.T.A.L.K.E.R.: Shadow of Chernobyl`). The shared matching policy is versioned (`2026-12-19.1`) and checked for parity with Humble Library and Fanatical Library.
- **Steam AppIDs:** Steam and Fanatical copies of a game that share a Steam AppID are recognized as the same product, including after a rename. Different AppIDs on same-titled games keep the records separate. Storefront lookups (MATCH_ITEMS v1) do not carry AppIDs, so badges still match games by title.
- **Contradicting metadata:** Release years, developers, directors, narrators, translators, abridgement and collected issue sets that contradict each other mark a match Possible instead of Owned. Missing values are neutral. A shared ISBN, ASIN or AppID overrides release-date differences, and two differing saved copies do not make an offer ambiguous. Current providers supply only some of this metadata (Kindle dates and collected issues, Audible narrators, optional Google Books dates), and MATCH_ITEMS v1 requests carry none of it, so the effect today is mainly on Library grouping.
- **MATCH_ITEMS v1 contract:** Only documented request fields reach the matcher; other keys are ignored as before.
- **Upgrade:** The first start after upgrading revalidates the library once and updates derived normalized titles. Titles, purchases, corrections, preferences, reminders, account associations, pairing and backups are unchanged. No storage schema, backup format, protocol or permission changes.
- **Compatibility:** Works with finalized Humble Library 1.2.1, Humble Library 1.2.2 candidate 1 and finalized Fanatical Library 1.1.0. Direct upgrades from Galactic Library 1.0.7 and 1.1.0 were validated with the installed packages in Chrome and Firefox.
- **Benchmark:** `scripts/benchmark-identity.mjs` (report-only, 538 cases) gains a `current` mode limited to data providers store today and the validated v1 request path. See [matching policy](docs/architecture/matching-policy.md#identity-benchmark).

## 1.1.0

- **Performance foundations (Phase 1A):** Replaced clamped `setTimeout` cooperative yielding with `MessageChannel`-backed scheduling (`src/lib/cooperative-work.js`) to eliminate background timer clamping while preserving responsiveness and cancellation; added a bounded two-generation title/key normalization cache (`src/lib/normalization-cache.js`); and persisted committed database validation certificates across service-worker and browser restarts in a dedicated `galactic-library-certificates` IndexedDB store (`src/lib/validation-certificate.js`), eliminating redundant full-database startup revalidation while preserving strict cryptographic integrity checks.
- **Storage correctness and unified writer coordination (Phase 1B):** Unified auxiliary purchase-sync (`galacticPurchaseSync`) and database mutations under a single backend-agnostic `storageWriter.runExclusive` coordination contract so concurrent provider/companion syncs, preference updates, restores, and resets cannot race or overwrite newer commits; eliminated redundant second full-database validation passes on certified mutation paths with differential equivalence verification and automatic fallback on external storage changes or pending receipts; and hardened certificate invalidation and IndexedDB reconnection recovery.
- **Large-library IPC, chunked backup restore, and chunked read/export (Phase 1C):** Implemented UTF-8 byte-bounded chunked worker-side backup restoration (`beginBackupRestore` / `appendBackupRestoreChunk` / `validateBackupRestore` / `commitBackupRestore` / `abortBackupRestore`) with sender-context token isolation, stale-digest guards, and atomic commit; switched 14 Options UI mutations to compact delta responses (`src/lib/mutation-delta.js`, < 1 KiB typical response) while preserving full-database legacy compatibility; and added bounded chunked reads (`beginChunkedRead` / `readChunkedSlice` / `closeChunkedRead`) for `getCommittedLibraryView` and backup export so 50k–100k libraries (83+ MiB JSON, exceeding Chrome's 64 MiB single-message limit) restore, open in Options, search, mutate, and export cleanly in both Chrome and Firefox with every runtime message under 5 MiB.
- **Maintenance and documentation:** Updated remaining "Humble Comic Library" reminder copy to "Humble Library" and reconciled provider sync documentation. Works with finalized Humble Library 1.2.1 and Fanatical Library 1.1.0 with no protocol, storage schema, backup format, or permission changes.

## 1.0.8

- **Provider parity across all 15 providers:** The Library (`#provider-filter`) and Contents (`#contents-provider`) dropdowns now derive directly from the authoritative 15-provider list so unimported providers such as Manning remain visible and shared Library/Contents filters no longer reset. Replaced the hard-coded provider label map in Contents with the shared label helper, derived sync URLs from the authoritative provider site registry, expanded the local performance diagnostic allowlist and observation overlay cap to all 15 providers, and added explicit domain host allowlists for console `detailUrl` validation.
- **Retired Humble `/api/v1` containment:** Paused direct Humble importing in Galactic Library because Humble retired its legacy `/api/v1` purchase API. Existing saved Humble records, history, and corrections are preserved; overlay, card, modal, and documentation copy direct users to the Humble Library companion hand-off. Pure parsing, redaction, and injectable-fetch helpers remain only for compatibility tests and are unreachable from production paths.
- **Fandango ownership context:** Distinguished verified `My Movies` / `My TV Shows` collection context from ambiguous storefront cards so unlabelled standalone cards default to `unknown` instead of `owned`, while preserving verified library ownership, rental/negation checks, existing records, and user overrides.
- **Shared Fanatical engine sync & handshake parity:** Synchronized the shared Fanatical acquisition engine to `fanatical-v1-7b885e18f335a7c6` (matching Fanatical Library 1.1.0), resolved the external `PING` `appVersion` dynamically from the runtime manifest, reconciled `MATCHING_PHILOSOPHY.md` across all three repositories, and added `docs/development/provider-integration-checklist.md` plus automated parity tests.
- Works with finalized Humble Library 1.2.1 and Fanatical Library 1.1.0 with no protocol, storage schema, or permission changes.

## 1.0.7

- Import downloadable Manning ebooks from your signed-in Manning dashboard. Imported records provide ebook ownership evidence without assuming ownership of print or liveBook-only access.
- Provider reads have request deadlines. Humble retries transient responses with bounded backoff and stops scheduling orders when rate limiting persists. Verified purchases remain eligible to save and unresolved purchases remain eligible to retry.
- Options opens automatically on first install. Updates leave your current tabs alone.
- Backup restore checks file size before reading and accepts backups up to 200 MiB.

## 1.0.6

- Fanatical purchase scans save the verified products of a purchase that also contains a part the scan cannot read, such as an unrecognized product type, a bundle missing from the order details or a malformed promotional item. Each saved product needs its own product ID and a bundle or pick-and-mix selection confirmed by the order list. The purchase stays in the retry list and is never recorded as checked; a later scan that reads every part replaces the provisional purchase counts with exact ones instead of adding copies. Promotional gifts are never imported as owned, and nothing is matched by title alone.
- Fanatical scan summaries say when items from a partly readable purchase were saved. Scan reports add a count-only `compatibility.components` section, and a `parent-missing` report says how many order-list items are promotional and whether a promotional item in the order details has an ID. Earlier reports remain valid.
- No bundle or other container inside a Fanatical purchase is all-or-nothing. In a bundle of ten products with one malformed product, the nine are imported and the tenth stays unresolved until a later scan reads it. A list of products under another name next to a bundle's contents, such as tiers or a selection pool, is never imported as owned and keeps the bundle incomplete. The Fanatical sync state records which purchased bundles remain incomplete, and scan reports count fully, partly and not verified bundles.
- A product with too many purchase occurrences no longer blocks other products from being saved. Galactic Library preserves its saved history and retries the affected purchase without marking the scan complete.
- Shared Fanatical acquisition revision fanatical-v1-33817701c47cf9bd, used by Fanatical Library and Galactic Library. Purchase sharing with Fanatical Library carries the products a partly readable purchase saved, never its unresolved parts; the sharing protocol is unchanged.

## 1.0.5

- Works with Humble Library 1.1.3 and Fanatical Library 1.0.6, which also make sure a purchase change saved during a sync reaches Galactic Library in that sync. Galactic Library 1.0.5 also works with Humble Library 1.1.2 and Fanatical Library 1.0.5; the purchase-sharing protocol is unchanged.
- Pairing with Humble Library or Fanatical Library no longer stops for good when saved purchases change while the two extensions are connecting. Galactic Library connects the same two accounts again with current data, on its own or when you choose Sync now; a change in which accounts exist still asks for a decision.
- Checking an interrupted sync with Humble Library no longer fails because of saved Humble records that cannot be shared; those records stay saved and are left out of the check, as they are from sharing.
- Dotted game acronyms match the same game without dots, as in Humble Library and Fanatical Library: a saved FEAR 2 shows as owned for F.E.A.R. 2. Sequel numbers, subtitles, editions and remaster wording still decide, and books and software are unaffected.
- A media correction made in Humble Library, for example from book to game, now updates the matching Humble purchase in Galactic Library on the next sync. Previously only a first classification of an unknown title arrived and later corrections were skipped. Only the purchase or Library entitlement with the same ID changes: same-title purchases, other accounts and other stores are untouched, and the purchase count stays the same. A purchase you linked, separated or reviewed contents for in Galactic Library keeps its Galactic Library classification. Ownership corrections are kept. Fanatical records are unchanged.
- The shared Fanatical acquisition engine (pinned revision fanatical-v1-928fb95d4e5b70a4, the revision Fanatical Library 1.0.6 uses) can read order details in bounded batches for Fanatical Library's resumable Full scans. Galactic Library's own Fanatical scans do not use batches and are unchanged.
- The Humble sharing limitation for older purchases without product IDs no longer refers to the retired Import new purchases action.
- With Humble Library 1.1.3, automatic pairing works when Humble Library has a saved purchase that cannot be represented for sharing; that record is left out and counted, as for Fanatical Library. Unsafe optional store links are dropped without withholding the purchase. Installed GL+HB (--humble-records) and GL+FAN (--fanatical-media) checks cover Chrome and Firefox.
- Fanatical purchase scans import a purchase whose free promotional gift is renamed in the order details only when the gift keeps the same item ID as in the order list; the gift is never counted as owned. Scan reports say whether the unmatched order-list item carried an ID and whether a promotional item shares it.
- With Fanatical Library 1.0.6, automatic pairing works when Fanatical Library has saved comics, Unclassified or Video items, or a record that cannot be shared. Previously the companion's account could not be read, so the connection report showed both accounts as absent with a generic failure.

## 1.0.4

- Galactic Library remembers whether each provider panel is minimized and whether its help is open. Preferences carry across reloads and tabs on the same provider.
- Chrome provider pages now save these choices through the extension. A saved minimized panel opens directly in its compact state without flashing the expanded panel.

## 1.0.3 — Fanatical purchase scanning

- Fanatical purchase scans in Galactic Library now handle promotional items in purchases the same way as Fanatical Library 1.0.5, and keep its expanded diagnostics for incomplete imports. Purchase admission and coverage checks are unchanged.
- Works with Humble Library 1.1.1, including purchases synced from the Humble Library. The purchase-sync protocol is unchanged, so Humble Library 1.1.1 also works with Galactic Library 1.0.2.

## 1.0.2 — automatic local sharing

- Automatically pair the sole saved provider account on each side, including populated libraries; retain relationships over sharing OFF/ON. Preserve valid historical Humble key dates and isolate malformed optional observations. Correct sharing checkbox alignment and actionable connection diagnostics.

- Discover official Galactic Hamster companions automatically and share supported saved purchases locally by default. Upgrade legacy setup states without treating them as explicit opt-outs; remember the new sharing setting across restart and library restore.
- Preserve verified account mappings, additive purchase/history merges and save-time authorization. Ambiguous populated accounts still need a one-time account decision in Advanced.
- Keep standalone imports and reminders available without GL; share supported additional HB reminders through the mapped account without duplicate native reminders. No key values or provider credentials are shared.

## 1.0.1 — Release candidate

- Coordinate purchase-specific Fanatical reminder reviews with standalone FAN through existing consented purchase sync. Preserve local reviews across evidence refreshes and native/companion provenance reconciliation; older peers omit unsupported reviews.

- Show dated unrevealed-key observations for supported Fanatical Steam purchases in reminders, with consented companion sharing and no key-value reads or reveal actions. Quick checks new purchases; Full refreshes older observations.

- Import authenticated standalone game selections with empty bundle arrays, as rendered by Fanatical's order UI. Keep exact order/product identities, purchase provenance, duplicate occurrences and conservative history coverage.

- Prioritize precise Fanatical detail validation failures within bounded diagnostic reports, without changing product admission. Style the shared Humble/Fanatical importer-recovery notice consistently with the provider panels.

- Recover sparse completed Fanatical summaries through identity-checked order details, preserving parent evidence and requiring fully validated nonempty products. Quick rechecks these details; failed recovery retains earlier purchases and unverified listing coverage remains conservative.

- Extend shared Fanatical diagnostics with bounded structural observations for rejected bundle containers; purchase admission and conservative coverage checks remain unchanged.

- Accept identical Fanatical purchase summaries whose JSON field order differs, while retaining conflict checks for changed values and product multiplicity. Export bounded compatibility counters without purchase details; unknown statuses and malformed orders remain retryable and cannot authorize reconciliation.

- Preserve independently verified purchases during supported partial imports across Humble, Fanatical, GOG, Epic, Amazon Games, Amazon Video, Kindle, Audible, Kobo and Fandango. Earlier records and manual corrections remain protected; unresolved work can be retried without claiming complete coverage.
- Keep provider-specific Quick updates incremental where supported, with clearer recovery guidance. Nintendo refreshes avoid unnecessary unchanged catalog saves and show capture progress.
- Treat equivalent Epic product observations as duplicates rather than incomplete scans, retain warnings for conflicting records, and avoid full-catalog persistence on unchanged scans. Omitted Epic records are retained rather than treated as revoked purchases.
- Let Kindle library updates start while unrelated Contents initialization is pending, acknowledge clicks immediately and use concise successful Quick update messages. Existing acquisition limits and account/save protections remain unchanged.
- Restore Fandango Quick early stopping after a known tile finishes loading its title. Genuine unreadable cards and incomplete scans still remain protected; aggregate import diagnostics are available through the existing scan report.
- Improve provider progress, waiting states and privacy-preserving failure reports, including Fanatical page-script errors and Steam applications that still need usable title/type information.

Prepared locally for review; not submitted or published. No new permissions or storage/companion protocol version changes. These changes are measured against published 1.0.0; companion transport semantics remain unchanged.

## 1.0.0 ? Local release candidate

- Bring supported game, software, book, audiobook, movie and TV libraries together in one browser-local catalog.
- Search compact or detailed views while retaining account copies, purchase provenance, access evidence, contents reviews and manual corrections.
- Use optional Humble Library and Fanatical Library companions for conservative ownership checks and explicitly authorized saved-purchase synchronization.
- A default saved account keeps routine imports simple; additional accounts remain separate and available through account management.
- Optional Open Library and Google Books lookups improve book information. Firefox asks for optional data permissions before sending bibliographic information or a configured Google API key; permission can be declined or revoked without losing the library.

### Supported scopes

Kobo presence alone can remain ownership unconfirmed. Audible Full rescan attempts all offered purchase/refund/gift years; a provider error for a historical year can leave that scope unchecked. Quick update checks recent history only. Epic has one complete Sync action and does not classify every possible license subtype. Xbox captures the current web-visible Owned catalog; PlayStation covers the supported active PS4/PS5 listing. Nintendo imports the current non-hidden Virtual Game Cards view and retains earlier records. Console quick checks may inspect their full supported view; provider-specific Quick Update is not a claim to reconcile all historical changes.

Prepared locally; not yet published. No provider account service, cloud library or developer analytics is required.
