import { browserAPI } from './shared/browser-api.js';
import { setDocumentLanguage } from './shared/document-language.js';
import { debugLog } from './shared/logger.js';
import { createLocalizedModalHelpers } from './shared/modal.js';
import { initializeThemeWatcher } from './shared/theme.js';
import { sendToBackground } from './shared/runtime-message.js';
import { sendMessageToTab } from './shared/tab-broadcast.js';
import { STORAGE_KEYS } from './constants/storage-keys.js';
import './content-scripts/site-core.js';

const siteCore = window.TextHighlighterSiteCore;

const URL_PARAMS  = new URLSearchParams(window.location.search);

// Safety stop for the poll that waits out a page's restore, so a page reporting
// a restore that never arrives cannot leave a timer running for the life of the
// popup. It is not a deadline for deciding: reaching it means the answer is
// still unknown, and an unknown entry is left alone. So it can afford to be well
// past any real restore, cold service worker included.
const PENDING_RESTORE_POLL_LIMIT_MS = 15000;

// How long to wait before asking again when the page still says Marks is off
// there. The switch writes storage and the page hears of it a moment later, so
// a question asked right after turning it back on can reach the page first.
const SITE_STATE_RECHECK_MS = 300;

async function getActiveTab() {
  // Open popup.html?tab=5 to use tab ID 5, etc.
  if (URL_PARAMS.has("tab")) {
    const tabId = parseInt(URL_PARAMS.get("tab"));
    return await browserAPI.tabs.get(tabId);
  }

  const tabs = await browserAPI.tabs.query({
    active: true,
    currentWindow: true
  });

  return tabs[0];
}

// Internationalization helper
function initializeI18n() {
  setDocumentLanguage();

  // Get all elements with data-i18n attribute
  const elements = document.querySelectorAll('[data-i18n]');

  elements.forEach(element => {
    const key = element.getAttribute('data-i18n');
    const message = browserAPI.i18n.getMessage(key);

    if (message) {
      // Set the content based on element type
      if (element.tagName === 'INPUT' && element.type === 'button') {
        element.value = message;
      } else if (element.tagName === 'INPUT' && element.placeholder !== undefined) {
        element.placeholder = message;
      } else if (element.tagName === 'META' && element.name === 'description') {
        element.content = message;
      } else if (element.tagName === 'TITLE') {
        element.textContent = message;
      } else {
        element.textContent = message;
      }
    }
  });
  
  // Handle data-i18n-title attributes
  const elementsWithTitle = document.querySelectorAll('[data-i18n-title]');
  elementsWithTitle.forEach(element => {
    const key = element.getAttribute('data-i18n-title');
    const message = browserAPI.i18n.getMessage(key);
    if (message) {
      element.title = message;
    }
  });
}

const { showConfirmModal, showAlertModal } = createLocalizedModalHelpers(
  (key, defaultValue) => browserAPI.i18n.getMessage(key) || defaultValue
);

document.addEventListener('DOMContentLoaded', async function () {
  // Initialize internationalization first
  initializeI18n();
  
  // Initialize theme watcher
  initializeThemeWatcher();

  const highlightsContainer = document.getElementById('highlights-container');
  const noHighlights = document.getElementById('no-highlights');
  const highlightCount = document.getElementById('highlight-count');
  const clearAllBtn = document.getElementById('clear-all');
  const viewAllPagesBtn = document.getElementById('view-all-pages');
  const openSettingsBtn = document.getElementById('open-settings');
  const siteToggleRow = document.getElementById('site-toggle-row');
  const siteToggle = document.getElementById('site-toggle');
  const siteToggleHost = document.getElementById('site-toggle-host');
  const siteOffNote = document.getElementById('site-off-note');

  // Whether Marks is turned off on the active tab's site.
  let siteOff = false;

  function renderSiteState() {
    siteToggle.checked = !siteOff;
    siteOffNote.hidden = !siteOff;
    highlightsContainer.classList.toggle('is-site-off', siteOff);
  }

  // The switch shows only on a page that has a site to turn off: not on the
  // browser's own pages or local files.
  async function loadSiteToggle() {
    const tab = await getActiveTab();
    const site = siteCore.siteKeyForUrl(tab && tab.url);
    if (!site) {
      siteOff = false;
      siteToggleRow.hidden = true;
      renderSiteState();
      return;
    }

    const result = await browserAPI.storage.local.get([STORAGE_KEYS.DISABLED_SITES]);
    siteOff = siteCore.isSiteDisabled(result && result[STORAGE_KEYS.DISABLED_SITES], tab.url);
    siteToggleHost.textContent = site;
    siteToggleRow.hidden = false;
    renderSiteState();
  }

  // Written straight to storage.local rather than through the background: the
  // setting is not synced, and every open tab of the site follows the change
  // from storage.onChanged.
  siteToggle.addEventListener('change', async () => {
    const tab = await getActiveTab();
    const site = siteCore.siteKeyForUrl(tab && tab.url);
    if (!site) return;

    const turnOff = !siteToggle.checked;
    siteToggle.disabled = true;
    try {
      const result = await browserAPI.storage.local.get([STORAGE_KEYS.DISABLED_SITES]);
      const next = siteCore.withSiteDisabled(
        result && result[STORAGE_KEYS.DISABLED_SITES],
        site,
        turnOff,
        Date.now()
      );
      await browserAPI.storage.local.set({ [STORAGE_KEYS.DISABLED_SITES]: next });
      siteOff = turnOff;
    } catch (error) {
      console.warn('Could not change Marks for this site:', error);
    } finally {
      siteToggle.disabled = false;
    }

    renderSiteState();
    await loadHighlights();
  });

  // Load highlight information from current active tab
  async function loadHighlights() {
    const tab = await getActiveTab();
    const currentUrl = tab.url;
    if (!currentUrl) return;

    const result = await browserAPI.storage.local.get([currentUrl]);
    let highlights = result[currentUrl] || [];

    // Since it's a group structure, use the position of the representative span
    highlights.sort((a, b) => {
      const posA = a.spans && a.spans[0] ? a.spans[0].position : 0;
      const posB = b.spans && b.spans[0] ? b.spans[0].position : 0;
      return posA - posB;
    });

    debugLog('Loaded highlights for popup (sorted by position):', highlights);

    // Enable/disable clear-all button based on highlight count
    clearAllBtn.disabled = highlights.length === 0;
    // With nothing to delete the action is noise beside the empty-state tips.
    clearAllBtn.hidden = highlights.length === 0;
    highlightCount.textContent = highlights.length > 0 ? `· ${highlights.length}` : '';

    // Display highlight list (group basis)
    if (highlights.length > 0) {
      noHighlights.style.display = 'none';
      highlightsContainer.innerHTML = '';

      const renderedItems = new Map();

      highlights.forEach(group => {
        const highlightItem = document.createElement('div');
        highlightItem.className = 'highlight-item';
        highlightItem.dataset.groupId = group.groupId;
        highlightItem.style.setProperty('--highlight-color', group.color);

        // Click (or Enter/Space) jumps to the highlight on the page - unless
        // Marks is off on this site, which leaves nothing on the page to jump to.
        if (!siteOff) {
          highlightItem.setAttribute('role', 'button');
          highlightItem.tabIndex = 0;
          const jumpLabel = browserAPI.i18n.getMessage('jumpToHighlight');
          if (jumpLabel) {
            highlightItem.title = jumpLabel;
          }
        }
        highlightItem.addEventListener('click', function () {
          if (siteOff || highlightItem.classList.contains('is-missing')) return;
          jumpToHighlight(group.groupId, tab.id);
        });
        highlightItem.addEventListener('keydown', function (e) {
          if (siteOff || highlightItem.classList.contains('is-missing')) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            jumpToHighlight(group.groupId, tab.id);
          }
        });

        // The bar and the text follow the minimap's preview card, so a
        // highlight looks the same in both places.
        const bar = document.createElement('span');
        bar.className = 'highlight-bar';

        // CSS clamps the entry to two lines; this only keeps a very long
        // highlight from putting all of its text into the list.
        let displayText = group.text;
        if (displayText.length > 160) {
          displayText = displayText.substring(0, 159).trimEnd() + '…';
        }

        const body = document.createElement('div');
        body.className = 'highlight-body';

        const textSpan = document.createElement('div');
        textSpan.className = 'highlight-text';
        textSpan.dir = 'auto';
        textSpan.textContent = displayText;
        body.appendChild(textSpan);

        // Add delete button
        const deleteBtn = document.createElement('span');
        deleteBtn.className = 'delete-btn';
        const removeLabel = browserAPI.i18n.getMessage('removeHighlight');
        deleteBtn.title = removeLabel;
        deleteBtn.setAttribute('aria-label', removeLabel);

        // An SVG cross rather than the letter 'x': a glyph sits on its
        // baseline, so it reads as low inside the circle whatever the font.
        deleteBtn.innerHTML =
          '<svg class="delete-icon" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' +
          '<line x1="5" y1="5" x2="11" y2="11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
          '<line x1="11" y1="5" x2="5" y2="11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
          '</svg>';
        deleteBtn.addEventListener('click', async function (e) {
          e.stopPropagation();
          const confirmMessage =
            browserAPI.i18n.getMessage('confirmDeleteHighlight') ||
            browserAPI.i18n.getMessage('confirmDeletePage') ||
            'Delete this highlight?';
          const confirmed = await showConfirmModal(confirmMessage, { danger: true });
          if (confirmed) {
            await deleteHighlight(group.groupId, currentUrl);
          }
        });

        highlightItem.append(bar, body, deleteBtn);
        highlightsContainer.appendChild(highlightItem);
        renderedItems.set(String(group.groupId), highlightItem);
      });

      // Nothing is restored while Marks is off here, so every entry would read
      // as missing.
      if (!siteOff) {
        markMissingHighlights(tab.id, renderedItems);
      }
    } else {
      noHighlights.style.display = 'block';
      highlightsContainer.innerHTML = '';
      highlightsContainer.appendChild(noHighlights);
    }
  }

  // Ask the page which highlights it actually managed to restore, and mark the
  // rest. Without this a missing highlight is a list entry that looks normal and
  // does nothing when clicked.
  async function markMissingHighlights(tabId, renderedItems, waitedMs = 0) {
    const response = await sendMessageToTab(tabId, { action: 'getRestoredGroupIds' });

    if (!response || !response.success) {
      // No content script on this page, or it never answered. Leave the list
      // alone rather than marking every entry as missing.
      debugLog('getRestoredGroupIds gave no answer:', response);
      return;
    }

    // The page has not finished restoring - its initial pass, or the delayed
    // retry. Marking now would dim entries that are about to appear, and
    // nothing takes the mark back. The page says how long to hold off, so ask
    // again until it stops saying so.
    // The page has not heard yet that Marks was turned back on here.
    const pendingMs = response.siteDisabled === true
      ? SITE_STATE_RECHECK_MS
      : Number(response.pendingRestoreMs) || 0;
    if (pendingMs > 0) {
      if (waitedMs >= PENDING_RESTORE_POLL_LIMIT_MS) {
        // Out of patience, but the page still says a restore is coming, so what
        // it has told us is "not yet", never "not there". Leave the entries
        // alone: that is the same thing this does when the page does not answer
        // at all, and it errs the safe way - an entry that is really gone still
        // looks normal, instead of a working one being dimmed and made dead.
        debugLog('Restore still pending after', waitedMs, 'ms - leaving entries unmarked');
        return;
      }

      const wait = Math.min(pendingMs, PENDING_RESTORE_POLL_LIMIT_MS - waitedMs);
      setTimeout(() => markMissingHighlights(tabId, renderedItems, waitedMs + wait), wait);
      return;
    }

    const present = new Set((response.groupIds || []).map(String));
    renderedItems.forEach((item, groupId) => {
      // The list may have been re-rendered while this was in flight.
      if (!item.isConnected) return;
      if (!present.has(groupId)) {
        markItemMissing(item, groupId, tabId);
      }
    });
  }

  // Turn an entry into a dead-but-explained state with a way out of it: the
  // retry runs the page's restore for just this group, which recovers the common
  // case where the text arrived after the initial restore had already run.
  function markItemMissing(item, groupId, tabId) {
    const missingLabel =
      browserAPI.i18n.getMessage('highlightMissingOnPage') || 'Not found on this page';

    item.classList.add('is-missing');
    item.removeAttribute('role');
    item.tabIndex = -1;
    item.title = missingLabel;

    const note = document.createElement('div');
    note.className = 'missing-note';

    const noteText = document.createElement('span');
    noteText.textContent = missingLabel;

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'retry-btn';
    retryBtn.textContent = browserAPI.i18n.getMessage('retryFindHighlight') || 'Find again';

    retryBtn.addEventListener('click', async function (e) {
      e.stopPropagation();
      retryBtn.disabled = true;

      const response = await sendMessageToTab(tabId, {
        action: 'retryRestoreHighlight',
        groupId: groupId
      });

      if (response && response.restored) {
        clearItemMissing(item, note);
        jumpToHighlight(groupId, tabId);
        return;
      }

      debugLog('retryRestoreHighlight did not restore:', response);
      retryBtn.disabled = false;
      noteText.textContent =
        browserAPI.i18n.getMessage('retryFindHighlightFailed') ||
        'Still not found. The page content may have changed.';
    });

    note.appendChild(noteText);
    note.appendChild(retryBtn);
    // Under the text, not beside it: the entry is a row of bar, text, delete.
    (item.querySelector('.highlight-body') || item).appendChild(note);
  }

  function clearItemMissing(item, note) {
    item.classList.remove('is-missing');
    note.remove();
    item.setAttribute('role', 'button');
    item.tabIndex = 0;
    item.title = browserAPI.i18n.getMessage('jumpToHighlight') || '';
  }

  // Scroll the page to the highlight group and close the popup
  async function jumpToHighlight(groupId, tabId) {
    const response = await sendMessageToTab(tabId, {
      action: 'scrollToHighlight',
      groupId: groupId
    });

    if (!response || !response.success) {
      debugLog('scrollToHighlight failed:', response);
      const message =
        browserAPI.i18n.getMessage('highlightNotFoundOnPage') ||
        'Could not find this highlight on the page.';
      showAlertModal(message);
      return;
    }

    window.close();
  }

  // Delete highlight (group basis)
  async function deleteHighlight(groupId, url) {
    const response = await sendToBackground({
      action: 'deleteHighlight',
      url: url,
      groupId: groupId, // Delete by groupId
      notifyRefresh: true
    });
    if (response && response.success) {
      debugLog('Highlight group deleted through background:', groupId);
      await loadHighlights();
    }
  }

  // Delete all highlights
  clearAllBtn.addEventListener('click', async function () {
    debugLog('Clearing all highlights');
    const confirmMessage = browserAPI.i18n.getMessage('confirmClearAll');
    const confirmed = await showConfirmModal(confirmMessage, { danger: true });
    if (confirmed) {
      const tab = await getActiveTab();
      const currentUrl = tab.url;
      if (!currentUrl) return;
      
      const response = await sendToBackground({
        action: 'clearAllHighlights',
        url: currentUrl,
        notifyRefresh: true
      });
      
      if (response && response.success) {
        debugLog('All highlights cleared through background');
        await loadHighlights();
      }
    }
  });

  // The pages list is an extension page, not a content script, so
  // tabs.sendMessage never reaches it. A runtime message does. With no listener
  // left to answer, sendToBackground resolves null, which is no reason to fail
  // the open.
  async function refreshOpenPagesList() {
    await sendToBackground({ action: 'refreshPagesList' });
  }

  // View list of highlighted pages
  async function openPagesList() {
    debugLog('Opening all pages list');
    const targetUrl = browserAPI.runtime.getURL('pages-list.html');

    // browserAPI.windows is not available on Firefox Android
    if (browserAPI.windows) {
      const windows = await browserAPI.windows.getAll({ populate: true });

      for (const win of windows) {
        const openTab = (win.tabs || []).find(tab => tab.url && tab.url.startsWith(targetUrl));
        if (!openTab) continue;

        browserAPI.windows.update(win.id, { focused: true });
        browserAPI.tabs.update(openTab.id, { active: true });
        await refreshOpenPagesList();
        return;
      }

      const w = 860, h = 600;
      const left = Math.round((window.screen.width - w) / 2);
      const top = Math.round((window.screen.height - h) / 2);
      await browserAPI.windows.create({
        url: targetUrl,
        type: 'popup',
        width: w,
        height: h,
        left,
        top,
      });
      return;
    }

    // Mobile fallback: use tabs API only
    const tabs = await browserAPI.tabs.query({});
    const existingTab = tabs.find(tab => tab.url && tab.url.startsWith(targetUrl));

    if (existingTab) {
      browserAPI.tabs.update(existingTab.id, { active: true });
      await refreshOpenPagesList();
    } else {
      await browserAPI.tabs.create({ url: targetUrl });
    }

    // Close the popup so the user sees the page directly
    window.close();
  }

  viewAllPagesBtn.addEventListener('click', openPagesList);

  openSettingsBtn.addEventListener('click', () => {
    const settingsUrl = browserAPI.runtime.getURL('settings.html');
    if (browserAPI.windows) {
      const w = 440, h = 620;
      const left = Math.round((window.screen.width - w) / 2);
      const top = Math.round((window.screen.height - h) / 2);
      browserAPI.windows.create({
        url: settingsUrl,
        type: 'popup',
        width: w,
        height: h,
        left,
        top,
      });
    } else {
      // Mobile fallback
      browserAPI.tabs.create({ url: settingsUrl });
      window.close();
    }
  });

  // Initialization
  await loadSiteToggle();
  await loadHighlights();
});
