# Provider Integration Checklist

Use this checklist whenever adding, modifying, or retiring a provider in Galactic Library. The authoritative provider list is `PROVIDERS` in `src/lib/constants.js`; UI metadata lives in `PROVIDER_SITES` in `src/ui/provider-accounts.js`.

## 1. Core Identity & Validation

- Add the canonical provider ID to `PROVIDERS` in `src/lib/constants.js`.
- Register the source identifier in `PROVIDER_SOURCES` (`src/lib/metadata-validation.js`) and `SOURCES` (`src/lib/companion-response.js`).
- Add an explicit domain allowlist in `HOSTS` (`src/lib/metadata-validation.js`) so `detailUrl` validation is never unbounded.
- Add provider-specific metadata fields in `FIELDS` (`src/lib/metadata-validation.js`) and state validation in `src/lib/provider-state.js` if applicable.
- Keep `OBSERVATION_LIMITS.providers` (`src/lib/observation-overlays.js`) derived from `PROVIDERS.length`.
- Add the provider ID to the diagnostic allowlist in `src/lib/contents-performance.js`.
- Confirm `manifest.json` host permissions and content scripts, and `isProviderImportPage` in `src/background/service-worker.js`, use exact origin and path checks.

## 2. UI, Filtering & Labels

- Add the provider entry to `PROVIDER_SITES` in `src/ui/provider-accounts.js` with `provider`, `name`, HTTPS `url`, `quickLabel`, `fullLabel`, and accurate `scope` copy.
- Derive display labels from `providerLabel` (`src/ui/formatters.js`). Do not introduce independent hard-coded provider name maps in UI modules.
- Derive sync URLs from `PROVIDER_SITES` (`src/ui/sync-health.js`).
- Ensure Library (`#provider-filter`) and Contents (`#contents-provider`) dropdowns continue to derive options from `PROVIDERS` so unimported providers remain visible and shared Library/Contents filter state does not silently reset.
- Add icon assets in `icons/provider-icons/` and map the artwork key in `src/ui/provider-logo.js`.
- Add `names`, `introductions`, and `importHelp` entries in `src/providers/floating-panel.js`.

## 3. Acquisition, Quick Import & Ownership

- Explicitly classify whether the provider supports Quick update, Full rescan, or a single action (`epic` and `manning` only unless an architectural limitation prevents separate Quick update); document intentional omissions in `docs/development/quick-update-contract.md` and `docs/architecture/provider-sync-parity.md`.
- Verify Quick Import parity across all four layers: `PROVIDER_SITES` (`quickLabel`/`fullLabel`), `updateEligibility`, `src/providers/floating-panel.js` (`singleActions` + `importHelp`), and `src/background/service-worker.js` (`incrementalProvider` + `COMMIT_PROVIDER_SCAN` mode guards).
- Ensure the provider's content script passes its canonical provider ID to `GalacticFloatingPanel.attach(shadow, provider)`, handles `start.forceFull || !start.hasFullBaseline`, and never substitutes an unverified early-stop shortcut that misrepresents scan completeness.
- **Incomplete acquisition must not permanently block incremental updates for independently verified completed units:** when a provider scans discrete acquisition units (such as orders or bundle purchases), track per-unit completion separately from whole-account `fullSyncAt`. Keep `fullSyncAt` unset while unresolved or partially imported units remain, preserve and import individually verified items within partial units, and allow Quick update to skip independently verified completed units while retrying only unresolved, partial, and newly added units. Never mark a unit completed merely because one of its constituent items was saved.
- Distinguish ambiguous storefront or catalog cards from verified personal-library entries: presence in a user's personal library establishes a rebuttable presumption of ownership (missing acquisition metadata alone is neutral and must not downgrade ownership), whereas ambiguous storefront cards or unverified catalog listings must not default to `owned`. Keep confirmed subscription-only or temporary access distinct from permanent purchases.
- Update companion `loadCentralReminders`, query allowlists, and `providerName` maps in Humble Library and Fanatical Library when a new GL provider should be visible across companions.
- When retiring a direct acquisition endpoint, confirm no production content script or worker handler can invoke it, update overlay/card copy to guide users to the supported workflow, keep pure parsing/redaction/migration helpers needed for historical compatibility, and add a regression test asserting unreachability.

## 4. Provider Destination Navigation & Post-Authentication Behavior

- Verify the `PROVIDER_SITES` launch URL in both **already-authenticated** and **unauthenticated** browser states.
- Confirm that opening the provider link while already signed in lands directly on (or cleanly navigates to) the user's library/importer page — never stranding authenticated users on a marketing or featured-storefront page.
- Confirm that signing in from an unauthenticated launch returns the user to the provider's library page. Prefer the provider's native return-URL parameter when supported.
- Where the provider lacks a generic authenticated library URL or strips the return path on login (e.g., StoryBundle, Izneo, Xbox), implement a bounded, tab-scoped, expiring, one-shot continuation in the background (`src/background/provider-navigation.js` / `src/ui/provider-launch.js`):
  - Never hardcode personal account IDs or persist private capability URLs, cookies, or credentials.
  - Consume the intent before navigating to eliminate redirect loops.
  - Respect optional host permission grant/denial/revocation, localized library routes, and SPA (`history.pushState`) post-login transitions.
  - Leave ordinary tabs opened outside Galactic Library completely untouched.

## 5. Verification

- Run `node --test tests/provider-parity.test.mjs tests/milestone-c-closeout.test.mjs` to confirm registry, Quick Import parity, navigation continuation, metadata, UI, icon, diagnostic, and Humble containment invariants.
- Run `node tests/provider-parity-browser.mjs` (Chrome) and `node tests/provider-parity-browser.mjs --firefox` (Firefox) to verify actual dropdown filtering, labels, icons, and Providers Quick/Full action buttons in installed extensions.
- Test authenticated and unauthenticated launch flows (including optional-permission grant, denial, and revocation) before closing a provider milestone.
- Run `npm test`, `npm run check:repository`, and the Chrome/Firefox release-package and upgrade checks.
