import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIBLE_LOCALE_TOKENS,
  AUDIBLE_MARKETPLACES,
  VALIDATION_LEVELS,
  isAudibleOrigin,
  listAudibleMarketplaces,
  localeTokensFor,
  matchesLocaleToken,
  normalizeLocaleLabel,
  parseLocalizedDate,
  parseLocalizedPayment,
  resolveAudibleMarketplace
} from '../src/lib/provider-i18n.js';

test('Audible marketplace registry covers all 11 official marketplaces with explicit validation tiers', () => {
  const all = listAudibleMarketplaces();
  assert.equal(all.length, 11);
  assert.equal(AUDIBLE_MARKETPLACES.length, 11);

  const us = resolveAudibleMarketplace('https://www.audible.com/library/titles');
  assert.equal(us?.code, 'us');
  assert.equal(us?.optional, false);
  assert.equal(us?.dateOrder, 'MDY');
  assert.equal(us?.validationLevel, VALIDATION_LEVELS.LIVE_ACCOUNT_VALIDATED);

  const fr = resolveAudibleMarketplace('https://www.audible.fr/account/purchase-history');
  assert.equal(fr?.code, 'fr');
  assert.equal(fr?.optional, true);
  assert.equal(fr?.locale, 'fr-FR');
  assert.equal(fr?.language, 'fr');
  assert.equal(fr?.dateOrder, 'DMY');
  assert.equal(fr?.currency, 'EUR');
  assert.equal(fr?.validationLevel, VALIDATION_LEVELS.INFRASTRUCTURE_ONLY);

  assert.equal(resolveAudibleMarketplace('jp')?.origin, 'https://www.audible.co.jp');
  assert.equal(resolveAudibleMarketplace('uk')?.currency, 'GBP');
  assert.equal(isAudibleOrigin('https://www.audible.fr/pd/B000123456'), true);
  assert.equal(isAudibleOrigin('https://example.com/library'), false);
  assert.equal(resolveAudibleMarketplace('not-a-url'), null);
});

test('parseLocalizedDate handles MDY, DMY, YMD, localized months, 2-digit fallback years, and rejects invalid dates', () => {
  // US MDY
  assert.equal(parseLocalizedDate('03-14-2026', { dateOrder: 'MDY', language: 'en' }), '2026-03-14');
  assert.equal(parseLocalizedDate('March 14, 2026', { dateOrder: 'MDY', language: 'en' }), '2026-03-14');

  // French DMY numeric and named months (with and without diacritics)
  assert.equal(parseLocalizedDate('14/03/2026', { dateOrder: 'DMY', language: 'fr' }), '2026-03-14');
  assert.equal(parseLocalizedDate('14-03-2026', { dateOrder: 'DMY', language: 'fr' }), '2026-03-14');
  assert.equal(parseLocalizedDate('14 mars 2026', { dateOrder: 'DMY', language: 'fr' }), '2026-03-14');
  assert.equal(parseLocalizedDate('1er janvier 2026', { dateOrder: 'DMY', language: 'fr' }), '2026-01-01');
  assert.equal(parseLocalizedDate('5 février 2025', { dateOrder: 'DMY', language: 'fr' }), '2025-02-05');
  assert.equal(parseLocalizedDate('5 fevr. 2025', { dateOrder: 'DMY', language: 'fr' }), '2025-02-05');

  // German DMY dotted & named month
  assert.equal(parseLocalizedDate('14.03.2026', { dateOrder: 'DMY', language: 'de' }), '2026-03-14');
  assert.equal(parseLocalizedDate('14. März 2026', { dateOrder: 'DMY', language: 'de' }), '2026-03-14');

  // Japanese YMD
  assert.equal(parseLocalizedDate('2026年3月14日', { dateOrder: 'YMD', language: 'ja' }), '2026-03-14');
  assert.equal(parseLocalizedDate('2026/03/14', { dateOrder: 'YMD', language: 'ja' }), '2026-03-14');

  // 2-digit year expansion only when matching fallbackYear
  assert.equal(parseLocalizedDate('14/03/26', { dateOrder: 'DMY', language: 'fr', fallbackYear: 2026 }), '2026-03-14');
  assert.equal(parseLocalizedDate('14/03/26', { dateOrder: 'DMY', language: 'fr', fallbackYear: 2025 }), null);
  assert.equal(parseLocalizedDate('14/03/26', { dateOrder: 'DMY', language: 'fr' }), null);

  // Invalid calendar dates
  assert.equal(parseLocalizedDate('31/02/2026', { dateOrder: 'DMY', language: 'fr' }), null);
  assert.equal(parseLocalizedDate('13-32-2026', { dateOrder: 'MDY', language: 'en' }), null);
  assert.equal(parseLocalizedDate('', { dateOrder: 'DMY', language: 'fr' }), null);
});

test('parseLocalizedPayment distinguishes credits and cash across international Audible formats', () => {
  assert.deepEqual(parseLocalizedPayment('1 credit', 'us'), { kind: 'credit', amount: 1, zero: false });
  assert.deepEqual(parseLocalizedPayment('$14.95', 'us'), { kind: 'cash', amount: 14.95, zero: false });
  assert.deepEqual(parseLocalizedPayment('$0.00', 'us'), { kind: 'cash', amount: 0, zero: true });

  assert.deepEqual(parseLocalizedPayment('1 crédit', 'fr'), { kind: 'credit', amount: 1, zero: false });
  assert.deepEqual(parseLocalizedPayment('2 crédits', 'fr'), { kind: 'credit', amount: 2, zero: false });
  assert.deepEqual(parseLocalizedPayment('12,95\u00a0€', 'fr'), { kind: 'cash', amount: 12.95, zero: false });
  assert.deepEqual(parseLocalizedPayment('0,00 €', 'fr'), { kind: 'cash', amount: 0, zero: true });

  assert.deepEqual(parseLocalizedPayment('£7.99', 'uk'), { kind: 'cash', amount: 7.99, zero: false });
  assert.deepEqual(parseLocalizedPayment('1 Guthaben', 'de'), { kind: 'credit', amount: 1, zero: false });
  assert.deepEqual(parseLocalizedPayment('9,95 €', 'de'), { kind: 'cash', amount: 9.95, zero: false });
  assert.deepEqual(parseLocalizedPayment('¥1,500', 'jp'), { kind: 'cash', amount: 1500, zero: false });
  assert.deepEqual(parseLocalizedPayment('1クレジット', 'jp'), { kind: 'credit', amount: 1, zero: false });
  assert.deepEqual(parseLocalizedPayment('R$ 29,90', 'br'), { kind: 'cash', amount: 29.9, zero: false });

  assert.equal(parseLocalizedPayment('Gratuit', 'fr'), null);
  assert.equal(parseLocalizedPayment('', 'fr'), null);
});

test('locale token matching normalizes arrows, case, whitespace, and diacritics', () => {
  const fr = localeTokensFor('fr');
  assert.equal(fr, AUDIBLE_LOCALE_TOKENS.fr);
  assert.equal(normalizeLocaleLabel('  Suivant » '), 'suivant');
  assert.equal(matchesLocaleToken('Suivant »', fr.nextLabels), true);
  assert.equal(matchesLocaleToken('« Precedent', fr.previousLabels), true);
  assert.equal(matchesLocaleToken('Vos commandes', fr.views.orders), true);
  assert.equal(matchesLocaleToken("Date d'achat", fr.headers.purchased), true);
  assert.equal(matchesLocaleToken('Achete', fr.headers.purchased), true);
  assert.equal(matchesLocaleToken('Unrelated', fr.nextLabels), false);
});
