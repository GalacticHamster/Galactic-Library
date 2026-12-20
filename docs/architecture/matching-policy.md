# Storefront ownership matching policy

The companions and Galactic Library use the same presentation and author rules and mirrored decision fixtures. Identity and access are separate: a matching borrowed, temporary, historical or unknown-access record cannot prove permanent ownership.

[MATCHING_PHILOSOPHY.md](../../MATCHING_PHILOSOPHY.md) is the authoritative product contract. Revision discovery uses shared structural and semantic rules: numeric/compositional English ordinals, revision labels, version/edition markers and complete-base-title qualifiers remain Possible across unfamiliar syntax. Discovery never supplies exact identity. Conflicting revision wording also prevents a shared ISBN from bypassing an edition warning. Format-only presentation normalization remains supported. See [the implementation and regression report](../audits/qualifier-matching-2026-10-03.md).

| Evidence | Result |
| --- | --- |
| Equal full titles after ordinary punctuation, whitespace, ampersand, explicit volume numeral and book-format normalization; no known conflict | Owned locally, or Owned elsewhere for a permanent external record |
| Same title; author, ISBN, language or edition metadata missing on either side | Missing information is neutral |
| Duplicate compatible purchase observations | Owned; duplicate rows alone are not ambiguity |
| Same title and compatible author; stored ISBN editions differ but the offer supplies no ISBN | Owned; do not invent a contradiction with an absent offered identifier |
| Both sides supply disjoint validated ISBNs, different editions or different languages | Possible, with the actual library title and evidence |
| Article change (`Room` / `The Room`), accent change, general Roman wording, typo or missing subtitle | Possible, not title-only ownership proof |
| Author initials, omitted middle names or ambiguous name order | Possible without independent edition proof; a shared validated edition identifier can resolve compatible name variants. An arbitrary shared surname proves nothing |
| Explicit surname-comma-given order or recognized trailing creator-role decoration | Normalize the same person's name; other identity checks still apply |
| Known writer roles and a mixed author/artist list | Compare writers when explicitly supplied; a shared artist cannot conceal different writers |
| Different known authors, runs or numbered works | Separate works; do not infer ownership or title-based candidates |
| Conflicting series text but otherwise matching title | Possible; series wording may need review |
| Preview/sample/excerpt versus full product | Possible even with a shared ISBN |
| Owned copy explicitly includes `(plus extra content)` and the base is offered | Owned; the reverse remains Possible |
| Local match absent and configured Galactic Library check fails | Check incomplete; this item may already be owned |

ISBN comparisons validate checksums, normalize equivalent ISBN-10/13 values and accept any shared ISBN in the returned list. Strong identifiers may establish renamed titles but cannot override known identity/access conflicts. Known contradictory Fanatical product-ID metadata is surfaced as Possible rather than silently accepted.

A successful exact title or identifier takes precedence over additional related candidates. Both `4001 A.D.` and `4001 A.D.: Beyond New Japan` can be independently owned; comparing only one against the other remains Possible.

Automatic Galactic Library canonical grouping uses narrow title identity. Older inferred groups cannot transfer ownership to another title merely through group membership. Explicit reviewed Same edition aliases remain supported, subject to known conflicts and manual work/edition barriers. Enrichment and record grouping can require stronger evidence than a storefront comparison; full-title ownership does not automatically approve enrichment.

Confirmed collected contents still require compatible known run and language. Missing scope retains Possible coverage, including HB's legacy issue-to-collection bridge. Named `component` entries additionally require the actual stored review owner's parent scope and compatible media; unscoped HB/FAN requests cannot establish Owned through component-name equality. Names stay literal, while numbered units retain cross-collection coverage. See [contents identity boundaries](contents-evidence.md). HB's same-bundle volume/subtitle bridge requires equal full bundle names after removing only the storefront site suffix; a shared bundle-name prefix is insufficient.

New means no match found in the libraries successfully checked. Check incomplete means local checking found no match and central checking could not finish. Existing local Owned, Possible or Partial evidence survives a central failure, and retrying fills only unresolved checks. Incomplete checks are excluded from confirmed-new values and default purchase suggestions.

Regression coverage lives in `tests/common-matching-cases.json` and the shipped matcher tests. GL additionally checks that the shared policy code and fixtures remain identical across adjacent checkouts (ignoring source line endings).

Possible discovery also compares explicit book/volume structure for distinctive multiword series names. Equal volumes, or a bare series title on one side, can warn about overlap despite a parenthesized publication run, store formats, omitted subtitle, or edition wording. Different explicit volumes/runs and independently different subtitles are rejected by this rule. The structured comparison is review-only: it never supplies full-title equality, canonical identity or contents coverage. Existing author/run/unit conflicts still apply.

Optional leading The/A/An is presentation-equivalent only for book titles with an explicit whole-volume label and a distinctive series (two meaningful words, or one meaningful word of at least eight characters; generic labels are excluded). The remainder of the full title stays literal. Short/generic or unnumbered article variants, including Room/The Room, remain review-only. Title-derived series comparisons use this same bounded presentation rule; explicit metadata conflicts and original purchase/access evidence remain authoritative.

## Media identity rules (Galactic Library 1.2.0)

The shared policy block is versioned (`LibraryMatchingPolicy.POLICY_VERSION` `2026-12-19.1`, `NORMALIZER_VERSION` 2). `node scripts/check-matching-policy.mjs` compares the version, normalizer and block digest with HB and FAN (`--hb=` and `--fan=` select checkouts). Release validation requires all three to match.

Normalization:

- Trademark, service-mark, registered and copyright symbols are removed before Unicode compatibility normalization, so `DOOM™` and `Doom` are the same title. (Previously `™` expanded to `TM`.)
- A surname particle (`Le`, `van`, `de`, `al`, `bin` and similar) belongs to the surname: `Ursula K. Le Guin` and `Ursula Le Guin` are name variants, `Ursula Guin` is not.
- A dotted game initialism followed by a colon, comma, dash or bracket matches its undotted form (`S.T.A.L.K.E.R.: Shadow of Chernobyl`, `STALKER: Shadow of Chernobyl`).

Steam AppIDs:

- Sources today: Steam records (their own ID, except DLC records with a parent), and Fanatical products that carry a Steam ID in order data. Humble records may store one but Humble Library does not currently supply it.
- A shared AppID identifies the same product, including a renamed one, and overrides release-date and developer differences. Two different AppIDs on same-titled games are a conflict: the records are not grouped, and an offer carrying a different AppID is Possible.
- MATCH_ITEMS v1 does not accept AppIDs. Storefront lookups therefore still match games by title and other v1 fields; AppID matching from storefronts needs a later request version.
- Fanatical's Steam ID has not been confirmed to always be an application ID rather than a package ID. If it is a package ID, a Steam copy and a Fanatical copy of one game remain separate Library entries, but both remain Owned.

Contradicting metadata:

| Contradiction | Applies to |
| --- | --- |
| Release year differs by more than 1 year (games, film, TV) or 2 years (books, audiobooks) | All media with a year on both sides |
| No developer in common | Games |
| Different director, narrator or translator | Film/TV, audiobooks, books and audiobooks |
| Abridged versus unabridged | Books and audiobooks |
| Different collected issue set (`9-16` versus `8-16`) | Books, including comics |

- Missing values on either side are neutral.
- Between an offer and a saved record, a contradiction makes that candidate Possible ("compare editions before purchasing"); another compatible saved copy can still make the offer Owned.
- A shared validated ISBN, ASIN or Steam AppID overrides release-date differences: provider dates describe a printing, digital release, port or regional release, not a different product.
- Differences between two saved copies do not by themselves make an offer ambiguous. Owning both a 1993 and a 2016 `Doom` record keeps an undated `Doom` offer Owned. Treating same-titled saved records as possible distinct works when no evidence separates them is homonym policy and is not implemented.
- Within the library, contradicting records are not grouped into one canonical edition.

Data available today: Kindle publication dates and collected-issue ranges (pure number ranges only), Audible narrators, Google Books publication dates (optional enrichment) and the Steam AppIDs above. No current provider stores developers, directors, translators or abridgement. MATCH_ITEMS v1 requests carry none of these fields; HB and FAN send title, media type, authors, language, edition, series, run, volume, issue, ISBN/ASIN/work ID and contents. Other request keys are ignored and do not reach the matcher. With current data, therefore, contradictions affect Library grouping, not storefront badges.

Upgrading from 1.1.0 changes the validation version (`database-validation-2026-12-19-phase1d-identity-v1`). The first start revalidates the library once and updates derived normalized titles (for example `doomtm` to `doom`). Titles, record references, purchases, corrections and pairing are unchanged.

### Identity benchmark

`node scripts/benchmark-identity.mjs --mode=<mode>` evaluates the 538 single-item cases of `tests/benchmarks/media-identity-benchmark.jsonl` (209 verified real-world labels, 227 unverified real-world labels, 102 synthetic). It is report-only and makes no network requests.

- `current`: saved records carry only data that providers store today, and offers go through the validated MATCH_ITEMS v1 path with the fields HB and FAN send. Film and TV are outside v1 and are excluded (426 cases).
- `phase1d`: every benchmark field on both sides, matcher called directly. This measures capability, including request fields that v1 does not accept.
- `baseline`: the `phase1d` adapter without the newer fields.

Results with the same benchmark and adapter:

| Mode | Version | False Owned | Owned recall | False Owned among the 31 designated contradiction cases |
| --- | --- | --- | --- | --- |
| `current` | 1.1.0 | 74 | 0.307 | 31 |
| `current` | 1.2.0 | 74 | 0.333 | 31 |
| `phase1d` | 1.1.0 | 74 | 0.284 | 31 |
| `phase1d` | 1.2.0 | 43 | 0.407 | 0 |

With today's data, 1.2.0 improves recall through normalization and does not change false Owned results. The contradiction and AppID rules take effect as providers supply the metadata and a later request version carries it. The 43 remaining false Owned results in `phase1d` mode are title-only cases labelled Possible because a same-titled distinct work exists (homonym policy, deferred). GLB-0174 is labelled Possible although both same-titled records are owned.
