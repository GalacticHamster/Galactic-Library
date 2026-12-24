# Risks, open questions and decisions

Part of the [Phase 3A design package](README.md).

## 1. Decisions that need approval

| # | Decision | Recommendation | If decided differently |
|---|---|---|---|
| D1 | Storage | Native IndexedDB, one record per title, compact rebuildable blocks for list and matching | [Alternatives](alternatives.md) |
| D2 | Activation | One marker replaces the old library in one write | A flag in the new database needs a repair for the state in between |
| D3 | Previous library | One compressed copy for 30 days; can be exported or deleted earlier; removed by Clear, account removal and restore | Longer: more recovery time, but personal data and space for longer |
| D4 | Way back | Prepare for 1.3.0 without loss; no new library information that format 14 cannot hold in this release | New information in the same release needs a list of losses and a second conversion |
| D5 | Backup format | Unchanged file format, written in pieces; new archive format as a later milestone | Combined: two new formats and one more way back in one release |
| D6 | When migration fails | Everything keeps working on the old storage; its code stays for one feature release | Read-only: less code, but editing depends on a successful migration |
| D7 | Large imports | Additions become visible in steps, retirement of titles only at the end | All at once: readers wait for the whole import |
| D8 | Order in Firefox | Identifier order, as in Chrome | Keep insertion order: an additional number per title and two rules |
| D9 | Performance targets | As listed in [Performance](performance.md#2-targets) | |
| D10 | Version | Galactic Library **1.4.0**; no change in Humble Library or Fanatical Library | 2.0.0 suggests a break that users should not notice |
| D11 | Order of work | Milestones 1, 4, 2, 5, 3, 6, 7 | Personal changes first: earlier results, later proof of the way back |
| D12 | Restore speed | Allow up to twice the time of 1.2.0, as the only exception to "no operation slower" | No exception: restore needs further optimization before release, with uncertain result |

## 2. Risks

| Risk | Consequence | Protection | Left over |
|---|---|---|---|
| Information is lost in the split into records | Permanent loss | Reassembled library must equal the source before activation; previous copy | Low |
| An operation keeps using the old storage | Lost or diverging change | After activation the old location holds only the marker, so such an operation fails visibly | Low |
| Matching from indexes misses a title | Wrong "not owned" | Comparison with the complete matcher; complete path for cases not yet proven | Medium until contents and history are covered |
| Comparing titles stays slow for large requests | Matching targets at 100,000 titles missed | Separate work item in milestone 5. A new worker is already much faster; small libraries with a running worker are not | Medium |
| Many titles are connected through one common title | A title edit takes long | Limit of the affected set; above it, calculation in the background with a visible note | Low |
| Browser removes the database | Library missing | `unlimitedStorage`, no silent empty library, previous copy in the old location, backups | Low |
| Space is short | Migration not possible | Check before, old storage keeps working | Users with a full disk stay on the slow path |
| Worker stops during long work | Unfinished import or migration | Resumable steps | Low |
| Old page blocks an upgrade of the database | Waiting | Connections close on request; clear message | Low |
| Two storage implementations at the same time | More code and tests | One contract; removal one feature release later | Accepted for a limited time |
| Real libraries differ from synthetic ones | Targets missed | Manual acceptance with the real library in milestone 7. An earlier optional rehearsal can report counts and times only | Medium |

## 3. Open questions

| Question | How and when it is answered |
|---|---|
| Is the database protected from automatic removal in both browsers? | Milestone 1, by checking persistence and documentation |
| How much free space does a migration need? | Milestone 4, measured with full storage |
| Are earlier batches safely stored when a later strict transaction completes, after a power loss? | Assumed from the documented behavior of both engines. Verification before activation reads through the database and does not prove it. Milestone 4 makes the last batch of every store strict, and a missing generation is detected at start |
| How well does a real library compress? | The synthetic library repeats itself and compresses unusually well. Milestone 4 uses varied text |
| Which candidate rule covers contents coverage and earlier ownership? | Milestone 5, before the index path is used for them |
| How large are real title records? | The benchmark uses about 1 KB. A read-only size report in the development build could tell without exporting content |

## 4. Outside this phase

- [PS-1](../../development/maintenance-backlog.md), the pairing race
- New backup archive format
- New library information, new store connections, changes to matching rules
- Changes in Humble Library and Fanatical Library
