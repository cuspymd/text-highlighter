// How full the cloud sync copy is, for the settings page.
//
// The limit is on the encrypted body the Worker stores (CLOUD_SYNC_MAX_BODY_BYTES).
// Past it, cloud sync does not fail: trimBlobToFit leaves the oldest pages out
// of the cloud copy, so they stop reaching other devices with no error shown.
// That is why the usage gets a warning level before it is full, and why a
// cycle that had to trim counts as full whatever the percentage says.

/**
 * @param {number|null} usedBytes size of the cloud copy, or null when no
 *   cycle has measured it yet
 * @param {number} limitBytes the per-code limit
 * @param {object} [options]
 * @param {number} [options.trimmedCount] pages the last cycle left out
 * @param {number} [options.warningRatio] share of the limit that starts the warning
 * @returns {{ percent: number, level: 'normal'|'warning'|'full' } | null}
 *   null when there is nothing to show
 */
export function describeCloudSyncUsage(usedBytes, limitBytes, { trimmedCount = 0, warningRatio = 0.8 } = {}) {
  if (typeof usedBytes !== 'number' || !(limitBytes > 0)) return null;

  const ratio = Math.max(0, usedBytes) / limitBytes;

  let level = 'normal';
  if (trimmedCount > 0 || ratio >= 1) level = 'full';
  else if (ratio >= warningRatio) level = 'warning';

  // "100%" is kept for a copy that is actually full: 99.6% rounded would read
  // as full while nothing has been left out yet.
  const rounded = Math.round(ratio * 100);
  const percent = level === 'full' ? Math.min(100, rounded) : Math.min(99, rounded);

  return { percent, level };
}

/**
 * Split a byte count into a number and a unit for display. Decimal units, so
 * the 1,000,000-byte limit reads as "1 MB" and a code at 989,000 bytes as
 * "989 KB" - the same figures the Cloudflare dashboard shows.
 *
 * @returns {{ value: string, unit: 'KB'|'MB' }}
 */
export function formatSyncBytes(bytes, locale) {
  const kilobytes = Math.round(Math.max(0, bytes) / 1000);
  if (kilobytes < 1000) {
    // A non-empty copy never reads as "0 KB".
    const shown = bytes > 0 ? Math.max(1, kilobytes) : 0;
    return { value: shown.toLocaleString(locale), unit: 'KB' };
  }
  const megabytes = Math.round(bytes / 10_000) / 100;
  return { value: megabytes.toLocaleString(locale, { maximumFractionDigits: 2 }), unit: 'MB' };
}
