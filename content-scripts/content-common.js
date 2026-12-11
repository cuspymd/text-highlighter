// Shared with the other content scripts, which the manifest runs in one scope.
/* exported debugLog, browserAPI, getMessage, findHighlightElementsByGroupId, scrollToHighlightElement, flashHighlightGroup */
const DEBUG_MODE = false;

var debugLog = DEBUG_MODE ? console.log.bind(console) : () => {};

// Cross-browser compatibility: use browser API in Firefox, chrome API in Chromium.
var browserAPI = window.browserAPI || (() => {
  if (typeof browser !== 'undefined') {
    return browser;
  }
  if (typeof chrome !== 'undefined') {
    return chrome;
  }
  throw new Error('Neither browser nor chrome API is available');
})();
window.browserAPI = browserAPI;

// i18n helper shared by content scripts.
function getMessage(key, substitutions = null) {
  return browserAPI.i18n.getMessage(key, substitutions);
}

// ---- Highlight scroll/flash helpers (shared by minimap and popup jump) ----

// Timers for the temporary flash emphasis, keyed by highlight element.
var highlightFlashTimers = new Map();

// Collect every highlight span belonging to the group. Group ids can come
// from imported data and may contain CSS selector syntax, so match on the
// dataset value rather than building an attribute selector.
function findHighlightElementsByGroupId(groupId) {
  return Array.from(document.querySelectorAll('.text-highlighter-extension'))
    .filter((element) => element.dataset.groupId === groupId);
}

// Smooth-scroll the page so the given highlight element is near the top.
function scrollToHighlightElement(highlightElement) {
  if (!highlightElement) return;

  const rect = highlightElement.getBoundingClientRect();
  const scrollTop = window.scrollY || document.documentElement.scrollTop;
  const absoluteTop = rect.top + scrollTop;

  // Adjust scroll position (to position slightly above)
  const scrollToPosition = absoluteTop - 100;

  window.scrollTo({
    top: scrollToPosition,
    behavior: 'smooth'
  });
}

// The jump emphasis is a gleam of light passing once across the highlight
// (see `[data-highlighted]` in styles.css). It is painted inside each span only,
// so a highlight split into pieces by links still reads as one - a ring around
// each piece did not.
var HIGHLIGHT_FLASH_MS = 900;
// The gleam waits for the smooth scroll that brings the highlight into view,
// or it would be over before the highlight arrives. Scrolling counts as done
// after this long without a scroll event, and the wait is capped.
var HIGHLIGHT_FLASH_SCROLL_QUIET_MS = 120;
var HIGHLIGHT_FLASH_SCROLL_WAIT_MAX_MS = 1000;
// The latest flash each element belongs to, so an earlier one that is still
// waiting for the scroll does not start or end a newer one.
var highlightFlashTokens = new WeakMap();

function whenScrollSettles(callback) {
  let done = false;
  let quietTimer = null;
  let capTimer = null;

  const onScroll = () => {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(finish, HIGHLIGHT_FLASH_SCROLL_QUIET_MS);
  };

  function finish() {
    if (done) return;
    done = true;
    clearTimeout(quietTimer);
    clearTimeout(capTimer);
    window.removeEventListener('scroll', onScroll, true);
    callback();
  }

  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  quietTimer = setTimeout(finish, HIGHLIGHT_FLASH_SCROLL_QUIET_MS);
  capTimer = setTimeout(finish, HIGHLIGHT_FLASH_SCROLL_WAIT_MAX_MS);
}

function endHighlightFlash(element) {
  element.removeAttribute('data-highlighted');
  delete element.dataset.thFlash;
  element.style.removeProperty('--th-flash-x0');
  element.style.removeProperty('--th-flash-x1');
  highlightFlashTimers.delete(element);
  highlightFlashTokens.delete(element);
}

// Temporarily emphasize every span in the element's highlight group.
function flashHighlightGroup(highlightElement) {
  if (!highlightElement) return;

  const groupId = highlightElement.dataset.groupId;
  // Imported data may carry arbitrary group ids, so compare dataset values
  // instead of interpolating the id into a CSS selector.
  const highlightElements = groupId
    ? findHighlightElementsByGroupId(groupId)
    : [highlightElement];

  // The gleam runs across the whole group, from its leftmost to its rightmost
  // edge on screen, so every piece and every line is crossed by one sweep.
  // Horizontal positions do not change while the page scrolls vertically.
  const rects = highlightElements.flatMap(element => Array.from(element.getClientRects()));
  const x0 = rects.length ? Math.min(...rects.map(rect => rect.left)) : 0;
  const x1 = rects.length ? Math.max(...rects.map(rect => rect.right)) : 0;
  const token = {};

  highlightElements.forEach((element) => {
    if (highlightFlashTimers.has(element)) {
      clearTimeout(highlightFlashTimers.get(element));
      highlightFlashTimers.delete(element);
    }

    // Restart the animation when the same highlight is flashed again.
    if (element.hasAttribute('data-highlighted')) {
      element.removeAttribute('data-highlighted');
      void element.offsetWidth;
    }

    element.style.setProperty('--th-flash-x0', `${x0}px`, 'important');
    element.style.setProperty('--th-flash-x1', `${x1}px`, 'important');
    // Held until the scroll settles.
    element.dataset.thFlash = 'wait';
    element.setAttribute('data-highlighted', 'true');
    highlightFlashTokens.set(element, token);
  });

  whenScrollSettles(() => {
    highlightElements.forEach((element) => {
      if (highlightFlashTokens.get(element) !== token) return;
      delete element.dataset.thFlash;
      const timerId = setTimeout(() => {
        if (highlightFlashTokens.get(element) === token) endHighlightFlash(element);
      }, HIGHLIGHT_FLASH_MS + 100);
      highlightFlashTimers.set(element, timerId);
    });
  });
}
