// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Concrete RFC 4180 CSV parser, ISBN-13 validator, and additive Libro.fm CSV
// importer + session-reconciliation helper.

const MAX_CSV_BYTES = 10 * 1024 * 1024;
const MAX_CSV_ROWS = 50000;

export function isValidIsbn13(raw) {
  const digits = String(raw ?? '').replace(/[-\s]/gu, '');
  if (!/^(?:978|979)\d{10}$/u.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(digits[12]);
}

export function normalizeIsbn13(raw) {
  const digits = String(raw ?? '').replace(/[-\s]/gu, '');
  return isValidIsbn13(digits) ? digits : '';
}

// RFC 4180 CSV parser supporting UTF-8 BOM, quoted fields, escaped quotes, and
// embedded commas/newlines within bounded input limits.
export function parseCsvRows(input) {
  if (typeof input !== 'string') throw new Error('CSV input must be text.');
  if (input.length > MAX_CSV_BYTES) throw new Error('CSV file exceeds the 10 MiB safety limit.');
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      if (field.length === 0) inQuotes = true;
      else field += ch;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
        if (rows.length > MAX_CSV_ROWS) throw new Error('CSV file exceeds the maximum supported row count.');
      }
      row = [];
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('Malformed CSV: unclosed quoted field.');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }
  return rows;
}

function compactText(value, max = 500) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
}

function foldKey(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
}

export function splitContributorList(value) {
  const text = compactText(value, 1000);
  if (!text) return [];
  // Libro.fm exports multiple authors/narrators separated by ", " or "; " or " & ".
  // Preserve single names cleanly without splitting initials.
  const parts = text.includes(';')
    ? text.split(/\s*;\s*/u)
    : text.split(/\s*,\s*(?=[A-Z\p{Lu}])/u);
  return [...new Set(parts.map((entry) => compactText(entry, 200)).filter(Boolean))].slice(0, 30);
}

function parseCsvDate(value) {
  const text = compactText(value, 64);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) {
    const iso = `${text}T00:00:00.000Z`;
    const parsed = new Date(iso);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? iso : null;
  }
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) && parsed.getUTCFullYear() >= 1900 && parsed.getUTCFullYear() <= 2100
    ? parsed.toISOString()
    : null;
}

export function libroFmCsvKey(title, authors = []) {
  const titlePart = foldKey(title).slice(0, 80);
  const authorPart = foldKey(Array.isArray(authors) ? authors[0] ?? '' : authors).slice(0, 40);
  const raw = authorPart ? `${titlePart}|${authorPart}` : titlePart;
  if (!raw) return '';
  // Deterministic compact key (<= 120 chars, safe for providerItemId & metadata.csvImportKey).
  return `csv:${raw.replace(/\s+/gu, '-')}`.slice(0, 120);
}

export function parseLibroFmCsv(csvText) {
  const rows = parseCsvRows(csvText);
  if (!rows.length) throw new Error('The Libro.fm CSV file is empty.');
  const headers = rows[0].map((cell) => compactText(cell, 100).toLowerCase());
  const col = (...candidates) => headers.findIndex((header) => candidates.includes(header));

  const titleIndex = col('audiobook name', 'title', 'book title', 'name');
  const authorIndex = col('author(s)', 'authors', 'author');
  const narratorIndex = col('narrator(s)', 'narrators', 'narrator');
  const pubDateIndex = col('publication date', 'published', 'publish date');
  const purchaseDateIndex = col('purchase date', 'date purchased', 'purchased');
  const isbnIndex = col('isbn', 'isbn13', 'isbn-13');

  if (titleIndex < 0) {
    throw new Error('Unrecognized Libro.fm CSV format: missing "Audiobook name" column.');
  }

  const itemsById = new Map();
  let skippedRows = 0;
  let duplicateRows = 0;

  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i];
    const title = compactText(cells[titleIndex], 500);
    if (!title) { skippedRows++; continue; }
    const authors = authorIndex >= 0 ? splitContributorList(cells[authorIndex]) : [];
    const narrators = narratorIndex >= 0 ? splitContributorList(cells[narratorIndex]) : [];
    const publicationDate = pubDateIndex >= 0 ? compactText(cells[pubDateIndex], 40) : '';
    const acquiredAt = purchaseDateIndex >= 0 ? parseCsvDate(cells[purchaseDateIndex]) : null;
    const audiobookIsbn13 = isbnIndex >= 0 ? normalizeIsbn13(cells[isbnIndex]) : '';

    const csvImportKey = libroFmCsvKey(title, authors);
    if (!csvImportKey) { skippedRows++; continue; }
    const providerItemId = audiobookIsbn13 || csvImportKey;

    if (itemsById.has(providerItemId)) {
      duplicateRows++;
      continue;
    }

    itemsById.set(providerItemId, {
      provider: 'libro-fm',
      providerItemId,
      title,
      mediaType: 'audiobook',
      ownership: 'owned',
      acquiredAt,
      metadata: {
        source: 'libro-fm-library',
        csvImportKey,
        ...(audiobookIsbn13 ? { audiobookIsbn13, isbn: audiobookIsbn13 } : {}),
        authors,
        narrators,
        ...(publicationDate ? { publicationDate } : {}),
        format: 'audiobook'
      }
    });
  }

  return {
    items: [...itemsById.values()],
    totalRows: Math.max(0, rows.length - 1),
    skippedRows,
    duplicateRows
  };
}

// Reconcile incoming session-scanned Libro.fm records against existing CSV-only
// records so session enrichment upgrades provisional csv:* holdings without
// creating duplicates or losing earlier purchase dates.
export function reconcileLibroFmRecords(existingItems = [], incomingItems = []) {
  const existingCsvByKey = new Map();
  for (const item of existingItems) {
    if (item?.provider !== 'libro-fm') continue;
    const key = item.metadata?.csvImportKey || (String(item.providerItemId ?? '').startsWith('csv:') ? item.providerItemId : libroFmCsvKey(item.title, item.metadata?.authors));
    if (key && String(item.providerItemId ?? '').startsWith('csv:')) {
      existingCsvByKey.set(key, item);
    }
  }

  const supersededCsvIds = [];
  const enriched = incomingItems.map((incoming) => {
    const key = incoming.metadata?.csvImportKey || libroFmCsvKey(incoming.title, incoming.metadata?.authors);
    const priorCsv = key ? existingCsvByKey.get(key) : null;
    if (!priorCsv || priorCsv.providerItemId === incoming.providerItemId) return incoming;
    supersededCsvIds.push(priorCsv.id ?? priorCsv.providerItemId);
    return {
      ...incoming,
      acquiredAt: incoming.acquiredAt ?? priorCsv.acquiredAt ?? null,
      metadata: {
        ...priorCsv.metadata,
        ...incoming.metadata,
        csvImportKey: key,
        authors: incoming.metadata?.authors?.length ? incoming.metadata.authors : (priorCsv.metadata?.authors ?? []),
        narrators: incoming.metadata?.narrators?.length ? incoming.metadata.narrators : (priorCsv.metadata?.narrators ?? []),
        publicationDate: incoming.metadata?.publicationDate || priorCsv.metadata?.publicationDate || ''
      }
    };
  });

  return { items: enriched, supersededCsvIds };
}
