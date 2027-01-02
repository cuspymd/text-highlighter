import { browserAPI } from './shared/browser-api.js';
import { setDocumentLanguage } from './shared/document-language.js';
import { createLocalizedModalHelpers } from './shared/modal.js';
import { sendToBackground } from './shared/runtime-message.js';
import { initializeThemeWatcher } from './shared/theme.js';
import { copyTextToClipboard } from './shared/clipboard.js';
import { describeCloudSyncUsage, formatSyncBytes } from './shared/cloud-sync-usage.js';
import { CLOUD_SYNC_NETWORK_ERROR, CLOUD_SYNC_USAGE_WARNING_RATIO } from './constants/cloud-sync-config.js';
import { STORAGE_KEYS } from './constants/storage-keys.js';
import './content-scripts/site-core.js';
import { setSiteDisabled } from './shared/disabled-sites.js';
import { buildFeedbackUrl, describeBrowser } from './shared/feedback-link.js';
import { normalizeSyncCode } from './shared/crypto-utils.js';
import { buildSyncPairLink, splitSyncPairLink, syncCodeCheckString } from './shared/sync-pair-link.js';
import { createQrSvg, encodeQr } from './shared/qr-svg.js';
import { SYNC_PAIR_QR_DISPLAY_SECONDS } from './constants/cloud-sync-config.js';

const siteCore = window.TextHighlighterSiteCore;

function initializeI18n() {
  setDocumentLanguage();
  const elements = document.querySelectorAll('[data-i18n]');
  elements.forEach(element => {
    const key = element.getAttribute('data-i18n');
    const message = browserAPI.i18n.getMessage(key);
    if (message) {
      if (element.tagName === 'INPUT' && element.type === 'button') {
        element.value = message;
      } else if (element.tagName === 'INPUT' && element.placeholder !== undefined) {
        element.placeholder = message;
      } else if (element.tagName === 'TITLE') {
        element.textContent = message;
      } else {
        element.textContent = message;
      }
    }
  });
}

const { showAlertModal, showConfirmModal } = createLocalizedModalHelpers(
  (key, defaultValue) => browserAPI.i18n.getMessage(key) || defaultValue
);

/**
 * Ask for a colour with the extension's own picker, in a dialog.
 *
 * Not <input type="color">: Firefox for Android shows that as a short list of
 * fixed colours, with nothing in between. The picker the in-page controls use
 * reaches every colour by touch, and here it also takes a typed colour code.
 *
 * @param {string} initialColor colour code to open on
 * @returns {Promise<string|null>} `#rrggbb`, or null when cancelled
 */
function pickColor(initialColor) {
  return new Promise((resolve) => {
    const picker = window.TextHighlighterColorPicker.createColorPicker({
      getMessage: key => browserAPI.i18n.getMessage(key),
      initialColor,
      hexInput: true,
      presetsEdit: true,
    });

    // The picker is the dialog itself, with no card around it, so it looks as
    // it does over a page.
    const modal = document.createElement('div');
    modal.className = 'custom-modal color-picker-modal';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const dialog = picker.element;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const header = dialog.querySelector('.color-picker-header');
    header.id = 'color-picker-title';
    dialog.setAttribute('aria-labelledby', header.id);
    modal.appendChild(overlay);
    modal.appendChild(dialog);
    document.body.appendChild(modal);

    // Keyboard focus moves into the dialog and stays there while it is open,
    // then goes back to the button that opened it. The dialog itself takes
    // focus rather than the code field, which would pop up the on-screen
    // keyboard on a phone.
    const opener = document.activeElement;
    dialog.tabIndex = -1;
    dialog.focus();

    let closed = false;
    const close = (result) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKeyDown);
      modal.remove();
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        close(null);
      } else if (e.key === 'Tab') {
        const focusable = [...dialog.querySelectorAll('input, button')].filter(el => !el.disabled);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const inside = dialog.contains(document.activeElement);
        if (e.shiftKey && (!inside || document.activeElement === first || document.activeElement === dialog)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Enter' && e.target.classList.contains('color-picker-hex')) {
        // Enter in the code field applies what was typed, if it was a colour.
        e.preventDefault();
        if (!e.target.hasAttribute('aria-invalid')) close(picker.getColor());
      }
    };
    document.addEventListener('keydown', onKeyDown);

    overlay.addEventListener('click', () => close(null));
    picker.element.querySelector('.color-picker-close').addEventListener('click', () => close(null));
    picker.element.querySelector('.color-picker-apply').addEventListener('click', () => {
      close(picker.getColor());
    });
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  initializeI18n();
  initializeThemeWatcher();

  // --- General Settings ---
  const minimapToggle = document.getElementById('minimap-toggle');
  const selectionControlsToggle = document.getElementById('selection-controls-toggle');
  const selectionControlsRow = document.getElementById('selection-controls-row');
  const oneClickToggle = document.getElementById('one-click-highlight-toggle');
  const oneClickRow = document.getElementById('one-click-highlight-row');

  // One-click highlighting rides on the selection icon, so it can do nothing
  // while the icon is switched off. Mobile has no such switch - the icon is
  // always on there - so the row stays live.
  function syncOneClickAvailability() {
    const available = !browserAPI.windows || selectionControlsToggle.checked;
    oneClickToggle.disabled = !available;
    oneClickRow.classList.toggle('is-disabled', !available);
  }

  async function loadGeneralSettings() {
    const result = await browserAPI.storage.local.get([
      'minimapVisible',
      'selectionControlsVisible',
      'oneClickHighlightEnabled',
      'hideDefaultColors',
    ]);

    const minimapVisible = result.minimapVisible !== undefined ? result.minimapVisible : true;
    minimapToggle.checked = minimapVisible;

    if (!browserAPI.windows) {
      selectionControlsRow.style.display = 'none';
    } else {
      const selectionControlsVisible = result.selectionControlsVisible !== undefined ? result.selectionControlsVisible : true;
      selectionControlsToggle.checked = selectionControlsVisible;
    }

    oneClickToggle.checked = result.oneClickHighlightEnabled === true;
    syncOneClickAvailability();

    hideDefaultsToggle.checked = result.hideDefaultColors === true;
    syncHideDefaultsFallback();
  }

  minimapToggle.addEventListener('change', async () => {
    await sendToBackground({
      action: 'saveSettings',
      minimapVisible: minimapToggle.checked
    });
  });

  selectionControlsToggle.addEventListener('change', async () => {
    syncOneClickAvailability();
    await sendToBackground({
      action: 'saveSettings',
      selectionControlsVisible: selectionControlsToggle.checked
    });
  });

  oneClickToggle.addEventListener('change', async () => {
    await sendToBackground({
      action: 'saveSettings',
      oneClickHighlightEnabled: oneClickToggle.checked
    });
  });

  // --- Turned-off Sites ---
  // Turned off from the popup, one site at a time; turned back on here as well,
  // so a site can be turned on again without going back to it. Stored on this
  // device only, so the list is this device's.
  const disabledSitesList = document.getElementById('disabled-sites-list');

  function buildDisabledSiteRow({ site }, index) {
    const row = document.createElement('div');
    row.className = 'site-row';

    const name = document.createElement('span');
    name.className = 'site-name';
    name.id = `disabled-site-${index}`;
    name.textContent = site;
    name.title = site;

    // Every row's button says the same thing, so its accessible name also
    // reads out the site it acts on.
    const turnOnBtn = document.createElement('button');
    turnOnBtn.type = 'button';
    turnOnBtn.className = 'btn-icon';
    turnOnBtn.id = `${name.id}-turn-on`;
    turnOnBtn.textContent = browserAPI.i18n.getMessage('turnSiteBackOn') || 'Turn on';
    turnOnBtn.setAttribute('aria-labelledby', `${turnOnBtn.id} ${name.id}`);
    turnOnBtn.addEventListener('click', async () => {
      turnOnBtn.disabled = true;
      try {
        await turnSiteBackOn(site);
      } finally {
        turnOnBtn.disabled = false;
      }
    });

    row.appendChild(name);
    row.appendChild(turnOnBtn);
    return row;
  }

  function renderDisabledSites(disabledSites) {
    disabledSitesList.innerHTML = '';
    const sites = siteCore.listDisabledSites(disabledSites);

    if (sites.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-text';
      empty.textContent = browserAPI.i18n.getMessage('noDisabledSites') || 'No sites are turned off.';
      disabledSitesList.appendChild(empty);
      return;
    }

    sites.forEach((entry, index) => {
      disabledSitesList.appendChild(buildDisabledSiteRow(entry, index));
    });
  }

  async function loadDisabledSites() {
    const result = await browserAPI.storage.local.get([STORAGE_KEYS.DISABLED_SITES]);
    renderDisabledSites(result && result[STORAGE_KEYS.DISABLED_SITES]);
  }

  async function turnSiteBackOn(site) {
    const next = await setSiteDisabled(site, false);
    renderDisabledSites(next);
  }

  // A site turned off in the popup while this page is open shows up at once.
  if (browserAPI.storage && browserAPI.storage.onChanged) {
    browserAPI.storage.onChanged.addListener((changes, areaName) => {
      if (areaName && areaName !== 'local') return;
      const change = changes && changes[STORAGE_KEYS.DISABLED_SITES];
      if (change) renderDisabledSites(change.newValue);
    });
  }

  // --- Custom Colors ---
  const customColorsList = document.getElementById('custom-colors-list');
  const addCustomColorBtn = document.getElementById('add-custom-color-btn');
  const clearCustomColorsBtn = document.getElementById('clear-custom-colors-btn');
  const reorderColorsBtn = document.getElementById('reorder-custom-colors-btn');
  const reorderModeLabel = document.getElementById('reorder-mode-label');
  const reorderActions = document.getElementById('reorder-actions');
  const reorderCancelBtn = document.getElementById('reorder-cancel-btn');
  const reorderSaveBtn = document.getElementById('reorder-save-btn');
  const reorderHint = document.getElementById('reorder-hint');
  const reorderSavedStatus = document.getElementById('reorder-saved-status');
  const hideDefaultsToggle = document.getElementById('hide-default-colors-toggle');
  const hideDefaultsFallback = document.getElementById('hide-default-colors-fallback');
  let customColorCount = null;
  // The custom colours as last rendered, and - while reordering - the order
  // being put together from them, or null outside reorder mode.
  let shownCustomColors = [];
  let reorderDraft = null;
  // While Save is waiting on the background, the draft it sent is the one that
  // will come back: a move made meanwhile would be drawn over, and Cancel
  // could not stop the write. Everything in reorder mode holds still.
  let reorderSaving = false;

  // Hiding the defaults with no custom colour to show instead would leave the
  // palette empty, so the defaults stay - which looks like the switch is not
  // working unless the page says why.
  function syncHideDefaultsFallback() {
    hideDefaultsFallback.hidden = !(hideDefaultsToggle.checked && customColorCount === 0);
  }

  hideDefaultsToggle.addEventListener('change', async () => {
    syncHideDefaultsFallback();
    await sendToBackground({
      action: 'saveSettings',
      hideDefaultColors: hideDefaultsToggle.checked
    });
  });

  let colorRowIdCounter = 0;

  function buildColorRow(colorObj) {
    const row = document.createElement('div');
    row.className = 'color-row';

    const info = document.createElement('div');
    info.className = 'color-info';

    const swatch = document.createElement('div');
    swatch.className = 'color-swatch';
    swatch.style.backgroundColor = colorObj.color;

    // A real button so the name can be reached and renamed from the keyboard.
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'color-name';
    name.id = `color-name-${++colorRowIdCounter}`;
    name.textContent = colorObj.customName || `${browserAPI.i18n.getMessage('customColor') || 'Custom Color'} ${colorObj.colorNumber}`;
    name.title = browserAPI.i18n.getMessage('editNameTooltip') || 'Click to edit name';

    let isEditingName = false;
    // Enter and Escape hand focus back to the name; a click elsewhere keeps it there.
    let returnFocusToName = false;

    name.addEventListener('click', () => {
      if (isEditingName) return;
      isEditingName = true;

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'color-name-input';
      input.maxLength = 50;
      input.value = name.textContent;

      const finishEditing = async () => {
        if (!isEditingName) return;
        isEditingName = false;

        const newName = input.value.trim();
        if (newName && newName !== (colorObj.customName || `${browserAPI.i18n.getMessage('customColor') || 'Custom Color'} ${colorObj.colorNumber}`)) {
          const response = await sendToBackground({
            action: 'updateCustomColorName',
            id: colorObj.id,
            name: newName
          });

          if (response?.success) {
            if (response.exists) {
              await showAlertModal(browserAPI.i18n.getMessage('nameAlreadyExists') || 'Name already exists.');
              name.textContent = colorObj.customName || `${browserAPI.i18n.getMessage('customColor') || 'Custom Color'} ${colorObj.colorNumber}`;
            } else {
              const customColors = response.colors.filter(c => c.id.startsWith('custom_'));
              renderCustomColorsList(customColors);
              if (returnFocusToName) {
                const rows = Array.from(customColorsList.querySelectorAll('.color-row'));
                const index = customColors.findIndex(c => c.id === colorObj.id);
                rows[index]?.querySelector('.color-name')?.focus();
              }
              await loadShortcuts(); // Refresh names in dropdown
              return; // re-rendering handles putting the name back
            }
          }
        }

        info.replaceChild(name, input);
        if (returnFocusToName) name.focus();
      };

      input.addEventListener('blur', finishEditing);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          returnFocusToName = true;
          input.blur();
        } else if (e.key === 'Escape') {
          isEditingName = false;
          info.replaceChild(name, input);
          name.focus();
        }
      });

      returnFocusToName = false;
      info.replaceChild(input, name);
      input.focus();
      input.select();
    });

    const hex = document.createElement('span');
    hex.className = 'color-hex';
    hex.textContent = colorObj.color.toUpperCase();

    info.appendChild(swatch);
    // When editing, info will contain input instead of name. This append handles the initial render.
    info.appendChild(name);
    info.appendChild(hex);

    const actions = document.createElement('div');
    actions.className = 'color-actions';

    // Every row has the same "Edit"/"Remove" text, so each button's accessible
    // name also reads out the colour it acts on ("Edit Ocean").
    const editBtn = document.createElement('button');
    editBtn.className = 'btn-icon';
    editBtn.id = `${name.id}-edit`;
    editBtn.textContent = browserAPI.i18n.getMessage('editColor') || 'Edit';
    editBtn.setAttribute('aria-labelledby', `${editBtn.id} ${name.id}`);
    editBtn.addEventListener('click', () => {
      chooseCustomColor(colorObj.id, colorObj.color);
    });

    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn-icon btn-danger';
    removeBtn.id = `${name.id}-remove`;
    removeBtn.textContent = browserAPI.i18n.getMessage('removeColor') || 'Remove';
    removeBtn.setAttribute('aria-labelledby', `${removeBtn.id} ${name.id}`);
    removeBtn.addEventListener('click', async () => {
      await handleRemoveColor(colorObj);
    });

    actions.appendChild(editBtn);
    actions.appendChild(removeBtn);

    row.appendChild(info);
    row.appendChild(actions);

    return row;
  }

  function renderCustomColorsList(customColors) {
    customColorsList.innerHTML = '';
    customColorCount = customColors.length;
    shownCustomColors = customColors;
    syncHideDefaultsFallback();
    syncCustomColorControls();

    if (customColors.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-text';
      empty.textContent = browserAPI.i18n.getMessage('noCustomColors') || 'No custom colors yet.';
      customColorsList.appendChild(empty);
      return;
    }

    customColors.forEach(colorObj => {
      customColorsList.appendChild(buildColorRow(colorObj));
    });
  }

  function syncCustomColorControls() {
    const reordering = reorderDraft !== null;
    // With one colour its own row's Remove is enough, and there is no order to
    // change; both buttons are for the case the rows make tedious.
    const several = shownCustomColors.length >= 2;
    reorderColorsBtn.hidden = reordering || !several;
    clearCustomColorsBtn.hidden = reordering || !several;
    reorderModeLabel.hidden = !reordering;
    reorderActions.hidden = !reordering;
    reorderSaveBtn.disabled = !reordering || reorderSaving || !reorderDraftChanged();
    reorderCancelBtn.disabled = reorderSaving;
    customColorsList.classList.toggle('reorder-saving', reorderSaving);
    reorderHint.hidden = !reordering;
    addCustomColorBtn.hidden = reordering;
  }

  // --- Reordering ---
  // The new order stays a draft until Save: one write, and so one sync, however
  // many moves it took, and Cancel leaves storage untouched. The rows offer
  // nothing but moving while it lasts, so nothing else can change the list
  // under the draft.

  function customColorDisplayName(colorObj) {
    return colorObj.customName || `${browserAPI.i18n.getMessage('customColor') || 'Custom Color'} ${colorObj.colorNumber}`;
  }

  function reorderDraftChanged() {
    return reorderDraft !== null && reorderDraft.some((c, i) => c.id !== shownCustomColors[i].id);
  }

  function renderReorderList(focus) {
    customColorsList.innerHTML = '';
    reorderDraft.forEach((colorObj, index) => {
      customColorsList.appendChild(buildReorderRow(colorObj, index));
    });
    syncCustomColorControls();
    if (focus) focusMoveButton(focus.colorId, focus.offset);
  }

  function buildReorderRow(colorObj, index) {
    const row = document.createElement('div');
    row.className = 'color-row reorder-row';
    row.dataset.colorId = colorObj.id;

    const info = document.createElement('div');
    info.className = 'color-info';

    // Pointer only: the arrows are the keyboard's way to move a colour.
    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.setAttribute('aria-hidden', 'true');
    handle.addEventListener('pointerdown', event => startRowDrag(event, row));

    const swatch = document.createElement('div');
    swatch.className = 'color-swatch';
    swatch.style.backgroundColor = colorObj.color;

    const name = document.createElement('span');
    name.className = 'color-name';
    name.textContent = customColorDisplayName(colorObj);

    info.appendChild(handle);
    info.appendChild(swatch);
    info.appendChild(name);

    const actions = document.createElement('div');
    actions.className = 'color-actions';
    actions.appendChild(buildMoveButton(colorObj, index, -1));
    actions.appendChild(buildMoveButton(colorObj, index, 1));

    row.appendChild(info);
    row.appendChild(actions);
    return row;
  }

  function buildMoveButton(colorObj, index, offset) {
    const up = offset < 0;
    const colorName = customColorDisplayName(colorObj);
    const label = browserAPI.i18n.getMessage(up ? 'moveColorUp' : 'moveColorDown', [colorName])
      || `Move ${colorName} ${up ? 'up' : 'down'}`;

    const btn = document.createElement('button');
    btn.className = 'btn-move';
    btn.textContent = up ? '▲' : '▼';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.dataset.colorId = colorObj.id;
    btn.dataset.offset = String(offset);
    btn.disabled = reorderSaving || (up ? index === 0 : index === reorderDraft.length - 1);
    btn.addEventListener('click', () => moveDraftColor(index, offset));
    return btn;
  }

  function moveDraftColor(index, offset) {
    // A drag in progress or still settling commits by index into the draft as
    // it was when the row was picked up.
    if (reorderSaving || rowDragActive) return;
    const target = index + offset;
    if (target < 0 || target >= reorderDraft.length) return;
    const [moved] = reorderDraft.splice(index, 1);
    reorderDraft.splice(target, 0, moved);
    renderReorderList({ colorId: moved.id, offset });
  }

  // Keep a keyboard user on the colour they are moving. At the end of the list
  // the button they pressed is disabled, so the other one takes focus.
  function focusMoveButton(colorId, offset) {
    const buttons = [...customColorsList.querySelectorAll('.btn-move')]
      .filter(btn => btn.dataset.colorId === colorId);
    const target = buttons.find(btn => btn.dataset.offset === String(offset) && !btn.disabled)
      || buttons.find(btn => !btn.disabled);
    if (target) target.focus();
  }

  // Pointer events rather than HTML5 drag and drop, which never starts from a
  // touch - and Firefox for Android has this page too.
  //
  // Nothing moves in the DOM until the drop. The held row follows the pointer
  // by transform, and the rows it passes slide out of its way by its height,
  // so it reads as carrying the row rather than as rows jumping about. On
  // release the row glides into the gap and only then does the draft change.
  //
  // The pointer is captured to the handle, so a release outside the window
  // still ends the drag; the rows move only by transform, which keeps the
  // capture. The drag is heard on the document all the same - captured events
  // bubble there, and it does not depend on capture being available. Losing
  // the capture any other way ends the drag where it is.
  const DROP_SETTLE_MS = 150;
  let rowDragActive = false;

  function startRowDrag(event, row) {
    if (event.button !== 0 || rowDragActive || reorderSaving) return;
    event.preventDefault();
    rowDragActive = true;
    const handle = event.currentTarget;
    // Only the pointer that picked the row up moves or drops it: with several
    // fingers down, another one lifting must not drop the row.
    const pointerId = event.pointerId;
    const isOtherPointer = otherEvent => otherEvent.pointerId !== pointerId;
    if (handle.setPointerCapture && event.pointerId !== undefined) {
      handle.setPointerCapture(event.pointerId);
    }

    const rows = [...customColorsList.querySelectorAll('.reorder-row')];
    const from = rows.indexOf(row);
    const boxes = rows.map(r => r.getBoundingClientRect());
    const held = boxes[from];
    const centers = boxes.map(box => box.top + box.height / 2);
    // The held row stays within the list: no higher than the first row's top,
    // no lower than the last row's bottom.
    const minDy = boxes[0].top - held.top;
    const maxDy = boxes[boxes.length - 1].bottom - held.bottom;
    const startY = event.clientY;
    let target = from;

    document.documentElement.classList.add('color-row-dragging');
    row.classList.add('dragging');
    rows.forEach((r) => { if (r !== row) r.classList.add('make-way'); });

    const onMove = (moveEvent) => {
      if (isOtherPointer(moveEvent)) return;
      const dy = Math.min(maxDy, Math.max(minDy, moveEvent.clientY - startY));
      row.style.transform = `translateY(${dy}px)`;

      // A row makes way once the held row's leading edge passes its middle.
      // Edges rather than the held row's own middle: rows differ in height (a
      // long name wraps, the last has no border), and a middle measured against
      // a taller or shorter row can stop one slot short of the end.
      const heldTop = held.top + dy;
      const heldBottom = held.bottom + dy;
      target = from;
      for (let i = 0; i < from; i++) {
        if (heldTop <= centers[i]) { target = i; break; }
      }
      for (let i = rows.length - 1; i > from; i--) {
        if (heldBottom >= centers[i]) { target = i; break; }
      }

      rows.forEach((r, i) => {
        if (i === from) return;
        let shift = 0;
        if (from < target && i > from && i <= target) shift = -held.height;
        if (target < from && i >= target && i < from) shift = held.height;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };

    const commit = () => {
      document.documentElement.classList.remove('color-row-dragging');
      rowDragActive = false;
      if (target !== from) {
        const [moved] = reorderDraft.splice(from, 1);
        reorderDraft.splice(target, 0, moved);
      }
      renderReorderList();
    };

    const onEnd = (endEvent) => {
      if (isOtherPointer(endEvent)) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onEnd);
      document.removeEventListener('pointercancel', onEnd);
      handle.removeEventListener('lostpointercapture', onEnd);

      // Where the row will sit once the list is re-rendered in the new order.
      let finalDy = 0;
      if (target > from) finalDy = boxes[target].bottom - held.bottom;
      if (target < from) finalDy = boxes[target].top - held.top;
      row.classList.add('settling');
      row.style.transform = `translateY(${finalDy}px)`;
      setTimeout(commit, DROP_SETTLE_MS);
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onEnd);
    document.addEventListener('pointercancel', onEnd);
    handle.addEventListener('lostpointercapture', onEnd);
  }

  // Saving puts the normal list back without anything else to show it
  // happened, so the page says so for a moment.
  const SAVED_STATUS_MS = 3000;
  let savedStatusTimer = null;

  function showSavedStatus(text) {
    clearTimeout(savedStatusTimer);
    reorderSavedStatus.textContent = text;
    savedStatusTimer = text
      ? setTimeout(() => { reorderSavedStatus.textContent = ''; }, SAVED_STATUS_MS)
      : null;
  }

  reorderColorsBtn.addEventListener('click', () => {
    showSavedStatus('');
    reorderDraft = [...shownCustomColors];
    renderReorderList();
  });

  reorderCancelBtn.addEventListener('click', () => {
    // Another finger can tap Cancel mid-drag; the drop would then commit into a
    // draft that is gone.
    if (reorderSaving || rowDragActive) return;
    reorderDraft = null;
    renderCustomColorsList(shownCustomColors);
  });

  reorderSaveBtn.addEventListener('click', async () => {
    // A dropped row still gliding into place has not reached the draft yet.
    if (reorderSaving || rowDragActive || !reorderDraftChanged()) return;
    reorderSaving = true;
    renderReorderList();

    const response = await sendToBackground({
      action: 'reorderCustomColors',
      ids: reorderDraft.map(c => c.id),
    });
    reorderSaving = false;
    // Nothing was saved, so the draft stays for another try.
    if (!response || !response.success) {
      renderReorderList();
      return;
    }

    reorderDraft = null;
    renderCustomColorsList((response.colors || []).filter(c => c.id.startsWith('custom_')));
    await loadShortcuts(); // The dropdowns list the colours in palette order
    // The colours changed somewhere else while this page was reordering them;
    // what came back is the current list, to reorder again from.
    if (response.mismatch) {
      await showAlertModal(
        browserAPI.i18n.getMessage('colorOrderOutdated')
          || 'The colors changed elsewhere, so the new order was not saved. Please try again.'
      );
      return;
    }
    showSavedStatus(browserAPI.i18n.getMessage('colorOrderSaved') || '✓ Color order saved.');
  });

  window.addEventListener('beforeunload', (event) => {
    if (!reorderDraftChanged()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  // Pick a colour and add it, or - given the id of a custom colour - change
  // that one to it. One picker at a time: a second press while it is open has
  // nothing to add.
  let pickingColor = false;

  async function chooseCustomColor(colorIdToUpdate, initialColor) {
    if (pickingColor) return;
    pickingColor = true;
    const colorValue = await pickColor(initialColor);
    pickingColor = false;
    if (!colorValue) return;

    if (colorIdToUpdate) {
      // Update
      const response = await sendToBackground({
        action: 'updateCustomColor',
        id: colorIdToUpdate,
        color: colorValue
      });

      if (response?.success) {
        if (response.exists) {
          await showAlertModal(browserAPI.i18n.getMessage('colorAlreadyExists') || 'Color already exists.');
        } else {
          const customColors = response.colors.filter(c => c.id.startsWith('custom_'));
          renderCustomColorsList(customColors);
          await loadShortcuts(); // Refresh names in dropdown
        }
      }
    } else {
      // Add
      const response = await sendToBackground({
        action: 'addColor',
        color: colorValue
      });
      if (response?.success) {
        if (response.exists) {
          await showAlertModal(browserAPI.i18n.getMessage('colorAlreadyExists') || 'Color already exists.');
        } else {
          const customColors = response.colors.filter(c => c.id.startsWith('custom_'));
          renderCustomColorsList(customColors);
          await loadShortcuts(); // Refresh options in dropdown
        }
      }
    }
  }

  addCustomColorBtn.addEventListener('click', () => {
    chooseCustomColor(null, window.TextHighlighterColorPicker.PRESET_COLORS[0]);
  });

  clearCustomColorsBtn.addEventListener('click', async () => {
    const confirmed = await showConfirmModal(
      browserAPI.i18n.getMessage('confirmDeleteCustomColors') || 'Delete ALL custom colors?',
      { danger: true }
    );
    if (!confirmed) return;

    // The confirm can sit open long enough for the worker to go back to sleep,
    // and a rejection here would end the click in an unhandled rejection.
    const response = await sendToBackground({ action: 'clearCustomColors' });
    if (response && response.success) {
      renderCustomColorsList((response.colors || []).filter(c => c.id.startsWith('custom_')));
      await loadShortcuts(); // Refresh options and drop any that were assigned
    }
  });

  async function handleRemoveColor(colorObj) {
    const response = await sendToBackground({
      action: 'removeCustomColor',
      id: colorObj.id
    });
    if (response?.success) {
      const customColors = response.colors.filter(c => c.id.startsWith('custom_'));
      renderCustomColorsList(customColors);
      await loadShortcuts(); // Refresh options and remove from map if assigned
    }
  }

  async function loadCustomColors() {
    // The page reloads on focus; coming back from another window must not
    // throw away an order that is still being put together.
    if (reorderDraft !== null) return;
    const response = await sendToBackground({ action: 'getColors' });
    if (response && response.colors) {
      const customColors = response.colors.filter(c => c.id.startsWith('custom_'));
      renderCustomColorsList(customColors);
    }
  }

  // --- Keyboard Shortcuts ---
  const shortcutsList = document.getElementById('shortcuts-list');

  function isCustomColor(colorObj) {
    return colorObj.id && colorObj.id.startsWith('custom_');
  }

  function getCustomColorBaseName() {
    return browserAPI.i18n.getMessage('customColor') || 'Custom Color';
  }

  function buildColorLabel(colorObj) {
    if (colorObj.customName) {
      return colorObj.customName;
    }
    if (isCustomColor(colorObj)) {
      const baseName = getCustomColorBaseName();
      return colorObj.colorNumber ? `${baseName} ${colorObj.colorNumber}` : baseName;
    }
    if (colorObj.nameKey) {
      const msg = browserAPI.i18n.getMessage(colorObj.nameKey);
      if (colorObj.colorNumber) {
        return `${msg} ${colorObj.colorNumber}`;
      }
      return msg || colorObj.nameKey;
    }
    return colorObj.color;
  }

  async function renderShortcutsList(commands, colorMap, allColors) {
    shortcutsList.innerHTML = '';

    const SLOT_COMMANDS = [
      'command_slot_1', 'command_slot_2', 'command_slot_3',
      'command_slot_4', 'command_slot_5',
    ];

    const NAVIGATION_COMMANDS = [
      ['navigate_next_highlight', 'commandNextHighlight', 'Jump to next highlight'],
      ['navigate_previous_highlight', 'commandPreviousHighlight', 'Jump to previous highlight'],
    ];

    // Label on top, key combination under it. Chrome gives these commands no
    // default key, so an unassigned badge is the normal first sight there.
    function buildShortcutInfo(cmdName, label) {
      const cmd = commands.find(c => c.name === cmdName);
      const shortcutLabel = cmd?.shortcut || browserAPI.i18n.getMessage('notAssigned') || '(Not assigned)';

      const info = document.createElement('div');
      info.className = 'shortcut-info';

      const slotLabel = document.createElement('span');
      slotLabel.className = 'shortcut-slot';
      slotLabel.id = `shortcut-slot-${cmdName}`;
      slotLabel.textContent = label;

      const keyBadge = document.createElement('span');
      keyBadge.className = cmd?.shortcut ? 'key-badge' : 'key-badge is-unassigned';
      keyBadge.id = `shortcut-key-${cmdName}`;
      keyBadge.textContent = shortcutLabel;

      info.appendChild(slotLabel);
      info.appendChild(keyBadge);
      return info;
    }

    SLOT_COMMANDS.forEach((cmdName, idx) => {
      const assignedColorId = colorMap[cmdName] ?? null;

      const row = document.createElement('div');
      row.className = 'shortcut-row';

      const info = buildShortcutInfo(
        cmdName,
        `${browserAPI.i18n.getMessage('shortcutSlot') || 'Slot'} ${idx + 1}`
      );

      const select = document.createElement('select');
      select.className = 'shortcut-select';
      // Named by the slot and its key, e.g. "Slot 1 Alt+1".
      select.setAttribute('aria-labelledby', `shortcut-slot-${cmdName} shortcut-key-${cmdName}`);

      const noneOption = document.createElement('option');
      noneOption.value = '';
      noneOption.textContent = browserAPI.i18n.getMessage('notAssigned') || '(Not assigned)';
      select.appendChild(noneOption);

      allColors.forEach(color => {
        const option = document.createElement('option');
        option.value = color.id;
        option.textContent = buildColorLabel(color);
        if (color.id === assignedColorId) option.selected = true;
        select.appendChild(option);
      });

      select.addEventListener('change', async () => {
        const newColorId = select.value || null;
        colorMap[cmdName] = newColorId;

        await sendToBackground({
          action: 'saveShortcutColorMap',
          shortcutColorMap: colorMap
        });
      });

      row.appendChild(info);
      row.appendChild(select);
      shortcutsList.appendChild(row);
    });

    NAVIGATION_COMMANDS.forEach(([cmdName, messageKey, fallback]) => {
      const row = document.createElement('div');
      row.className = 'shortcut-row shortcut-row-navigation';
      row.appendChild(buildShortcutInfo(cmdName, browserAPI.i18n.getMessage(messageKey) || fallback));
      shortcutsList.appendChild(row);
    });
  }

  async function loadShortcuts() {
    if (!browserAPI.commands) {
      shortcutsList.innerHTML = '<div class="empty-text">Shortcuts not supported on this platform.</div>';
      return;
    }

    const [commandsResult, colorMapResult, colorsResult] = await Promise.all([
      browserAPI.commands.getAll(),
      sendToBackground({ action: 'getShortcutColorMap' }),
      sendToBackground({ action: 'getColors' })
    ]);

    const colorMap = colorMapResult?.success ? colorMapResult.shortcutColorMap : {};
    const receivedColors = Array.isArray(colorsResult?.colors);
    const allColors = receivedColors ? colorsResult.colors : [];

    // Auto-cleanup map if a custom color was removed but still assigned. Only
    // against a palette the background actually sent: with no answer, every
    // assigned color would look removed and the whole map would be cleared.
    let mapChanged = false;
    for (const key in receivedColors ? colorMap : {}) {
      if (colorMap[key] && !allColors.find(c => c.id === colorMap[key])) {
        colorMap[key] = null;
        mapChanged = true;
      }
    }
    if (mapChanged) {
      await sendToBackground({
        action: 'saveShortcutColorMap',
        shortcutColorMap: colorMap
      });
    }

    renderShortcutsList(commandsResult, colorMap, allColors);
  }

  // --- Cloud Sync ---
  const cloudSyncSetup = document.getElementById('cloud-sync-setup');
  const cloudSyncConnected = document.getElementById('cloud-sync-connected');
  const cloudSyncGenerateBtn = document.getElementById('cloud-sync-generate-btn');
  const cloudSyncPairInput = document.getElementById('cloud-sync-pair-input');
  const cloudSyncPairBtn = document.getElementById('cloud-sync-pair-btn');
  const cloudSyncToggle = document.getElementById('cloud-sync-toggle');
  const cloudSyncCodeDisplay = document.getElementById('cloud-sync-code-display');
  const cloudSyncToggleVisibilityBtn = document.getElementById('cloud-sync-toggle-visibility-btn');
  const cloudSyncCopyBtn = document.getElementById('cloud-sync-copy-btn');
  const cloudSyncStatusText = document.getElementById('cloud-sync-status-text');
  const cloudSyncNowBtn = document.getElementById('cloud-sync-now-btn');
  const cloudSyncResetBtn = document.getElementById('cloud-sync-reset-btn');
  const cloudSyncUsage = document.getElementById('cloud-sync-usage');
  const cloudSyncUsageText = document.getElementById('cloud-sync-usage-text');
  const cloudSyncUsageBar = document.getElementById('cloud-sync-usage-bar');
  const cloudSyncUsageFill = document.getElementById('cloud-sync-usage-fill');
  const cloudSyncUsageWarning = document.getElementById('cloud-sync-usage-warning');

  let currentSyncCode = null;
  let isSyncCodeVisible = false;

  // Only the ends, enough to tell one code from another. An ellipsis, not dots
  // between dashes: those read as a whole code of three groups.
  function maskSyncCode(code) {
    const groups = code.split('-');
    if (groups.length <= 2) return code;
    return `${groups[0]}…${groups[groups.length - 1]}`;
  }

  function renderSyncCodeDisplay() {
    if (!currentSyncCode) return;
    cloudSyncCodeDisplay.textContent = isSyncCodeVisible ? currentSyncCode : maskSyncCode(currentSyncCode);
    cloudSyncToggleVisibilityBtn.textContent = browserAPI.i18n.getMessage(
      isSyncCodeVisible ? 'cloudSyncHideCode' : 'cloudSyncShowCode'
    ) || (isSyncCodeVisible ? 'Hide' : 'Show');
  }

  function formatCloudSyncError(status) {
    return `${browserAPI.i18n.getMessage('cloudSyncErrorPrefix') || 'Sync error: '}${status.lastError}`;
  }

  function formatTrimmedNotice(trimmedCount) {
    if (!trimmedCount) return '';
    const message = browserAPI.i18n.getMessage('cloudSyncPagesExcludedNotice', [String(trimmedCount)]) ||
      `(${trimmedCount} older page(s) excluded due to the size limit)`;
    return ` ${message}`;
  }

  function formatLastSynced(status) {
    if (!status.lastSyncedAt) return browserAPI.i18n.getMessage('cloudSyncNeverSynced') || 'Not synced yet';
    return `${browserAPI.i18n.getMessage('cloudSyncLastSyncedPrefix') || 'Last synced: '}${new Date(status.lastSyncedAt).toLocaleString()}${formatTrimmedNotice(status.lastTrimmedCount)}`;
  }

  function renderCloudSyncStatus(status) {
    cloudSyncToggle.checked = !!status.enabled;

    // A phone loses its connection all the time and the next cycle makes up
    // for it, so that is a note beside the last sync, not an error over it.
    const isNetworkError = status.lastError === CLOUD_SYNC_NETWORK_ERROR;
    const isError = !!status.lastError && !isNetworkError;
    cloudSyncStatusText.classList.toggle('cloud-sync-error-text', isError);

    if (isError) {
      cloudSyncStatusText.textContent = formatCloudSyncError(status);
    } else if (isNetworkError && status.enabled) {
      const notice = browserAPI.i18n.getMessage('cloudSyncNetworkError') ||
        "Couldn't reach the server. It will try again automatically.";
      cloudSyncStatusText.textContent = `${notice}\n${formatLastSynced(status)}`;
    } else {
      cloudSyncStatusText.textContent = formatLastSynced(status);
    }
  }

  function formatSyncSize(bytes) {
    const { value, unit } = formatSyncBytes(bytes);
    const message = unit === 'MB'
      ? browserAPI.i18n.getMessage('cloudSyncSizeMegabytes', [value])
      : browserAPI.i18n.getMessage('cloudSyncSizeKilobytes', [value]);
    return message || `${value} ${unit}`;
  }

  // The cloud copy's size against the per-code limit, and a warning once it
  // nears the limit. Past the limit sync keeps working but leaves the oldest
  // pages out of the cloud copy, so the warning has to come before that.
  function renderCloudSyncUsage(status) {
    const usage = describeCloudSyncUsage(status.usedBytes, status.limitBytes, {
      trimmedCount: status.lastTrimmedCount,
      warningRatio: CLOUD_SYNC_USAGE_WARNING_RATIO,
    });
    if (!usage) {
      cloudSyncUsage.hidden = true;
      return;
    }

    const used = formatSyncSize(status.usedBytes);
    const limit = formatSyncSize(status.limitBytes);
    const percent = String(usage.percent);
    cloudSyncUsageText.textContent =
      browserAPI.i18n.getMessage('cloudSyncUsageValue', [used, limit, percent]) ||
      `${used} of ${limit} (${percent}%)`;

    cloudSyncUsage.dataset.level = usage.level;
    cloudSyncUsageFill.style.width = `${usage.percent}%`;
    cloudSyncUsageBar.setAttribute('aria-valuenow', percent);
    cloudSyncUsageBar.setAttribute('aria-valuetext', cloudSyncUsageText.textContent);

    if (usage.level === 'full') {
      cloudSyncUsageWarning.textContent = browserAPI.i18n.getMessage('cloudSyncUsageFullWarning') ||
        'Cloud storage is full, so the oldest pages are left out of the cloud copy and do not reach your other devices. They are still on this device. Deleting highlights you no longer need frees up space.';
      cloudSyncUsageWarning.hidden = false;
    } else if (usage.level === 'warning') {
      cloudSyncUsageWarning.textContent = browserAPI.i18n.getMessage('cloudSyncUsageNearLimitWarning') ||
        'Cloud storage is almost full. Once it is full, the oldest pages are left out of the cloud copy. Deleting highlights you no longer need frees up space.';
      cloudSyncUsageWarning.hidden = false;
    } else {
      cloudSyncUsageWarning.textContent = '';
      cloudSyncUsageWarning.hidden = true;
    }
    cloudSyncUsage.hidden = false;
  }

  function renderCloudSyncView(status) {
    if (currentSyncCode !== status.code) {
      isSyncCodeVisible = false;
      // The QR code is the old code's: it must not outlive it on screen.
      hideSyncPairQr();
    }
    currentSyncCode = status.code;

    if (status.code) {
      cloudSyncSetup.style.display = 'none';
      cloudSyncConnected.style.display = '';
      renderSyncCodeDisplay();
      renderCloudSyncStatus(status);
      renderCloudSyncUsage(status);
    } else {
      cloudSyncSetup.style.display = '';
      cloudSyncConnected.style.display = 'none';
    }
  }

  async function loadCloudSyncStatus() {
    const response = await sendToBackground({ action: 'getCloudSyncStatus' });
    if (response && response.success) {
      renderCloudSyncView(response);
    }
  }

  cloudSyncGenerateBtn.addEventListener('click', async () => {
    cloudSyncGenerateBtn.disabled = true;
    try {
      const response = await sendToBackground({ action: 'enableCloudSync' });
      if (response && response.success) {
        await loadCloudSyncStatus();
      }
    } finally {
      cloudSyncGenerateBtn.disabled = false;
    }
  });

  // Connects this device to `code` and says so when that fails. Resolves to
  // whether the device is connected.
  async function pairWithSyncCode(code) {
    const response = await sendToBackground({ action: 'pairCloudSync', code });
    await loadCloudSyncStatus();
    if (response && response.success) return true;

    if (response && response.error === CLOUD_SYNC_NETWORK_ERROR) {
      // The code is checked first and the first sync follows. When only that
      // sync lost the connection, the device is connected already and the
      // status line says it will try again.
      const wanted = normalizeSyncCode(code);
      if (cloudSyncToggle.checked && wanted && normalizeSyncCode(currentSyncCode || '') === wanted) return true;
      await showAlertModal(
        browserAPI.i18n.getMessage('cloudSyncPairNetworkError') ||
        "Couldn't reach the server, so this device isn't connected yet. Check your internet connection and try again."
      );
      return false;
    }
    await showAlertModal(browserAPI.i18n.getMessage('cloudSyncInvalidCode') || "That sync code doesn't look right.");
    return false;
  }

  cloudSyncPairBtn.addEventListener('click', async () => {
    const code = cloudSyncPairInput.value.trim();
    if (!code) return;

    cloudSyncPairBtn.disabled = true;
    try {
      if (await pairWithSyncCode(code)) cloudSyncPairInput.value = '';
    } finally {
      cloudSyncPairBtn.disabled = false;
    }
  });

  cloudSyncToggle.addEventListener('change', async () => {
    if (cloudSyncToggle.checked) {
      if (currentSyncCode) {
        await sendToBackground({ action: 'pairCloudSync', code: currentSyncCode });
      }
    } else {
      await sendToBackground({ action: 'disableCloudSync' });
    }
    await loadCloudSyncStatus();
  });

  cloudSyncToggleVisibilityBtn.addEventListener('click', () => {
    isSyncCodeVisible = !isSyncCodeVisible;
    renderSyncCodeDisplay();
  });

  cloudSyncCopyBtn.addEventListener('click', async () => {
    if (!currentSyncCode) return;
    const copied = await copyTextToClipboard(currentSyncCode);
    if (copied) {
      const original = cloudSyncCopyBtn.textContent;
      cloudSyncCopyBtn.textContent = browserAPI.i18n.getMessage('cloudSyncCodeCopied') || 'Copied!';
      setTimeout(() => { cloudSyncCopyBtn.textContent = original; }, 1500);
    } else {
      isSyncCodeVisible = true;
      renderSyncCodeDisplay();
      await showAlertModal(
        browserAPI.i18n.getMessage('cloudSyncCopyFailed') ||
          "Couldn't copy automatically. The code is now shown above - please copy it manually."
      );
    }
  });

  cloudSyncNowBtn.addEventListener('click', async () => {
    cloudSyncNowBtn.disabled = true;
    const originalText = cloudSyncNowBtn.textContent;
    cloudSyncNowBtn.textContent = browserAPI.i18n.getMessage('cloudSyncSyncing') || 'Syncing...';
    try {
      await sendToBackground({ action: 'triggerCloudSync' });
      await loadCloudSyncStatus();
    } finally {
      cloudSyncNowBtn.disabled = false;
      cloudSyncNowBtn.textContent = originalText;
    }
  });

  cloudSyncResetBtn.addEventListener('click', async () => {
    const confirmed = await showConfirmModal(
      browserAPI.i18n.getMessage('cloudSyncResetConfirm') ||
      'This disconnects this device and permanently forgets the sync code. Continue?',
      { danger: true }
    );
    if (!confirmed) return;

    await sendToBackground({ action: 'resetCloudSyncCode' });
    await loadCloudSyncStatus();
  });

  // --- Connect a phone with a QR code ---
  // The QR code is the sync code itself, readable by any camera pointed at the
  // screen, so it shows only on request and comes down again after
  // SYNC_PAIR_QR_DISPLAY_SECONDS, when the page is hidden, or when the code
  // changes. The phone side is content-scripts/sync-pair-link.js and
  // background/sync-pair.js, then handleScannedPairLink below on the phone.
  const cloudSyncQrBtn = document.getElementById('cloud-sync-qr-btn');
  const cloudSyncQrPanel = document.getElementById('cloud-sync-qr-panel');
  const cloudSyncQrImage = document.getElementById('cloud-sync-qr-image');
  const cloudSyncQrCheck = document.getElementById('cloud-sync-qr-check');
  const cloudSyncQrCountdown = document.getElementById('cloud-sync-qr-countdown');
  const cloudSyncQrHideBtn = document.getElementById('cloud-sync-qr-hide-btn');
  let syncPairQrTimer = null;

  function renderSyncPairQrCountdown(secondsLeft) {
    cloudSyncQrCountdown.textContent =
      browserAPI.i18n.getMessage('cloudSyncQrCountdown', [String(secondsLeft)]) ||
      `This QR code disappears in ${secondsLeft} s.`;
  }

  function hideSyncPairQr() {
    if (syncPairQrTimer) {
      clearInterval(syncPairQrTimer);
      syncPairQrTimer = null;
    }
    cloudSyncQrImage.replaceChildren();
    cloudSyncQrCheck.textContent = '';
    cloudSyncQrPanel.hidden = true;
    cloudSyncQrBtn.hidden = false;
    cloudSyncQrHideBtn.hidden = true;
  }

  function showSyncPairQr() {
    const link = buildSyncPairLink(currentSyncCode || '');
    if (!link) {
      showAlertModal(browserAPI.i18n.getMessage('cloudSyncInvalidCode') || "That sync code doesn't look right.");
      return;
    }

    const { address, code } = splitSyncPairLink(link);
    const qr = encodeQr({ bytes: address, alphanumeric: code });
    cloudSyncQrImage.replaceChildren(createQrSvg(qr, {
      label: browserAPI.i18n.getMessage('cloudSyncQrImageLabel') || 'QR code with this sync code',
    }));
    cloudSyncQrCheck.textContent = syncCodeCheckString(currentSyncCode);
    cloudSyncQrPanel.hidden = false;
    cloudSyncQrBtn.hidden = true;
    cloudSyncQrHideBtn.hidden = false;

    let secondsLeft = SYNC_PAIR_QR_DISPLAY_SECONDS;
    renderSyncPairQrCountdown(secondsLeft);
    syncPairQrTimer = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft <= 0) {
        hideSyncPairQr();
      } else {
        renderSyncPairQrCountdown(secondsLeft);
      }
    }, 1000);
  }

  cloudSyncQrBtn.addEventListener('click', showSyncPairQr);
  cloudSyncQrHideBtn.addEventListener('click', hideSyncPairQr);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hideSyncPairQr();
  });

  // The phone side: a scanned pair link opened this page with ?pair=1, and the
  // background holds the code until this page asks for it. Pairing waits for the
  // person, who compares the check characters with the computer's screen - a QR
  // code from someone else would connect this device to their cloud copy.
  async function handleScannedPairLink() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('pair')) return;
    // Out of the address bar, so a reload does not ask again.
    window.history.replaceState(null, '', window.location.pathname);

    const request = await sendToBackground({ action: 'takeSyncPairRequest' });
    if (!request || !request.success) return;

    document.getElementById('cloud-sync-section').scrollIntoView?.({ block: 'start' });

    if (!request.code) {
      await showAlertModal(
        browserAPI.i18n.getMessage('cloudSyncPairLinkExpired') ||
        'This connection request has expired. Show the QR code again on the other device and scan it.'
      );
      return;
    }

    const newCode = normalizeSyncCode(request.code);
    const newCheck = syncCodeCheckString(newCode);
    const storedCode = normalizeSyncCode(currentSyncCode || '');

    if (storedCode && storedCode === newCode && cloudSyncToggle.checked) {
      await showAlertModal(
        browserAPI.i18n.getMessage('cloudSyncPairLinkAlready') ||
        'This device is already connected to this sync code.'
      );
      return;
    }

    const confirmed = await showConfirmModal(
      browserAPI.i18n.getMessage('cloudSyncPairLinkConfirm', [newCheck]) ||
      `Connect this device to the sync code from the QR code? Check characters: ${newCheck}. Connect only if they match the ones shown next to the QR code on your other device. If someone else gave you this QR code or link, cancel.`,
      { confirmText: browserAPI.i18n.getMessage('cloudSyncPairCodeButton') || 'Connect' }
    );
    if (!confirmed) return;

    if (currentSyncCode && storedCode !== newCode) {
      const currentCheck = syncCodeCheckString(currentSyncCode) || currentSyncCode.slice(0, 4);
      const replace = await showConfirmModal(
        browserAPI.i18n.getMessage('cloudSyncPairLinkReplace', [currentCheck, newCheck]) ||
        `This device is already connected to another sync code (check characters ${currentCheck}). If you switch to ${newCheck}, this device stops syncing with the old code. Switch?`,
        { danger: true, confirmText: browserAPI.i18n.getMessage('cloudSyncPairLinkSwitch') || 'Switch' }
      );
      if (!replace) return;
    }

    if (await pairWithSyncCode(newCode)) {
      await showAlertModal(
        browserAPI.i18n.getMessage('cloudSyncPairLinkDone') ||
        'Connected. Highlights from your other devices are on this device now.'
      );
    }
  }

  // Keys are set on the browser's own shortcut page, not here. Firefox opens
  // it for an extension through the commands API; Chrome has no such call
  // but lets an extension open chrome://extensions/shortcuts in a tab. The
  // window's focus handler below reloads the keys when the user comes back.
  document.getElementById('open-shortcut-settings-btn').addEventListener('click', async () => {
    try {
      if (typeof browserAPI.commands?.openShortcutSettings === 'function') {
        await browserAPI.commands.openShortcutSettings();
      } else {
        await browserAPI.tabs.create({ url: 'chrome://extensions/shortcuts' });
      }
    } catch (error) {
      console.warn('Could not open the browser shortcut settings:', error);
    }
  });

  // --- Send Feedback ---
  // The form gets the Marks version and the browser and nothing else. The
  // link works without them too: the HTML already points at the bare form.
  const feedbackLink = document.getElementById('feedback-link');

  async function loadFeedbackLink() {
    let version = '';
    try {
      version = browserAPI.runtime.getManifest().version || '';
    } catch (error) {
      console.warn('Could not read the extension version:', error);
    }

    let os;
    try {
      os = (await browserAPI.runtime.getPlatformInfo())?.os;
    } catch (error) {
      // describeBrowser falls back to the user agent for the system.
    }

    feedbackLink.href = buildFeedbackUrl({
      version,
      browser: describeBrowser(navigator.userAgent, os),
    });
  }

  // --- Init ---
  if (!browserAPI.commands) {
    document.getElementById('shortcuts-section').style.display = 'none';
  }

  await Promise.all([
    loadGeneralSettings(),
    loadDisabledSites(),
    loadCustomColors(),
    loadShortcuts(),
    loadCloudSyncStatus(),
    loadFeedbackLink()
  ]);

  await handleScannedPairLink();

  window.addEventListener('focus', async () => {
    await Promise.all([
      loadCustomColors(),
      loadShortcuts(),
      loadCloudSyncStatus()
    ]);
  });
});
