// Pairing from a scanned QR code. The phone's camera opens the pair link in the
// browser, content-scripts/sync-pair-link.js reads the code out of its fragment
// and sends it here, and this module keeps it until the settings page - which
// it opens in the same tab - has asked the person to confirm. Nothing pairs on
// the scan alone: a QR code from someone else would otherwise connect this
// device to their cloud copy and send every new highlight there.
import { browserAPI } from '../shared/browser-api.js';
import { debugLog } from '../shared/logger.js';
import { SESSION_KEYS } from '../constants/storage-keys.js';
import { SYNC_PAIR_REQUEST_TTL_MS } from '../constants/cloud-sync-config.js';
import { isSyncPairPageUrl, parseSyncPairFragment } from '../shared/sync-pair-link.js';

const SETTINGS_PAIR_PATH = 'settings.html?pair=1';

// storage.session keeps the request across a background restart (an event page
// or service worker can stop between the scan and the settings page asking),
// and never writes the code to disk. Memory covers a browser without it.
let pendingInMemory = null;

async function storeRequest(request) {
  pendingInMemory = request;
  if (!browserAPI.storage.session) return;
  try {
    if (request) {
      await browserAPI.storage.session.set({ [SESSION_KEYS.SYNC_PAIR_REQUEST]: request });
    } else {
      await browserAPI.storage.session.remove(SESSION_KEYS.SYNC_PAIR_REQUEST);
    }
  } catch (error) {
    debugLog('Could not store the pair request:', error);
  }
}

async function readRequest() {
  if (browserAPI.storage.session) {
    try {
      const result = await browserAPI.storage.session.get(SESSION_KEYS.SYNC_PAIR_REQUEST);
      if (result[SESSION_KEYS.SYNC_PAIR_REQUEST]) return result[SESSION_KEYS.SYNC_PAIR_REQUEST];
    } catch (error) {
      debugLog('Could not read the pair request:', error);
    }
  }
  return pendingInMemory;
}

/**
 * A pair link was opened. `sender` is filled in by the browser, not the page,
 * so the checks on it hold even against a page that sends its own messages:
 * only the top frame of the pair page itself can start a request.
 */
export async function receiveSyncPairLink(fragment, sender) {
  if (!sender || !sender.tab || sender.frameId !== 0 || !isSyncPairPageUrl(sender.url)) {
    return { success: false, error: 'Not sent from the pair page' };
  }
  const code = parseSyncPairFragment(fragment);
  if (!code) return { success: false, error: 'The pair link holds no sync code' };

  await storeRequest({ code, createdAt: Date.now() });

  // The pair page has done its job, so the settings page takes its tab. A tab
  // the extension cannot navigate gets a new one.
  const url = browserAPI.runtime.getURL(SETTINGS_PAIR_PATH);
  try {
    await browserAPI.tabs.update(sender.tab.id, { url });
  } catch (error) {
    debugLog('Could not open the settings page in the pair tab:', error);
    await browserAPI.tabs.create({ url });
  }
  return { success: true };
}

/**
 * Hand the waiting request to the settings page, once. Answers `code: null`
 * when nothing waits or the request is older than SYNC_PAIR_REQUEST_TTL_MS.
 */
export async function takeSyncPairRequest(sender) {
  const extensionRoot = browserAPI.runtime.getURL('');
  if (!sender || typeof sender.url !== 'string' || !sender.url.startsWith(extensionRoot)) {
    return { success: false, error: 'Only an extension page can take the pair request' };
  }
  const request = await readRequest();
  await storeRequest(null);
  if (!request || typeof request.createdAt !== 'number' ||
      Date.now() - request.createdAt > SYNC_PAIR_REQUEST_TTL_MS) {
    return { success: true, code: null };
  }
  return { success: true, code: request.code };
}
