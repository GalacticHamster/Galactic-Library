# Phase 3B: acceptance register

Everything that must still be shown before Galactic Library 1.4.0 is released with the new storage. **An entry is closed only with the evidence named here,** in the finished extension. Passing tests of a lower layer do not close it.

| # | Entry | Known so far | Evidence that closes it | When | Status |
|---|---|---|---|---|---|
| R1 | **Power failure while preparing for 1.3.0.** The new database is deleted before it is certain that the library in the old place has reached the disk | Killing the browser and its background loses nothing. Loss of power was not simulated. Chrome writes extension storage with a delay, so the last write may be missing after a power failure | An independent review of the order: write, confirm, delete. Either proof that the old write is persistent before the deletion, or a change that keeps the database until the next start has read the library in the old place | Before milestone 6 | Open |
| R2 | **Waiting after activation.** Lookup keys are built after a move or a restore | Measured in the development build: ordinary changes work at once, changes that can regroup editions wait. See the [measurements](phase3b-personal-changes.md#after-a-move-or-a-restore) | The same three times in the finished extension with the real pages, including a clear message in the real Settings page | Milestones 4 and 6 | Open |
| R3 | **Real workflows after a failed move** | The real Settings page was tested after three failed moves: ownership preference and reading order are saved, survive a restart, and are part of the later successful move | The same for scans, imports, export, matching and purchase sharing, with the finished extension | Milestone 6 | Partly shown |
| R4 | **Fanatical Library: sharing and recovery** | Tested with Humble Library only | Connection, waiting purchases, move, return and renewed update with Fanatical Library 1.2.0, tested separately | Milestone 5, again in 6 | Open |
| R5 | **The previous copy after an account is removed** | Clear, restore and preparation delete the copy. Account removal is not connected yet | After an account is removed, no copy on the computer contains its titles | Milestone 5 | Open |
| R6 | **Memory, space and compression with real libraries** | Synthetic libraries only. They compress unusually well | Measurements by the owner with a real library. Only counts, sizes and times are reported | Milestone 7, or an earlier voluntary trial | Open |
| R7 | **Final performance with complete packages** | Parts were measured separately | All [targets](phase3a/performance.md#2-targets) with the complete packages in both browsers, compared with 1.2.0 and 1.3.0, including the [conditions of the restore exception](phase3b-migration.md#approved-exception) | Milestone 6 | Open |
| R8 | **Time until a change is visible** | Milestone 3 measured until the saved answer reaches the page | Below 100 ms in the real page | Milestone 4 | Open |

R1 to R7 were set with the approval of milestone 2. R8 was added in milestone 3.
