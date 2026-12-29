// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Shared marketplace registry and locale-aware parsing helpers for international
// provider support (starting with Audible International).

export const VALIDATION_LEVELS = Object.freeze({
  INFRASTRUCTURE_ONLY: 'infrastructure-only',
  SYNTHETIC_VALIDATED: 'synthetic-validated',
  LIVE_ACCOUNT_VALIDATED: 'live-account-validated'
});

function freezeMarketplace(entry) {
  return Object.freeze({
    ...entry,
    currencySymbols: Object.freeze([...entry.currencySymbols])
  });
}

// One canonical 'audible' provider across all 11 official marketplaces.
// Only 'us' is statically enabled in manifest.json; all other marketplaces use
// optional host permissions requested when a user chooses that marketplace.
export const AUDIBLE_MARKETPLACES = Object.freeze([
  freezeMarketplace({ code: 'us', host: 'www.audible.com', origin: 'https://www.audible.com', locale: 'en-US', language: 'en', dateOrder: 'MDY', currency: 'USD', currencySymbols: ['$'], optional: false, validationLevel: VALIDATION_LEVELS.LIVE_ACCOUNT_VALIDATED }),
  freezeMarketplace({ code: 'fr', host: 'www.audible.fr', origin: 'https://www.audible.fr', locale: 'fr-FR', language: 'fr', dateOrder: 'DMY', currency: 'EUR', currencySymbols: ['€'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'uk', host: 'www.audible.co.uk', origin: 'https://www.audible.co.uk', locale: 'en-GB', language: 'en', dateOrder: 'DMY', currency: 'GBP', currencySymbols: ['£'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'de', host: 'www.audible.de', origin: 'https://www.audible.de', locale: 'de-DE', language: 'de', dateOrder: 'DMY', currency: 'EUR', currencySymbols: ['€'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'ca', host: 'www.audible.ca', origin: 'https://www.audible.ca', locale: 'en-CA', language: 'en', dateOrder: 'DMY', currency: 'CAD', currencySymbols: ['$', 'CA$', 'C$'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'au', host: 'www.audible.com.au', origin: 'https://www.audible.com.au', locale: 'en-AU', language: 'en', dateOrder: 'DMY', currency: 'AUD', currencySymbols: ['$', 'A$', 'AU$'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'jp', host: 'www.audible.co.jp', origin: 'https://www.audible.co.jp', locale: 'ja-JP', language: 'ja', dateOrder: 'YMD', currency: 'JPY', currencySymbols: ['¥', '￥'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'it', host: 'www.audible.it', origin: 'https://www.audible.it', locale: 'it-IT', language: 'it', dateOrder: 'DMY', currency: 'EUR', currencySymbols: ['€'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'es', host: 'www.audible.es', origin: 'https://www.audible.es', locale: 'es-ES', language: 'es', dateOrder: 'DMY', currency: 'EUR', currencySymbols: ['€'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'in', host: 'www.audible.in', origin: 'https://www.audible.in', locale: 'en-IN', language: 'en', dateOrder: 'DMY', currency: 'INR', currencySymbols: ['₹'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY }),
  freezeMarketplace({ code: 'br', host: 'www.audible.com.br', origin: 'https://www.audible.com.br', locale: 'pt-BR', language: 'pt', dateOrder: 'DMY', currency: 'BRL', currencySymbols: ['R$'], optional: true, validationLevel: VALIDATION_LEVELS.INFRASTRUCTURE_ONLY })
]);

const MARKETPLACE_BY_ORIGIN = new Map(AUDIBLE_MARKETPLACES.map((entry) => [entry.origin, entry]));
const MARKETPLACE_BY_CODE = new Map(AUDIBLE_MARKETPLACES.map((entry) => [entry.code, entry]));

export function resolveAudibleMarketplace(urlOrCode) {
  if (typeof urlOrCode !== 'string' || !urlOrCode.trim()) return null;
  const trimmed = urlOrCode.trim();
  const byCode = MARKETPLACE_BY_CODE.get(trimmed.toLowerCase());
  if (byCode) return byCode;
  try {
    return MARKETPLACE_BY_ORIGIN.get(new URL(trimmed).origin) ?? null;
  } catch {
    return null;
  }
}

export function isAudibleOrigin(urlOrOrigin) {
  return resolveAudibleMarketplace(urlOrOrigin) !== null;
}

export function listAudibleMarketplaces() {
  return [...AUDIBLE_MARKETPLACES];
}

// Structural-first UI token dictionaries used only when structural DOM markers
// (CSS classes, ASINs, aria-current, rel="next") are absent.
export const AUDIBLE_LOCALE_TOKENS = Object.freeze({
  en: Object.freeze({
    countNouns: Object.freeze(['titles', 'title', 'audiobooks', 'audiobook']),
    nextLabels: Object.freeze(['next', 'next page', 'go to next page']),
    previousLabels: Object.freeze(['previous', 'previous page', 'go to previous page', 'prev']),
    plusRemoval: Object.freeze(['remove from audible plus catalog', 'remove from library']),
    unavailable: Object.freeze(['unavailable', 'title no longer available']),
    creditUnits: Object.freeze(['credit', 'credits']),
    views: Object.freeze({
      orders: Object.freeze(['your orders']),
      preOrders: Object.freeze(['pre-orders']),
      membershipCharges: Object.freeze(['membership charges']),
      refundHistory: Object.freeze(['refund history']),
      giftsReceived: Object.freeze(['gift received', 'gifts received'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['title']),
      purchased: Object.freeze(['purchased']),
      total: Object.freeze(['total']),
      options: Object.freeze(['options'])
    })
  }),
  fr: Object.freeze({
    countNouns: Object.freeze(['titres', 'titre', 'livres audio', 'livre audio']),
    nextLabels: Object.freeze(['suivant', 'page suivante']),
    previousLabels: Object.freeze(['précédent', 'precedent', 'page précédente', 'page precedente']),
    plusRemoval: Object.freeze(['supprimer du catalogue plus', 'retirer du catalogue plus', 'supprimer de la bibliothèque', 'supprimer de la bibliotheque']),
    unavailable: Object.freeze(['indisponible', 'titre indisponible']),
    creditUnits: Object.freeze(['crédit', 'crédits', 'credit', 'credits']),
    views: Object.freeze({
      orders: Object.freeze(['vos commandes', 'commandes']),
      preOrders: Object.freeze(['précommandes', 'precommandes']),
      membershipCharges: Object.freeze(['frais d’abonnement', "frais d'abonnement", 'facturation d’abonnement', "facturation d'abonnement"]),
      refundHistory: Object.freeze(['historique des remboursements', 'remboursements']),
      giftsReceived: Object.freeze(['cadeaux reçus', 'cadeaux recus', 'cadeau reçu', 'cadeau recu'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['titre']),
      purchased: Object.freeze(['acheté', 'achete', 'date d’achat', "date d'achat"]),
      total: Object.freeze(['total']),
      options: Object.freeze(['options'])
    })
  }),
  de: Object.freeze({
    countNouns: Object.freeze(['titel', 'hörbücher', 'hörbuch', 'horbucher', 'horbuch']),
    nextLabels: Object.freeze(['weiter', 'nächste', 'nachste', 'nächste seite']),
    previousLabels: Object.freeze(['zurück', 'zuruck', 'vorherige', 'vorherige seite']),
    plusRemoval: Object.freeze(['aus bibliothek entfernen', 'aus dem plus-katalog entfernen']),
    unavailable: Object.freeze(['nicht verfügbar', 'nicht verfugbar']),
    creditUnits: Object.freeze(['guthaben']),
    views: Object.freeze({
      orders: Object.freeze(['ihre bestellungen', 'meine bestellungen']),
      preOrders: Object.freeze(['vorbestellungen']),
      membershipCharges: Object.freeze(['abo-gebühren', 'mitgliedschaftsgebühren']),
      refundHistory: Object.freeze(['rückgabeverlauf', 'erstattungsverlauf']),
      giftsReceived: Object.freeze(['erhaltene geschenke'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['titel']),
      purchased: Object.freeze(['gekauft', 'kaufdatum']),
      total: Object.freeze(['gesamt', 'summe']),
      options: Object.freeze(['optionen'])
    })
  }),
  es: Object.freeze({
    countNouns: Object.freeze(['títulos', 'titulos', 'título', 'titulo', 'audiolibros', 'audiolibro']),
    nextLabels: Object.freeze(['siguiente', 'página siguiente']),
    previousLabels: Object.freeze(['anterior', 'página anterior']),
    plusRemoval: Object.freeze(['eliminar de la biblioteca', 'quitar del catálogo plus']),
    unavailable: Object.freeze(['no disponible']),
    creditUnits: Object.freeze(['crédito', 'créditos', 'credito', 'creditos']),
    views: Object.freeze({
      orders: Object.freeze(['tus pedidos', 'mis pedidos']),
      preOrders: Object.freeze(['preventas', 'pedidos anticipados']),
      membershipCharges: Object.freeze(['cargos de suscripción']),
      refundHistory: Object.freeze(['historial de reembolsos']),
      giftsReceived: Object.freeze(['regalos recibidos'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['título', 'titulo']),
      purchased: Object.freeze(['comprado', 'fecha de compra']),
      total: Object.freeze(['total']),
      options: Object.freeze(['opciones'])
    })
  }),
  it: Object.freeze({
    countNouns: Object.freeze(['titoli', 'titolo', 'audiolibri', 'audiolibro']),
    nextLabels: Object.freeze(['avanti', 'successivo', 'pagina successiva']),
    previousLabels: Object.freeze(['indietro', 'precedente', 'pagina precedente']),
    plusRemoval: Object.freeze(['rimuovi dalla libreria', 'rimuovi dal catalogo plus']),
    unavailable: Object.freeze(['non disponibile']),
    creditUnits: Object.freeze(['credito', 'crediti']),
    views: Object.freeze({
      orders: Object.freeze(['i tuoi ordini', 'ordini']),
      preOrders: Object.freeze(['pre-ordini', 'preordini']),
      membershipCharges: Object.freeze(['addebiti abbonamento']),
      refundHistory: Object.freeze(['cronologia rimborsi']),
      giftsReceived: Object.freeze(['regali ricevuti'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['titolo']),
      purchased: Object.freeze(['acquistato', 'data di acquisto']),
      total: Object.freeze(['totale']),
      options: Object.freeze(['opzioni'])
    })
  }),
  ja: Object.freeze({
    countNouns: Object.freeze(['タイトル', '件', 'オーディオブック']),
    nextLabels: Object.freeze(['次へ', '次のページ']),
    previousLabels: Object.freeze(['前へ', '前のページ']),
    plusRemoval: Object.freeze(['ライブラリーから削除', 'ライブラリから削除']),
    unavailable: Object.freeze(['利用不可', '利用できません']),
    creditUnits: Object.freeze(['クレジット']),
    views: Object.freeze({
      orders: Object.freeze(['注文履歴', 'ご注文']),
      preOrders: Object.freeze(['予約注文']),
      membershipCharges: Object.freeze(['会員プランの請求']),
      refundHistory: Object.freeze(['返品履歴', '返金履歴']),
      giftsReceived: Object.freeze(['受け取ったギフト'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['タイトル']),
      purchased: Object.freeze(['購入日']),
      total: Object.freeze(['合計']),
      options: Object.freeze(['オプション'])
    })
  }),
  pt: Object.freeze({
    countNouns: Object.freeze(['títulos', 'titulos', 'título', 'titulo', 'audiolivros', 'audiolivro']),
    nextLabels: Object.freeze(['próximo', 'proximo', 'próxima', 'proxima', 'próxima página']),
    previousLabels: Object.freeze(['anterior', 'página anterior']),
    plusRemoval: Object.freeze(['remover da biblioteca', 'remover do catálogo plus']),
    unavailable: Object.freeze(['indisponível', 'indisponivel']),
    creditUnits: Object.freeze(['crédito', 'créditos', 'credito', 'creditos']),
    views: Object.freeze({
      orders: Object.freeze(['seus pedidos', 'meus pedidos']),
      preOrders: Object.freeze(['pré-vendas', 'pre-vendas']),
      membershipCharges: Object.freeze(['cobranças de assinatura']),
      refundHistory: Object.freeze(['histórico de reembolsos']),
      giftsReceived: Object.freeze(['presentes recebidos'])
    }),
    headers: Object.freeze({
      title: Object.freeze(['título', 'titulo']),
      purchased: Object.freeze(['comprado', 'data da compra']),
      total: Object.freeze(['total']),
      options: Object.freeze(['opções', 'opcoes'])
    })
  })
});

export function localeTokensFor(languageOrMarketplace) {
  const code = typeof languageOrMarketplace === 'string'
    ? (resolveAudibleMarketplace(languageOrMarketplace)?.language ?? languageOrMarketplace.toLowerCase().split(/[-_]/u)[0])
    : languageOrMarketplace?.language;
  return AUDIBLE_LOCALE_TOKENS[code] ?? AUDIBLE_LOCALE_TOKENS.en;
}

export function normalizeLocaleLabel(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[«»‹›←→]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

function stripDiacritics(value) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

export function matchesLocaleToken(value, tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return false;
  const normalized = normalizeLocaleLabel(value);
  if (!normalized) return false;
  const folded = stripDiacritics(normalized);
  return tokens.some((token) => {
    const target = normalizeLocaleLabel(token);
    return normalized === target || folded === stripDiacritics(target);
  });
}

const MONTH_NAMES = Object.freeze({
  en: { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 },
  fr: { janv: 1, janvier: 1, fevr: 2, fevrier: 2, mars: 3, avr: 4, avril: 4, mai: 5, juin: 6, juil: 7, juillet: 7, aout: 8, sept: 9, septembre: 9, oct: 10, octobre: 10, nov: 11, novembre: 11, dec: 12, decembre: 12 },
  de: { jan: 1, januar: 1, feb: 2, februar: 2, marz: 3, maerz: 3, apr: 4, april: 4, mai: 5, jun: 6, juni: 6, jul: 7, juli: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, nov: 11, november: 11, dez: 12, dezember: 12 },
  es: { ene: 1, enero: 1, feb: 2, febrero: 2, mar: 3, marzo: 3, abr: 4, abril: 4, may: 5, mayo: 5, jun: 6, junio: 6, jul: 7, julio: 7, ago: 8, agosto: 8, sep: 9, sept: 9, septiembre: 9, oct: 10, octubre: 10, nov: 11, noviembre: 11, dic: 12, diciembre: 12 },
  it: { gen: 1, gennaio: 1, feb: 2, febbraio: 2, mar: 3, marzo: 3, apr: 4, aprile: 4, mag: 5, maggio: 5, giu: 6, giugno: 6, lug: 7, luglio: 7, ago: 8, agosto: 8, set: 9, settembre: 9, ott: 10, ottobre: 10, nov: 11, novembre: 11, dic: 12, dicembre: 12 },
  pt: { jan: 1, janeiro: 1, fev: 2, fevereiro: 2, mar: 3, marco: 3, abr: 4, abril: 4, mai: 5, maio: 5, jun: 6, junho: 6, jul: 7, julho: 7, ago: 8, agosto: 8, set: 9, setembro: 9, out: 10, outubro: 10, nov: 11, novembro: 11, dez: 12, dezembro: 12 }
});

function formatValidatedIsoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

function expandYear(rawYear, fallbackYear = null) {
  const num = Number(rawYear);
  if (rawYear.length === 4) return num;
  if (rawYear.length === 2 && Number.isInteger(fallbackYear) && fallbackYear % 100 === num) return fallbackYear;
  return null;
}

export function parseLocalizedDate(raw, { dateOrder = 'MDY', language = 'en', fallbackYear = null } = {}) {
  const text = String(raw ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (!text) return null;

  // Unambiguous ISO or Japanese YMD forms first.
  const ymd = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/u.exec(text);
  if (ymd) return formatValidatedIsoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));

  // Numeric DD-MM-YYYY / MM-DD-YYYY / DD.MM.YYYY / DD/MM/YYYY forms.
  const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/u.exec(text);
  if (numeric) {
    const year = expandYear(numeric[3], fallbackYear);
    if (year === null) return null;
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    return dateOrder === 'DMY'
      ? formatValidatedIsoDate(year, second, first)
      : formatValidatedIsoDate(year, first, second);
  }

  // Named month forms: "14 mars 2026", "1er janvier 2026", "14. März 2026" (DMY) or "March 14, 2026" (MDY).
  const months = MONTH_NAMES[language] ?? MONTH_NAMES.en;
  const dmyNamed = /^(\d{1,2})(?:\.|er)?\s+([\p{L}.]+)\s+(\d{4})$/iu.exec(text);
  if (dmyNamed) {
    const monthKey = stripDiacritics(dmyNamed[2].replace(/\.$/u, '').toLowerCase());
    const month = months[monthKey] ?? MONTH_NAMES.en[monthKey];
    if (month) return formatValidatedIsoDate(Number(dmyNamed[3]), month, Number(dmyNamed[1]));
  }
  const mdyNamed = /^([\p{L}.]+)\s+(\d{1,2}),?\s+(\d{4})$/u.exec(text);
  if (mdyNamed) {
    const monthKey = stripDiacritics(mdyNamed[1].replace(/\.$/u, '').toLowerCase());
    const month = months[monthKey] ?? MONTH_NAMES.en[monthKey];
    if (month) return formatValidatedIsoDate(Number(mdyNamed[3]), month, Number(mdyNamed[2]));
  }

  return null;
}

export function parseLocalizedPayment(raw, marketplaceOrLanguage = 'us') {
  const text = String(raw ?? '').normalize('NFKC').replace(/[\u00a0\u202f]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!text) return null;
  const marketplace = typeof marketplaceOrLanguage === 'string'
    ? (resolveAudibleMarketplace(marketplaceOrLanguage) ?? { language: marketplaceOrLanguage, currencySymbols: ['$', '€', '£', '¥', '￥', '₹', 'R$'] })
    : marketplaceOrLanguage;
  const tokens = localeTokensFor(marketplace);

  // Credits (e.g. "1 credit", "1 crédit", "2 Guthaben", "1クレジット").
  const creditMatch = /^(\d+(?:[.,]\d+)?)\s*([\p{L}]+)$/u.exec(text);
  if (creditMatch && matchesLocaleToken(creditMatch[2], tokens.creditUnits)) {
    const amount = Number(creditMatch[1].replace(',', '.'));
    if (Number.isFinite(amount) && amount >= 0) return { kind: 'credit', amount, zero: amount === 0 };
  }

  // Cash totals with prefix or suffix currency symbol (e.g. "$14.95", "12,95 €", "£7.99", "R$ 29,90", "¥1,500").
  const symbols = [...new Set([...(marketplace.currencySymbols ?? []), '$', '€', '£', '¥', '￥', '₹', 'R$'])]
    .sort((a, b) => b.length - a.length)
    .map((symbol) => symbol.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('|');
  const prefix = new RegExp(`^(?:${symbols})\\s*(\\d[\\d.,\\s]*)$`, 'u').exec(text);
  const suffix = !prefix ? new RegExp(`^(\\d[\\d.,\\s]*)\\s*(?:${symbols})$`, 'u').exec(text) : null;
  const rawNumber = (prefix?.[1] ?? suffix?.[1] ?? '').replace(/\s+/gu, '');
  if (!rawNumber) return null;

  let normalizedNumber;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/u.test(rawNumber) || /^\d+(?:\.\d{1,2})?$/u.test(rawNumber)) {
    normalizedNumber = rawNumber.replace(/,/gu, '');
  } else if (/^\d{1,3}(?:\.\d{3})*(?:,\d{1,2})$/u.test(rawNumber) || /^\d+,\d{1,2}$/u.test(rawNumber)) {
    normalizedNumber = rawNumber.replace(/\./gu, '').replace(',', '.');
  } else {
    return null;
  }

  const amount = Number(normalizedNumber);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return { kind: 'cash', amount, zero: amount === 0 };
}
