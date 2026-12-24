# Migration, recovery and downgrade

Part of the [Phase 3A design package](README.md). This part was designed first, as [required](../phase3-requirements.md#established-product-principles). Labels: **Measured**, **Required**, **Target**, **Assumed**.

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
2. **Check.** Validate the library with the existing code and estimate space: about four times the library size must be free. **Assumed** factor, based on the [measured sizes](performance.md#5-migration-and-space), to be confirmed in milestone 4.
3. **Copy** into a new, inactive generation, in batches of up to 1,000 records. Each batch stores its position.
4. **Build** the listing blocks. The larger exact lookup keys follow after activation.
5. **Verify** everything by reading it back: number of records per kind, every record compared with its source, all references, unique identifiers. The library is then reassembled in format 14 and its digest must equal the source.
6. **Keep the previous library** in compressed form and verify that copy.
7. **Activate.** Check that the source digest is unchanged, then replace the library with the marker.
8. **Finish in the background.** Build the lookup keys and remove retired supporting data. Both can be interrupted and repeated. Until the keys are complete, matching and regrouping use all records, which is correct but slower.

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
| One record is not accepted | It is quarantined with its original content, reported, and the rest is moved. The original also stays in the previous copy |
| Verification fails | No activation. The old library keeps working. A retry is offered, plus a technical report without library content |
| Repeated failure | No automatic attempt after three failures. Manual retry stays available |

"Keeps working in full" includes editing at the old speed. For this reason the previous storage code stays for one feature release.

**No setup is repeated.** Accounts, connections, companion permissions, the installation secret and settings stay where they are. **Required.**

## 3. The previous library

It is kept so that a defect found after activation can be examined and corrected. It is **not** the downgrade route, because it lacks every later change.

**Recommendation: keep one compressed copy for 30 days after activation, then remove it automatically.**

- **Space:** one compressed copy instead of a second full library. See [Performance](performance.md#5-migration-and-space).
- **Independence:** it is stored in the old location and not in the new database, so damage to one does not affect the other.
- **Control:** Settings shows its date and size with **Export** and **Delete now**.
- **Privacy:** it is deleted immediately by Clear library, by removing an account and after a confirmed restore. Otherwise it would keep what the person removed.
- **Use:** restoring it is an ordinary confirmed restore that names the date and warns that later changes are missing. It never happens automatically.

Keeping it until the next feature release instead has no known end date. Keeping it for only a few days misses defects that appear with the next monthly scan or renewal.

## 4. Returning to an older version

### To 1.3.0

**Settings → Prepare for an older version** writes the current library, including every change since migration, back to the old place in format 14:

1. Check that no job is active and that the space is sufficient. Require a verified complete backup, as today.
2. Reassemble the library in format 14, validate it with the existing code and compare it with the database.
3. Replace the marker with the library in one write, together with the note `galacticLibraryReturnPrepared`.
4. This version now pauses library changes, so that the two do not drift apart. 1.3.0 can be installed.

1.3.0 ignores the note. It cannot be the existing `galacticLibraryDowngradePrepared`, because that would make 1.3.0 pause as well.

Nothing is left out in this direction, because the first IndexedDB release adds no library information that format 14 cannot hold. **This is a condition for that release.**

**Cancel:** if the library in the old place still has the noted digest, the marker is written again. This is immediate because the generation was kept.

### Without preparation

1.3.0 shows its newer-format message and changes nothing. The person can:

- install the newer version again, where the library is unchanged, or
- restore a backup in 1.3.0. Ordinary backups of the IndexedDB release remain format 14 files that 1.3.0 accepts, so a backup made before the change contains everything.

### To 1.2.0 or older

The existing preparation applies, with its list of reductions. It reads from the database instead of the single value.

### Updating again

| Found | Action |
|---|---|
| Library identical to the noted digest | Continue with the kept generation |
| Library changed by the older version | It is the authority. Move it into a new generation |
| Marker | Continue |
| Nothing, or a restored library, while an old generation exists | The old generation is never used silently. Settings offers to export or delete it, and removes it after 30 days |

## 5. Restore, clear and repair

- **Restore** builds and verifies a new generation next to the active one, then writes a new marker. A failed restore leaves the library as it was. The former generation is deleted after activation.
- **Clear** first writes a note that clearing has started, then removes marker, generations, previous copy and supporting data. An interrupted clear continues at the next start and does not bring data back.
- **Restore and Clear never need to read the current library.** They also remove generations of unknown versions, by their name. **Required.**
- **Repair** rebuilds derived stores, or copies the readable records into a new generation. It lists what is set aside before activation.

## 6. Database missing or unreadable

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
