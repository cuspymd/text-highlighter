import { jest } from '@jest/globals';
import fs from 'fs';
import chrome from '../mocks/chrome.js';
import { generateSyncCode } from '../shared/crypto-utils.js';
import { SYNC_PAIR_PAGE_URL } from '../shared/sync-pair-link.js';
import { SYNC_PAIR_REQUEST_TTL_MS } from '../constants/cloud-sync-config.js';
import { SESSION_KEYS } from '../constants/storage-keys.js';

const SETTINGS_URL = 'chrome-extension://test/settings.html?pair=1';

describe('pairing from a scanned link', () => {
  let receiveSyncPairLink;
  let takeSyncPairRequest;
  let code;

  beforeEach(async () => {
    jest.clearAllMocks();
    delete chrome.storage.session;
    jest.resetModules();
    ({ receiveSyncPairLink, takeSyncPairRequest } = await import('../background/sync-pair.js'));
    code = generateSyncCode();
  });

  afterEach(() => {
    jest.useRealTimers();
    delete chrome.storage.session;
  });

  function pairPageSender(overrides = {}) {
    return { tab: { id: 7 }, frameId: 0, url: SYNC_PAIR_PAGE_URL, ...overrides };
  }

  const settingsPage = { url: 'chrome-extension://test/settings.html?pair=1', tab: { id: 7 } };

  it('keeps the code and opens the settings page in the same tab', async () => {
    const result = await receiveSyncPairLink(code.replace(/-/g, ''), pairPageSender());

    expect(result).toEqual({ success: true });
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { url: SETTINGS_URL });
    expect(await takeSyncPairRequest(settingsPage)).toEqual({ success: true, code });
  });

  it('hands the code over once', async () => {
    await receiveSyncPairLink(code, pairPageSender());

    await takeSyncPairRequest(settingsPage);
    expect(await takeSyncPairRequest(settingsPage)).toEqual({ success: true, code: null });
  });

  it('opens a new tab when the pair tab cannot be navigated', async () => {
    chrome.tabs.update.mockRejectedValueOnce(new Error('No tab'));

    await receiveSyncPairLink(code, pairPageSender());

    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: SETTINGS_URL });
  });

  it.each([
    ['another site', { url: 'https://example.com/text-highlighter/pair/' }],
    ['another page of the docs site', { url: 'https://cuspymd.github.io/text-highlighter/guide/' }],
    ['a frame inside the pair page', { frameId: 3 }],
    ['no tab at all', { tab: undefined }],
  ])('ignores a link sent from %s', async (_label, overrides) => {
    const result = await receiveSyncPairLink(code, pairPageSender(overrides));

    expect(result.success).toBe(false);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(await takeSyncPairRequest(settingsPage)).toEqual({ success: true, code: null });
  });

  it('ignores a fragment that holds no sync code', async () => {
    const result = await receiveSyncPairLink('ABCD-EFGH', pairPageSender());

    expect(result.success).toBe(false);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  it('gives the code only to an extension page', async () => {
    await receiveSyncPairLink(code, pairPageSender());

    const fromPage = await takeSyncPairRequest({ url: 'https://example.com/', tab: { id: 2 } });
    expect(fromPage.success).toBe(false);
    expect(await takeSyncPairRequest(settingsPage)).toEqual({ success: true, code });
  });

  it('lets a request expire', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    await receiveSyncPairLink(code, pairPageSender());

    jest.setSystemTime(1_000_000 + SYNC_PAIR_REQUEST_TTL_MS + 1);

    expect(await takeSyncPairRequest(settingsPage)).toEqual({ success: true, code: null });
  });

  it('keeps the request in session storage, where one is', async () => {
    const store = {};
    chrome.storage.session = {
      get: jest.fn(async key => (key in store ? { [key]: store[key] } : {})),
      set: jest.fn(async values => Object.assign(store, values)),
      remove: jest.fn(async key => { delete store[key]; }),
    };

    await receiveSyncPairLink(code, pairPageSender());
    expect(store[SESSION_KEYS.SYNC_PAIR_REQUEST]).toEqual({ code, createdAt: expect.any(Number) });

    // A restarted background has lost its memory but not session storage.
    jest.resetModules();
    const fresh = await import('../background/sync-pair.js');
    expect(await fresh.takeSyncPairRequest(settingsPage)).toEqual({ success: true, code });
    expect(store[SESSION_KEYS.SYNC_PAIR_REQUEST]).toBeUndefined();
  });
});

describe('the pair page content script', () => {
  const source = fs.readFileSync(new URL('../content-scripts/sync-pair-link.js', import.meta.url), 'utf8');

  beforeEach(() => {
    jest.clearAllMocks();
    delete document.documentElement.dataset.marksPair;
  });

  function runOn(hash) {
    window.history.replaceState(null, '', `/text-highlighter/pair/${hash}`);
    new Function(source)();
  }

  it('takes the code out of the address and hands it to the background', async () => {
    chrome.runtime.sendMessage.mockResolvedValue({ success: true });

    runOn('#ABCDEFGH');
    await Promise.resolve();

    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/text-highlighter/pair/');
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'openSyncPairLink', fragment: 'ABCDEFGH' });
    expect(document.documentElement.dataset.marksPair).toBe('received');
  });

  it('marks the page when the background refuses the link', async () => {
    chrome.runtime.sendMessage.mockResolvedValue({ success: false });

    runOn('#nonsense');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(document.documentElement.dataset.marksPair).toBe('failed');
  });

  it('does nothing without a fragment', () => {
    runOn('');

    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.marksPair).toBeUndefined();
  });
});
