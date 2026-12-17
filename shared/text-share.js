// Sharing and saving text from the extension pages.
//
// Firefox for Android shares text through the Android share sheet but not
// files (`navigator.canShare({ files })` is false there), so a Markdown export
// goes out as text on a phone and as a file everywhere else.

// Android hands shared text to the receiving app inside an Intent, and an
// Intent larger than the Binder buffer (about 1 MB, shared by the whole
// process) fails with TransactionTooLargeException. Java strings are UTF-16,
// so this many characters stays well under that. Larger content is saved as a
// file instead.
export const SHARE_TEXT_MAX_LENGTH = 100000;

/**
 * Whether this browser has a share sheet the page can open with text.
 * The answer is known before any click, so a page can draw a share button
 * instead of a copy button up front.
 */
export function canShareText() {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

/**
 * Open the share sheet with `text`.
 *
 * Call this straight from the click handler, before any other await: the share
 * sheet needs the click's transient user activation, and a round trip to the
 * background can outlive it.
 *
 * Resolves to one of:
 * - 'shared'      the sheet took the text
 * - 'cancelled'   the user closed the sheet; not a failure, do nothing more
 * - 'unavailable' no share sheet, or the text is too large for one
 * - 'failed'      the browser refused or the share broke; fall back
 */
export async function shareText({ text, title } = {}) {
  if (!text || !canShareText() || text.length > SHARE_TEXT_MAX_LENGTH) return 'unavailable';

  const data = title ? { title, text } : { text };
  if (typeof navigator.canShare === 'function') {
    try {
      if (!navigator.canShare(data)) return 'unavailable';
    } catch (error) {
      return 'unavailable';
    }
  }

  try {
    await navigator.share(data);
    return 'shared';
  } catch (error) {
    return error?.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

/**
 * Save `text` as a file through the browser's download.
 */
export function downloadTextFile(text, filename, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
