import { browserAPI } from './browser-api.js';
import { STORAGE_KEYS } from '../constants/storage-keys.js';
import '../content-scripts/site-core.js';

const siteCore = window.TextHighlighterSiteCore;

// The last write this page started. Each one waits for it, so writes run one at
// a time and each reads the map the previous one wrote.
let lastWrite = Promise.resolve();

/**
 * Turn Marks off or back on for `site`, and return the map as stored.
 *
 * Turning a site on or off is a read-modify-write of one map in storage.local.
 * Two of them started close together - say "Turn on" pressed on two rows of the
 * settings list - would both read the same map, and the second write would put
 * back the site the first one removed. So this page's writes are queued: a
 * write starts only once the one before it has finished.
 *
 * The queue is per page. The popup and the settings page each have their own,
 * which is enough for one person, who works in one of them at a time.
 *
 * @param {string} site  A site key, as siteKeyForUrl gives it.
 * @param {boolean} disabled
 * @returns {Promise<Record<string, number>>}
 */
export function setSiteDisabled(site, disabled) {
  const write = lastWrite.then(async () => {
    const key = STORAGE_KEYS.DISABLED_SITES;
    const result = await browserAPI.storage.local.get([key]);
    const next = siteCore.withSiteDisabled(result && result[key], site, disabled, Date.now());
    await browserAPI.storage.local.set({ [key]: next });
    return next;
  });
  // A failed write must not stop the ones queued behind it.
  lastWrite = write.catch(() => {});
  return write;
}
