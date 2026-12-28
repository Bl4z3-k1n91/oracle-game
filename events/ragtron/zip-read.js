import { inflateRawSync } from "node:zlib";

const MAX_ENTRY_BYTES = 1024 * 1024;
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Extract a single exact root-level UTF-8 text entry from a trusted local ZIP buffer.
 * Enforces: single-disk archive, root-only filename, no encryption, no symlinks,
 * no duplicates, STORE (0) or DEFLATE (8) only, bounded size, CRC-32 match, strict UTF-8.
 */
export function extractZipTextEntry(zipBuffer, entryName) {
  if (typeof entryName !== "string" || !entryName || /[/\\]|\.\./.test(entryName) || entryName.startsWith(".")) {
    throw new Error("Only exact root-level filenames are permitted.");
  }
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("Invalid ZIP archive.");
  }
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let offset = zipBuffer.length - 22; offset >= minOffset; offset--) {
    if (zipBuffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("ZIP end-of-central-directory marker missing.");
  const diskNumber = zipBuffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = zipBuffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = zipBuffer.readUInt16LE(eocdOffset + 8);
  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== entryCount) {
    throw new Error("Multi-disk ZIP archives are not supported.");
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Corrupt ZIP central directory bounds.");
  }

  let cursor = cdOffset;
  let match = null;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdOffset + cdSize || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupt ZIP central directory.");
    }
    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttr = zipBuffer.readUInt32LE(cursor + 38);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error("Truncated ZIP central directory entry.");
    }
    const name = UTF8_FATAL.decode(zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name !== entryName) continue;
    if (match) throw new Error(`Duplicate ZIP entry ${entryName}.`);
    if (flags & 0x1) throw new Error("Encrypted ZIP entries are not allowed.");
    const mode = externalAttr >>> 16;
    if ((mode & 0o170000) === 0o120000) throw new Error("Symbolic link ZIP entries are not allowed.");
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`${entryName} exceeds size limit.`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method}.`);
    }
    match = { flags, method, expectedCrc, compressedSize, uncompressedSize, localOffset };
  }

  if (cursor !== cdOffset + cdSize) {
    throw new Error("Corrupt ZIP central directory length.");
  }
  if (!match) throw new Error(`ZIP entry ${entryName} not found.`);

  const { method, expectedCrc, compressedSize, uncompressedSize, localOffset } = match;
  if (localOffset + 30 > cdOffset || zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
    throw new Error("Corrupt ZIP local file header.");
  }
  const localFlags = zipBuffer.readUInt16LE(localOffset + 6);
  const localMethod = zipBuffer.readUInt16LE(localOffset + 8);
  const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
  const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
  if ((localFlags & 0x1) || localMethod !== method) {
    throw new Error("Mismatched ZIP local header flags or method.");
  }
  const localNameEnd = localOffset + 30 + localNameLen;
  if (localNameEnd + localExtraLen > cdOffset) throw new Error("Truncated ZIP local header.");
  const localName = UTF8_FATAL.decode(zipBuffer.subarray(localOffset + 30, localNameEnd));
  if (localName !== entryName) throw new Error("ZIP local header name does not match central directory.");

  const dataStart = localNameEnd + localExtraLen;
  const dataEnd = dataStart + compressedSize;
  if (dataEnd > cdOffset) throw new Error("Truncated ZIP entry.");
  const payload = zipBuffer.subarray(dataStart, dataEnd);
  let raw;
  if (method === 0) {
    raw = payload;
  } else {
    raw = inflateRawSync(payload, { maxOutputLength: MAX_ENTRY_BYTES });
  }
  if (raw.length !== uncompressedSize) {
    throw new Error(`ZIP entry ${entryName} size mismatch.`);
  }
  if (crc32(raw) !== expectedCrc) {
    throw new Error(`ZIP entry ${entryName} failed CRC-32 check.`);
  }
  return UTF8_FATAL.decode(raw);
}
