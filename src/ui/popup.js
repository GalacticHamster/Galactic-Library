// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import {countLabel} from './formatters.js';
import { getLibrarySummary as getCommittedLibraryView } from './library-summary.js';
import {afterFeedbackPaint} from './operation-feedback.js';

const summary = document.querySelector('#summary');
try {
  await afterFeedbackPaint();
  const {database} = await getCommittedLibraryView();
  const records = Object.values(database.providerItems);
  document.querySelector('#add-library-link').hidden=records.length>0;
  const total = records.filter((item) => item.mediaType === 'game').length;
  const addOnCount = records.filter((item) => item.mediaType === 'game-addon').length;
  const audiobookCount = records.filter((item) => item.mediaType === 'audiobook').length;
  const bookCount = records.filter((item) => item.mediaType === 'book').length;
  const movieCount = records.filter((item) => item.mediaType === 'movie').length;
  const tvCount = records.filter((item) => item.mediaType === 'tv').length;
  const canonical = Object.values(database.canonicalItems);
  const gameCount = canonical.filter((item) => item.mediaType === 'game').length;
  const uniqueAudiobookCount = canonical.filter((item) => item.mediaType === 'audiobook').length;
  const uniqueBookCount = canonical.filter((item) => item.mediaType === 'book').length;
  const uniqueMovieCount = canonical.filter((item) => item.mediaType === 'movie').length;
  const uniqueTvCount = canonical.filter((item) => item.mediaType === 'tv').length;
  const parts = [];
  const softwareCount=canonical.filter(item=>item.mediaType==='software').length;
  if(softwareCount)parts.push(countLabel(softwareCount,'software title'));
  if (total) parts.push(`${gameCount} unique game${gameCount === 1 ? '' : 's'} from ${total} game record${total === 1 ? '' : 's'}`);
  if (audiobookCount) parts.push(`${uniqueAudiobookCount} unique audiobook${uniqueAudiobookCount === 1 ? '' : 's'} from ${audiobookCount} record${audiobookCount === 1 ? '' : 's'}`);
  if (bookCount) parts.push(`${uniqueBookCount} unique book${uniqueBookCount === 1 ? '' : 's'} from ${bookCount} record${bookCount === 1 ? '' : 's'}`);
  if (movieCount) parts.push(`${uniqueMovieCount} unique movie${uniqueMovieCount === 1 ? '' : 's'} from ${movieCount} record${movieCount === 1 ? '' : 's'}`);
  if (tvCount) parts.push(`${uniqueTvCount} unique TV title${uniqueTvCount === 1 ? '' : 's'} from ${tvCount} record${tvCount === 1 ? '' : 's'}`);
  if (addOnCount) parts.push(`${addOnCount} DLC add-on${addOnCount === 1 ? '' : 's'}`);
  summary.textContent = parts.length ? `${parts.join('; ')}.` : Object.keys(database.providerProfiles??{}).length?'No imported items to show. Check your saved accounts in Providers.':'No libraries imported yet.';
} catch (error) {
  summary.textContent = "Couldn't open your saved library. Close and reopen this popup, or open your library below.";
  const details = document.createElement('details');
  details.className = 'technical-details';
  const summaryEl = document.createElement('summary');
  summaryEl.textContent = 'Show technical details';
  const message = document.createElement('p');
  message.textContent = String(error?.message ?? error);
  details.append(summaryEl, message);
  summary.after(details);
} finally {summary.setAttribute('aria-busy','false');}
document.querySelector('a[href="options.html"]')?.addEventListener('click', (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
});
