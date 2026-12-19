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

## 3. Acquisition, Ownership & Companion Parity

- Explicitly classify whether the provider supports Quick update, Full rescan, or a single action; document intentional omissions in `docs/development/quick-update-contract.md` and `docs/architecture/provider-sync-parity.md`.
- Keep unconfirmed ownership distinct from confirmed purchases. Do not default ambiguous cards to `owned`.
- Update companion `loadCentralReminders`, query allowlists, and `providerName` maps in Humble Library and Fanatical Library when a new GL provider should be visible across companions.
- When retiring a direct acquisition endpoint, confirm no production content script or worker handler can invoke it, update overlay/card copy to guide users to the supported workflow, keep pure parsing/redaction/migration helpers needed for historical compatibility, and add a regression test asserting unreachability.

## 4. Verification

- Run `node --test tests/provider-parity.test.mjs` to confirm registry, metadata, UI, icon, diagnostic, and Humble containment invariants.
- Run `node tests/provider-parity-browser.mjs` (Chrome) and `node tests/provider-parity-browser.mjs --firefox` (Firefox) to verify actual dropdown filtering, labels, and Providers cards in installed extensions.
- Run `npm test`, `npm run check:repository`, and the Chrome/Firefox release-package and upgrade checks.
