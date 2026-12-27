# Acceptance criteria and validation

Part of the [Phase 3A design package](README.md). Criteria per milestone are in the [roadmap](roadmap.md). This page defines what is tested, when, and what blocks a release.

## 1. Three levels of testing

| Level | When | Content |
|---|---|---|
| **Development** | after each change | Contract tests on the in-memory backend, tests of the changed operation, comparison of both backends with a small library. Target: under one minute |
| **Milestone** | before each review | Contract tests in both browsers, all tests of the affected area, interruptions, performance at 1,000 and 10,000 titles. Independent parts run in parallel |
| **Release** | once per release | Everything below. Accepted evidence of earlier milestones and candidates counts. A part is repeated only when a later change could affect its result |

A narrow correction to a candidate repeats the tests of the affected area and the smoke test of the packages, not the complete release level. The reason is noted in the acceptance record.

## 2. Methods

**One contract, several backends.** The same test runs on the current storage, in memory and on IndexedDB. A difference is a defect in one of them, or a documented decision.

**Comparison with the old path.** For random sequences of changes, both backends must produce the same format 14 library after each step. This is the main protection against a silent loss of information.

**Comparison with the complete calculation.** Editions and matching answers from indexes are compared with the unchanged complete functions. The comparison must contain enough uncertain matches to be meaningful. An early version of the Phase 3A experiment showed why: identical refusals counted as identical answers.

**Interruption at every step.** The number of storage steps is counted, and the test repeats with a stop before and after each one. In addition, the worker is really stopped in both browsers during migration, import, restore and clear.

**Accumulated libraries.** Test libraries are written by released packages and contain several accounts, repeated and interrupted scans, pending observations, reviews, reading states, feeds, purchase evidence, quarantined and damaged records. They stay unchanged once recorded.

**Released packages.** Compatibility is shown with the archives of 1.2.0 and 1.3.0, not with current code that imitates them.

## 3. Required proof per principle

| Principle | Proof |
|---|---|
| Presumption of Ownership | No title changes its ownership state or loses evidence through migration, return or a second update |
| Presumption of Account Continuity | Accounts, links and companion relationships are identical, and the next scan continues without a question |
| Presumption of Library Accessibility | For each store: damage one record, then the store. All other information can be read, searched, matched and exported |
| Presumption of Upgrade Recoverability | Changes made after migration are present in the released 1.3.0 after preparation, and through a backup without preparation |

## 4. Release gates

1. All unit and contract tests. Only the two known PS-1 tests may be open.
2. Migration of all historical libraries in Chrome and Firefox, with interruptions.
3. Return to 1.3.0 and 1.2.0 with released packages, use there, and a second update.
4. Full storage during migration, import, restore and return.
5. Performance targets with complete packages, compared with 1.2.0 and 1.3.0.
6. Companions with their released versions: matching, reminders, purchase sharing.
7. Privacy: no new permission, no network access, no library content in reports, complete removal by Clear library.
8. Identical, reproducible archives.
9. **Manual acceptance** with the real library, by its owner: backup first, update, compare counts and known titles, edit, scan, restart the browser, return to 1.3.0 and update again.

A wrong ownership answer, a lost change, a second authoritative copy or a missing way back blocks the release in every case. A missed performance target blocks it unless it is accepted explicitly.
