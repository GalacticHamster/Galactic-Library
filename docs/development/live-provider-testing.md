# Live provider browser checks

Fixture tests establish behavior for their supplied inputs. They do not establish
that a provider's current website still exposes those inputs. The opt-in live
probe installs the shipping Firefox packages for GL, HB and FAN into a fresh
temporary profile and visits current provider pages.

Run `node --test tests/humble-entitlement-parity.test.mjs` with the sibling HB
checkout to verify purchase-key reference compatibility across direct GL imports
and companion transfers. This is synthetic integration coverage, not a live
provider test. It preserves destination IDs, account scope and media safeguards;
it does not migrate or delete pre-existing duplicate records.

Run from the GL checkout, with the sibling HB and Fanatical checkouts available:

```powershell
node tests/live-provider-browser.mjs --live --only=humble,fanatical --output=audit-artifacts/live-logs/live-public.jsonl
node tests/live-provider-browser.mjs --live --output=audit-artifacts/live-logs/live-all-providers.jsonl
```

Use a new output filename for each run. Firefox must be installed, or supplied
through `FIREFOX_BIN`. This is deliberately outside the offline unit suite. It
requires network access and respects sign-in gates and anti-bot challenges.

The probe records route paths without query parameters, public page titles,
structural counts and importer hosts. It discovers current Humble and Fanatical
bundle links, checks for one ownership summary and per-product badges, reloads
them, and records the resulting counts. Fanatical links are followed through the
page's own anchors when available; the probe records whether the navigation was
within the same document and verifies summary/badge recovery after Back/Forward.
Screenshots are limited to public
catalogue/bundle pages without detected sign-in forms or challenges. Generated
reports and images belong outside tracked source.

For signed-out Steam and GOG failure checks, use a separate fresh run:

```powershell
node tests/live-provider-browser.mjs --live --fault-public --only=steam,gog --output=audit-artifacts/live-logs/live-signed-out.jsonl
```

This clicks GL's normal import action in the empty test library. It uses the
installed extension's existing scripting permission and Firefox's
`element.openOrClosedShadowRoot` accessor to inspect its closed panel. It does
not change the panel's shadow mode, provider permissions or provider data. It
requires an actionable failure and verifies that no GL items or history were
saved. A navigation-only run also verifies that visiting sites saved no items.

## Interactive authenticated testing

```powershell
node tests/live-provider-browser.mjs --live --interactive --hold --only=humble,fanatical,nintendo --output=audit-artifacts/live-logs/live-login.jsonl
```

Ask the user to sign in only in the separate test window. Never copy sessions
from a personal profile, request credentials, or work around security checks.
The profile has empty extension libraries; imports must remain in those test
libraries. No authenticated import is performed merely by opening this window.

The handoff writes local control metadata to `OUTPUT.control.json`. A trusted
local test operator can submit one request at a time to `OUTPUT.command.json`:
an `id` and either `operation: "evaluate"` with a `script`, or
`operation: "webdriver"` with a `method` and `params`. Results appear in
`OUTPUT.response.json` with the same ID. This controls only that disposable
browser. Commands and results must exclude credentials, raw purchase histories,
account identifiers and redemption information. Prefer UI actions and aggregate
counts. Do not commit the control files or profile.

Wait for controls to finish loading before clicking them. For cross-extension
settings pages, use Firefox's native trusted extension-page opening path through
the local browser driver when direct Marionette navigation stalls. A driver
timeout alone does not establish an application hang; reproduce it through the
normal extension UI before changing production code.

Write `OUTPUT.stop` to finish. The probe closes only its own Firefox process and
removes its generated temporary profile after verifying the cleanup path. It
also stops after its bounded handoff window. Record authenticated imports,
repeats, incremental updates, reloads and consented companion synchronization
separately; the public probe never claims those passed. Do not report unavailable
authenticated tests as fixture or public-site successes.

## Manual authenticated validation records (GL 1.5)

- **StoryBundle & Neon Ichiban (2026-12-29, unpacked GL following `62281ca`):**
  - Maintainer manually tested the permanent unpacked Galactic Library extension and successfully imported personal libraries from both **StoryBundle** and **Neon Ichiban**.
  - Scope of evidence: confirms basic real-account library acquisition works for both providers in the unpacked extension. This does **not** independently establish whole-account completeness across all historical edge cases (e.g., multi-page/large accounts, resold or revoked items, or every optional metadata field).
- **Izneo (2026-12-29, unpacked GL following `fb0de4d`):**
  - Maintainer manually tested the permanent unpacked Galactic Library extension and successfully imported their personal **Izneo** library (completing real-account manual validation for all three Milestone C providers).
  - Scope of evidence: distinct from the earlier read-only production dry-run (`audit-artifacts/` inspection of 53 albums prior to `fb0de4d`). This confirms end-to-end real-account acquisition and persistence in the unpacked extension, while surfacing three Milestone C closeout fixes (Quick Import support for StoryBundle/Neon Ichiban/Izneo, StoryBundle direct library navigation, and Izneo post-login continuation). It does **not** independently verify every international locale or subscription-only edge case.
- **StoryBundle final Milestone C acceptance (2026-12-29, unpacked GL following `3008a49`):**
  - Maintainer manually tested StoryBundle, Neon Ichiban, and Izneo imports in the permanent unpacked Galactic Library extension following commit `3008a49`, including the final StoryBundle multi-book Newsletter Bonus recovery and Quick Update checkpoint fixes, and accepted Milestone C.
  - Scope of evidence: confirms end-to-end real-account acquisition, incremental Quick Update skipping of completed purchases, and persistence for all three Milestone C providers in the unpacked extension.
- **Steam & GOG read-only live coverage validation (2026-12-29, GL 1.5 Milestone D):**
  - Read-only authenticated validation against personal Steam and GOG accounts measured before/after coverage, request counts, and elapsed time on the production acquisition modules (`src/providers/steam-store.js`, `src/lib/steam-community.js`, and `src/providers/gog.js`).
  - **Steam (without optional Steam Community permission):** Full acquisition increased from 983 imported records (623 games, 360 DLC; 17 unsupported, 146 unavailable; 13 requests, 11.8 s) to 1,002 imported records (+19 holdings: 626 games including 3 package-only base games from `rgOwnedPackages`, 372 add-ons including 5 parent-linked expansions and 7 soundtracks, 3 software, and 1 movie; 106 records enriched with `/account/licenses/` acquisition dates; 460 records with package provenance; unsupported reduced from 17 to 1; 22 requests, 18.9 s). Unchanged Quick update issued 3 requests (1 userdata + 2 unresolved-ID retry batches, 0 package batches, 0 license requests, 0 Community requests; 1.4 s). Live validation also caught and fixed Steam's built-in package ID `0` in `rgOwnedPackages`.
  - **Steam (with optional `https://steamcommunity.com/*` permission granted):** Single authenticated `GET https://steamcommunity.com/my/games/?tab=all` SSR parse (strict SteamID64 continuity verified between Store and Community) recovered all **8 confirmed delisted base games** (`4540`, `44320`, `91310`, `321040`, `368420`, `410700`, `567090`, `834450`) -> **1,010 imported holdings** (+27 over pre-Milestone D baseline), classified **3 auxiliary test/unstable clients** (`367540`, `596350`, `858460`) as `unsupported`, and reduced unresolved IDs from 146 to **135**. Unchanged Quick update issued **0** Steam Community requests because checked unresolved IDs are recorded in `applications.communityCheckedAppIds`.
  - **Steam 82-DLC bounded investigation:** Verified live that `steamcommunity.com/my/games/?tab=all`, `IStoreBrowseService/GetItems/v1` (`include_included_items: true`), and `/api/appdetails` expose **0/82** of the hidden/delisted/promotional/depot DLC IDs (18 activation/key/depot/mac-branch artifacts + 64 older/delisted/promotional content DLCs). No first-party Steam surface exposes these without third-party PICS services; owned-ID evidence remains preserved in `applications.appIds` and `issues`.
  - **GOG:** Full acquisition increased from 255 imported games (0 DLCs; 3 requests, 2.4 s) to 263 imported holdings (255 games + 8 owned DLCs, 8/8 linked to owned parent games and enriched with developers/publishers; 46 affirmatively typed public packs in `knownPackIds` and 160 catalog-omitted secret redemption packs in `unlistedOwnedIds`; 100% of 469 `/user/data/games` IDs accounted for with zero missing constituent games or DLCs across exhaustive `v2/games/<id>` and `orders/data` verification; 17 requests, 4.2 s). Unchanged Quick update issued 2 requests (1 filtered page + 1 `/user/data/games`, 0 `api.gog.com` requests; 2.0 s). Live validation also caught and fixed `?locale=en-US` query strings on `api.gog.com/v2/games/<id>` `_links.requiresGames` parent URLs.
  - Scope of evidence: read-only live evaluation of production importer logic against authenticated browser sessions; manual full UI acceptance inside the unpacked extension remains the next maintainer check.


Firefox exposes the closed-root accessor to extensions; it differs from
Chromium's `chrome.dom.openOrClosedShadowRoot` API. See the
[Mozilla API documentation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/dom/openOrClosedShadowRoot).
