// The link a "connect a phone" QR code carries, and how the receiving side
// reads it back. The sync code goes in the fragment, after '#', so it reaches
// the phone's browser but never the server that hosts the pair page.
import { normalizeSyncCode } from './crypto-utils.js';
import { SYNC_PAIR_PAGE_ORIGIN, SYNC_PAIR_PAGE_PATH } from '../constants/cloud-sync-config.js';

export const SYNC_PAIR_PAGE_URL = `${SYNC_PAIR_PAGE_ORIGIN}${SYNC_PAIR_PAGE_PATH}`;

// The code without its dashes: uppercase letters and digits only, which a QR
// code can store in its compact alphanumeric mode.
function compactCode(code) {
  return code.replace(/-/g, '');
}

/** The pair link for `code`, or null when `code` is not a sync code. */
export function buildSyncPairLink(code) {
  const normalized = normalizeSyncCode(code);
  if (!normalized) return null;
  return `${SYNC_PAIR_PAGE_URL}#${compactCode(normalized)}`;
}

/** Whether `url` is the pair page itself (any fragment or query aside). */
export function isSyncPairPageUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (error) {
    return false;
  }
  return parsed.origin === SYNC_PAIR_PAGE_ORIGIN &&
    (parsed.pathname === SYNC_PAIR_PAGE_PATH || parsed.pathname === `${SYNC_PAIR_PAGE_PATH}index.html`);
}

/**
 * The sync code a pair link's fragment carries, in its grouped form, or null.
 * Takes the fragment with or without its leading '#'.
 */
export function parseSyncPairFragment(fragment) {
  if (typeof fragment !== 'string') return null;
  const raw = fragment.replace(/^#/, '').trim();
  // Only the code's own alphabet, so nothing else a link could carry (a query
  // smuggled into the fragment, markup) gets as far as the decoder.
  if (!/^[0-9A-Za-z-]{1,80}$/.test(raw)) return null;
  return normalizeSyncCode(raw);
}

/**
 * The short string both screens show, so the person can see that the phone is
 * about to join the code on their own computer and not one from someone else's
 * QR code. It is the code's first group, which the settings page already shows
 * unmasked.
 */
export function syncCodeCheckString(code) {
  const normalized = normalizeSyncCode(code);
  return normalized ? normalized.slice(0, 4) : null;
}

/**
 * The pair link split into QR segments: the address as bytes and the code in
 * alphanumeric mode, which takes about 60% of the bits, so the QR code comes
 * out a size smaller and easier to scan off a screen.
 */
export function splitSyncPairLink(link) {
  const hashIndex = link.indexOf('#');
  return {
    address: link.slice(0, hashIndex + 1),
    code: link.slice(hashIndex + 1),
  };
}
