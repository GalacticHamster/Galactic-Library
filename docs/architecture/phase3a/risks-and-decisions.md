# Risks, open questions and decisions

Part of the [Phase 3A design package](README.md).

## 1. Decisions

"Approved" means approved by the project owner on 2026-12-24. An open decision is not treated as approved anywhere.

| # | Decision | Recommendation | If decided differently | Status |
|---|---|---|---|---|
| D1 | Storage | Native IndexedDB, one record per title, compact rebuildable blocks for list and matching | [Alternatives](alternatives.md) | Approved |
| D2 | Activation | One marker replaces the old library in one write | A flag in the new database needs a repair for the state in between | Approved. No atomic write across both storage places is assumed; see [interruption points](migration-and-downgrade.md#8-interruption-points-across-both-storage-places) |
| D3 | Previous library | One compressed copy for 30 days; can be exported or deleted earlier; removed by Clear, account removal, restore and preparation for an older version | Longer: more recovery time, but personal data and space for longer | Approved as default. Never a second authority; too little space is handled |
| D4 | Way back | Prepare for 1.3.0 without loss, always from the current library; no new library information that format 14 cannot hold in this release | New information in the same release needs a list of losses and a second conversion | Approved. The current library is converted, including every change after the move. Nothing that format 14 cannot hold becomes authoritative in this release |
| D5 | Backup format | Unchanged file format, written in pieces; new archive format as a later milestone | Combined: two new formats and one more way back in one release | Approved |
| D6 | When migration fails | Everything keeps working on the old storage, including edits, scans and companion sharing; its code stays for at least one feature release | Read-only: less code, but editing depends on a successful migration | Approved. The old code is removed only with evidence that migration and recovery are reliable, not because a date has passed |
| D7 | Large imports | Additions become visible in steps, retirement of titles only at the end | All at once: readers wait for the whole import | Approved in direction. An incomplete scan must never retire titles early, weaken ownership or be reported as complete. It must stay resumable and consistent. Implemented in milestone 5 |
| D8 | Order in Firefox | Identifier order, as in Chrome | Keep insertion order: an additional number per title and two rules | Approved. Equally ranked results may appear in a different order. Unintended changes to edition membership, ownership, matching decisions or chosen display titles are not acceptable |
| D9 | Performance targets | As listed in [Performance](performance.md#2-targets) | | The preliminary targets for single records and the existing performance requirements stay. The remaining targets are finalized with evidence from the implementation |
| D10 | Version | Galactic Library **1.4.0**; no change in Humble Library or Fanatical Library | 2.0.0 suggests a break that users should not notice | Approved |
| D11 | Order of work | Adapter, then migration with recovery and way back, then the other milestones | Personal changes first: earlier results, later proof of the way back | Approved |
| D12 | Restore speed | A complete backup restore may take longer than in 1.2.0, up to a fixed ceiling | Packed records or another storage form only for restore: **not to be introduced** | **Approved as an exception for complete backup restore only:** up to 1.7 times the released 1.2.0 in Chrome, 4.5 times in Firefox. The [conditions](../phase3b-migration.md#approved-exception) apply |

## 2. Risks

| Risk | Consequence | Protection | Left over |
|---|---|---|---|
| Information is lost in the split into records | Permanent loss | Reassembled library must equal the source before activation; previous copy | Low |
| An operation keeps using the old storage | Lost or diverging change | After activation the old location holds only the marker, so such an operation fails visibly | Low |
| Matching from indexes misses a title | Wrong "not owned" | Comparison with the complete matcher; complete path if the records cannot be put together | Low. 60,000 altered titles without a difference, including contents and history ([milestone 4](../phase3b-reading.md#matching)) |
| Comparing titles stays slow for large requests | Matching targets at 100,000 titles missed | Titles are prepared once in milestone 4 | Low, see the [measurements](../phase3b-reading.md#5-measurements) |
| Many titles are connected through one common title | A title edit takes long | Limit of the affected set; above it, calculation in the background with a visible note | Low |
| Browser removes the database | Library missing | `unlimitedStorage`, no silent empty library, previous copy in the old location, backups | Low |
| Space is short | Migration not possible | Check before, old storage keeps working. Chrome does not tell extensions the real limit, so a refused write is handled as well | Users with a full disk stay on the slow path |
| Power fails directly after the library was switched | The marker may be lost, because Chrome writes extension storage to disk with a delay | The library found then is complete, the other one is offered in Settings | A preparation for an older version relies on the backup that it requires |
| Worker stops during long work | Unfinished import or migration | Resumable steps | Low |
| Old page blocks an upgrade of the database | Waiting | Connections close on request; clear message | Low |
| Two storage implementations at the same time | More code and tests | One contract; removal one feature release later | Accepted for a limited time |
| Real libraries differ from synthetic ones | Targets missed | Manual acceptance with the real library in milestone 7. An earlier optional rehearsal can report counts and times only | Medium |

## 3. Open questions

| Question | How and when it is answered |
|---|---|
| Is the database protected from automatic removal? | Answered in milestone 1. Chrome documents the protection for `unlimitedStorage`. Firefox needs a call to `navigator.storage.persist()`, which it grants without a question. Milestone 2 makes this call. A refusal stops nothing |
| How much free space does a migration need? | Answered in milestone 2: [about four times the size of the library](../phase3b-migration.md#7-space-and-memory) |
| Are earlier batches safely stored when a later strict transaction completes, after a power loss? | Assumed from the documented behavior of both engines. The question no longer matters: milestone 2 writes **every** batch with strict durability, because this costs nothing measurable with larger batches |
| How well does a real library compress? | The synthetic library repeats itself and compresses unusually well. Not answered in milestone 2, because it needs a real library. Too little space for the copy is handled either way |
| Which candidate rule covers contents coverage and earlier ownership? | Answered in milestone 4: their own rules on the match blocks, tested with 6,709 and 3,976 matching titles |
| How large are real title records? | The benchmark uses about 1 KB. A read-only size report in the development build could tell without exporting content |

## 4. Outside this phase

- [PS-1](../../development/maintenance-backlog.md), the pairing race
- New backup archive format
- New library information, new store connections, changes to matching rules
- Changes in Humble Library and Fanatical Library
