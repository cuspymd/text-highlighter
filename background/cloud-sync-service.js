import { browserAPI } from '../shared/browser-api.js';
import { debugLog, errorLog } from '../shared/logger.js';
import { broadcastToTabsByUrl } from '../shared/tab-broadcast.js';
import { STORAGE_KEYS, CLOUD_SYNC_KEYS, isPageKey } from '../constants/storage-keys.js';
import {
  CLOUD_SYNC_ENDPOINT_BASE,
  CLOUD_SYNC_ALARM_NAME,
  CLOUD_SYNC_ALARM_PERIOD_MINUTES,
  CLOUD_SYNC_MAX_BODY_BYTES,
  CLOUD_SYNC_NETWORK_ERROR,
} from '../constants/cloud-sync-config.js';
import { generateSyncCode, deriveSyncKeys, encryptBlob, decryptBlob, estimateEncryptedEnvelopeBytes } from '../shared/crypto-utils.js';
import { mergeHighlights, cleanupTombstones, mergeTombstonesByMax } from './sync-service.js';
import { applySettingsFromSync } from './settings-service.js';

function byteLength(text) {
  return new TextEncoder().encode(text).byteLength;
}

// fetch rejects only when no answer came back: offline, or a phone that holds
// background traffic back. An HTTP error status is an answer and resolves.
async function fetchFromSyncServer(url, options) {
  try {
    return await fetch(url, options);
  } catch (e) {
    debugLog('Cloud sync server unreachable:', e.message);
    throw new Error(CLOUD_SYNC_NETWORK_ERROR);
  }
}

function emptyBlob() {
  return {
    version: 1,
    updatedAt: 0,
    settings: {
      customColors: [],
      minimapVisible: true,
      selectionControlsVisible: true,
      shortcutColorMap: null,
      updatedAt: 0,
    },
    pages: {},
    deletedUrls: {},
  };
}

/**
 * Build the full local blob to be encrypted and pushed, mirroring the shape
 * described in arch-docs/cloudflare-kv-based-sync-design.md section 4.
 */
// One page as storage.local holds it, in blob shape - or null when `all` has no
// highlight list under that url.
function readLocalPage(all, url) {
  if (!isPageKey(url, all[url])) return null;
  const meta = all[`${url}${STORAGE_KEYS.META_SUFFIX}`] || {};
  return {
    title: meta.title || '',
    lastUpdated: meta.lastUpdated || '',
    highlights: all[url],
    deletedGroupIds: meta.deletedGroupIds || {},
  };
}

async function buildLocalBlob() {
  const all = await browserAPI.storage.local.get(null);

  const pages = {};
  for (const key of Object.keys(all)) {
    const page = readLocalPage(all, key);
    if (page) pages[key] = page;
  }

  const deletedUrls = all[CLOUD_SYNC_KEYS.DELETED_URLS] || {};
  cleanupTombstones(deletedUrls);

  // A key this device has no value for is left out rather than sent as its
  // default. The merge takes the newer settings object whole, and every save -
  // a minimap toggle, a custom colour - stamps this device's settings as the
  // newest, so a `false` nobody chose would disable the setting on every paired
  // device. Absent means "no opinion": applySettingsFromSync skips what is not
  // there, and the value arrives the first time a device that has one syncs.
  const settings = {
    customColors: all[STORAGE_KEYS.CUSTOM_COLORS] || [],
    minimapVisible: all[STORAGE_KEYS.MINIMAP_VISIBLE] !== undefined ? all[STORAGE_KEYS.MINIMAP_VISIBLE] : true,
    selectionControlsVisible: all[STORAGE_KEYS.SELECTION_CONTROLS_VISIBLE] !== undefined
      ? all[STORAGE_KEYS.SELECTION_CONTROLS_VISIBLE]
      : true,
    shortcutColorMap: all[STORAGE_KEYS.SHORTCUT_COLOR_MAP] || null,
    updatedAt: all[CLOUD_SYNC_KEYS.SETTINGS_UPDATED_AT] || 0,
  };

  if (all[STORAGE_KEYS.ONE_CLICK_HIGHLIGHT] !== undefined) {
    settings.oneClickHighlightEnabled = all[STORAGE_KEYS.ONE_CLICK_HIGHLIGHT] === true;
  }

  if (all[STORAGE_KEYS.HIDE_DEFAULT_COLORS] !== undefined) {
    settings.hideDefaultColors = all[STORAGE_KEYS.HIDE_DEFAULT_COLORS] === true;
  }

  return {
    version: 1,
    updatedAt: Date.now(),
    settings,
    pages,
    deletedUrls,
  };
}

function pageTimestamp(page) {
  if (!page || !page.lastUpdated) return 0;
  const t = new Date(page.lastUpdated).getTime();
  return Number.isNaN(t) ? 0 : t;
}

// The newer settings object wins, but a field it does not carry is not a
// decision to clear that field: a device with no value for a setting leaves it
// out (see buildLocalBlob), and the value the other side does have has to
// survive the merge - otherwise the cloud record of it is gone, and the next
// device to pair reads no value at all.
//
// The newer object is returned as it is when it lacks nothing, because
// runCloudSync compares identity to decide whether the settings have to be
// applied and broadcast at all.
function fillAbsentSettings(newer, older) {
  const absent = Object.keys(older).filter(key => !(key in newer));
  if (absent.length === 0) return newer;

  const filled = { ...newer };
  absent.forEach(key => { filled[key] = older[key]; });
  return filled;
}

/**
 * Merge local and remote blobs. Per-page highlight merging reuses mergeHighlights
 * (the same conflict resolution used by browser storage.sync). Page-level tombstones
 * are resolved the same way mergeHighlights resolves group-level tombstones: a
 * deletion wins unless one side has since recreated the page with a newer lastUpdated.
 */
export function mergeBlobs(localBlob, remoteBlob) {
  const deletedUrls = mergeTombstonesByMax(localBlob.deletedUrls, remoteBlob.deletedUrls);

  const allUrls = new Set([...Object.keys(localBlob.pages), ...Object.keys(remoteBlob.pages)]);
  const pages = {};

  for (const url of allUrls) {
    const localPage = localBlob.pages[url];
    const remotePage = remoteBlob.pages[url];

    const deletedAt = deletedUrls[url];
    const localTime = pageTimestamp(localPage);
    const remoteTime = pageTimestamp(remotePage);

    if (deletedAt && deletedAt > Math.max(localTime, remoteTime)) {
      continue; // Neither side has touched this page since the deletion; stays deleted.
    }

    const merged = mergeHighlights(
      { highlights: (localPage && localPage.highlights) || [], deletedGroupIds: (localPage && localPage.deletedGroupIds) || {} },
      { highlights: (remotePage && remotePage.highlights) || [], deletedGroupIds: (remotePage && remotePage.deletedGroupIds) || {} }
    );

    pages[url] = {
      title: (localPage && localPage.title) || (remotePage && remotePage.title) || '',
      lastUpdated: (localTime >= remoteTime ? localPage && localPage.lastUpdated : remotePage && remotePage.lastUpdated) || '',
      highlights: merged.highlights,
      deletedGroupIds: merged.deletedGroupIds,
    };
  }

  const localSettingsAt = localBlob.settings.updatedAt || 0;
  const remoteSettingsAt = remoteBlob.settings.updatedAt || 0;
  const remoteIsNewer = remoteSettingsAt > localSettingsAt;
  const settings = fillAbsentSettings(
    remoteIsNewer ? remoteBlob.settings : localBlob.settings,
    remoteIsNewer ? localBlob.settings : remoteBlob.settings,
  );

  return {
    version: 1,
    updatedAt: Date.now(),
    settings,
    pages,
    deletedUrls,
  };
}

function isSameHighlightState(a, b) {
  return JSON.stringify(a || []) === JSON.stringify(b || []);
}

function sortedEntries(obj) {
  const sorted = {};
  for (const key of Object.keys(obj || {}).sort()) {
    sorted[key] = obj[key];
  }
  return sorted;
}

function canonicalPage(page) {
  if (!page) return null;
  const highlights = [...(page.highlights || [])].sort((a, b) =>
    (a.groupId || '').localeCompare(b.groupId || '')
  );
  return {
    title: page.title || '',
    lastUpdated: page.lastUpdated || '',
    highlights,
    deletedGroupIds: sortedEntries(page.deletedGroupIds),
  };
}

/**
 * Order-insensitive comparison of the syncable content of two blobs. Ignores
 * the top-level `updatedAt` stamp (regenerated on every merge, carries no
 * signal about whether anything changed) and sorts pages/highlights/tombstone
 * maps before comparing, since mergeBlobs/mergeHighlights build those from
 * Map/Set iteration and spreads whose key order depends on which side
 * (local vs remote) happened to be processed first.
 */
export function isBlobContentEqual(a, b) {
  const canonicalize = (blob) => {
    const pages = {};
    for (const url of Object.keys(blob.pages || {}).sort()) {
      pages[url] = canonicalPage(blob.pages[url]);
    }
    return JSON.stringify({
      settings: blob.settings,
      pages,
      deletedUrls: sortedEntries(blob.deletedUrls),
    });
  };
  return canonicalize(a) === canonicalize(b);
}

function isSameTombstoneMap(a, b) {
  return JSON.stringify(sortedEntries(a)) === JSON.stringify(sortedEntries(b));
}

function isSamePage(a, b) {
  return JSON.stringify(canonicalPage(a)) === JSON.stringify(canonicalPage(b));
}

function mergePages(current, incoming) {
  const merged = mergeHighlights(current, incoming);
  return {
    title: current.title || incoming.title || '',
    lastUpdated: (pageTimestamp(current) >= pageTimestamp(incoming) ? current.lastUpdated : incoming.lastUpdated) || '',
    highlights: merged.highlights,
    deletedGroupIds: merged.deletedGroupIds,
  };
}

/**
 * Write the merge result into storage.local.
 *
 * The merge was computed from a snapshot taken before the remote round trip,
 * and storage.local keeps changing during it: a highlight saved, a group
 * deleted, a page cleared. Writing the merge as it stands would put the
 * snapshot back over those writes - a save would vanish, and a deletion would
 * be undone together with its tombstone and then pushed to every device. So
 * storage.local is read again here, and the merge is laid over what it holds
 * now rather than over the snapshot:
 *
 * - a page the merge leaves as this device already has it is not written;
 * - a page that changed since the snapshot is merged once more with its
 *   current state (mergeHighlights is tombstone-based, so this is safe to
 *   repeat);
 * - a page that was in the snapshot and is gone now was deleted here, and
 *   stays deleted;
 * - the URL tombstones are unioned with the current ones, not replaced.
 *
 * What is left is the gap between this read and the write below, with no
 * await of a network call in it.
 */
async function applyMergedPagesToLocal(mergedPages, mergedDeletedUrls, snapshotPages) {
  const current = await browserAPI.storage.local.get(null);
  const deletedUrls = mergeTombstonesByMax(current[CLOUD_SYNC_KEYS.DELETED_URLS], mergedDeletedUrls);

  const saveData = {};
  const writtenPages = {};
  const pagesBefore = {};
  for (const [url, mergedPage] of Object.entries(mergedPages)) {
    const snapshotPage = snapshotPages[url] || null;
    const currentPage = readLocalPage(current, url);
    if (snapshotPage && !currentPage) continue;

    const page = currentPage && !isSamePage(currentPage, snapshotPage)
      ? mergePages(currentPage, mergedPage)
      : mergedPage;
    if (deletedUrls[url] && deletedUrls[url] > pageTimestamp(page)) continue;
    if (isSamePage(page, currentPage)) continue;

    saveData[url] = page.highlights;
    saveData[`${url}${STORAGE_KEYS.META_SUFFIX}`] = {
      title: page.title,
      lastUpdated: page.lastUpdated,
      deletedGroupIds: page.deletedGroupIds,
    };
    writtenPages[url] = page;
    pagesBefore[url] = currentPage;
  }
  // Firefox fires storage.onChanged for every key passed to set, changed or
  // not, and hands each change to every context listening. Most cycles leave
  // the URL tombstones exactly as stored, so they are written only when they
  // differ - and with no page to write either, nothing is written at all.
  if (!isSameTombstoneMap(deletedUrls, current[CLOUD_SYNC_KEYS.DELETED_URLS])) {
    saveData[CLOUD_SYNC_KEYS.DELETED_URLS] = deletedUrls;
  }
  if (Object.keys(saveData).length > 0) {
    await browserAPI.storage.local.set(saveData);
  }

  const removeKeys = [];
  const removedUrls = [];
  for (const url of Object.keys(snapshotPages)) {
    if (mergedPages[url]) continue;
    const currentPage = readLocalPage(current, url);
    if (!currentPage) continue;
    if (deletedUrls[url] && deletedUrls[url] > pageTimestamp(currentPage)) {
      removeKeys.push(url, `${url}${STORAGE_KEYS.META_SUFFIX}`);
      removedUrls.push(url);
    }
  }
  if (removeKeys.length > 0) {
    await browserAPI.storage.local.remove(removeKeys);
  }

  return { writtenPages, pagesBefore, removedUrls };
}

async function broadcastMergedPages(writtenPages, pagesBefore, removedUrls) {
  for (const [url, page] of Object.entries(writtenPages)) {
    const before = pagesBefore[url];
    if (!before || !isSameHighlightState(before.highlights, page.highlights)) {
      await broadcastToTabsByUrl(url, { action: 'refreshHighlights', highlights: page.highlights });
    }
  }
  for (const url of removedUrls) {
    await broadcastToTabsByUrl(url, { action: 'refreshHighlights', highlights: [] });
  }
}

/**
 * Returns { blob, remoteExisted }. remoteExisted is false only for the synthetic empty
 * placeholder returned on 404 (allowMissingRemote) — callers that need to distinguish
 * "remote is genuinely empty" from "remote was never created" (e.g. to decide whether an
 * empty push is still necessary) must check it rather than inspecting the blob's content.
 */
async function fetchRemoteBlob(keyId, encryptionKey, { allowMissingRemote = true } = {}) {
  const res = await fetchFromSyncServer(`${CLOUD_SYNC_ENDPOINT_BASE}/blob/${keyId}`);
  if (res.status === 404) {
    if (allowMissingRemote) return { blob: emptyBlob(), remoteExisted: false };
    throw new Error('Cloud sync data not found (sync code may be incorrect)');
  }
  if (!res.ok) throw new Error(`Failed to fetch cloud data (${res.status})`);

  const envelope = await res.json();
  try {
    return { blob: await decryptBlob(envelope, encryptionKey), remoteExisted: true };
  } catch (e) {
    throw new Error('Failed to decrypt cloud data (sync code may be incorrect)');
  }
}

/**
 * Drop the oldest pages (by lastUpdated) from a blob until its predicted encrypted
 * envelope size fits within maxBytes, mirroring how browser storage.sync evicts the
 * oldest page once its own quota is exceeded (see syncSaveHighlights in sync-service.js).
 * Sizing uses estimateEncryptedEnvelopeBytes so this loop never touches crypto.subtle —
 * pushRemoteBlob does the one real encrypt call, on whatever this function returns.
 *
 * The size after each drop is worked out rather than measured. Serialising the
 * whole blob again after every drop made the loop quadratic in the page count:
 * an over-limit profile with thousands of pages re-encoded up to the full blob
 * once per dropped page, every sync cycle. JSON.stringify writes `pages` as
 * `{"url":page,...}`, and dropping one entry leaves every other entry's text
 * as it was, so the blob shrinks by exactly that entry - its key, the colon, its
 * value - and the comma that separated it, if any entry is left. The figure has
 * to be exact, not an estimate: pushRemoteBlob refuses anything over the limit.
 *
 * The returned envelopeBytes is that exact figure for the blob returned, which
 * is what the cloud copy takes up once pushed - the settings page shows it as
 * the sync usage. It is over maxBytes only when every page was dropped and the
 * rest still does not fit.
 */
export function trimBlobToFit(blob, maxBytes) {
  let plaintextBytes = byteLength(JSON.stringify(blob));
  if (estimateEncryptedEnvelopeBytes(plaintextBytes) <= maxBytes) {
    return { blob, trimmedCount: 0, envelopeBytes: estimateEncryptedEnvelopeBytes(plaintextBytes) };
  }

  const pages = blob.pages || {};
  const oldestFirst = Object.keys(pages).sort(
    (a, b) => pageTimestamp(pages[a]) - pageTimestamp(pages[b])
  );

  const encoder = new TextEncoder();
  let remainingEntries = oldestFirst.length;
  let trimmedCount = 0;
  for (const url of oldestFirst) {
    if (estimateEncryptedEnvelopeBytes(plaintextBytes) <= maxBytes) break;
    const entryBytes = encoder.encode(JSON.stringify(url)).byteLength + 1
      + encoder.encode(JSON.stringify(pages[url])).byteLength;
    remainingEntries--;
    plaintextBytes -= entryBytes + (remainingEntries > 0 ? 1 : 0);
    trimmedCount++;
  }

  const envelopeBytes = estimateEncryptedEnvelopeBytes(plaintextBytes);
  if (trimmedCount === 0) return { blob, trimmedCount, envelopeBytes };

  // Built once, from the pages that survived, in their original order.
  const dropped = new Set(oldestFirst.slice(0, trimmedCount));
  const trimmedPages = {};
  for (const url of Object.keys(pages)) {
    if (!dropped.has(url)) trimmedPages[url] = pages[url];
  }

  return { blob: { ...blob, pages: trimmedPages }, trimmedCount, envelopeBytes };
}

async function pushRemoteBlob(keyId, encryptionKey, blob) {
  const envelope = await encryptBlob(blob, encryptionKey);
  const body = JSON.stringify(envelope);
  const bodyBytes = byteLength(body);
  if (bodyBytes > CLOUD_SYNC_MAX_BODY_BYTES) {
    // Caller already trimmed every page it could; the remainder (settings/tombstones) is still over the limit.
    throw new Error(`Cloud sync data too large (${bodyBytes} / ${CLOUD_SYNC_MAX_BODY_BYTES} bytes limit)`);
  }

  const res = await fetchFromSyncServer(`${CLOUD_SYNC_ENDPOINT_BASE}/blob/${keyId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) throw new Error(`Failed to push cloud data (${res.status})`);
}

export async function getCloudSyncStatus() {
  const result = await browserAPI.storage.local.get([
    CLOUD_SYNC_KEYS.ENABLED,
    CLOUD_SYNC_KEYS.CODE,
    CLOUD_SYNC_KEYS.LAST_SYNCED_AT,
    CLOUD_SYNC_KEYS.LAST_ERROR,
    CLOUD_SYNC_KEYS.LAST_TRIMMED_COUNT,
    CLOUD_SYNC_KEYS.LAST_SIZE_BYTES,
  ]);

  return {
    enabled: !!result[CLOUD_SYNC_KEYS.ENABLED],
    code: result[CLOUD_SYNC_KEYS.CODE] || null,
    lastSyncedAt: result[CLOUD_SYNC_KEYS.LAST_SYNCED_AT] || null,
    lastError: result[CLOUD_SYNC_KEYS.LAST_ERROR] || null,
    lastTrimmedCount: result[CLOUD_SYNC_KEYS.LAST_TRIMMED_COUNT] || 0,
    // Size of the cloud copy as of the last successful cycle, or null until a
    // cycle has measured it (a code paired before this was recorded included).
    usedBytes: typeof result[CLOUD_SYNC_KEYS.LAST_SIZE_BYTES] === 'number'
      ? result[CLOUD_SYNC_KEYS.LAST_SIZE_BYTES]
      : null,
    limitBytes: CLOUD_SYNC_MAX_BODY_BYTES,
  };
}

// At most one cycle runs at a time. An alarm that wakes the service worker
// starts one from the top-level startup code and one from onAlarm, and the
// settings page can ask for one on top of that; two cycles side by side would
// each write their own merge over the other's.
//
// A call that arrives while a cycle is running waits for it and then gets a
// fresh one, because the running cycle took its snapshot before the caller's
// change. Every call that arrives in that time shares the one queued cycle,
// with the strictest of their options.
let activeRun = null;
let queuedRun = null;

function startRun(options) {
  const run = runCloudSyncOnce(options).finally(() => {
    // With a cycle queued, activeRun stays set until that cycle starts, so a
    // call in between joins the queue instead of starting a third run beside it.
    if (activeRun === run && !queuedRun) activeRun = null;
  });
  activeRun = run;
  return run;
}

/**
 * Pull-merge-push cycle. Safe to call repeatedly (alarm, manual button, startup).
 * No-ops if cloud sync isn't enabled.
 */
export function runCloudSync(options = {}) {
  if (!activeRun) return startRun({ ...options });

  if (queuedRun) {
    if (options.forcePush) queuedRun.options.forcePush = true;
    if (options.allowMissingRemote === false) queuedRun.options.allowMissingRemote = false;
    return queuedRun.promise;
  }

  const queued = { options: { ...options } };
  queued.promise = activeRun.catch(() => {}).then(() => {
    queuedRun = null;
    return startRun(queued.options);
  });
  queuedRun = queued;
  return queued.promise;
}

async function runCloudSyncOnce({ allowMissingRemote = true, forcePush = false } = {}) {
  const status = await getCloudSyncStatus();
  if (!status.enabled || !status.code) {
    return { success: false, error: 'Cloud sync is not enabled' };
  }

  try {
    const { encryptionKey, keyId } = await deriveSyncKeys(status.code);
    const localBlob = await buildLocalBlob();
    const { blob: remoteBlob, remoteExisted } = await fetchRemoteBlob(keyId, encryptionKey, { allowMissingRemote });
    const merged = mergeBlobs(localBlob, remoteBlob);
    // Trimmed once here (not inside pushRemoteBlob) so the unchanged-content check below compares
    // against what would actually be pushed — otherwise an over-limit profile re-triggers a PUT every
    // cycle: local storage keeps every page, so re-merging with the (already trimmed) remote blob
    // resurrects the trimmed-out pages into `merged`, which would never again equal `remoteBlob`.
    const { blob: fittedBlob, trimmedCount, envelopeBytes } = trimBlobToFit(merged, CLOUD_SYNC_MAX_BODY_BYTES);

    const { writtenPages, pagesBefore, removedUrls } =
      await applyMergedPagesToLocal(merged.pages, merged.deletedUrls, localBlob.pages);
    await broadcastMergedPages(writtenPages, pagesBefore, removedUrls);

    if (merged.settings !== localBlob.settings) {
      await applySettingsFromSync(merged.settings);
      await browserAPI.storage.local.set({ [CLOUD_SYNC_KEYS.SETTINGS_UPDATED_AT]: merged.settings.updatedAt || 0 });
    }

    // remoteExisted guards the skip: a 404 (allowMissingRemote) yields the same empty shape as a
    // genuinely-empty remote blob, but skipping here would mean the KV record never gets created —
    // leaving allowMissingRemote:false callers (pairing a new device) permanently unable to fetch it.
    if (!forcePush && remoteExisted && isBlobContentEqual(fittedBlob, remoteBlob)) {
      debugLog('Cloud sync: no changes since last push, skipping PUT.');
    } else {
      await pushRemoteBlob(keyId, encryptionKey, fittedBlob);
    }
    // Reported/persisted regardless of whether a PUT actually happened: trimming is recomputed
    // every cycle from the current local+remote merge, so it reflects what's excluded from the
    // cloud copy right now — including when that copy already matches (nothing to push, but the
    // exclusion is still in effect and the status notice shouldn't go silent about it).
    if (trimmedCount > 0) {
      debugLog(`Cloud sync payload exceeds the ${CLOUD_SYNC_MAX_BODY_BYTES}B limit; excluding ${trimmedCount} oldest page(s) from the cloud copy.`);
    }

    await browserAPI.storage.local.set({
      [CLOUD_SYNC_KEYS.LAST_SYNCED_AT]: Date.now(),
      [CLOUD_SYNC_KEYS.LAST_ERROR]: null,
      [CLOUD_SYNC_KEYS.LAST_TRIMMED_COUNT]: trimmedCount || null,
      // Measured from the fitted blob whether or not it was pushed: when the
      // PUT is skipped, the cloud copy already holds this same content.
      [CLOUD_SYNC_KEYS.LAST_SIZE_BYTES]: envelopeBytes,
    });
    debugLog('Cloud sync completed.');
    return { success: true, trimmedCount, usedBytes: envelopeBytes };
  } catch (e) {
    errorLog('Cloud sync failed:', e.message);
    await browserAPI.storage.local.set({ [CLOUD_SYNC_KEYS.LAST_ERROR]: e.message });
    return { success: false, error: e.message };
  }
}

/**
 * Generate a brand-new sync code and enable cloud sync on this device.
 * The caller (settings UI) is responsible for showing/copy the code so it can
 * be entered on other devices — it is never sent anywhere.
 */
export async function enableCloudSyncWithNewCode() {
  const code = generateSyncCode();
  await browserAPI.storage.local.set({
    [CLOUD_SYNC_KEYS.ENABLED]: true,
    [CLOUD_SYNC_KEYS.CODE]: code,
  });
  const result = await runCloudSync({ forcePush: true });
  return { code, ...result };
}

/**
 * Enable cloud sync using a code generated on another device.
 */
export async function enableCloudSyncWithExistingCode(code) {
  const trimmed = (code || '').trim();
  try {
    const { encryptionKey, keyId } = await deriveSyncKeys(trimmed);
    await fetchRemoteBlob(keyId, encryptionKey, { allowMissingRemote: false });
  } catch (e) {
    return { success: false, error: e.message || 'Invalid sync code' };
  }

  await browserAPI.storage.local.set({
    [CLOUD_SYNC_KEYS.ENABLED]: true,
    [CLOUD_SYNC_KEYS.CODE]: trimmed,
  });
  return await runCloudSync();
}

/**
 * Disable cloud sync on this device. The sync code is kept locally so re-enabling
 * doesn't require re-entering it; use resetCloudSyncCode to forget it entirely.
 */
export async function disableCloudSync() {
  await browserAPI.storage.local.set({ [CLOUD_SYNC_KEYS.ENABLED]: false });
}

export async function resetCloudSyncCode() {
  await browserAPI.storage.local.set({
    [CLOUD_SYNC_KEYS.ENABLED]: false,
    [CLOUD_SYNC_KEYS.CODE]: null,
    [CLOUD_SYNC_KEYS.LAST_SYNCED_AT]: null,
    [CLOUD_SYNC_KEYS.LAST_ERROR]: null,
    [CLOUD_SYNC_KEYS.LAST_TRIMMED_COUNT]: null,
    [CLOUD_SYNC_KEYS.LAST_SIZE_BYTES]: null,
  });
}

// The service worker is stopped after ~30s idle and started again by any event
// it listens to - a tab switch, a page asking for its colours - and every start
// runs background.js from the top. So "startup" here is not one moment: work
// done unconditionally at the top level happens dozens of times an hour.
//
// The design (arch-docs/cloudflare-kv-based-sync-design.md, "트리거 시점")
// syncs on browser start, every CLOUD_SYNC_ALARM_PERIOD_MINUTES, and on the
// manual button, which keeps KV traffic batched. Two things broke that when
// they ran on every worker start: alarms.create replaces an alarm of the same
// name and restarts its countdown, so the period never ran out while the
// browser was in use; and the unconditional startup sync ran instead, once per
// worker start.
let startupSyncStarted = false;

/**
 * The startup sync, at most once per worker lifetime. Browser start and a
 * freshly created alarm usually come together (alarms can be cleared on
 * browser restart and are on update), and both ask for it.
 */
export function runStartupCloudSync() {
  if (startupSyncStarted) return;
  startupSyncStarted = true;
  runCloudSync().catch(e => errorLog('Startup cloud sync failed:', e.message));
}

/**
 * Create the periodic alarm unless one with the current period already
 * exists. Returns true when it had to be created: the alarm was missing, so
 * whatever it would have synced in the meantime has not been synced.
 */
export async function ensureCloudSyncAlarm() {
  if (!browserAPI.alarms) return false;

  const existing = await browserAPI.alarms.get(CLOUD_SYNC_ALARM_NAME);
  if (existing && existing.periodInMinutes === CLOUD_SYNC_ALARM_PERIOD_MINUTES) return false;

  await browserAPI.alarms.create(CLOUD_SYNC_ALARM_NAME, { periodInMinutes: CLOUD_SYNC_ALARM_PERIOD_MINUTES });
  return true;
}

/**
 * Register the listeners that drive batched cloud sync. Call once at service
 * worker startup (top-level, synchronously), alongside initSyncListener, so
 * the event that woke the worker finds them. Creating the alarm itself is
 * ensureCloudSyncAlarm, from the async initialization.
 */
export function initCloudSyncAlarm() {
  if (browserAPI.runtime.onStartup) {
    browserAPI.runtime.onStartup.addListener(() => runStartupCloudSync());
  }

  if (!browserAPI.alarms) return;
  browserAPI.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== CLOUD_SYNC_ALARM_NAME) return;
    runCloudSync().catch(e => errorLog('Cloud sync alarm run failed:', e.message));
  });
}
