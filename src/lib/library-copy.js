// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * One compressed copy of a library, kept for a limited time after the move to the new
 * storage. It is an archive, not a library: no code opens it as the current library.
 *
 * A library with 100,000 titles is a text of more than 100 MB. It is therefore never put together: it is
 * written, digested, compressed and checked in blocks of 1 MiB, whatever its size.
 */
const BLOCK = 2 ** 20, PIECE = 2 ** 18;
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// Extension storage in Chrome keeps JSON only, so the bytes are stored as text.
function toText(bytes) { const parts = []; for (let at = 0; at < bytes.length; at += 24576) parts.push(btoa(String.fromCharCode(...bytes.subarray(at, at + 24576)))); return parts.join(''); }
function toBytes(text) { const raw = atob(text), bytes = new Uint8Array(raw.length); for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at); return bytes; }

const isIndex = key => String(Number(key) >>> 0) === key && key !== '4294967295';
/** The value with its keys in one fixed order, so that equal content is equal text. The value itself when it already is. */
function ordered(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) { let copy = null; for (let at = 0; at < value.length; at++) { const next = ordered(value[at]); if (next !== value[at] && !copy) copy = value.slice(0, at); if (copy) copy.push(next); } return copy ?? value; }
  const keys = Object.keys(value); let last = null, sorted = true;
  for (const key of keys) if (!isIndex(key)) { if (last !== null && last > key) { sorted = false; break; } last = key; }
  let copy = sorted ? null : {}; if (!sorted) keys.sort();
  for (const [at, key] of keys.entries()) { const next = ordered(value[key]); if (next !== value[key] && !copy) { copy = {}; for (const former of keys.slice(0, at)) copy[former] = value[former]; } if (copy) copy[key] = next; }
  return copy ?? value;
}
const present = value => Object.keys(value).filter(key => value[key] !== undefined).sort();
/** The library as JSON in small pieces. Equal libraries give the same text, whatever the order of their properties. */
function* textOf(library) {
  yield '{';
  for (const [at, name] of present(library).entries()) {
    const value = library[name]; yield `${at ? ',' : ''}${JSON.stringify(name)}:`;
    if (!plain(value)) { yield JSON.stringify(ordered(value)); continue; }
    yield '{'; let first = true; for (const key of present(value)) { yield `${first ? '' : ','}${JSON.stringify(key)}:${JSON.stringify(ordered(value[key]))}`; first = false; } yield '}';
  }
  yield '}';
}
function* bytesOf(library) {
  const encoder = new TextEncoder(); let pieces = [], length = 0;
  for (const piece of textOf(library)) { pieces.push(piece); length += piece.length; if (length >= PIECE) { yield encoder.encode(pieces.join('')); pieces = []; length = 0; } }
  if (length) yield encoder.encode(pieces.join(''));
}
/** The same bytes in blocks of exactly 1 MiB, so that a digest does not depend on how they arrive. */
async function* blocksOf(source) {
  let block = new Uint8Array(BLOCK), filled = 0;
  for await (const bytes of source) for (let at = 0; at < bytes.length;) {
    const part = bytes.subarray(at, at + BLOCK - filled); block.set(part, filled); filled += part.length; at += part.length;
    if (filled === BLOCK) { yield block; block = new Uint8Array(BLOCK); filled = 0; }
  }
  if (filled) yield block.subarray(0, filled);
}
/** SHA-256 of the SHA-256 of every block, because the browser cannot digest a stream. `visit` sees each block. */
async function digestOf(source, visit = null) {
  const parts = []; let size = 0;
  for await (const block of blocksOf(source)) { parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', block))); size += block.length; await visit?.(block); }
  const all = new Uint8Array(32 * parts.length); parts.forEach((part, at) => all.set(part, 32 * at)); return { digest: hex(await crypto.subtle.digest('SHA-256', all)), size };
}
/** Identifies the exact content of a library. `visit` is called after every block. */
export const libraryDigest = async (library, visit = null) => (await digestOf(bytesOf(library), visit)).digest;

export async function packLibrary(library, details, visit = null) {
  const gzip = new CompressionStream('gzip'), input = gzip.writable.getWriter(), output = new Response(gzip.readable).arrayBuffer(); output.catch(() => {}); input.closed.catch(() => {});
  const { digest, size } = await digestOf(bytesOf(library), async block => { await input.write(block); await visit?.(); }); await input.close(); const packed = new Uint8Array(await output);
  return { format: 2, kind: 'previous-library', ...details, items: Object.keys(library.providerItems ?? {}).length, size, bytes: packed.length, digest, content: toText(packed) };
}
async function* unpacked(copy) {
  if (copy?.format !== 2 || copy.kind !== 'previous-library' || typeof copy.content !== 'string') throw Error('The saved copy of your previous library cannot be read.');
  const reader = new Blob([toBytes(copy.content)]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  for (;;) { let next; try { next = await reader.read(); } catch { throw Error('The saved copy of your previous library is damaged.'); } if (next.done) return; yield next.value; }
}
/** Reads the whole copy and compares every byte with its digest, without building the library again. Throws when it differs. */
export async function checkCopy(copy, visit = null) {
  const { digest, size } = await digestOf(unpacked(copy), visit); if (digest !== copy.digest || size !== copy.size) throw Error('The saved copy of your previous library is damaged.'); return digest;
}
/** Returns the library, or throws when the copy is incomplete or altered. */
export async function unpackLibrary(copy) {
  const decoder = new TextDecoder(), parts = []; const { digest } = await digestOf(unpacked(copy), block => { parts.push(decoder.decode(block, { stream: true })); });
  if (digest !== copy.digest) throw Error('The saved copy of your previous library is damaged.'); parts.push(decoder.decode()); return JSON.parse(parts.join(''));
}
