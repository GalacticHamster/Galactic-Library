// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * One compressed copy of a library, kept for a limited time after the move to the new
 * storage. It is an archive, not a library: no code opens it as the current library.
 */
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
export const textDigest = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
// Extension storage in Chrome keeps JSON only, so the bytes are stored as text.
function toText(bytes) { const parts = []; for (let at = 0; at < bytes.length; at += 24576) parts.push(btoa(String.fromCharCode(...bytes.subarray(at, at + 24576)))); return parts.join(''); }
function toBytes(text) { const raw = atob(text), bytes = new Uint8Array(raw.length); for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at); return bytes; }

export async function packLibrary(library, details) {
  const text = JSON.stringify(library), packed = await through(new TextEncoder().encode(text), new CompressionStream('gzip'));
  return { format: 1, kind: 'previous-library', ...details, items: Object.keys(library.providerItems ?? {}).length, characters: text.length, bytes: packed.length, digest: await textDigest(text), content: toText(packed) };
}
/** Returns the library, or throws when the copy is incomplete or altered. */
export async function unpackLibrary(copy) {
  if (copy?.format !== 1 || copy.kind !== 'previous-library' || typeof copy.content !== 'string') throw Error('The saved copy of your previous library cannot be read.');
  let text; try { text = new TextDecoder().decode(await through(toBytes(copy.content), new DecompressionStream('gzip'))); } catch { throw Error('The saved copy of your previous library is damaged.'); }
  if (await textDigest(text) !== copy.digest) throw Error('The saved copy of your previous library is damaged.');
  return JSON.parse(text);
}
