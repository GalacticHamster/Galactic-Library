# Phase 3 requirements

Requirements that the storage migration must meet. Phase 3 has not started; this page only records what earlier work established.

## Presumption of Upgrade Recoverability

**This is an established product requirement, not an open architectural question.**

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

## Requirements recorded earlier

- [Validation containment and accessibility, §8b](phase2f-sync-account-release.md#8b-presumption-of-library-accessibility-and-validation-containment)
- [Write containment, stable identities and backend contract tests, §8c](phase2f-sync-account-release.md#8c-independent-review-corrections)
- [Logical storage interface](phase2b-logical-storage-interface.md)
