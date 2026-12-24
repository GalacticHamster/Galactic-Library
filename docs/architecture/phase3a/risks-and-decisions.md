# Risks, open questions and decisions

Part of the [Phase 3A design package](README.md).

## 1. Decisions

"Approved" means approved by the project owner on 2026-12-24. An open decision is not treated as approved anywhere. The last column says when it is needed.

| # | Decision | Recommendation | If decided differently | Status |
|---|---|---|---|---|
| D1 | Storage | Native IndexedDB, one record per title, compact rebuildable blocks for list and matching | [Alternatives](alternatives.md) | Approved in principle |
| D2 | Activation | One marker replaces the old library in one write | A flag in the new database needs a repair for the state in between | Approved. No atomic write across both storage places is assumed; see [interruption points](migration-and-downgrade.md#8-interruption-points-across-both-storage-places) |
| D3 | Previous library | One compressed copy for 30 days; can be exported or deleted earlier; removed by Clear, account removal, restore and preparation for an older version | Longer: more recovery time, but personal data and space for longer | Approved as default. Never a second authority; too little space is handled |
| D4 | Way back | Prepare for 1.3.0 without loss, always from the current library; no new library information that format 14 cannot hold in this release | New information in the same release needs a list of losses and a second conversion | **Open.** Converting the current library is required. The rest is needed before milestone 2 |
| D5 | Backup format | Unchanged file format, written in pieces; new archive format as a later milestone | Combined: two new formats and one more way back in one release | Approved |
| D6 | When migration fails | Everything keeps working on the old storage; its code stays for one feature release | Read-only: less code, but editing depends on a successful migration | **Open.** Needed before milestone 2 |
| D7 | Large imports | Additions become visible in steps, retirement of titles only at the end | All at once: readers wait for the whole import | **Open.** Needed before milestone 5 |
| D8 | Order in Firefox | Identifier order, as in Chrome | Keep insertion order: an additional number per title and two rules | **Open.** The inactive adapter uses identifier order. Changing it is easy until milestone 2 writes real libraries |
| D9 | Performance targets | As listed in [Performance](performance.md#2-targets) | | Preliminary targets for single records approved. The other targets are **open** and needed before milestone 6 |
| D10 | Version | Galactic Library **1.4.0**; no change in Humble Library or Fanatical Library | 2.0.0 suggests a break that users should not notice | **Open.** Needed before milestone 6 |
| D11 | Order of work | Adapter, then migration with recovery and way back, then the other milestones | Personal changes first: earlier results, later proof of the way back | Approved |
| D12 | Restore speed | ~~Up to twice the time of 1.2.0~~ | | **Not approved.** Restore must not be slower than in 1.2.0. It is optimized and measured first; a specific exception is requested only with that result |

## 2. Risks

| Risk | Consequence | Protection | Left over |
|---|---|---|---|
| Information is lost in the split into records | Permanent loss | Reassembled library must equal the source before activation; previous copy | Low |
| An operation keeps using the old storage | Lost or diverging change | After activation the old location holds only the marker, so such an operation fails visibly | Low |
| Matching from indexes misses a title | Wrong "not owned" | Comparison with the complete matcher; complete path for cases not yet proven | Medium until contents and history are covered |
| Comparing titles stays slow for large requests | Matching targets at 100,000 titles missed | Separate work item in milestone 4. A new worker is already much faster; small libraries with a running worker are not | Medium |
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
| Is the database protected from automatic removal? | Answered in milestone 1. Chrome documents the protection for `unlimitedStorage`. Firefox needs a call to `navigator.storage.persist()`, which it grants without a question. Milestone 2 adds this call |
| How much free space does a migration need? | Milestone 2, measured with full storage |
| Are earlier batches safely stored when a later strict transaction completes, after a power loss? | Assumed from the documented behavior of both engines. Verification before activation reads through the database and does not prove it. Milestone 2 makes the last batch of every store strict, and a missing generation is detected at start |
| How well does a real library compress? | The synthetic library repeats itself and compresses unusually well. Milestone 2 uses varied text |
| Which candidate rule covers contents coverage and earlier ownership? | Milestone 4, before the index path is used for them |
| How large are real title records? | The benchmark uses about 1 KB. A read-only size report in the development build could tell without exporting content |

## 4. Outside this phase

- [PS-1](../../development/maintenance-backlog.md), the pairing race
- New backup archive format
- New library information, new store connections, changes to matching rules
- Changes in Humble Library and Fanatical Library
