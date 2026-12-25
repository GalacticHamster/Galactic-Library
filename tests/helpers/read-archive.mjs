// SPDX-License-Identifier: GPL-3.0-or-later
import { inflateRawSync } from 'node:zlib';
/** The files of a release archive as a Map from path to bytes. */
export function readArchive(bytes) {
  const files = new Map(); let end = bytes.length - 22; while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--; if (end < 0) throw Error('Not a ZIP archive.');
  let at = bytes.readUInt32LE(end + 16);
  for (let n = bytes.readUInt16LE(end + 10); n > 0; n--) {
    const method = bytes.readUInt16LE(at + 10), size = bytes.readUInt32LE(at + 20), length = bytes.readUInt16LE(at + 28), offset = bytes.readUInt32LE(at + 42), name = bytes.subarray(at + 46, at + 46 + length).toString(), start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28), packed = bytes.subarray(start, start + size);
    if (name.split('/').includes('..') || ![0, 8].includes(method)) throw Error(`Unexpected entry: ${name}`);
    if (!name.endsWith('/')) files.set(name.replaceAll('\\', '/'), method === 8 ? inflateRawSync(packed) : packed); at += 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return files;
}
