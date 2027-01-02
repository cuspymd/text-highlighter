/**
 * @jest-environment node
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import zipWriter from '../scripts/zip-writer.cjs';

const { createZipBuffer, writeZip, crc32, tableCrc32 } = zipWriter;

// Reads a zip through its central directory, the way extension stores and
// unzip tools do, and returns each entry with its decompressed data.
function readZip(buffer) {
  const endOffset = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(endOffset).toBeGreaterThanOrEqual(0);
  const count = buffer.readUInt16LE(endOffset + 10);
  let offset = buffer.readUInt32LE(endOffset + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    expect(buffer.readUInt32LE(offset)).toBe(0x02014b50);
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    expect(buffer.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength)).toBe(name);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    expect(data.length).toBe(size);
    expect(crc32(data)).toBe(crc);

    entries.push({ name, flags, method, data, mode: externalAttributes >>> 16 });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('zip writer used by version-deploy', () => {
  let rootDir;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-writer-'));
    fs.mkdirSync(path.join(rootDir, '_locales', 'ko'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'images'));
    fs.writeFileSync(path.join(rootDir, 'manifest.json'), '{"name":"Marks"}\n');
    fs.writeFileSync(path.join(rootDir, '_locales', 'ko', 'messages.json'), '{"a":"하이라이트"}');
    fs.writeFileSync(path.join(rootDir, 'images', 'icon.png'), Buffer.from([0, 255, 1, 254, 2, 253]));
    fs.writeFileSync(path.join(rootDir, '설명서.txt'), 'é'.repeat(5000));
    fs.writeFileSync(path.join(rootDir, 'empty.txt'), '');
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  test('stores every folder and file, in a stable order, with the same bytes', () => {
    const entries = readZip(createZipBuffer(rootDir));

    expect(entries.map(entry => entry.name)).toEqual([
      '_locales/',
      '_locales/ko/',
      '_locales/ko/messages.json',
      'empty.txt',
      'images/',
      'images/icon.png',
      'manifest.json',
      '설명서.txt',
    ]);
    for (const entry of entries.filter(e => !e.name.endsWith('/'))) {
      expect(entry.data.equals(fs.readFileSync(path.join(rootDir, entry.name)))).toBe(true);
    }
  });

  test('keeps names that are not ASCII intact and flags them as UTF-8', () => {
    const entries = readZip(createZipBuffer(rootDir));
    const korean = entries.find(entry => entry.name === '설명서.txt');
    const ascii = entries.find(entry => entry.name === 'manifest.json');

    expect(korean.flags & 0x0800).toBe(0x0800);
    expect(ascii.flags & 0x0800).toBe(0);
  });

  test('compresses files and marks folders and files with Unix types', () => {
    const entries = readZip(createZipBuffer(rootDir));
    const folder = entries.find(entry => entry.name === 'images/');
    const text = entries.find(entry => entry.name === '설명서.txt');

    expect(folder.method).toBe(0);
    expect(folder.data.length).toBe(0);
    expect(folder.mode & 0o170000).toBe(0o040000);
    expect(text.method).toBe(8);
    expect(text.mode & 0o170000).toBe(0o100000);
  });

  test('writeZip writes the archive and returns its size', () => {
    const zipPath = path.join(os.tmpdir(), `zip-writer-${process.pid}.zip`);
    try {
      const size = writeZip(rootDir, zipPath);
      expect(fs.statSync(zipPath).size).toBe(size);
      expect(readZip(fs.readFileSync(zipPath))).toHaveLength(8);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  });

  test('crc32 matches the standard check value, with or without zlib.crc32', () => {
    const sample = Buffer.from('123456789');
    expect(crc32(sample)).toBe(0xcbf43926);
    expect(tableCrc32(sample)).toBe(0xcbf43926);
    const bytes = fs.readFileSync(path.join(rootDir, '설명서.txt'));
    expect(tableCrc32(bytes)).toBe(crc32(bytes));
  });
});
