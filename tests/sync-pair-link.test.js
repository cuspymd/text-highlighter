import { generateSyncCode, normalizeSyncCode, deriveSyncKeys } from '../shared/crypto-utils.js';
import {
  SYNC_PAIR_PAGE_URL,
  buildSyncPairLink,
  isSyncPairPageUrl,
  parseSyncPairFragment,
  splitSyncPairLink,
  syncCodeCheckString,
} from '../shared/sync-pair-link.js';
import { encodeQr, createQrSvg } from '../shared/qr-svg.js';
import fs from 'fs';

describe('normalizeSyncCode', () => {
  it('gives every spelling of a code the same grouped form', () => {
    const code = generateSyncCode();
    const compact = code.replace(/-/g, '');

    expect(normalizeSyncCode(code)).toBe(code);
    expect(normalizeSyncCode(compact.toLowerCase())).toBe(code);
    expect(normalizeSyncCode(` ${compact} `)).toBe(code);
  });

  it('refuses what is not a whole sync code', () => {
    expect(normalizeSyncCode('ABCD-EFGH-IJKL')).toBeNull();
    expect(normalizeSyncCode('not a code!')).toBeNull();
    expect(normalizeSyncCode('')).toBeNull();
    expect(normalizeSyncCode(undefined)).toBeNull();
  });
});

describe('sync pair link', () => {
  it('carries the code after # on the pair page, and reads it back', async () => {
    const code = generateSyncCode();
    const link = buildSyncPairLink(code);

    expect(link.startsWith(`${SYNC_PAIR_PAGE_URL}#`)).toBe(true);
    expect(new URL(link).search).toBe('');

    const received = parseSyncPairFragment(new URL(link).hash);
    expect(received).toBe(code);
    // The same keys, so the phone joins the same cloud copy.
    const [a, b] = await Promise.all([deriveSyncKeys(code), deriveSyncKeys(received)]);
    expect(b.keyId).toBe(a.keyId);
  });

  it('builds no link for something that is not a sync code', () => {
    expect(buildSyncPairLink('ABCD-EFGH-IJKL')).toBeNull();
    expect(buildSyncPairLink('')).toBeNull();
  });

  it('reads no code out of a fragment that is not one', () => {
    expect(parseSyncPairFragment('')).toBeNull();
    expect(parseSyncPairFragment('#')).toBeNull();
    expect(parseSyncPairFragment('#ABCD')).toBeNull();
    expect(parseSyncPairFragment('#<script>alert(1)</script>')).toBeNull();
    expect(parseSyncPairFragment(`#${generateSyncCode()}&next=https://example.com`)).toBeNull();
    expect(parseSyncPairFragment(null)).toBeNull();
  });

  it('knows the pair page by origin and path only', () => {
    expect(isSyncPairPageUrl(SYNC_PAIR_PAGE_URL)).toBe(true);
    expect(isSyncPairPageUrl(`${SYNC_PAIR_PAGE_URL}#ABC`)).toBe(true);
    expect(isSyncPairPageUrl(`${SYNC_PAIR_PAGE_URL}index.html`)).toBe(true);

    expect(isSyncPairPageUrl('https://cuspymd.github.io/text-highlighter/')).toBe(false);
    expect(isSyncPairPageUrl('https://cuspymd.github.io/text-highlighter/pair/other.html')).toBe(false);
    expect(isSyncPairPageUrl('https://evil.example/text-highlighter/pair/')).toBe(false);
    expect(isSyncPairPageUrl('https://cuspymd.github.io.evil.example/text-highlighter/pair/')).toBe(false);
    expect(isSyncPairPageUrl('http://cuspymd.github.io/text-highlighter/pair/')).toBe(false);
    expect(isSyncPairPageUrl('not a url')).toBe(false);
    expect(isSyncPairPageUrl(undefined)).toBe(false);
  });

  it('checks with the code\'s first group, the part the settings page shows unmasked', () => {
    const code = generateSyncCode();
    expect(syncCodeCheckString(code)).toBe(code.split('-')[0]);
    expect(syncCodeCheckString(code.replace(/-/g, '').toLowerCase())).toBe(code.split('-')[0]);
    expect(syncCodeCheckString('nope')).toBeNull();
  });

  it('splits the link at # into the address and the code', () => {
    const code = generateSyncCode();
    const { address, code: part } = splitSyncPairLink(buildSyncPairLink(code));

    expect(address).toBe(`${SYNC_PAIR_PAGE_URL}#`);
    expect(part).toBe(code.replace(/-/g, ''));
  });

  // The content script's manifest match and the constants describe one page.
  it('is the page the pair content script is injected into, in both manifests', () => {
    for (const file of ['manifest.json', 'manifest-firefox.json']) {
      const manifest = JSON.parse(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
      const entry = manifest.content_scripts.find(e => e.js.includes('content-scripts/sync-pair-link.js'));
      expect(entry).toEqual({
        matches: [`${SYNC_PAIR_PAGE_URL}*`],
        js: ['content-scripts/sync-pair-link.js'],
        run_at: 'document_start',
      });
    }
  });
});

describe('QR code of the pair link', () => {
  it('fits the link in a small QR code', () => {
    const { address, code } = splitSyncPairLink(buildSyncPairLink(generateSyncCode()));
    const qr = encodeQr({ bytes: address, alphanumeric: code });

    // Version 5 or 6 (37-41 modules a side): small enough to scan off a screen.
    expect(qr.version).toBeLessThanOrEqual(6);
    expect(qr.size).toBe(qr.version * 4 + 17);
  });

  it('draws dark modules on white, with a quiet zone', () => {
    const qr = encodeQr({ bytes: 'https://example.com/#', alphanumeric: 'ABC123' });
    const svg = createQrSvg(qr, { label: 'QR' });

    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${qr.size + 8} ${qr.size + 8}`);
    expect(svg.getAttribute('aria-label')).toBe('QR');
    expect(svg.querySelector('rect').getAttribute('fill')).toBe('#ffffff');
    const path = svg.querySelector('path');
    expect(path.getAttribute('fill')).toBe('#000000');
    // The top-left finder pattern starts at the quiet zone's edge.
    expect(path.getAttribute('d').startsWith('M4,4h1v1h-1z')).toBe(true);
  });
});
