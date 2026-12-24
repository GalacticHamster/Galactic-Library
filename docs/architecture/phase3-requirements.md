# Phase 3 requirements

Requirements that the storage migration must meet. This page only records what earlier work established. The design is in the [Phase 3A package](phase3a/README.md); its implementation has started with the [storage adapter](phase3b-indexeddb-adapter.md), which is not used by the extension yet.

## Established product principles

**These are established product requirements, not open architectural questions.** The storage migration must keep all four.

### Presumption of Ownership

Presence in a personal library counts as ownership unless evidence shows otherwise. Details: [Phase 2C, §1](phase2c-entitlements-and-account-binding.md#1-presumption-of-ownership-policy).

- The migration keeps the entitlement record, the original source evidence and every user correction of each title.
- A field that is missing or cannot be converted never turns an Owned title into a weaker state.

### Presumption of Account Continuity

A scan continues the saved account unless reliable evidence identifies a different one. Details: [Phase 2C, §3](phase2c-entitlements-and-account-binding.md#3-hybrid-soft-account-binding-presumption-of-account-continuity--logicalstorage-transaction-safety).

- The migration keeps saved accounts, account references, the installation secret and companion relationships. It never requires a new account or a new connection.
- Lost or unavailable account evidence does not block updates, and accounts are never merged because of it.

### Presumption of Library Accessibility

Saved data stays readable unless there is evidence that it cannot be read safely. Details: [Phase 2F, §8b](phase2f-sync-account-release.md#8b-presumption-of-library-accessibility-and-validation-containment).

- A migration that fails, is interrupted or runs out of space leaves the last valid library open for browsing, searching, matching and export.
- Damage in one store or record is contained there and does not close the rest of the library.

### Presumption of Upgrade Recoverability

- A person who upgrades can return to the previous public version, or stay on the new one, without losing their library. The way back exists before the version that needs it is published.
- A new storage format is never labelled as an older one. Returning uses a real conversion that the older released version accepts.
- Ordinary backups stay complete in the current format. A copy for an older version is a separate, explicit export that states what it leaves out.
- An unsupported or unreadable library never prevents an explicit restore of a valid backup or an explicit clear.
- A destructive conversion requires a verified complete backup, explicit confirmation, one atomic commit and a way to cancel that restores the complete original.
- What cannot be kept is stated before the conversion and again when it matters.
- Opening successfully is not proof of compatibility. Reading, editing, exporting, scanning, companion sharing and upgrading again are verified with the released packages.

Galactic Library 1.3.0 implements this for library format 14; see [§8e of the Phase 2F record](phase2f-sync-account-release.md#8e-returning-to-schema-13).

## What this means for Phase 3

- **Way back first.** The legacy export and in-place preparation are extended to every new format, including a move of the library out of `storage.local`, before that format is released. Preparation must write the complete library back to where the older version reads it.
- **Older versions and moved data.** A released version that finds no library in its own storage opens an empty one. The migration must keep that from looking like data loss: keep the previous library readable until the new one is verified, and decide how long it is kept.
- **Atomic conversion across stores.** The current preparation relies on one `storage.local` write. A conversion that spans IndexedDB and `storage.local` needs its own commit marker and recovery for every interruption point.
- **Storage space.** Preparation must check for enough space and must fail with the original library intact.
- **Restore and clear without interpretation.** Both must keep working when either storage area holds a newer or damaged format, including databases this version does not know.
- **Publisher rollback.** Stores deliver a rollback as a higher version. A version that writes a new format needs a tested correction path that reads that format.
- **Acceptance.** Released packages, accumulated libraries, failed writes, interruptions and re-upgrades in Chrome and Firefox, as in `scripts/check-legacy-compatibility.mjs` and `scripts/check-downgrade-browser.mjs`.

## Storage performance to recover

Library format 14 made whole-library operations slower. Medians of six alternating runs at 10,000 synthetic titles in Chrome:

| Operation | 1.2.0 | 1.3.0 | Change |
|---|---:|---:|---:|
| Change a preference | 2,752 ms | 3,770 ms | +37% |
| Change reading status | 2,906 ms | 4,002 ms | +38% |
| Restore a backup | 2,218 ms | 2,819 ms | +27% |
| Read the library view | 317 ms | 395 ms | +25% |
| Export a backup | 1,264 ms | 1,699 ms | +34% |

The slowdown appears with the format 14 entitlement record, which adds about 200 bytes to each title, and does not grow afterwards. The underlying cause is older: every small edit validates and rewrites the whole library. At 100,000 titles a small edit took 39 to 47 seconds in 1.2.0 and 49 to 62 seconds in 1.3.0, in two runs each. Firefox results varied too much for a conclusion.

- A small edit writes only what changed, so its duration no longer follows the size of the library.
- No operation in the table is slower than in 1.2.0. The target for each is set before the implementation starts.
- Compare versions with alternating runs on the same computer and day, with `scripts/benchmark-phase1c-browser.mjs` or its successor.
- Speed is not gained by skipping validation, evidence or recovery data.

## Before Phase 3 starts

1. Galactic Library 1.3.0 is published, so that the way back from format 14 is in use before another format exists.
2. The storage design is approved. It covers the store layout, the commit marker, how long the previous library is kept and the way back to 1.3.0.
3. The way back is designed first, and the performance targets above are agreed.
4. Realistic test libraries exist, written by the released versions, with repeated scans, pending and interrupted work, several accounts and user corrections.
5. The migration is checked by hand on a real library, without destructive repair, before release.

The open defect [PS-1](../development/maintenance-backlog.md) is not a prerequisite. It belongs to a maintenance release of all three extensions and should not be mixed with the migration.

## Requirements recorded earlier

- [Validation containment and accessibility, §8b](phase2f-sync-account-release.md#8b-presumption-of-library-accessibility-and-validation-containment)
- [Write containment, stable identities and backend contract tests, §8c](phase2f-sync-account-release.md#8c-independent-review-corrections)
- [Logical storage interface](phase2b-logical-storage-interface.md)
