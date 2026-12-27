# Loading, saving and backup feedback

When Galactic Library opens, **Loading your library** remains visible until the Library has been read and rendered. An empty-library message appears only after a successful load confirms there are no records. If loading fails, use **Try loading again**. Switching workspaces during loading keeps the same pending read.

Longer actions show text describing the current work and disable their initiating controls. A compact status above the navigation keeps that feedback visible when you switch workspaces. Errors stay visible until you retry the affected action; they do not disappear on a timer. Ordinary search, filters and pagination remain available without a blocking overlay.

## The move to the faster storage

Version 1.4.0 stores every title separately, so that a change saves only what changed. Your library moves there by itself after the update. You do not need to do anything. While it moves, you can browse the library; changes wait until it has finished. Very large libraries can take a minute or two. Keep the browser open.

- **After the move,** your titles are compared with each other once. You can use and edit everything meanwhile. Only joining or separating editions waits for it.
- **If the library cannot move,** for example because the computer has too little space, everything keeps working as before. A line at the top says what happened, and **Settings → Library storage** offers **Move now**.
- **A copy of the library from before the move** is kept in this browser for 30 days. Under **Library storage** you can save it as a file, use it again or delete it. Changes made after the move are not in it. Clear library deletes it, and an account that you remove is removed from it too.

**Settings → Library storage** also helps if a library is damaged or cannot be opened. It shows only the actions that make sense in that moment, and it asks before it replaces anything.

## Exporting a backup

In Settings, **Export backup** shows preparation, validation and browser-handoff feedback. Repeated clicks while it is preparing do not start another export. The completion message means Galactic Library handed the download to your browser. Check your browser's downloads to confirm the file was saved: Galactic Library cannot detect a cancelled save dialog or a silently blocked anchor download.

Backups include saved library records, accounts, reviews and supported comic coverage preferences. API keys, companion pairing, automatic purchase-sync permission, diagnostics settings, appearance and other browser-only preferences are excluded.

## Restoring a backup

Selecting a file shows reading and validation feedback. It does **not** replace your library. A confirmation explains that restoring replaces the entire local library, including saved accounts and reviews; it does not merge two libraries. You can export your current backup before confirming, or cancel.

If your saved library changes while you review the confirmation, Galactic Library cancels that replacement and asks you to select the file again. After confirmation, the status shows restoration and then reloading. Keep the page open until this finishes. If a restore is interrupted, your library is afterwards complete: either the previous one or the restored one. Reload the page to see which, and restore again if needed.

If the status says the backup **was restored, but the Library view could not reload**, reload the Library view rather than restoring again. If restoration completion **could not be confirmed**, reload and inspect the library before retrying. These messages distinguish a view failure after a confirmed commit from an uncertain worker response. File-read or validation failures do not start a replacement.

Clear Library and another restore cannot run concurrently with an admitted library replacement. This safeguard also applies to another open GL page. Other edits retain the existing ordered writer behavior and confirmation checks.

Restoring does not replace existing API keys, companion pairing or browser-only preferences with values from the file. Connections to Humble Library and Fanatical Library are renewed by themselves when the restored library contains the same accounts. Otherwise connect them again.

## Going back to an older version

No older version can open the library of 1.4.0 directly. Versions 1.3.0 and 1.3.1 can restore its normal backups; 1.2.0 and earlier cannot. Open **Settings → Backup → Advanced: use an older version of Galactic Library** before you change versions.

**Export for an older version** saves a copy that 1.2.0 and earlier can restore. It does not change your library. It keeps your titles, saved accounts and their names, reviews, reminders, reading status, title aliases and matching decisions. The page lists what older versions cannot store, for example:

- Some titles that count as Owned in this version show as unconfirmed.
- Nintendo, PlayStation and Xbox items stay, but updating them needs a new saved account.
- Titles waiting for a second scan to confirm removal count as present.

Keep a normal backup as well. Only the normal backup contains everything.

Version 1.3.0 and earlier can open at most 1,000 reading orders, 100,000 titles in all reading orders together, and 100,000 dismissed or snoozed reminders. Version 1.3.1 opens every library this version can save and is the recommended version to return to. If your library has more, going back to the other versions stops with an explanation and changes nothing.

**Prepare library for an older version** makes the library in this browser readable for 1.3.1, 1.3.0 or 1.2.0, so settings, API keys and companion links stay. For 1.3.1 and 1.3.0 nothing is left out. Use it only if you can install the older version over this one yourself, from an unpacked folder or a Firefox add-on file. Browser stores install only the current version, and automatic updates must be off or the browser may update again.

1. Choose the version you want to install. Then choose **Export backup** and save the file.
2. Choose **Select saved backup** and pick that file. Galactic Library checks that it matches your current library.
3. Read the explanation, and for 1.2.0 what will be left out, and choose **Prepare library**. Nothing changes before this step.
4. Look at **Library storage**. When it says **Ready**, install the older version over this one. Do not remove Galactic Library first: removing it deletes the library.

**If it says Almost ready, do not install the older version yet,** whichever version you chose. The data of this version is not deleted yet, and the older version could neither show nor clear it. Close all other Galactic Library pages and choose **Finish**. After a browser update it can also ask you to wait about two minutes, until your browser has certainly saved everything. It then finishes by itself.

**After preparing for 1.3.1 or 1.3.0,** you can go on using this version until you install the other one. If you change your mind, choose **Keep using this version** under **Library storage**. Nothing is lost.

**After preparing for 1.2.0,** this version stops using the library so that it does not convert it back. If you change your mind before installing 1.2.0, there are two ways to stay:

- **Restore full library** asks for the backup from step 1 and brings everything back exactly as it was. Settings, API keys and companion links were never changed. Only that file is accepted; any other file is refused and nothing changes. Nintendo, PlayStation and Xbox link to your saved account again at their next update.
- **Keep using this version** works without the file. Your titles, accounts, reviews and reading status return, but the details that were left out do not. The page lists them before you confirm. Updating your accounts refreshes most of them. You can still restore the backup later, but that replaces changes made in the meantime.

Preparing also deletes the copy from before the move. After preparing for 1.2.0, the backup from step 1 is therefore the only complete copy. When you later install 1.4.0 again over the older version, it moves the library again, including changes made in the older version.

If you already installed an older version and it reports an unsupported or newer library, install 1.4.0 again. The library is still there. Do not choose Restore or Clear in the older version unless you want to replace or delete it.

## When the library could not move or cannot be opened

**Settings → Library storage** says what is the case and offers what helps:

- **The library could not move:** it works as before. Galactic Library tries again at its next start. After three failed attempts, or six that were interrupted, it no longer tries by itself. Choose **Move now** when you like. If your browser stops answering for five minutes during the move, the move ends and your library is usable again. A slow move is not ended.
- **The library cannot be opened right now:** choose **Try again**, or restart the browser. Nothing is deleted.
- **The library is damaged:** **Check and repair** keeps every title that can be read.
- **The library is missing:** **Use the earlier copy** returns to the state from before the move, for 30 days. Later changes are not in it. Otherwise restore a backup.

## Clearing the local library

**Clear local library** asks for confirmation in the browser. Cancelling keeps your data. Confirming clears saved libraries, copies of earlier libraries, accounts, reviews, API keys, companion links and local update settings. If another Galactic Library page is open, part of the data can remain until that page is closed; the page then says so. An interrupted Clear is finished at the next start. Appearance remains unchanged and store purchases are unaffected. Export a library backup first to recover library records; keys, companion links and browser-only preferences cannot be recovered from that backup.

## Provider scans, contents and enrichment

Provider imports run in their signed-in provider page and show that panel's existing status and counts. The Options page opens those pages; it does not silently start a scan. Kindle contents and Google Books lookups retain their existing queues, real counts and Pause/Resume controls. Counts describe actual work, not a simulated percentage.

If a progress refresh fails, the last known scan counts remain visible with an error. That does not mean the scan stopped or completed. Retry the progress refresh. Switching GL workspaces does not stop a scan, but acquisition still requires the relevant provider page to remain open. Follow the scan's existing pause/resume instructions before closing it.

Contents reviews, account changes, reading updates and metadata decisions show saving/applying feedback. Failed saves retain their error and return controls to a usable state. Feedback alone never verifies contents, establishes ownership or accepts metadata.

Operation feedback is page-local. Closing the page discards it. Existing background checkpoints remain the authority for resumable scans; ordinary saves and restores do not gain a new persistent operation journal. A busy indicator acknowledges work and does not promise that the browser will finish it by a particular deadline. Spinners respect reduced-motion preferences and status text remains available to assistive technology.
