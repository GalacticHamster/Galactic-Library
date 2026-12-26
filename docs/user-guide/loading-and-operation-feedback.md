# Loading, saving and backup feedback

When Galactic Library opens, **Loading your library** remains visible until the Library has been read and rendered. An empty-library message appears only after a successful load confirms there are no records. If loading fails, use **Try loading again**. Switching workspaces during loading keeps the same pending read.

Longer actions show text describing the current work and disable their initiating controls. A compact status above the navigation keeps that feedback visible when you switch workspaces. Errors stay visible until you retry the affected action; they do not disappear on a timer. Ordinary search, filters and pagination remain available without a blocking overlay.

## Exporting a backup

In Settings, **Export backup** shows preparation, validation and browser-handoff feedback. Repeated clicks while it is preparing do not start another export. The completion message means Galactic Library handed the download to your browser. Check your browser's downloads to confirm the file was saved: Galactic Library cannot detect a cancelled save dialog or a silently blocked anchor download.

Backups include saved library records, accounts, reviews and supported comic coverage preferences. API keys, companion pairing, automatic purchase-sync permission, diagnostics settings, appearance and other browser-only preferences are excluded.

## Restoring a backup

Selecting a file shows reading and validation feedback. It does **not** replace your library. A confirmation explains that restoring replaces the entire local library, including saved accounts and reviews; it does not merge two libraries. You can export your current backup before confirming, or cancel.

If your saved library changes while you review the confirmation, Galactic Library cancels that replacement and asks you to select the file again. After confirmation, the status shows restoration and then reloading. Keep the page open until this finishes. There is no promise that an uncompleted restore will resume after page closure or worker interruption.

If the status says the backup **was restored, but the Library view could not reload**, reload the Library view rather than restoring again. If restoration completion **could not be confirmed**, reload and inspect the library before retrying. These messages distinguish a view failure after a confirmed commit from an uncertain worker response. File-read or validation failures do not start a replacement.

Clear Library and another restore cannot run concurrently with an admitted library replacement. This safeguard also applies to another open GL page. Other edits retain the existing ordered writer behavior and confirmation checks.

Restoring does not replace existing API keys, companion pairing or browser-only preferences with values from the file. It resets automatic purchase-sync relationships: reconnect Humble or Fanatical purchase sync afterward.

## Going back to an older version

Galactic Library 1.3.0 saves the library in a newer format. Version 1.2.0 and earlier cannot open it or restore a normal backup made by 1.3.0. Open **Settings → Backup → Advanced: use an older version of Galactic Library** before you change versions.

**Export for an older version** saves a copy that older versions can restore. It does not change your library. It keeps your titles, saved accounts and their names, reviews, reminders, reading status, title aliases and matching decisions. The page lists what older versions cannot store, for example:

- Some titles that count as Owned in 1.3.0 show as unconfirmed.
- Nintendo, PlayStation and Xbox items stay, but updating them needs a new saved account.
- Titles waiting for a second scan to confirm removal count as present.

Keep a normal backup as well. Only the normal backup contains everything.

Version 1.3.0 and earlier can open at most 1,000 reading orders, 100,000 titles in all reading orders together, and 100,000 dismissed or snoozed reminders. If your library has more, both ways back stop with an explanation and change nothing. Keep using this version, or remove some first.

**Prepare library for downgrade** converts the library already in this browser, so settings, API keys and companion links stay. Use it only if you can install 1.2.0 over this version yourself, from an unpacked folder or a Firefox add-on file. Browser stores install only the current version, and automatic updates must be off or the browser may update again.

1. Choose **Export backup** and save the file.
2. Choose **Select saved backup** and pick that file. Galactic Library checks that it matches your current library.
3. Read what will be left out and choose **Prepare library**. Nothing changes before this step.
4. Install the older version over this one. Do not remove Galactic Library first: removing it deletes the library.

After step 3, this version stops using the library so that it does not convert it back. If you change your mind before installing the older version, there are two ways to stay:

- **Restore full library** asks for the backup from step 1 and brings everything back exactly as it was. Settings, API keys and companion links were never changed. Only that file is accepted; any other file is refused and nothing changes. Nintendo, PlayStation and Xbox link to your saved account again at their next update.
- **Keep using this version** works without the file. Your titles, accounts, reviews and reading status return, but the details that were left out do not. The page lists them before you confirm. Updating your accounts refreshes most of them. You can still restore the backup later, but that replaces changes made in the meantime.

Galactic Library does not keep a second copy of your library in the browser, so the backup from step 1 is the only complete copy. When you later install 1.3.0 again over the older version, it opens the library normally, including changes made in the older version.

If you already installed an older version and it reports an unsupported library, install 1.3.0 again. The library is still there.

## Clearing the local library

**Clear local library** asks for confirmation in the browser. Cancelling keeps your data. Confirming clears saved libraries, accounts, reviews, API keys, companion links and local update settings. Appearance remains unchanged and store purchases are unaffected. Export a library backup first to recover library records; keys, companion links and browser-only preferences cannot be recovered from that backup.

## Provider scans, contents and enrichment

Provider imports run in their signed-in provider page and show that panel's existing status and counts. The Options page opens those pages; it does not silently start a scan. Kindle contents and Google Books lookups retain their existing queues, real counts and Pause/Resume controls. Counts describe actual work, not a simulated percentage.

If a progress refresh fails, the last known scan counts remain visible with an error. That does not mean the scan stopped or completed. Retry the progress refresh. Switching GL workspaces does not stop a scan, but acquisition still requires the relevant provider page to remain open. Follow the scan's existing pause/resume instructions before closing it.

Contents reviews, account changes, reading updates and metadata decisions show saving/applying feedback. Failed saves retain their error and return controls to a usable state. Feedback alone never verifies contents, establishes ownership or accepts metadata.

Operation feedback is page-local. Closing the page discards it. Existing background checkpoints remain the authority for resumable scans; ordinary saves and restores do not gain a new persistent operation journal. A busy indicator acknowledges work and does not promise that the browser will finish it by a particular deadline. Spinners respect reduced-motion preferences and status text remains available to assistive technology.
