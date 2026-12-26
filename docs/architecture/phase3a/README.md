# Phase 3A: storage architecture and migration design

**Status: approved.** The storage adapter, the migration, personal changes, reading, scans and background jobs exist but are not used by the released extension; see the records of [milestone 1](../phase3b-indexeddb-adapter.md), [milestone 2](../phase3b-migration.md), [milestone 3](../phase3b-personal-changes.md), [milestone 4](../phase3b-reading.md) and [milestone 5](../phase3b-scans-and-jobs.md). What still has to be shown before the release is in the [acceptance register](../phase3b-acceptance-register.md). The design is based on Galactic Library 1.3.0, on the [Phase 3 requirements](../phase3-requirements.md) and on experiments with synthetic libraries.

## Executive decision brief

**Problem.** Galactic Library stores the whole library as one value. Changing the reading status of one title rewrites everything. In Chrome this takes 3.6 seconds with 10,000 titles and 45 seconds with 100,000.

**Recommendation.** Store every title, account, decision and history entry as its own record in the browser's built-in IndexedDB. Build it step by step behind the storage interface from Phase 2, and activate it once, in Galactic Library 1.4.0.

**Evidence.** A disposable prototype saved the same change in 5 to 7 milliseconds, in Chrome and Firefox, from 1,000 to 100,000 titles. Below 100 milliseconds is a realistic target for ordinary edits.

**Safety.**

- The old library stays the authority until the new one is complete and verified. One single write then switches over, so there are never two valid copies.
- If migration fails, everything keeps working as before.
- Released 1.3.0 recognizes a moved library and does not change it. This was tested with its released code.
- **Prepare for an older version** gives 1.3.0 the complete library, including all later changes. Ordinary backups also stay readable for 1.3.0.
- Accounts, connections and settings stay. Humble Library and Fanatical Library need no change.

**What the new storage does not solve by itself**

- **Matching many titles at once.** 500 titles against a library of 100,000 still take about a minute, instead of two and a half. In small libraries matching is about as fast as today, in Firefox sometimes slightly slower. The cause is title comparison, which needed its own work: see the [milestone 4 record](../phase3b-reading.md#5-measurements).
- **Restoring a backup** writes many records instead of one value. After optimization it is still slower than in 1.2.0. The [milestone 2 record](../phase3b-migration.md#6-restore-compared-with-released-versions) has the numbers and the approved exception.

**Decisions.** All decisions are approved, some with conditions. The complete table is in [Risks and decisions](risks-and-decisions.md#1-decisions).

## Contents

1. [Current storage and operation inventory](current-storage.md)
2. [Recommended storage design](storage-design.md): records, transactions, reading, matching, failures
3. [Migration, recovery and downgrade](migration-and-downgrade.md)
4. [Performance targets and benchmark method](performance.md)
5. [Alternatives considered](alternatives.md)
6. [Implementation roadmap](roadmap.md)
7. [Acceptance criteria and validation](validation.md)
8. [Risks, open questions and decisions](risks-and-decisions.md)

## How statements are marked

| Label | Meaning |
|---|---|
| **Measured** | Observed in an experiment for this package, or in the code |
| **Required** | Already established in earlier phases |
| **Target** | Proposed here. Valid once approved; the [decision table](risks-and-decisions.md#1-decisions) shows the status |
| **Assumed** | Plausible but not proven. The [open questions](risks-and-decisions.md#3-open-questions) say when it is checked |

## Experiments

| Question | Result |
|---|---|
| Does recalculating only affected editions equal the complete calculation? | Yes, in 6,400 random changes |
| Does matching on a few candidate records equal matching on the whole library? | Yes, for 9,000 altered titles. Contents coverage and earlier ownership are not covered yet |
| What do released versions do with a moved library? | 1.3.0 and 1.2.0 refuse it and leave it unchanged. 1.3.0 can also restore and clear |
| Is anything lost when a library is split into records and reassembled? | No, for an accumulated test library. Released 1.3.0 opened and edited the result |
| Can pages read the database directly? | Yes, except in Firefox private windows, where the worker must answer |
| How fast is it? | See [Performance](performance.md) |

The benchmark is kept in `scripts/benchmark-phase3a-storage.mjs`. It is never packaged.
