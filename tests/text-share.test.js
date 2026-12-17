import { jest } from '@jest/globals';
import {
  SHARE_TEXT_MAX_LENGTH,
  canShareText,
  downloadTextFile,
  shareText,
} from '../shared/text-share.js';

describe('shareText', () => {
  afterEach(() => {
    delete navigator.share;
    delete navigator.canShare;
  });

  function giveShareSheet(share, canShare) {
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    if (canShare) Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true });
  }

  it('reports no share sheet when the browser has none', async () => {
    expect(canShareText()).toBe(false);
    await expect(shareText({ text: 'quote' })).resolves.toBe('unavailable');
  });

  it('hands the text and title to the share sheet', async () => {
    const share = jest.fn().mockResolvedValue(undefined);
    giveShareSheet(share);

    expect(canShareText()).toBe(true);
    await expect(shareText({ text: '> quote', title: 'Page' })).resolves.toBe('shared');
    expect(share).toHaveBeenCalledWith({ title: 'Page', text: '> quote' });
  });

  it('leaves the title out when there is none', async () => {
    const share = jest.fn().mockResolvedValue(undefined);
    giveShareSheet(share);

    await shareText({ text: 'quote' });
    expect(share).toHaveBeenCalledWith({ text: 'quote' });
  });

  it('treats a closed share sheet as a choice, not a failure', async () => {
    giveShareSheet(jest.fn().mockRejectedValue(new DOMException('dismissed', 'AbortError')));

    await expect(shareText({ text: 'quote' })).resolves.toBe('cancelled');
  });

  it('reports a refused share so the caller can fall back', async () => {
    giveShareSheet(jest.fn().mockRejectedValue(new DOMException('no activation', 'NotAllowedError')));

    await expect(shareText({ text: 'quote' })).resolves.toBe('failed');
  });

  it('does not open the share sheet for text it says it cannot take', async () => {
    const share = jest.fn();
    giveShareSheet(share, jest.fn(() => false));

    await expect(shareText({ text: 'quote' })).resolves.toBe('unavailable');
    expect(share).not.toHaveBeenCalled();
  });

  it('keeps text too large for an Android share out of the share sheet', async () => {
    const share = jest.fn();
    giveShareSheet(share);

    await expect(shareText({ text: 'x'.repeat(SHARE_TEXT_MAX_LENGTH + 1) })).resolves.toBe('unavailable');
    await expect(shareText({ text: '' })).resolves.toBe('unavailable');
    expect(share).not.toHaveBeenCalled();
  });
});

describe('downloadTextFile', () => {
  let saved;

  beforeEach(() => {
    saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = jest.fn(() => 'blob:file');
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    URL.createObjectURL = saved.create;
    URL.revokeObjectURL = saved.revoke;
    jest.restoreAllMocks();
  });

  it('saves the text under the given name and cleans up after itself', () => {
    const clicked = [];
    jest.spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function () { clicked.push({ name: this.download, href: this.href }); });

    downloadTextFile('# Notes', 'notes.md', 'text/markdown');

    const blob = URL.createObjectURL.mock.calls[0][0];
    expect(blob.type).toBe('text/markdown');
    expect(clicked).toEqual([{ name: 'notes.md', href: 'blob:file' }]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:file');
    expect(document.querySelector('a[download]')).toBeNull();
  });
});
