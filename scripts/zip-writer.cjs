// Writes a .zip of a directory using only Node's built-in modules, so a
// release package can be made without installing any npm package.
//
// Entries are added in a stable order (each directory, then its contents,
// sorted by name), with a directory entry for every folder, like the
// archiver package that this replaces. File data is compressed with deflate.
// Names that are not plain ASCII are stored as UTF-8 and flagged as such
// (general purpose bit 11), so tools that read the zip keep them intact.
// ZIP64 is not supported: the archive must stay under 4 GB and 65,535 entries.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIR_SIGNATURE = 0x06054b50;
const VERSION_NEEDED = 20; // 2.0: deflate and directory entries
const VERSION_MADE_BY = (3 << 8) | 20; // made on Unix, so the mode bits are read
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const MAX_UINT32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;

let crcTable = null;

// Used when Node is older than 20.15 / 22.2 and has no zlib.crc32.
function tableCrc32(buffer) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function crc32(buffer) {
  return typeof zlib.crc32 === 'function' ? zlib.crc32(buffer) : tableCrc32(buffer);
}

function toDosDateTime(date) {
  const year = Math.max(date.getFullYear(), 1980);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

// Lists every directory and file under rootDir, as zip entry names that use
// forward slashes, with directories ending in "/".
function collectEntries(rootDir) {
  const entries = [];
  function walk(dir, prefix) {
    const children = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const child of children) {
      const fullPath = path.join(dir, child.name);
      const name = prefix + child.name;
      if (child.isDirectory()) {
        entries.push({ name: `${name}/`, fullPath, isDirectory: true });
        walk(fullPath, `${name}/`);
      } else if (child.isFile()) {
        entries.push({ name, fullPath, isDirectory: false });
      } else {
        throw new Error(`Unsupported entry (not a file or directory): ${fullPath}`);
      }
    }
  }
  walk(rootDir, '');
  return entries;
}

function buildEntry(entry) {
  const stats = fs.statSync(entry.fullPath);
  const nameBuffer = Buffer.from(entry.name, 'utf8');
  const isAscii = nameBuffer.length === entry.name.length && !/[^\x20-\x7e]/.test(entry.name);
  const { time, date } = toDosDateTime(stats.mtime);

  let data = Buffer.alloc(0);
  let compressed = data;
  let method = METHOD_STORE;
  let crc = 0;
  if (!entry.isDirectory) {
    data = fs.readFileSync(entry.fullPath);
    crc = crc32(data);
    compressed = zlib.deflateRawSync(data, { level: 9 });
    method = METHOD_DEFLATE;
  }

  const unixMode = entry.isDirectory ? (0o040000 | (stats.mode & 0o7777)) : (0o100000 | (stats.mode & 0o7777));
  const msDosAttributes = entry.isDirectory ? 0x10 : 0;

  return {
    nameBuffer,
    flags: isAscii ? 0 : FLAG_UTF8,
    method,
    time,
    date,
    crc,
    compressed,
    uncompressedSize: data.length,
    externalAttributes: ((unixMode << 16) | msDosAttributes) >>> 0,
  };
}

function localHeader(item) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(item.flags, 6);
  header.writeUInt16LE(item.method, 8);
  header.writeUInt16LE(item.time, 10);
  header.writeUInt16LE(item.date, 12);
  header.writeUInt32LE(item.crc, 14);
  header.writeUInt32LE(item.compressed.length, 18);
  header.writeUInt32LE(item.uncompressedSize, 22);
  header.writeUInt16LE(item.nameBuffer.length, 26);
  header.writeUInt16LE(0, 28); // extra field length
  return header;
}

function centralHeader(item, offset) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_MADE_BY, 4);
  header.writeUInt16LE(VERSION_NEEDED, 6);
  header.writeUInt16LE(item.flags, 8);
  header.writeUInt16LE(item.method, 10);
  header.writeUInt16LE(item.time, 12);
  header.writeUInt16LE(item.date, 14);
  header.writeUInt32LE(item.crc, 16);
  header.writeUInt32LE(item.compressed.length, 20);
  header.writeUInt32LE(item.uncompressedSize, 24);
  header.writeUInt16LE(item.nameBuffer.length, 28);
  header.writeUInt16LE(0, 30); // extra field length
  header.writeUInt16LE(0, 32); // comment length
  header.writeUInt16LE(0, 34); // disk number
  header.writeUInt16LE(0, 36); // internal attributes
  header.writeUInt32LE(item.externalAttributes, 38);
  header.writeUInt32LE(offset, 42);
  return header;
}

// Returns the zip of sourceDir's contents (sourceDir itself is not a folder
// in the zip) as a Buffer.
function createZipBuffer(sourceDir) {
  const entries = collectEntries(sourceDir);
  if (entries.length > MAX_ENTRIES) {
    throw new Error(`Too many entries for a zip without ZIP64: ${entries.length}`);
  }

  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const item = buildEntry(entry);
    if (item.uncompressedSize > MAX_UINT32 || offset > MAX_UINT32) {
      throw new Error(`File too large for a zip without ZIP64: ${entry.name}`);
    }
    const header = localHeader(item);
    parts.push(header, item.nameBuffer, item.compressed);
    central.push(centralHeader(item, offset), item.nameBuffer);
    offset += header.length + item.nameBuffer.length + item.compressed.length;
  }

  const centralDirectory = Buffer.concat(central);
  if (offset > MAX_UINT32 || offset + centralDirectory.length > MAX_UINT32) {
    throw new Error('Archive too large for a zip without ZIP64');
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL_DIR_SIGNATURE, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with the central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...parts, centralDirectory, end]);
}

// Writes the zip of sourceDir's contents to zipPath and returns its size in bytes.
function writeZip(sourceDir, zipPath) {
  const buffer = createZipBuffer(sourceDir);
  fs.writeFileSync(zipPath, buffer);
  return buffer.length;
}

module.exports = { createZipBuffer, writeZip, crc32, tableCrc32 };
