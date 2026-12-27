# Migration, recovery and downgrade

Part of the [Phase 3A design package](README.md). This part was designed first, as [required](../phase3-requirements.md#established-product-principles). It describes the design as implemented in [milestone 2](../phase3b-migration.md). Labels: **Measured**, **Required**, **Target**, **Assumed**.

## 1. One marker decides

The key `galacticLibraryDatabase` holds the library today. After migration it holds this instead:

```json
{ "schemaVersion": 15, "storage": "indexeddb-v1", "generation": "<id>", "activatedAt": "…" }
```

| Content of the key | Meaning |
|---|---|
| A library in format 1 to 14 | This library is authoritative. Move it when possible |
| A marker | The named database is authoritative |
| Nothing | No library: a new installation, or cleared |
| Anything else | Unknown. Change nothing, offer restore, clear and recovery export |

Replacing the library with the marker is **one storage write**. It is the moment of activation in one direction and of return in the other. A flag inside IndexedDB would need a second write to the old location, and an interruption between the two would leave two libraries that both look valid.

Number 15 is reserved for the marker and is never used for a library format.

**Measured** with the code of the released packages, using an accumulated 1.2.0 test library:

| With a marker in place | 1.3.0 | 1.2.0 |
|---|---|---|
| Open, match, edit, scan | refused, marker unchanged | refused, marker unchanged |
| Settings | work | work |
| Restore a backup | works, as recovery from a newer format | refused |
| Clear library | works | refused |

1.3.0 therefore never mistakes a moved library for an empty one, and it already explains the situation: "Your library was saved by a newer version…". 1.2.0 needs preparation before the change, exactly as it does today with format 14.

## 2. Moving the library

Moving starts by itself after the update, when no scan, import or metadata job is active. The library stays readable from its old place. Changes wait until it is finished, and the page shows progress.

1. **Settle.** Finish or roll back interrupted work with the existing code. Apply pending observations.
2. **Check.** Validate the library with the existing code and estimate space: about four times the library size must be free. **Measured** in [milestone 2](../phase3b-migration.md#7-space-and-memory). Chrome does not tell extensions the real limit, so a refused write leads to the same message.
3. **Copy** into a new, inactive generation, in batches of 2,500 records with strict durability. Each batch stores its position.
4. **Verify** everything by reading it back: every record is compared with its source, in order, and the indexes must be complete.
5. **Keep the previous library** in compressed form and verify that copy.
6. **Protect.** Ask the browser not to remove the database by itself. A refusal is noted and stops nothing.
7. **Activate.** Check that the source digest is unchanged, then replace the library with the marker.
8. **Finish in the background.** Build the lookup keys and remove retired supporting data. Both can be interrupted and repeated. Until the keys are complete, changes to titles wait; reading and all other changes work.

**Measured:** the lookup keys take about as much time to store as the titles themselves (see [Performance](performance.md#5-migration-and-space)). Building them later shortens the time in which changes have to wait, for migration and for restore.

**Measured:** an accumulated library, split into separate records and reassembled, equals the original. The released 1.3.0 code opens and edits the result.

### When something goes wrong

| Event | Result |
|---|---|
| Browser or worker stops before step 7 | The old library is authoritative. Copying continues at the saved position if the source digest is unchanged, otherwise it starts again |
| Browser stops during step 7 | The old library or the marker is there, never both |
| Activation is not confirmed | The key is read again and decides |
| Stop after step 7 | The new library is authoritative. Cleaning up continues |
| Not enough space | The unfinished generation is deleted. The old library keeps working in full, with a message that says how much space is needed |
| The old library does not pass the existing check | It is not moved and stays where it is, with the existing recovery. The current code reads the library as a whole, so a library with a single damaged record is not usable there either |
| Verification fails | No activation. The old library keeps working. A retry is offered |
| Repeated failure | No automatic attempt after three failures. Manual retry stays available |
| The browser, the background or its memory ends during the move | Counted at the next start, because each attempt is noted before it begins. After three without progress, or six in all, no automatic attempt follows |
| The browser stops answering | The attempt ends after five minutes without any progress, never because of its whole duration |

"Keeps working in full" includes editing at the old speed. For this reason the previous storage code stays for at least one feature release (D6).

**No setup is repeated.** Accounts, connections, companion permissions, the installation secret and settings stay where they are. **Required.**

## 3. The previous library

It is kept so that a defect found after activation can be examined and corrected. It is **not** the downgrade route, because it lacks every later change.

**Recommendation: keep one compressed copy for 30 days after activation, then remove it automatically.**

- **Space:** one compressed copy instead of a second full library. See [Performance](performance.md#5-migration-and-space).
- **Independence:** it is stored in the old location and not in the new database, so damage to one does not affect the other.
- **Control:** Settings shows its date and size with **Export** and **Delete now**.
- **Privacy:** it is deleted by Clear library, after a confirmed restore and by preparing for an older version. Removing an account takes that account out of it, and deletes it when that fails. Until then it cannot be used. Otherwise it would keep what the person removed. 1.3.0 does not know this copy, so its Clear library could not remove it.
- **Never an authority:** it has its own key, its own type and compressed content. No code opens it as a library. Only an explicit, confirmed restore reads it, and the result is a new generation like any other restore.
- **Too little space:** the copy is written and verified before activation. If only the copy does not fit, migration waits, the old library keeps working, and the page says how much space is missing. Moving without a copy is possible only after the person saved and verified a complete backup and confirmed it. If space runs out later, the copy is the first thing the page offers to delete; it is never deleted silently.
- **End of the 30 days:** counted from the day of the copy and checked at start. A computer clock that moved backwards only delays the removal.
- **Use:** restoring it is an ordinary confirmed restore that names the date and warns that later changes are missing. It never happens automatically.

Keeping it until the next feature release instead has no known end date. Keeping it for only a few days misses defects that appear with the next monthly scan or renewal.

## 4. Returning to an older version

### To 1.3.1 or 1.3.0

The same steps serve both. **1.3.1 is the recommended target:** 1.3.0 cannot open libraries above its [lower limits](../phase3b-reading.md#4-limits-for-reading-orders-and-reminder-reviews), and the preparation refuses it then.

**Settings → Prepare for an older version** writes the current library, including every change since migration, back to the old place in format 14:

1. Check that no job is active and that the space is sufficient. Require a verified complete backup, as today.
2. Reassemble the **current** library from the active database in format 14, with every change since migration. The previous copy is never used for this. Validate it with the existing code and compare it with the database.
3. Replace the marker with the library in one write, together with the note `galacticLibraryReturnPrepared`.
4. **Delete the database and the previous copy.** 1.3.0 could neither see nor clear them. Until this is finished, the page says that the older version should not be installed yet.

From then on the library in the old place is the only one, so nothing can drift apart and changes do not have to be paused. The note only prevents this version from moving the library again by itself.

1.3.0 ignores the note. It is removed when an older version has run.

Nothing is left out in this direction, because the first IndexedDB release adds no library information that format 14 cannot hold. **This is a condition for that release.**

**Cancel** moves the library again. An earlier version of this design kept the database to make this immediate. That would have left personal data behind which Clear library in 1.3.0 cannot remove.

### Without preparation

1.3.0 shows its newer-format message and changes nothing. The person can:

- install the newer version again, where the library is unchanged, or
- restore a backup or clear the library in 1.3.0. Ordinary backups of the IndexedDB release remain format 14 files that 1.3.0 accepts, so a backup made before the change contains everything.

**Limitation that cannot be avoided:** after Restore or Clear in an unprepared 1.3.0, the database and the previous copy stay on the computer until this version runs again or the extension is removed. Nothing uses them in between. At its next start this version deletes them after a Clear, and offers them for 30 days after a Restore.

### To 1.2.0 or older

First the same step as for 1.3.0, then the existing preparation with its list of reductions. **Both must be complete:** as long as a database is still to be deleted, the page says "Almost ready" although the conversion itself is finished.

### Updating again

| Found | Action |
|---|---|
| Library | It is the authority. Move it into a new generation |
| Marker | Continue |
| Library restored in the older version, while an old generation exists | The restored library is moved. The old generation is never used silently. Settings offers to export, restore or delete it, and removes it after 30 days |
| Nothing, but the note about the active database is still there | The library was cleared in the older version. The clearing is completed: database and copy are deleted |
| Nothing at all, while a generation exists | The browser lost the extension storage. The generation is offered as above and not used silently |

## 5. Restore, clear and repair

- **Restore** builds and verifies a new generation next to the active one, then writes a new marker. A failed restore leaves the library as it was. The former generation is deleted after activation.
- **Clear** first writes a note that clearing has started, then removes marker, generations, previous copy and supporting data. An interrupted clear continues at the next start and does not bring data back.
- **Restore and Clear never need to read the current library.** They also remove generations of unknown versions, by their name. **Required.**
- **Repair** rebuilds derived stores, or copies the readable records into a new generation. It lists what is set aside before activation, keeps those records with their original content, and keeps the previous copy.

## 6. Database missing or unreadable

A database that the browser does not open at the moment is not treated as damaged: nothing is set aside, repaired or deleted, and trying again is offered first. Only an answer of the browser counts as "missing", and only content that was read counts as "damaged".

If the marker names a database that is missing or cannot be opened, the extension reports it. It does not create an empty library and does not tell companions "not owned"; they receive the existing retryable unavailable answer. Offered are: try again, restore a backup, restore the previous copy with its date, and clear.

## 7. Backup format

**Recommendation: keep the current file format in this phase and write it in pieces. Introduce a new backup format in a separate later milestone.**

| | Current format, written in pieces | New archive format with the migration |
|---|---|---|
| Opens in 1.3.0 | yes | no |
| Memory during export | small | small |
| Memory during restore | the file is still read as one JSON text | small |
| Added risk | low | a second new format in the same release, and one more way back |

The way back to 1.3.0 depends on files that 1.3.0 can read. That alone decides against combining the two. The new format becomes worthwhile when restore memory at 100,000 titles must fall, or when the library holds information that format 14 cannot express.

## 8. Interruption points across both storage places

The old location and the new database cannot be written together. Three rules make every state in between safe:

1. **The library key in the old location decides alone.** A database that is complete but not named there is never used as the library.
2. **Prepare first, decide in one write, tidy up later.** Everything before the deciding write can be thrown away. Everything after it can be repeated.
3. **An uncertain write is read again.** After an error or a missing answer, the key is read and its content decides. The error message is not taken as proof that nothing was written.

"Old" is the library in the old location, "new" is the database being built, and "marker" is the small value that names a database.

### Moving the library

| Interrupted | Old location | Database | At the next start |
|---|---|---|---|
| Before or while copying | library | incomplete, without its final record | Old library works. Copying continues if the source digest is unchanged, otherwise the database is deleted |
| After copying, before the previous copy is verified | library | complete | Old library works. The previous copy is written again |
| Between verified copy and marker | library and copy | complete | Old library works. The source digest is compared again; a changed source means a new copy |
| During the marker write | library **or** marker | complete | Whatever is there decides |
| Marker written, answer lost | marker | complete | The marker decides. The move is complete |
| After the marker, before tidying up | marker and copy | complete | New library works. Lookup keys and removal of old supporting data continue |
| Power failure after the marker, which the browser had not yet written to disk | library | complete | The old library works and is moved again. The database with possible later changes is offered |
| Marker present, database missing or unreadable | marker | missing | Reported. No empty library and no "not owned". Retry, restore, previous copy, clear |

A change made to the old library while copying is not lost: changes wait during the move, and the digest is compared directly before the marker is written.

### Restore

| Interrupted | Old location | Databases | At the next start |
|---|---|---|---|
| While the restored library is written | marker to the current one | current complete, restored incomplete | Current library works. The incomplete one is deleted |
| Before the new marker | marker to the current one | both complete | Current library works. The person is told that the restore did not finish |
| After the new marker | marker to the restored one | both complete | Restored library works. The former one is deleted |

Without a marker, for example with an unreadable or older library, the same steps apply. The deciding write then replaces that value.

### Preparing for an older version, and cancelling

| Interrupted | Old location | Database | At the next start |
|---|---|---|---|
| While the library is reassembled | marker | complete | New library works |
| During the write that replaces the marker | marker **or** library with its note, in one write | complete | Marker: not prepared. Library with note: prepared |
| While database and copy are deleted | library with its note | complete or gone | Prepared, but not finished. Deletion is repeated |
| While cancelling | library, or marker after the new move | none or incomplete | As when moving the library |
| Power failure after the library was written back, before the browser wrote it to disk | marker | gone | Reported as missing. The backup that the preparation requires is restored |

In Chrome the library and its note are written in one `storage.local` call, in Firefox in one database transaction. The current storage already relies on both.

### Clear library

| Interrupted | Old location | Databases | At the next start |
|---|---|---|---|
| Before the clearing note | marker | all present | Nothing was cleared |
| After the clearing note | note, marker or nothing | some deleted | Clearing continues before anything is opened. Nothing comes back |
| Another page keeps a database open | empty, with a list of what is still to be deleted | deletion waits | Pages close their connection on request. Deletion is repeated at every start. A new library can be started in the meantime |

### Ordinary changes after the move

They touch only the database and need no protocol: one transaction with the revision. If its answer is lost, the caller compares the revision before repeating.

The installation secret stays in the old location, because it belongs to this installation and not to a library: moving and restoring must not change it. Clear library removes it, as today. It is always saved **before** a link that refers to it. If the second step fails, an unused secret remains, which is harmless. The adapter refuses a transaction that mixes such values with library records, so this order cannot be bypassed by accident.
