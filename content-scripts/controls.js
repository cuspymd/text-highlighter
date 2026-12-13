// Shared with the other content scripts, which the manifest runs in one scope.
/* exported activeHighlightElement, highlightControlsContainer, createHighlightControls, hideHighlightControls, refreshHighlightControlsColors, setHideDefaultColors, setOneClickHighlightEnabled, setSelectionControlsVisibility, showControlUi */
const colorCore = window.TextHighlighterColorCore;

// Highlight controller UI container
let highlightControlsContainer = null;
let activeHighlightElement = null;
// Flag to know when the native <input type="color"> picker is open
let colorPickerOpen = false;
// Track the last added color to apply animation only to new colors
let lastAddedColor = null;
// The menu the mobile bar's more button opens, and the bar it belongs to.
let moreMenu = null;
let moreMenuOwner = null;
let moreMenuCloseHandler = null;

// Selection controls feature
let selectionControlsEnabled = false;
let selectionIcon = null;
let selectionControlsContainer = null;
let currentSelection = null;
let uiMountRoot = null;
let selectionViewportListenersAdded = false;
let selectionScrollRestoreTimer = null;
let selectionIconHiddenForScroll = false;

// One-click highlighting: an opt-in setting (default off) that turns the
// selection icon into "paint with the colour used last" instead of "open the
// palette". The palette is not lost by it - clicking the highlight that press
// created opens the same bar, which is also where a mispressed one is deleted.
let oneClickHighlightEnabled = false;
let lastUsedColorValue = null;
let lastUsedColorWatcherAdded = false;
let hideDefaultColors = false;

const SELECTION_SCROLL_RESTORE_DELAY_MS = 220;
// How long a synthetic click can trail the press that caused it.
const GHOST_CLICK_GUARD_MS = 300;
// The longest the selection bar ignores clicks that no press on it started.
const SELECTION_BAR_GHOST_GUARD_MS = 1000;

// Mobile platform detection
let isMobilePlatform = false;
const CONTROL_DRAG_PADDING = 10;

function getUiMountRoot() {
  if (uiMountRoot && uiMountRoot.isConnected) {
    return uiMountRoot;
  }

  const root = document.createElement('div');
  root.className = 'text-highlighter-ui-root';
  root.style.all = 'initial';
  root.style.display = 'contents';
  document.documentElement.appendChild(root);
  uiMountRoot = root;
  return root;
}

function enableTouchDragForControls(container) {
  if (!container || container.dataset.touchDragEnabled === 'true') return;
  container.dataset.touchDragEnabled = 'true';
  container.style.touchAction = 'none';

  let dragging = false;
  let moved = false;
  let startedInScroller = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;

    dragging = true;
    moved = false;
    // A touch that starts on an overflowing colour strip scrolls it
    // horizontally (touch-action: pan-x), so only its vertical component
    // moves the bar. Otherwise the two gestures fight over the first pixels.
    const scroller = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.text-highlighter-color-buttons')
      : null;
    startedInScroller = !!(scroller && scroller.classList.contains('is-scrollable'));
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;

    const rect = container.getBoundingClientRect();
    startLeft = rect.left;
    startTop = rect.top;

    if (typeof container.setPointerCapture === 'function') {
      container.setPointerCapture(pointerId);
    }
  }, { passive: true });

  container.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== pointerId) return;

    const dx = startedInScroller ? 0 : e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
      moved = true;
    }
    if (!moved) return;

    const rect = container.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    let minLeft = CONTROL_DRAG_PADDING;
    let maxLeft = window.innerWidth - width - CONTROL_DRAG_PADDING;
    if (maxLeft < minLeft) {
      minLeft = maxLeft;
      maxLeft = CONTROL_DRAG_PADDING;
    }

    const minTop = CONTROL_DRAG_PADDING;
    const maxTop = Math.max(CONTROL_DRAG_PADDING, window.innerHeight - height - CONTROL_DRAG_PADDING);

    const nextLeft = clamp(startLeft + dx, Math.min(minLeft, maxLeft), Math.max(minLeft, maxLeft));
    const nextTop = clamp(startTop + dy, minTop, maxTop);

    container.style.left = `${nextLeft}px`;
    container.style.top = `${nextTop}px`;
    e.preventDefault();
  }, { passive: false });

  const finishDrag = (e) => {
    if (!dragging || e.pointerId !== pointerId) return;

    if (moved) {
      container.dataset.justDragged = 'true';
      setTimeout(() => {
        if (container.dataset.justDragged === 'true') {
          delete container.dataset.justDragged;
        }
      }, 180);
    }

    dragging = false;
    moved = false;
    startedInScroller = false;

    if (typeof container.releasePointerCapture === 'function') {
      try {
        container.releasePointerCapture(pointerId);
      } catch (err) {
        // Ignore release errors when capture state changed externally.
      }
    }
    pointerId = null;
  };

  container.addEventListener('pointerup', finishDrag);
  container.addEventListener('pointercancel', finishDrag);

  container.addEventListener('click', (e) => {
    if (container.dataset.justDragged === 'true') {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
}

function getContentApi() {
  return window.TextHighlighterContentAPI || null;
}

function removeHighlightViaApi(element) {
  const contentApi = getContentApi();
  if (contentApi && typeof contentApi.removeHighlightByElement === 'function') {
    contentApi.removeHighlightByElement(element);
    return;
  }
  if (typeof removeHighlight === 'function') {
    removeHighlight(element);
  }
}

function changeHighlightColorViaApi(element, color) {
  const contentApi = getContentApi();
  if (contentApi && typeof contentApi.changeHighlightColor === 'function') {
    contentApi.changeHighlightColor(element, color);
    return;
  }
  if (typeof changeHighlightColor === 'function') {
    changeHighlightColor(element, color);
  }
}

function highlightSelectionViaApi(color) {
  const contentApi = getContentApi();
  if (contentApi && typeof contentApi.highlightSelection === 'function') {
    contentApi.highlightSelection(color);
    return;
  }
  if (typeof highlightSelectedText === 'function') {
    highlightSelectedText(color);
  }
}

// Helper function for jelly animation
function addJellyAnimation(btn) {
  btn.addEventListener('click', function () {
    btn.classList.remove('jelly-animate');
    void btn.offsetWidth;
    btn.classList.add('jelly-animate');
  });
  btn.addEventListener('animationend', function (e) {
    if (e.animationName === 'jelly-bounce') {
      btn.classList.remove('jelly-animate');
    }
  });
}

// Create highlight controller UI
function createHighlightControls() {
  if (highlightControlsContainer) return;
  highlightControlsContainer = document.createElement('div');
  highlightControlsContainer.className = 'text-highlighter-controls';
  const deleteButton = document.createElement('div');
  deleteButton.className = 'text-highlighter-control-button delete-highlight';
  deleteButton.title = getMessage('deleteHighlight');
  deleteButton.addEventListener('click', function (e) {
    if (activeHighlightElement) {
      removeHighlightViaApi(activeHighlightElement);
    }
    e.stopPropagation();
  });
  // The colours sit in a horizontally scrollable strip so the bar never grows
  // past the viewport on narrow screens. The delete button and the trailing
  // button ('+', or more on mobile) stay outside the strip and are always
  // reachable.
  const colorScrollWrapper = document.createElement('div');
  colorScrollWrapper.className = 'text-highlighter-color-scroll';
  const colorButtonsContainer = document.createElement('div');
  colorButtonsContainer.className = 'text-highlighter-color-buttons';
  appendColorButtons(colorButtonsContainer);
  colorScrollWrapper.appendChild(colorButtonsContainer);
  highlightControlsContainer.appendChild(deleteButton);
  highlightControlsContainer.appendChild(colorScrollWrapper);
  highlightControlsContainer.addEventListener('click', function (e) {
    e.stopPropagation();
  });

  // -------------- trailing button: '+' on desktop, more on mobile --------------
  highlightControlsContainer.appendChild(createTrailingButton());
  getUiMountRoot().appendChild(highlightControlsContainer);
  enableTouchDragForControls(highlightControlsContainer);
  bindColorScrollHints(highlightControlsContainer);
  // A rotation can make a strip that fitted overflow (or the reverse) while a
  // bar is open, and the touch-action handoff depends on knowing which.
  window.addEventListener('resize', refreshOpenColorScrollHints, { passive: true });
}

function refreshOpenColorScrollHints() {
  if (highlightControlsContainer && highlightControlsContainer.classList.contains('visible')) {
    updateColorScrollHints(highlightControlsContainer);
  }
  if (selectionControlsContainer && selectionControlsContainer.isConnected) {
    updateColorScrollHints(selectionControlsContainer);
  }
}

// The colours the strips offer. currentColors stays the full palette; this is
// what is left of it once the "hide default colors" setting has had its say.
function getVisibleColors() {
  return colorCore.visiblePalette(currentColors, hideDefaultColors);
}

// Fill a colour strip: the five defaults, a separator, then the custom colours.
// With the defaults hidden only the custom colours are left, and no separator.
function appendColorButtons(colorButtonsContainer) {
  const palette = getVisibleColors();
  palette.forEach((colorInfo, idx) => {
    if (idx > 0 && colorCore.isCustomPaletteEntry(colorInfo) && !colorCore.isCustomPaletteEntry(palette[idx - 1])) {
      appendColorSeparator(colorButtonsContainer);
    }
    const colorButton = createColorButton(colorInfo);
    colorButtonsContainer.appendChild(colorButton);
  });
}

// Show a fade on whichever side of the colour strip still has colours hidden,
// and hand horizontal touch gestures to the strip only while it overflows.
function updateColorScrollHints(container) {
  if (!container) return;
  const scroller = container.querySelector('.text-highlighter-color-buttons');
  if (!scroller) return;
  const maxScroll = scroller.scrollWidth - scroller.clientWidth;
  const scrollable = maxScroll > 1;
  scroller.classList.toggle('is-scrollable', scrollable);
  const wrapper = scroller.parentElement;
  if (wrapper && wrapper.classList.contains('text-highlighter-color-scroll')) {
    wrapper.classList.toggle('can-scroll-left', scrollable && scroller.scrollLeft > 1);
    wrapper.classList.toggle('can-scroll-right', scrollable && scroller.scrollLeft < maxScroll - 1);
  }
}

function bindColorScrollHints(container) {
  if (!container) return;
  const scroller = container.querySelector('.text-highlighter-color-buttons');
  if (!scroller) return;
  scroller.addEventListener('scroll', () => {
    const wrapper = scroller.parentElement;
    if (wrapper && scroller.scrollLeft > 1) {
      wrapper.classList.add('has-scrolled');
    }
    updateColorScrollHints(container);
  }, { passive: true });
}

// The bar is display: none until it gets the visible class, so it has to be
// laid out briefly to know how wide it is.
function measureControlsWidth(container) {
  const previousDisplay = container.style.display;
  const previousVisibility = container.style.visibility;
  container.style.display = 'flex';
  container.style.visibility = 'hidden';
  const width = container.getBoundingClientRect().width;
  container.style.display = previousDisplay;
  container.style.visibility = previousVisibility;
  return width;
}

// The name a colour goes by in a tooltip: the one it was renamed to, the
// numbered default for a custom colour, or the translated name of a built-in.
function colorDisplayName(colorInfo) {
  if (!colorInfo) return '';
  if (colorInfo.customName) return colorInfo.customName;
  if (colorInfo.id && colorInfo.id.startsWith('custom_')) {
    const baseName = getMessage('customColor') || 'Custom Color';
    return colorInfo.colorNumber ? `${baseName} ${colorInfo.colorNumber}` : baseName;
  }
  return getMessage(colorInfo.nameKey);
}

// create colorButton (reusable function)
function createColorButton(colorInfo) {
  const colorButton = document.createElement('div');
  colorButton.className = 'text-highlighter-control-button color-button';
  colorButton.style.backgroundColor = colorInfo.color;
  // The selection palette is a clone, and its buttons lose this closure; they
  // read the colour back from here.
  colorButton.dataset.color = colorInfo.color;
  colorButton.title = colorDisplayName(colorInfo);
  colorButton.addEventListener('click', function (e) {
    if (activeHighlightElement) {
      changeHighlightColorViaApi(activeHighlightElement, colorInfo.color);
    }
    e.stopPropagation();
  });
  
  addJellyAnimation(colorButton);
  
  // Add animation effect only to the newly added color
  if (lastAddedColor && colorInfo.color === lastAddedColor) {
    colorButton.classList.add('new-color-animate');
    // Remove class after animation completion
    colorButton.addEventListener('animationend', function(e) {
      if (e.animationName === 'pop-in-new-color') {
        colorButton.classList.remove('new-color-animate');
        lastAddedColor = null; // Initialize after animation completion
      }
    });
  }
  
  return colorButton;
}

// create addColorBtn (reusable function)
//
// `onColorSelect` is what a picked colour does: the highlight bar adds it to the
// palette, the selection bar adds it and paints the selection with it.
function createAddColorButton(onColorSelect = addCustomColor) {
  const addColorBtn = document.createElement('div');
  addColorBtn.className = 'text-highlighter-control-button add-color-button';
  addColorBtn.title = getMessage('addColor') || '+';

  // A mousedown the page never sees leaves the text selection where it is.
  addColorBtn.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });

  // Add custom color picker event
  addColorBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    
    // Ignore if color picker is already open
    const existingPicker = document.querySelector('.custom-color-picker');
    if (existingPicker) {
      return;
    }
    
    colorPickerOpen = true;
    showCustomColorPicker(addColorBtn, onColorSelect);
  });
  
  return addColorBtn;
}

// The button at the end of a bar. Firefox for Android has no toolbar button to
// pin, so the pages list and settings sit behind the popup, which is itself
// three taps away there. On mobile the bar has no room for another button, so
// '+' - pressed far less often than those pages are wanted - moves into a more
// menu that holds all three.
function createTrailingButton(onColorSelect = addCustomColor) {
  return isMobilePlatform
    ? createMoreButton(onColorSelect)
    : createAddColorButton(onColorSelect);
}

// The bar can be built before the platform answer arrives, so the trailing
// button is checked again whenever the bar is shown.
function syncTrailingButton(container, onColorSelect = addCustomColor) {
  const trailingButton = container.querySelector('.add-color-button, .text-highlighter-more-button');
  if (!trailingButton) return;
  if (trailingButton.classList.contains('text-highlighter-more-button') === isMobilePlatform) return;
  trailingButton.replaceWith(createTrailingButton(onColorSelect));
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// Icons are [tag, attributes] lists, built with createElementNS rather than
// markup strings.
const MORE_ICON_SHAPES = [
  ['circle', { cx: 8, cy: 3.25, r: 1.5, fill: 'currentColor', stroke: 'none' }],
  ['circle', { cx: 8, cy: 8, r: 1.5, fill: 'currentColor', stroke: 'none' }],
  ['circle', { cx: 8, cy: 12.75, r: 1.5, fill: 'currentColor', stroke: 'none' }],
];
const ADD_COLOR_ICON_SHAPES = [
  ['line', { x1: 8, y1: 3, x2: 8, y2: 13 }],
  ['line', { x1: 3, y1: 8, x2: 13, y2: 8 }],
];
const LINK_ICON_SHAPES = [
  ['path', { d: 'M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.85.85' }],
  ['path', { d: 'M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.85-.85' }],
];
const PAGES_LIST_ICON_SHAPES = [
  ['circle', { cx: 2.75, cy: 4, r: 1, fill: 'currentColor', stroke: 'none' }],
  ['circle', { cx: 2.75, cy: 8, r: 1, fill: 'currentColor', stroke: 'none' }],
  ['circle', { cx: 2.75, cy: 12, r: 1, fill: 'currentColor', stroke: 'none' }],
  ['line', { x1: 6, y1: 4, x2: 13.5, y2: 4 }],
  ['line', { x1: 6, y1: 8, x2: 13.5, y2: 8 }],
  ['line', { x1: 6, y1: 12, x2: 13.5, y2: 12 }],
];
const SETTINGS_ICON_SHAPES = [
  ['line', { x1: 2, y1: 4.5, x2: 8.5, y2: 4.5 }],
  ['line', { x1: 12.5, y1: 4.5, x2: 14, y2: 4.5 }],
  ['circle', { cx: 10.5, cy: 4.5, r: 2 }],
  ['line', { x1: 2, y1: 11.5, x2: 3.5, y2: 11.5 }],
  ['line', { x1: 7.5, y1: 11.5, x2: 14, y2: 11.5 }],
  ['circle', { cx: 5.5, cy: 11.5, r: 2 }],
];

function createSvgIcon(shapes) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  shapes.forEach(([tag, attributes]) => {
    const shape = document.createElementNS(SVG_NS, tag);
    Object.entries(attributes).forEach(([name, value]) => shape.setAttribute(name, String(value)));
    svg.appendChild(shape);
  });
  return svg;
}

function createMoreButton(onColorSelect = addCustomColor) {
  const moreButton = document.createElement('div');
  moreButton.className = 'text-highlighter-control-button text-highlighter-more-button';
  moreButton.appendChild(createSvgIcon(MORE_ICON_SHAPES));
  moreButton.title = getMessage('moreOptions') || 'More';
  moreButton.setAttribute('role', 'button');
  moreButton.setAttribute('aria-haspopup', 'menu');
  moreButton.setAttribute('aria-expanded', 'false');

  // A mousedown the page never sees leaves the text selection where it is.
  moreButton.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });

  moreButton.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    // The selection bar opens where the selection icon was pressed, and the
    // ghost click of that press can land here as well as on a colour.
    const container = moreButton.closest('.text-highlighter-controls');
    if (container && container.dataset.justShown) return;

    if (moreMenu && moreMenuOwner === container) {
      hideMoreMenu();
      return;
    }
    showMoreMenu(moreButton, onColorSelect);
  });

  return moreButton;
}

function openExtensionPageViaBackground(page) {
  return browserAPI.runtime.sendMessage({ action: 'openExtensionPage', page })
    .catch(error => debugLog('Failed to open extension page:', page, error));
}

function showMoreMenu(moreButton, onColorSelect) {
  hideMoreMenu();

  const owner = moreButton.closest('.text-highlighter-controls');
  const menu = document.createElement('div');
  menu.className = 'text-highlighter-more-menu';
  menu.setAttribute('role', 'menu');

  // Same as the colour picker: a press here must not collapse the selection the
  // selection bar is about to paint.
  menu.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });

  const appendItem = (labelKey, icon, run) => {
    const item = document.createElement('div');
    item.className = 'text-highlighter-more-menu-item';
    item.setAttribute('role', 'menuitem');

    const iconWrapper = document.createElement('span');
    iconWrapper.className = 'text-highlighter-more-menu-icon';
    iconWrapper.appendChild(icon);

    const label = document.createElement('span');
    label.className = 'text-highlighter-more-menu-label';
    label.textContent = getMessage(labelKey);

    item.appendChild(iconWrapper);
    item.appendChild(label);
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideMoreMenu();
      run();
    });
    menu.appendChild(item);
  };

  appendItem('addColor', createSvgIcon(ADD_COLOR_ICON_SHAPES), () => {
    colorPickerOpen = true;
    showCustomColorPicker(moreButton, onColorSelect);
  });

  // Only the bar opened by tapping a highlight has a highlight to link to; the
  // selection bar's text is not saved yet.
  const linkTarget = owner === highlightControlsContainer ? activeHighlightElement : null;
  if (linkTarget) {
    appendItem('copyHighlightLink', createSvgIcon(LINK_ICON_SHAPES), () => {
      copyHighlightLink(linkTarget);
    });
  }

  const separator = document.createElement('div');
  separator.className = 'text-highlighter-more-menu-separator';
  separator.setAttribute('role', 'separator');
  menu.appendChild(separator);

  appendItem('viewAllPages', createSvgIcon(PAGES_LIST_ICON_SHAPES), () => {
    openExtensionPageViaBackground('pagesList');
  });
  appendItem('settingsTitle', createSvgIcon(SETTINGS_ICON_SHAPES), () => {
    openExtensionPageViaBackground('settings');
  });

  getUiMountRoot().appendChild(menu);
  const opensUp = positionPopoverNearControls(menu, moreButton);
  menu.classList.toggle('opens-up', opensUp);

  moreMenu = menu;
  moreMenuOwner = owner;
  moreButton.setAttribute('aria-expanded', 'true');

  // Registered after the press that opened the menu has finished. Capture, so
  // a bar that stops its clicks from bubbling still closes the menu.
  setTimeout(() => {
    if (moreMenu !== menu) return;
    moreMenuCloseHandler = (e) => {
      if (!menu.contains(e.target) && !moreButton.contains(e.target)) {
        hideMoreMenu();
      }
    };
    document.addEventListener('click', moreMenuCloseHandler, true);
  }, 10);
}

// The text, and the page text around it, of the highlight group an element
// belongs to - from the stored group when there is one, otherwise from the page.
function getHighlightQuote(highlightElement) {
  const groupId = highlightElement?.dataset?.groupId;
  const state = window.TextHighlighterState?.get?.();
  const group = groupId && state && Array.isArray(state.highlights)
    ? state.highlights.find(item => item.groupId === groupId)
    : null;
  const quote = group?.selectors?.quote || {};
  const text = group?.text
    || (groupId ? findHighlightElementsByGroupId(groupId) : [highlightElement])
      .map(element => element.textContent)
      .join('');
  return { text, prefix: quote.prefix || '', suffix: quote.suffix || '' };
}

function getPageTextForLink() {
  const contentCore = window.TextHighlighterCore;
  if (!contentCore || typeof contentCore.buildNormalizedTextModel !== 'function') return '';
  try {
    return contentCore.buildNormalizedTextModel(document.body, { includeHighlightedText: true }).text;
  } catch (error) {
    debugLog('Failed to read page text for the link:', error);
    return '';
  }
}

// A link to this page that opens scrolled to the highlight, for someone who
// does not have Marks.
function buildHighlightLink(highlightElement) {
  const fragmentCore = window.TextHighlighterTextFragmentCore;
  if (!fragmentCore) return null;
  const directive = fragmentCore.buildTextDirective({
    ...getHighlightQuote(highlightElement),
    pageText: getPageTextForLink(),
  });
  if (!directive) return null;
  // Marks' own selection marker is not part of the page's address.
  const pageUrl = window.location.href.replace(/#selection-[\d.]+-[\d.]+$/, '');
  return fragmentCore.appendTextDirective(pageUrl, directive);
}

// Content scripts cannot import shared/clipboard.js, so this is the same two
// paths: the async clipboard API, then a selected textarea for Firefox for
// Android versions where that API is missing or refused.
async function writeTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      debugLog('Async clipboard write failed, trying the fallback:', error);
    }
  }

  let textarea;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    getUiMountRoot().appendChild(textarea);
    textarea.focus();
    textarea.select();
    return document.execCommand('copy');
  } catch (error) {
    return false;
  } finally {
    textarea?.remove();
  }
}

const TOAST_VISIBLE_MS = 2000;
let toastElement = null;
let toastTimer = null;

function showToast(message) {
  if (!message) return;
  if (toastTimer) clearTimeout(toastTimer);
  if (!toastElement || !toastElement.isConnected) {
    toastElement = document.createElement('div');
    toastElement.className = 'text-highlighter-toast';
    toastElement.setAttribute('role', 'status');
    getUiMountRoot().appendChild(toastElement);
  }
  toastElement.textContent = message;
  toastTimer = setTimeout(() => {
    toastElement?.remove();
    toastElement = null;
    toastTimer = null;
  }, TOAST_VISIBLE_MS);
}

async function copyHighlightLink(highlightElement) {
  const link = buildHighlightLink(highlightElement);
  const copied = link ? await writeTextToClipboard(link) : false;
  showToast(getMessage(copied ? 'highlightLinkCopied' : 'highlightLinkCopyFailed'));
  return copied ? link : null;
}

function hideMoreMenu() {
  if (moreMenuCloseHandler) {
    document.removeEventListener('click', moreMenuCloseHandler, true);
    moreMenuCloseHandler = null;
  }
  if (moreMenuOwner) {
    const moreButton = moreMenuOwner.querySelector('.text-highlighter-more-button');
    if (moreButton) moreButton.setAttribute('aria-expanded', 'false');
  }
  if (moreMenu) {
    moreMenu.remove();
  }
  moreMenu = null;
  moreMenuOwner = null;
}

// Place a popover opened from a bar: right-aligned with the bar, below it when
// it fits and above it otherwise, then clamped inside the viewport so it stays
// fully reachable on small screens. Returns whether it ended up above.
function positionPopoverNearControls(popover, triggerButton) {
  const controlsContainer = triggerButton.closest('.text-highlighter-controls');
  const anchorRect = controlsContainer
    ? controlsContainer.getBoundingClientRect()
    : triggerButton.getBoundingClientRect();
  const popoverWidth = popover.offsetWidth;
  const popoverHeight = popover.offsetHeight;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const viewportPadding = 8;
  const gap = 5;

  const belowTop = anchorRect.bottom + gap;
  const aboveTop = anchorRect.top - popoverHeight - gap;
  const canPlaceBelow = belowTop + popoverHeight <= viewportHeight - viewportPadding;
  const preferredTop = canPlaceBelow ? belowTop : aboveTop;
  const topPosition = Math.min(
    Math.max(preferredTop, viewportPadding),
    viewportHeight - popoverHeight - viewportPadding
  );
  const rightAlignedLeft = anchorRect.right - popoverWidth;
  const clampedLeft = Math.min(
    Math.max(rightAlignedLeft, viewportPadding),
    viewportWidth - popoverWidth - viewportPadding
  );

  popover.style.top = `${topPosition}px`;
  popover.style.left = `${clampedLeft}px`;
  return !canPlaceBelow;
}

// Variable to track the currently active closeHandler
let currentCloseHandler = null;

// Apply takes the colour the picker holds. Reading it back off the preview's
// inline style went through the browser's rgb() form, so a preset such as
// #FF6B6B came back as #ff6b6b rather than the code that was picked.
const pickerColorGetters = new WeakMap();

// The picker itself is color-picker.js, shared with the settings page. What is
// particular to a picker over a web page is added here.
function createColorPickerUI() {
  const { element, getColor } = window.TextHighlighterColorPicker.createColorPicker({
    getMessage: key => browserAPI.i18n.getMessage(key),
  });

  // Dragging the sliders must not start a page selection, and clicking the
  // header must not collapse the one the selection bar is about to paint.
  // Cancelling mousedown keeps the browser out of the selection entirely; the
  // sliders' own mousedown handlers still run, and the buttons still click.
  //
  // This is also why there is no colour code field here, as there is in
  // settings: a text field would have to take focus, and focusing it visibly
  // drops the page selection the user is about to paint.
  element.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });

  pickerColorGetters.set(element, getColor);
  return element;
}

// Color picker common event handling function
function setupColorPickerEvents(customColorPicker, triggerButton, onColorSelect, onClose) {
  // Color selection event
  customColorPicker.addEventListener('click', (e) => {
    if (e.target.classList.contains('color-preset')) {
      e.stopPropagation();
      const color = e.target.dataset.color;
      onColorSelect(color);
      onClose();
    } else if (e.target.classList.contains('color-picker-close')) {
      e.stopPropagation();
      onClose();
    } else if (e.target.classList.contains('color-picker-apply')) {
      e.stopPropagation();
      const color = pickerColorGetters.get(customColorPicker)();
      onColorSelect(color);
      onClose();
    }
  });
  
  // Close on outside click
  setTimeout(() => {
    currentCloseHandler = function(e) {
      if (!customColorPicker.contains(e.target) && !triggerButton.contains(e.target)) {
        onClose();
      }
    };
    document.addEventListener('click', currentCloseHandler);
  }, 10);
}

// Create and display custom color picker (reusable function)
function showCustomColorPicker(triggerButton, onColorSelect = addCustomColor) {
  // Remove existing color picker if any
  const existingPicker = document.querySelector('.custom-color-picker');
  if (existingPicker) {
    existingPicker.remove();
  }
  
  // Remove previous closeHandler if any
  if (currentCloseHandler) {
    document.removeEventListener('click', currentCloseHandler);
    currentCloseHandler = null;
  }
  
  // Create color picker UI
  const customColorPicker = createColorPickerUI();

  getUiMountRoot().appendChild(customColorPicker);

  positionPopoverNearControls(customColorPicker, triggerButton);
  
  // Remove closeHandler and close picker common function
  const closeColorPicker = () => {
    customColorPicker.remove();
    colorPickerOpen = false;
    if (currentCloseHandler) {
      document.removeEventListener('click', currentCloseHandler);
      currentCloseHandler = null;
    }
  };

  // Set events
  setupColorPickerEvents(customColorPicker, triggerButton, onColorSelect, closeColorPicker);
}

// Custom color addition function. Resolves once the palette has been updated,
// or once the attempt has failed - either way the caller may go on.
function addCustomColor(color) {
  lastAddedColor = color;
  return browserAPI.runtime.sendMessage({ action: 'addColor', color: color })
    .then(response => {
      if (response && response.colors) {
        currentColors = response.colors;
        refreshHighlightControlsColors();
      }
    })
    .catch(error => debugLog('Failed to add custom color:', error));
}

// The selection bar's '+': paint the selection with the colour, and add it to
// the palette. Whoever opened a picker from a selection meant to highlight in
// that colour, so there is no second step of finding it in the strip.
//
// The paint comes first and does not wait for the palette write. The picker
// has closed by now, so nothing keeps the stored range safe while a waking
// background takes its time to answer - and a highlight is saved by its colour
// value, not by the palette, so it needs nothing from that answer.
function addCustomColorAndHighlight(color) {
  createHighlightWithColor(color);
  return addCustomColor(color);
}

function appendColorSeparator(container) {
  const separator = document.createElement('div');
  separator.className = 'color-separator';
  container.appendChild(separator);
}

// -------- Helper: regenerate color buttons inside a container --------
function refreshHighlightControlsColors() {
  // The selection icon reads the palette too, so a palette change has to reach
  // it whether or not a highlight bar is open.
  applySelectionIconAppearance();
  if (!highlightControlsContainer) return;
  const colorButtonsContainer = highlightControlsContainer.querySelector('.text-highlighter-color-buttons');
  if (!colorButtonsContainer) return;

  // Clear existing buttons
  colorButtonsContainer.innerHTML = '';

  // Re-create color buttons (the '+' button lives outside the strip and stays)
  appendColorButtons(colorButtonsContainer);
  updateColorScrollHints(highlightControlsContainer);
}

// Display highlight controller UI
function showControlUi(highlightElement, e) {
  if (!highlightControlsContainer) createHighlightControls();
  syncTrailingButton(highlightControlsContainer);

  activeHighlightElement = highlightElement;
  const controlsHeight = 44;
  // jsdom reports 0, so keep the old estimate as the fallback.
  const controlsWidth = measureControlsWidth(highlightControlsContainer) || 320;
  const highlightControlsVerticalOffset = 52;
  const highlightControlsSpacing = 8;
  const viewportPadding = 10;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const isPortrait = isMobilePlatform && window.innerWidth < window.innerHeight;
  const highlightRect = highlightElement && typeof highlightElement.getBoundingClientRect === 'function'
    ? highlightElement.getBoundingClientRect()
    : null;
  let topPosition = e.clientY - highlightControlsVerticalOffset;

  if (isMobilePlatform && highlightRect) {
    const preferredTop = highlightRect.top - controlsHeight - highlightControlsSpacing;
    const fallbackTop = highlightRect.bottom + highlightControlsSpacing;
    const canPlaceAboveHighlight = preferredTop >= viewportPadding;
    const canPlaceBelowHighlight = fallbackTop + controlsHeight <= viewportHeight - viewportPadding;

    if (canPlaceAboveHighlight) {
      topPosition = preferredTop;
    } else if (canPlaceBelowHighlight) {
      topPosition = fallbackTop;
    }
  }

  if (topPosition + controlsHeight > viewportHeight - viewportPadding) {
    topPosition = viewportHeight - controlsHeight - viewportPadding;
  }
  if (topPosition < viewportPadding) {
    topPosition = viewportPadding;
  }

  let leftPosition = isPortrait ? viewportPadding : e.clientX - 40;
  if (leftPosition < viewportPadding) {
    leftPosition = viewportPadding;
  }
  if (leftPosition + controlsWidth > viewportWidth - viewportPadding) {
    leftPosition = Math.max(viewportPadding, viewportWidth - controlsWidth - viewportPadding);
  }

  highlightControlsContainer.style.top = `${topPosition}px`;
  highlightControlsContainer.style.left = `${leftPosition}px`;
  const colorScroller = highlightControlsContainer.querySelector('.text-highlighter-color-buttons');
  if (colorScroller) {
    colorScroller.scrollLeft = 0;
  }
  // remove/add visible class to ensure pop animation always plays
  highlightControlsContainer.classList.remove('visible');
  void highlightControlsContainer.offsetWidth; // Force reflow to initialize
  setTimeout(() => {
    highlightControlsContainer.classList.add('visible');
    updateColorScrollHints(highlightControlsContainer);
  }, 10);
}

// Hide highlight controller UI
function hideHighlightControls() {
  if (moreMenu && moreMenuOwner === highlightControlsContainer) {
    hideMoreMenu();
  }
  if (highlightControlsContainer) {
    highlightControlsContainer.classList.remove('visible');
  }
  activeHighlightElement = null;
}

// ============ SELECTION CONTROLS FUNCTIONS ============

// Detect the platform, then load the stored setting it decides the default for.
// A background that never answers leaves the setting at its initial value, the
// same as the early return this replaced.
async function loadSelectionControlsSetting() {
  let response;
  try {
    response = await browserAPI.runtime.sendMessage({ action: 'getPlatformInfo' });
  } catch (error) {
    debugLog('Error getting platform info:', error);
    return;
  }

  if (response && response.isMobile) {
    isMobilePlatform = true;
    debugLog('Mobile platform detected in controls.js');
  }

  const result = await browserAPI.storage.local.get([
    'selectionControlsVisible',
    'oneClickHighlightEnabled',
    'lastUsedColor',
    'hideDefaultColors',
  ]);
  if (isMobilePlatform) {
    // On mobile, always enable - controls are essential for operation
    selectionControlsEnabled = true;
  } else {
    selectionControlsEnabled = result.selectionControlsVisible !== false;
  }

  oneClickHighlightEnabled = result.oneClickHighlightEnabled === true;
  lastUsedColorValue = result.lastUsedColor || null;
  debugLog('Selection controls enabled:', selectionControlsEnabled);

  // A bar built before the setting arrived offered the defaults.
  if (result.hideDefaultColors === true) {
    setHideDefaultColors(true);
  }
}

// The palette entry a one-click press paints with - or null when the setting is
// off, or the palette has not arrived yet. Null leaves the icon opening the
// palette the way it always has, so every uncertain case is the old behaviour.
function getOneClickColor() {
  if (!oneClickHighlightEnabled) return null;
  // The visible palette, so a last used colour that is now hidden falls back to
  // one the user can see rather than painting in a colour the strip no longer
  // offers.
  const palette = getVisibleColors();
  if (palette.length === 0) return null;
  return colorCore.resolveLastUsedColor(palette, lastUsedColorValue);
}

// Called by the settings broadcast, the way setSelectionControlsVisibility is.
function setOneClickHighlightEnabled(enabled) {
  oneClickHighlightEnabled = enabled === true;
  debugLog('One-click highlight enabled:', oneClickHighlightEnabled);
  applySelectionIconAppearance();
}

// Called by the settings broadcast, the way setOneClickHighlightEnabled is.
function setHideDefaultColors(hidden) {
  hideDefaultColors = hidden === true;
  debugLog('Hide default colors:', hideDefaultColors);
  refreshHighlightControlsColors();
}

// The last used colour is written by whichever tab painted last, so this tab
// learns it from storage rather than from a message: the icon then offers the
// same colour in every open tab, including the ones the paint did not happen in.
function watchLastUsedColor() {
  if (lastUsedColorWatcherAdded) return;
  if (!browserAPI.storage || !browserAPI.storage.onChanged) return;
  lastUsedColorWatcherAdded = true;

  browserAPI.storage.onChanged.addListener((changes, areaName) => {
    if (areaName && areaName !== 'local') return;
    if (changes && changes.lastUsedColor) {
      lastUsedColorValue = changes.lastUsedColor.newValue || null;
      applySelectionIconAppearance();
    }
  });
}

// Initialize selection controls feature
function initializeSelectionControls() {
  // Not awaited: the listeners below have to be in place before the round trip
  // finishes, the way they were when this was a callback.
  loadSelectionControlsSetting();
  watchLastUsedColor();

  // Add mouseup event listener to detect text selection
  document.addEventListener('mouseup', handleSelectionMouseUp);
  document.addEventListener('selectionchange', handleSelectionChange);
  window.addEventListener('mousedown', keepSelectionOnBarMouseDown, true);

  // Add touch event support for mobile
  document.addEventListener('touchend', handleSelectionTouchEnd);

  if (!selectionViewportListenersAdded) {
    window.addEventListener('scroll', handleSelectionScroll, { passive: true });
    window.addEventListener('resize', handleSelectionViewportChange, { passive: true });
    selectionViewportListenersAdded = true;
  }
}

function calculateSelectionIconPosition(mouseX, mouseY) {
  const iconWidth = isMobilePlatform ? 48 : 29;
  const iconHeight = isMobilePlatform ? 48 : 29;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const selectionRect = currentSelection && currentSelection.range
    ? currentSelection.range.getBoundingClientRect()
    : null;

  let leftPosition;
  let topPosition;
  if (isMobilePlatform) {
    const defaultTopPosition = mouseY + 30;
    const isBottomOverflow = defaultTopPosition + iconHeight > viewportHeight - 10;

    if (isBottomOverflow) {
      topPosition = selectionRect ? selectionRect.top : mouseY;

      const preferredLeftPosition = (selectionRect ? selectionRect.left : mouseX) - iconWidth - 30;
      if (preferredLeftPosition >= 10) {
        leftPosition = preferredLeftPosition;
      } else {
        leftPosition = (selectionRect ? selectionRect.right : mouseX) + 30;
      }
    } else {
      topPosition = defaultTopPosition;
      leftPosition = mouseX - iconWidth - 10;

      if (selectionRect) {
        leftPosition = Math.max(leftPosition, selectionRect.left);
      }
    }

    leftPosition = Math.max(10, Math.min(leftPosition, viewportWidth - iconWidth - 10));
    topPosition = Math.max(10, Math.min(topPosition, viewportHeight - iconHeight - 10));
  } else {
    leftPosition = mouseX + 10;

    if (mouseX > viewportWidth * 0.7) {
      leftPosition = mouseX - iconWidth - 10;

      if (leftPosition < 10) {
        leftPosition = 10;
      }
    }

    topPosition = mouseY - 30;
    if (mouseY - 30 < 0) {
      topPosition = mouseY + 10;

      if (topPosition + iconHeight > viewportHeight - 10) {
        topPosition = viewportHeight - iconHeight - 10;
      }
    }
  }

  return {
    left: leftPosition,
    top: topPosition
  };
}

function positionSelectionIcon(mouseX, mouseY) {
  if (!selectionIcon) return;
  const pos = calculateSelectionIconPosition(mouseX, mouseY);
  selectionIcon.style.left = `${pos.left}px`;
  selectionIcon.style.top = `${pos.top}px`;
}

function hideSelectionIconForScroll() {
  if (!selectionIcon || selectionIconHiddenForScroll) return;
  selectionIcon.style.visibility = 'hidden';
  selectionIcon.style.pointerEvents = 'none';
  selectionIconHiddenForScroll = true;
}

function showSelectionIconAfterScroll() {
  if (!selectionIcon || !selectionIconHiddenForScroll) return;
  selectionIcon.style.visibility = '';
  selectionIcon.style.pointerEvents = '';
  selectionIconHiddenForScroll = false;
}

function getSelectionAnchorFromCurrentRange() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return null;
  }

  const rect = currentSelection && currentSelection.range && typeof currentSelection.range.getBoundingClientRect === 'function'
    ? currentSelection.range.getBoundingClientRect()
    : null;

  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return null;
  }

  return {
    x: isMobilePlatform ? rect.left + rect.width / 2 : rect.right,
    y: isMobilePlatform ? rect.bottom : rect.top
  };
}

function handleSelectionScroll() {
  if (!selectionIcon || !currentSelection || selectionControlsContainer) return;

  if (!isMobilePlatform) {
    handleSelectionViewportChange();
    return;
  }

  hideSelectionIconForScroll();

  if (selectionScrollRestoreTimer) {
    clearTimeout(selectionScrollRestoreTimer);
  }

  selectionScrollRestoreTimer = setTimeout(() => {
    selectionScrollRestoreTimer = null;

    if (!selectionIcon || !currentSelection || selectionControlsContainer) return;

    const anchor = getSelectionAnchorFromCurrentRange();
    if (!anchor) {
      hideSelectionIcon();
      return;
    }

    currentSelection.mouseX = anchor.x;
    currentSelection.mouseY = anchor.y;
    positionSelectionIcon(anchor.x, anchor.y);
    showSelectionIconAfterScroll();
  }, SELECTION_SCROLL_RESTORE_DELAY_MS);
}

function handleSelectionViewportChange() {
  if (!selectionIcon || !currentSelection || selectionControlsContainer) return;
  const anchor = getSelectionAnchorFromCurrentRange();
  if (!anchor) {
    hideSelectionIcon();
    return;
  }

  currentSelection.mouseX = anchor.x;
  currentSelection.mouseY = anchor.y;
  positionSelectionIcon(anchor.x, anchor.y);
  showSelectionIconAfterScroll();
}

// Handle mouse up event to detect text selection
function handleSelectionMouseUp(e) {
  if (!selectionControlsEnabled) return;
  
  // Check if the click was on an existing highlight or control
  if (e.target.classList.contains('text-highlighter-extension') || 
      e.target.closest('.text-highlighter-controls') ||
      e.target.closest('.text-highlighter-selection-controls') ||
      e.target.closest('.text-highlighter-selection-icon') ||
      e.target.closest('.custom-color-picker') ||
      e.target.closest('.text-highlighter-more-menu')) {
    return;
  }

  setTimeout(() => {
    const selection = window.getSelection();
    const selectedText = selection.toString().trim();
    
    if (selectedText && selectedText.length > 0 && selection.rangeCount > 0) {
      // Store a copy of the range to avoid issues with selection changes
      const range = selection.getRangeAt(0).cloneRange();
      currentSelection = {
        selection: selection,
        range: range,
        text: selectedText,
        mouseX: e.clientX,
        mouseY: e.clientY
      };
      showSelectionIcon(e.clientX, e.clientY);
    } else {
      hideSelectionIcon();
      hideSelectionControls();
    }
  }, 10);
}

// Handle touch end event to detect text selection on mobile
function handleSelectionTouchEnd(e) {
  if (!selectionControlsEnabled) return;
  if (selectionControlsContainer) return;

  const target = e.target;
  if (target.classList.contains('text-highlighter-extension') ||
      target.closest('.text-highlighter-controls') ||
      target.closest('.text-highlighter-selection-controls') ||
      target.closest('.text-highlighter-selection-icon') ||
      target.closest('.text-highlighter-more-menu')) {
    return;
  }

  // Delay to let the browser finalize the selection after touch
  setTimeout(() => {
    const selection = window.getSelection();
    const selectedText = selection.toString().trim();

    if (selectedText && selectedText.length > 0 && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0).cloneRange();
      const rect = range.getBoundingClientRect();

      currentSelection = {
        selection: selection,
        range: range,
        text: selectedText,
        mouseX: rect.left + rect.width / 2,
        mouseY: rect.bottom
      };

      showSelectionIcon(rect.left + rect.width / 2, rect.bottom);
    } else {
      hideSelectionIcon();
      hideSelectionControls();
    }
  }, 300);
}

// Handle selection change event
function handleSelectionChange() {
  if (!selectionControlsEnabled) return;
  // While a colour picker or the more menu is open the stored range is the
  // selection that matters. Whatever the live one does meanwhile - a touch on
  // either can still collapse it - must not throw that range away.
  if (colorPickerOpen || moreMenu) return;

  const selection = window.getSelection();
  const selectedText = selection.toString().trim();

  if (!selectedText || selectedText.length === 0) {
    hideSelectionIcon();
    hideSelectionControls();
    currentSelection = null;
  } else if (currentSelection && selection.rangeCount > 0) {
    // Update stored range to reflect the latest selection (e.g. after handle adjustment)
    currentSelection.range = selection.getRangeAt(0).cloneRange();
    currentSelection.text = selectedText;
  }
}

// Firefox Mobile fires a synthetic click at the pointerdown coordinates even
// after preventDefault(). A press that opens the palette has that bar sitting
// where the icon was, and it ignores that click itself; a one-click press
// leaves the page itself under the pointer, so the same synthetic click would
// reach whatever is there - a link, a button - and the user who meant to
// highlight a phrase ends up somewhere else.
//
// Only clicks landing inside the icon's own box are swallowed, and only for as
// long as the ghost takes to arrive: a real click anywhere else, or a moment
// later, still goes to the page.
function swallowGhostClickOver(rect) {
  if (!rect) return;

  const isInside = (e) => (
    e.clientX >= rect.left && e.clientX <= rect.right &&
    e.clientY >= rect.top && e.clientY <= rect.bottom
  );

  const swallow = (e) => {
    if (!isInside(e)) return;
    e.stopPropagation();
    e.preventDefault();
  };

  document.addEventListener('click', swallow, true);
  setTimeout(() => {
    document.removeEventListener('click', swallow, true);
  }, GHOST_CLICK_GUARD_MS);
}

// The press that opens the selection bar has its mousedown arrive late on
// Firefox for Android, on a colour button. If the browser acts on it the
// selection collapses, and handleSelectionChange closes the bar (#165).
//
// user-select: none on the bar normally prevents that, but add-ons that unlock
// selection on pages override it, and stop mousedown at the document as well,
// so a listener on the bar would never run. The window comes before both.
function keepSelectionOnBarMouseDown(e) {
  if (selectionControlsContainer && selectionControlsContainer.contains(e.target)) {
    e.preventDefault();
  }
}

// The icon advertises what its press will do, and both inputs behind that can
// change while it is on screen: the setting, from the settings page in another
// tab, and the colour, from a highlight painted in one. Redrawing it in place
// keeps the promise honest without taking the icon away from under the cursor.
//
// In one-click mode the colour goes on a strip under the logo rather than
// behind it: a custom colour can be any value, and the logo has to stay
// legible over all of them.
function applySelectionIconAppearance() {
  if (!selectionIcon) return;

  const existingSwatch = selectionIcon.querySelector('.text-highlighter-selection-icon-swatch');
  if (existingSwatch) existingSwatch.remove();

  const oneClickColor = getOneClickColor();
  if (!oneClickColor) {
    selectionIcon.classList.remove('one-click');
    selectionIcon.title = getMessage('highlightText');
    return;
  }

  selectionIcon.classList.add('one-click');
  const swatch = document.createElement('div');
  swatch.className = 'text-highlighter-selection-icon-swatch';
  swatch.style.backgroundColor = oneClickColor.color;
  selectionIcon.appendChild(swatch);
  selectionIcon.title = `${getMessage('highlightText')} (${colorDisplayName(oneClickColor)})`;
}

// Show selection icon near mouse position
function showSelectionIcon(mouseX, mouseY) {
  if (selectionControlsContainer) return;
  hideSelectionIcon(); // Remove any existing icon

  let iconUrl;
  try {
    iconUrl = browserAPI.runtime.getURL('images/icon48.png');
  } catch (e) {
    // Extension context has been invalidated (e.g. after reload); abort silently.
    return;
  }

  selectionIcon = document.createElement('div');
  selectionIcon.className = 'text-highlighter-selection-icon';

  const iconImg = document.createElement('img');
  iconImg.src = iconUrl;
  iconImg.alt = 'Highlight';
  iconImg.style.width = '19px';
  iconImg.style.height = '19px';
  selectionIcon.appendChild(iconImg);

  applySelectionIconAppearance();

  positionSelectionIcon(mouseX, mouseY);

  // What a press on the icon does. In one-click mode it paints the stored
  // selection with the last used colour; otherwise it opens the palette, as it
  // always has. The colour is resolved again here rather than reused from the
  // render above so a palette that changed while the icon was up cannot paint
  // with a colour that is no longer in it.
  const activateIcon = (clientX, clientY) => {
    const color = getOneClickColor();
    if (color) {
      // Read before the paint: it takes the icon down with it.
      const iconRect = selectionIcon ? selectionIcon.getBoundingClientRect() : null;
      createHighlightWithColor(color.color);
      swallowGhostClickOver(iconRect);
      return;
    }
    showSelectionControls(clientX, clientY);
  };

  let pointerHandled = false;
  // Use pointerdown so we act before selection can collapse on click.
  selectionIcon.addEventListener('pointerdown', function(e) {
    pointerHandled = true;
    e.preventDefault();
    e.stopPropagation();
    activateIcon(e.clientX, e.clientY);
  });

  // Keep click as a fallback for environments where pointer events are limited.
  selectionIcon.addEventListener('click', function(e) {
    if (pointerHandled) {
      pointerHandled = false;
      return;
    }
    e.stopPropagation();
    activateIcon(e.clientX, e.clientY);
  });
  
  getUiMountRoot().appendChild(selectionIcon);
}

// Hide selection icon
function hideSelectionIcon() {
  if (selectionScrollRestoreTimer) {
    clearTimeout(selectionScrollRestoreTimer);
    selectionScrollRestoreTimer = null;
  }
  selectionIconHiddenForScroll = false;
  if (selectionIcon) {
    selectionIcon.remove();
    selectionIcon = null;
  }
}

// Show selection controls (reusing existing controls.js UI without delete button)
function showSelectionControls(mouseX, mouseY) {
  if (!currentSelection) return;
  const iconRect = selectionIcon ? selectionIcon.getBoundingClientRect() : null;
  
  hideSelectionControls(); // Remove any existing controls
  
  // Create a modified version of the existing highlight controls
  if (!highlightControlsContainer) createHighlightControls();
  
  // Clone the existing controls container but modify it for selection mode
  selectionControlsContainer = highlightControlsContainer.cloneNode(true);
  selectionControlsContainer.className = 'text-highlighter-controls text-highlighter-selection-controls';
  // cloneNode copies data attributes, but not event listeners.
  // Clear drag flags so selection controls can bind fresh pointer handlers.
  delete selectionControlsContainer.dataset.touchDragEnabled;
  delete selectionControlsContainer.dataset.justDragged;
  
  // Remove the delete button from the cloned container
  const deleteButton = selectionControlsContainer.querySelector('.delete-highlight');
  if (deleteButton) {
    deleteButton.remove();
  }

  // cloneNode dropped the trailing button's listeners with the rest. Replace it
  // with one whose picked colour paints the selection, before the bar is
  // measured so the strip's overflow hints count the button that ends up there.
  const clonedTrailingButton = selectionControlsContainer.querySelector('.add-color-button, .text-highlighter-more-button');
  if (clonedTrailingButton) {
    clonedTrailingButton.replaceWith(createTrailingButton(addCustomColorAndHighlight));
  }
  
  // Temporarily position off-screen to get dimensions
  selectionControlsContainer.style.left = '-9999px';
  selectionControlsContainer.style.top = '-9999px';
  selectionControlsContainer.style.visibility = 'hidden';
  getUiMountRoot().appendChild(selectionControlsContainer);
  
  // Position the controls with viewport boundary checking
  const controlsRect = selectionControlsContainer.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  
  // Calculate horizontal position
  let leftPosition;
  const isPortrait = isMobilePlatform && window.innerWidth < window.innerHeight;

  if (isPortrait) {
    // In portrait mode, always align to left edge
    leftPosition = 10;
  } else {
    leftPosition = mouseX + 10;

    // Check if mouse is in the right 30% of the viewport (70% threshold)
    if (mouseX > viewportWidth * 0.7) {
      leftPosition = mouseX - controlsRect.width - 10;

      if (leftPosition < 10) {
        leftPosition = 10;
      }
    }
  }
  if (leftPosition + controlsRect.width > viewportWidth - 10) {
    leftPosition = Math.max(10, viewportWidth - controlsRect.width - 10);
  }
  
  // Calculate vertical position
  let topPosition = mouseY - 20;
  
  // Check if controls would go beyond bottom edge of viewport
  if (mouseY + controlsRect.height - 20 > viewportHeight) {
    // Position above mouse cursor instead
    topPosition = mouseY - controlsRect.height - 10;
    
    // If still beyond top edge, align to top edge with some padding
    if (topPosition < 10) {
      topPosition = 10;
    }
  }
  
  // Ensure controls cover the icon center point so follow-up click
  // at icon coordinates lands inside controls.
  if (iconRect) {
    const iconCenterX = iconRect.left + iconRect.width / 2;
    const iconCenterY = iconRect.top + iconRect.height / 2;
    const minLeft = 0;
    const minTop = 0;
    const maxLeft = Math.max(0, viewportWidth - controlsRect.width);
    const maxTop = Math.max(0, viewportHeight - controlsRect.height);
    leftPosition = Math.min(Math.max(iconCenterX - controlsRect.width / 2, minLeft), maxLeft);
    topPosition = Math.min(Math.max(iconCenterY - controlsRect.height / 2, minTop), maxTop);
  }

  // Set final position and make visible
  selectionControlsContainer.style.left = `${leftPosition}px`;
  selectionControlsContainer.style.top = `${topPosition}px`;
  selectionControlsContainer.style.visibility = 'visible';
  // Take presses from the moment the bar is in place, not only once the
  // 'visible' class lands on its timer below. The press that opened it is
  // still down, and on Firefox for Android it can lift inside that gap: the
  // pointerup and mouse events then fall through to the page, the mousedown
  // collapses the selection and the click closes the bar before it was ever
  // usable. The justShown guard below still keeps that lift from painting.
  selectionControlsContainer.style.pointerEvents = 'auto';
  enableTouchDragForControls(selectionControlsContainer);
  // cloneNode dropped the scroll listener along with the rest.
  bindColorScrollHints(selectionControlsContainer);
  updateColorScrollHints(selectionControlsContainer);

  // Guard against ghost clicks: on Firefox Mobile, a synthetic click fires at the
  // pointerdown coordinates even after preventDefault(), hitting color buttons that
  // now occupy the same position as the former selection icon. It has been seen
  // 451 ms after the press (#165), so time alone does not tell it from a quick
  // pick. What does is that it brings no pointerdown of its own: ignore clicks
  // until a press starts on the bar. The timer is for assistive technology,
  // which can click without pointer events.
  // Capture the current container instance so the timer always clears the flag
  // on this specific container, not whatever selectionControlsContainer points
  // to when the timeout fires (which may be a newer instance).
  const thisContainer = selectionControlsContainer;
  thisContainer.dataset.justShown = 'true';
  const endGhostGuard = () => {
    delete thisContainer.dataset.justShown;
  };
  thisContainer.addEventListener('pointerdown', endGhostGuard, { capture: true, once: true, passive: true });
  setTimeout(endGhostGuard, SELECTION_BAR_GHOST_GUARD_MS);

  // Update event listeners for color buttons to create highlights instead of changing existing ones
  // Each button paints with the colour it shows. Looking it up by position in the
  // palette would go wrong once the palette changes while this one is open - a
  // colour added or removed, the defaults hidden or shown - since nothing
  // redraws an open selection palette.
  const colorButtons = selectionControlsContainer.querySelectorAll('.color-button');
  colorButtons.forEach((colorButton) => {
    // Remove existing event listeners by cloning the node
    const newColorButton = colorButton.cloneNode(true);
    colorButton.parentNode.replaceChild(newColorButton, colorButton);

    // Add new event listener for creating highlights
    newColorButton.addEventListener('click', function(e) {
      e.stopPropagation();
      if (thisContainer.dataset.justShown) {
        return;
      }
      const color = newColorButton.dataset.color;
      if (color) {
        createHighlightWithColor(color);
      }
    });
  });
  
  // Add click event to stop propagation
  selectionControlsContainer.addEventListener('click', function(e) {
    e.stopPropagation();
  });
  
  // Apply the visible animation
  selectionControlsContainer.classList.remove('visible');
  void selectionControlsContainer.offsetWidth; // reflow
  // The bar can be gone again before this fires - a pick that paints at once
  // closes it - so it is this bar that becomes visible, not whatever the
  // variable points to by then.
  setTimeout(() => {
    thisContainer.classList.add('visible');
  }, 10);

  // Hide icon when controls are shown
  hideSelectionIcon();
}

// Hide selection controls
function hideSelectionControls() {
  if (selectionControlsContainer) {
    if (moreMenu && moreMenuOwner === selectionControlsContainer) {
      hideMoreMenu();
    }
    selectionControlsContainer.remove();
    selectionControlsContainer = null;
  }
}

// Set selection controls visibility
function setSelectionControlsVisibility(visible) {
  selectionControlsEnabled = visible;
  if (!selectionControlsEnabled) {
    hideSelectionIcon();
    hideSelectionControls();
  }
}


// Helper function to create highlight with selected color
function createHighlightWithColor(color) {
  if (currentSelection && (currentSelection.range || currentSelection.selection)) {
    // Restore the selection using the stored range
    const selection = window.getSelection();
    selection.removeAllRanges();
    
    try {
      if (currentSelection.range) {
        selection.addRange(currentSelection.range);
      } else if (currentSelection.selection.getRangeAt) {
        selection.addRange(currentSelection.selection.getRangeAt(0));
      }
      
      highlightSelectionViaApi(color);
      hideSelectionControls();
      hideSelectionIcon();
      currentSelection = null;
    } catch (error) {
      debugLog('Could not restore selection:', error);
      hideSelectionControls();
      hideSelectionIcon();
      currentSelection = null;
    }
  }
}

// Global click event handler - only add once
let globalClickListenerAdded = false;

function addGlobalClickListener() {
  if (globalClickListenerAdded) return;
  
  document.addEventListener('click', function (e) {
    // The more menu belongs to the bar that opened it, but lives outside it.
    // Its items close the menu themselves; the bars stay for whatever the item
    // does next, such as the colour picker.
    if (e.target && typeof e.target.closest === 'function' &&
        e.target.closest('.text-highlighter-more-menu')) {
      return;
    }

    // Handle existing highlight controls
    if (highlightControlsContainer) {
      // While a colour picker is open, keep whichever bar opened it visible.
      if (colorPickerOpen) {
        return; 
      }

      const isClickOnHighlight = activeHighlightElement &&
        (activeHighlightElement.contains(e.target) || activeHighlightElement === e.target);
      const isClickOnControls = highlightControlsContainer.contains(e.target) ||
        highlightControlsContainer === e.target;

      if (!isClickOnHighlight && !isClickOnControls) {
        hideHighlightControls();
      }
    }

    // Handle selection controls
    if (!selectionControlsEnabled) return;
    
    if (selectionIcon && !selectionIcon.contains(e.target)) {
      hideSelectionIcon();
    }
    
    if (selectionControlsContainer && !selectionControlsContainer.contains(e.target)) {
      hideSelectionControls();
    }
  }, true); // Use capture phase to handle this before other handlers
  
  globalClickListenerAdded = true;
}

// Auto-initialize selection controls when the script loads
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    initializeSelectionControls();
    addGlobalClickListener();
  });
} else {
  // DOM is already ready
  initializeSelectionControls();
  addGlobalClickListener();
}
