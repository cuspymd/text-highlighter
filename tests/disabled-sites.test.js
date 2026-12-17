import { jest } from '@jest/globals';
import chrome from '../mocks/chrome.js';
import { setSiteDisabled } from '../shared/disabled-sites.js';

// The popup and the settings page change the turned-off sites through this
// one queue, so two changes started together do not overwrite each other.
describe('setSiteDisabled', () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let stored;

  beforeEach(() => {
    jest.clearAllMocks();
    stored = { disabledSites: { 'a.example': 1, 'b.example': 2 } };
    chrome.storage.local.get.mockImplementation(async () => {
      await wait(5);
      return { disabledSites: { ...stored.disabledSites } };
    });
    chrome.storage.local.set.mockImplementation(async items => {
      await wait(5);
      Object.assign(stored, items);
    });
  });

  it('runs overlapping changes one after the other, each from the latest map', async () => {
    await Promise.all([
      setSiteDisabled('a.example', false),
      setSiteDisabled('b.example', false),
      setSiteDisabled('c.example', true),
    ]);

    expect(Object.keys(stored.disabledSites)).toEqual(['c.example']);
  });

  it('returns the map it stored', async () => {
    await expect(setSiteDisabled('a.example', false)).resolves.toEqual({ 'b.example': 2 });
  });

  it('keeps going after a change that failed', async () => {
    chrome.storage.local.set.mockRejectedValueOnce(new Error('quota'));

    const failed = setSiteDisabled('a.example', false);
    const next = setSiteDisabled('b.example', false);

    await expect(failed).rejects.toThrow('quota');
    await expect(next).resolves.toEqual({ 'a.example': 1 });
  });
});
