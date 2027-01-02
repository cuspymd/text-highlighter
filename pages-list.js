import { browserAPI } from './shared/browser-api.js';
import { setDocumentLanguage } from './shared/document-language.js';
import { debugLog } from './shared/logger.js';
import { validateImportPayload } from './shared/import-export-schema.js';
import { createLocalizedModalHelpers } from './shared/modal.js';
import { sendToBackground } from './shared/runtime-message.js';
import { initializeThemeWatcher } from './shared/theme.js';
import { openHighlight } from './shared/highlight-navigation.js';
import { copyTextToClipboard } from './shared/clipboard.js';
import {
  copyableHighlights,
  formatMarkdownExport,
  formatPageMarkdown,
  formatPagesMarkdown,
  localDateStamp,
  markdownExportFilename,
  pageTitleForCopy,
  sortHighlightsByPosition,
} from './shared/highlight-copy.js';
import { canShareText, downloadTextFile, shareText } from './shared/text-share.js';
import { groupPagesBySite, LOCAL_FILES_SITE, OTHER_SITE } from './shared/page-groups.js';
import { STORAGE_KEYS } from './constants/storage-keys.js';

document.addEventListener('DOMContentLoaded', function () {
  // Initialize theme watcher
  initializeThemeWatcher();

  // Activate transition after page load completion
  setTimeout(() => {
    document.body.classList.remove('preload');
  }, 50);

  const pagesContainer = document.getElementById('pages-container');
  const noPages = document.getElementById('no-pages');
  const searchSummary = document.getElementById('search-summary');
  const searchSummaryRow = document.getElementById('search-summary-row');
  const copySearchResultsBtn = document.getElementById('copy-search-results-btn');
  const copyStatus = document.getElementById('copy-status');
  const navigationStatus = document.getElementById('navigation-status');
  let navigationController = null;
  let copyPending = false;
  // On Firefox for Android the copy buttons and the Markdown export open the
  // share sheet instead. Decided once when the page opens, so a click can call
  // the share sheet at once, inside its user activation.
  let shareMode = false;
  const copyFeedbackTimers = new WeakMap();
  window.addEventListener('pagehide', () => navigationController?.abort(), { once: true });

  async function navigateToHighlight(item, page, group) {
    if (item.getAttribute('aria-busy') === 'true') return;
    navigationController?.abort();
    const controller = new AbortController();
    navigationController = controller;
    item.setAttribute('aria-busy', 'true');
    navigationStatus.textContent = getMessage('highlightNavigationLoading', 'Opening highlight…');
    const result = await openHighlight(page.url, group.groupId, { signal: controller.signal });
    item.removeAttribute('aria-busy');
    if (navigationController !== controller || controller.signal.aborted) return;
    const key = result.success ? 'highlightNavigationSuccess'
      : result.reason === 'not-found' ? 'highlightNavigationMissing'
      : result.reason === 'cancelled' ? 'highlightNavigationCancelled' : 'highlightNavigationUnavailable';
    navigationStatus.textContent = getMessage(key);
    navigationController = null;
  }

  // Function to get messages for multi-language support
  function getMessage(key, defaultValue = '', substitutions) {
    if (typeof chrome !== 'undefined' && browserAPI.i18n) {
      if (substitutions) {
        return browserAPI.i18n.getMessage(key, substitutions) || defaultValue;
      }
      return browserAPI.i18n.getMessage(key) || defaultValue;
    }
    return defaultValue;
  }

  const { showConfirmModal, showAlertModal } = createLocalizedModalHelpers(getMessage);
  const svgNamespace = 'http://www.w3.org/2000/svg';

  // Icons are built with DOM APIs instead of innerHTML so add-on store
  // validators do not flag dynamic markup assignment.
  function createIconSvg(pathData, { hidden = false } = {}) {
    const svg = document.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    if (hidden) svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    return svg;
  }

  const copyIconPath = 'M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1Zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16H8V7h11v14Z';
  const expandAllIconPath = 'M7 5h10v2H7V5Zm-4 4h18v2H3V9Zm4 4h10v2H7v-2Zm-4 4h18v2H3v-2Z';
  const collapseAllIconPath = 'M3 5h18v2H3V5Zm4 4h10v2H7V9Zm-4 4h18v2H3v-2Zm4 4h10v2H7v-2Z';
  const chevronIconPath = 'M9.3 6.3 10.7 4.9 17.8 12l-7.1 7.1-1.4-1.4 5.7-5.7-5.7-5.7Z';
  const deleteIconPath = 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12Zm13-15h-3.5l-1-1h-5l-1 1H5v2h14V4Z';
  const shareIconPath = 'M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11A2.99 2.99 0 0 0 21 5a3 3 0 1 0-5.91.7L8.04 9.81A3 3 0 1 0 6 15c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65A2.92 2.92 0 1 0 18 16.08Z';

  // In share mode the copy buttons share, so they wear the share icon.
  function createCopyIcon() {
    return createIconSvg(shareMode ? shareIconPath : copyIconPath, { hidden: true });
  }

  copySearchResultsBtn.replaceChildren(createCopyIcon());
  const webProtocols = new Set(['http:', 'https:']);
  const fallbackWebFavicon = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#e5e7eb" stroke="#9ca3af"/><path d="M2 8h12M8 1a11 11 0 0 0 0 14M8 1a11 11 0 0 1 0 14" stroke="#6b7280" stroke-width="1" fill="none"/></svg>'
  )}`;
  const fallbackFileFavicon = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M4 1.5h5l3 3V14.5H4z" fill="#dbeafe" stroke="#60a5fa"/><path d="M9 1.5v3h3" fill="#bfdbfe" stroke="#60a5fa"/><path d="M5.5 8.5h5M5.5 10.5h5M5.5 12.5h3.5" stroke="#3b82f6" stroke-width="1"/></svg>'
  )}`;
  const fallbackGenericFavicon = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="#f3f4f6" stroke="#9ca3af"/><path d="M5 6h6M5 8h6M5 10h4" stroke="#6b7280" stroke-width="1.2"/></svg>'
  )}`;

  function getPageFaviconConfig(urlString) {
    try {
      const parsed = new URL(urlString);

      if (webProtocols.has(parsed.protocol) && parsed.hostname) {
        return {
          src: `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(parsed.hostname)}`,
          fallbackSrc: fallbackWebFavicon,
        };
      }

      if (parsed.protocol === 'file:') {
        return { src: fallbackFileFavicon, fallbackSrc: fallbackFileFavicon };
      }

      return { src: fallbackGenericFavicon, fallbackSrc: fallbackGenericFavicon };
    } catch (e) {
      return { src: fallbackGenericFavicon, fallbackSrc: fallbackGenericFavicon };
    }
  }

  function isSafeOpenUrl(urlString) {
    if (!urlString) return false;
    try {
      const url = new URL(urlString);
      return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:';
    } catch (e) {
      return false;
    }
  }

  function copyFormatOptions() {
    return {
      fallbackTitle: getMessage('noTitle', '(No title)'),
    };
  }

  async function detectShareMode() {
    if (!canShareText()) return false;
    try {
      const info = await browserAPI.runtime.getPlatformInfo();
      return info?.os === 'android';
    } catch (error) {
      return false;
    }
  }

  // Overlapping copies and shares are dropped rather than queued: a deferred
  // write would run without its click's transient user activation, which
  // Firefox rejects because no manifest asks for clipboardWrite, and a second
  // share sheet cannot open over the first.
  async function copyMarkdown(text, button, successMessage, shareTitle) {
    if (!text || copyPending) return;
    copyPending = true;
    try {
      if (shareMode) {
        copyStatus.textContent = '';
        // A share gives no sign that anything was sent, so it gets no
        // "copied" message. Only a share that could not happen falls back.
        const result = await shareText({ text, title: shareTitle });
        if (result === 'shared' || result === 'cancelled') return;
        if (result === 'failed') {
          // The share used up this click's user activation, so a copy now
          // would be refused. Ask first: the press on Copy is a fresh click.
          const copy = await showConfirmModal(
            getMessage('shareFailedCopyPrompt', "Couldn't share the highlights. Copy them instead?"),
            { confirmText: getMessage('copyHighlightsAction', 'Copy') },
          );
          if (!copy) return;
        }
      }
      await runCopyMarkdown(text, button, successMessage);
    } finally {
      copyPending = false;
    }
  }

  async function runCopyMarkdown(text, button, successMessage) {
    copyStatus.textContent = '';
    const copied = await copyTextToClipboard(text);
    if (!copied) {
      clearTimeout(copyFeedbackTimers.get(button));
      button.classList.remove('is-copied');
      await showAlertModal(getMessage('copyHighlightsFailed', 'Could not copy the highlights. Please try again.'));
      return;
    }

    copyStatus.textContent = successMessage;
    button.classList.add('is-copied');
    clearTimeout(copyFeedbackTimers.get(button));
    copyFeedbackTimers.set(button, setTimeout(() => button.classList.remove('is-copied'), 1500));
  }

  // Change text of HTML elements to multi-language
  function localizeStaticElements() {
    setDocumentLanguage();
    const elementsToLocalize = document.querySelectorAll('[data-i18n]');
    elementsToLocalize.forEach(element => {
      const key = element.getAttribute('data-i18n');
      element.textContent = getMessage(key, element.textContent);
    });

    // Handle data-i18n-title attributes
    const elementsWithTitle = document.querySelectorAll('[data-i18n-title]');
    elementsWithTitle.forEach(element => {
      const key = element.getAttribute('data-i18n-title');
      element.title = getMessage(key, element.title);
    });

    // Handle data-i18n-placeholder attributes
    const elementsWithPlaceholder = document.querySelectorAll('[data-i18n-placeholder]');
    elementsWithPlaceholder.forEach(element => {
      const key = element.getAttribute('data-i18n-placeholder');
      element.placeholder = getMessage(key, element.placeholder);
    });
  }

  // Load all highlighted pages data
  async function loadAllHighlightedPages() {
    const response = await sendToBackground({ action: 'getAllHighlightedPages' });

    if (response && response.success) {
      debugLog('Received all highlighted pages from background:', response.pages);
      displayPages(response.pages);
    } else {
      debugLog('Error loading highlighted pages:', response);
      displayPages([]);
    }
  }

  function normalizeSearchTerm(searchTerm) {
    return (searchTerm || '').trim().toLowerCase();
  }

  function appendHighlightedText(container, text, searchTerm) {
    const sourceText = text || '';
    const normalizedTerm = normalizeSearchTerm(searchTerm);

    if (!normalizedTerm) {
      container.textContent = sourceText;
      return;
    }

    const lowerText = sourceText.toLowerCase();
    let startIndex = 0;
    let matchIndex = lowerText.indexOf(normalizedTerm, startIndex);

    if (matchIndex === -1) {
      container.textContent = sourceText;
      return;
    }

    while (matchIndex !== -1) {
      if (matchIndex > startIndex) {
        container.appendChild(document.createTextNode(sourceText.slice(startIndex, matchIndex)));
      }

      const mark = document.createElement('mark');
      mark.className = 'search-match';
      mark.textContent = sourceText.slice(matchIndex, matchIndex + normalizedTerm.length);
      container.appendChild(mark);

      startIndex = matchIndex + normalizedTerm.length;
      matchIndex = lowerText.indexOf(normalizedTerm, startIndex);
    }

    if (startIndex < sourceText.length) {
      container.appendChild(document.createTextNode(sourceText.slice(startIndex)));
    }
  }

  function renderPageHighlights(page, highlightsContainer, searchTerm, showAll = false) {
    highlightsContainer.replaceChildren();
    highlightsContainer.dataset.complete = 'true';

    const sortedHighlights = sortHighlightsByPosition(page.highlights);

    if (sortedHighlights.length === 0) {
      const emptyHighlight = document.createElement('div');
      emptyHighlight.className = 'highlight-item';
      const emptyText = document.createElement('span');
      emptyText.className = 'highlight-text';
      emptyText.textContent = getMessage('noHighlights', 'No highlighted text on this page.');
      emptyHighlight.appendChild(emptyText);
      highlightsContainer.appendChild(emptyHighlight);
      return;
    }

    const term = normalizeSearchTerm(searchTerm);
    const matches = [];
    const others = [];
    sortedHighlights.forEach(group => {
      ((group.text || '').toLowerCase().includes(term) ? matches : others).push(group);
    });
    const visible = term ? (showAll ? [...matches, ...others] : matches) : sortedHighlights;
    highlightsContainer.dataset.complete = String(!term || showAll || others.length === 0);

    visible.forEach(group => {
      const highlightItem = document.createElement('div');
      highlightItem.className = 'highlight-item';
      highlightItem.style.setProperty('--highlight-color', group.color);
      const highlightMain = document.createElement('div');
      highlightMain.className = 'highlight-main';
      const span = document.createElement('span');
      span.className = 'highlight-text';
      appendHighlightedText(span, group.text, searchTerm);
      highlightMain.appendChild(span);
      if (isSafeOpenUrl(page.url) && group.groupId != null) {
        highlightMain.setAttribute('role', 'button');
        highlightMain.tabIndex = 0;
        highlightMain.title = getMessage('openHighlight', 'Open highlight in original page');
        highlightMain.addEventListener('click', () => {
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed && selection.containsNode(highlightMain, true)) return;
          navigateToHighlight(highlightMain, page, group);
        });
        highlightMain.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            navigateToHighlight(highlightMain, page, group);
          }
        });
      }
      highlightItem.appendChild(highlightMain);
      highlightsContainer.appendChild(highlightItem);
    });
    if (term && others.length > 0) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'btn other-highlights-toggle';
      toggle.setAttribute('aria-expanded', String(showAll));
      toggle.textContent = showAll ? getMessage('hideOtherHighlights', 'Hide other highlights')
        : getMessage('showOtherHighlights', 'Show $1 other highlights', [String(others.length)]);
      toggle.addEventListener('click', () => {
        renderPageHighlights(page, highlightsContainer, searchTerm, !showAll);
        highlightsContainer.querySelector('.other-highlights-toggle')?.focus();
        updateExpandCollapseAllButtonState();
      });
      highlightsContainer.appendChild(toggle);
    }
  }

  function setPageDetailsExpanded(pageItem, page, expand, searchTerm, showAll = true) {
    const highlightsContainer = pageItem.querySelector('.page-highlights');
    const detailsButton = pageItem.querySelector('.btn-details');

    if (!expand) {
      highlightsContainer.style.display = 'none';
      setIconButtonLabel(detailsButton, getMessage('showDetails', 'Show Details'));
      detailsButton.setAttribute('aria-expanded', 'false');
      return;
    }

    renderPageHighlights(page, highlightsContainer, searchTerm, showAll);
    highlightsContainer.style.display = 'block';
    setIconButtonLabel(detailsButton, getMessage('hideDetails', 'Hide'));
    detailsButton.setAttribute('aria-expanded', 'true');
  }

  function setIconButtonLabel(button, label) {
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function createIconButton(className, pathData, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.replaceChildren(createIconSvg(pathData, { hidden: true }));
    setIconButtonLabel(button, label);
    return button;
  }

  // Search functionality
  function filterPages(searchTerm) {
    expandAllActive = false;
    // A new search opens the sites it matches afresh; a reload with the same
    // term (after a delete, say) keeps the sites the user opened or closed.
    if ((searchTerm || '') !== currentSearchTerm) siteExpansion.clear();
    currentSearchTerm = searchTerm || '';

    const normalizedTerm = normalizeSearchTerm(searchTerm);

    if (!normalizedTerm) {
      filteredPages = [...allPages];
    } else {
      filteredPages = allPages.filter(page => {
        // Search in page title
        const titleMatch = (page.title || '').toLowerCase().includes(normalizedTerm);

        // Search in highlight text
        const highlightMatch = page.highlights && page.highlights.some(group =>
          group.text && group.text.toLowerCase().includes(normalizedTerm)
        );

        return titleMatch || highlightMatch;
      });
    }

    sortAndDisplayPages();
  }

  // Sort functionality
  function sortPagesInPlace(pages) {
    const direction = currentSortMode === 'timeDesc' ? -1 : 1;
    return pages.sort((a, b) => direction * (new Date(a.lastUpdated) - new Date(b.lastUpdated)));
  }

  function sortPages() {
    sortPagesInPlace(filteredPages);
  }

  // Sort and display pages
  function sortAndDisplayPages() {
    sortPages();
    displayFilteredPages(filteredPages);
  }

  // Display page list
  function displayPages(pages) {
    expandAllActive = false;
    allPages = [...pages];
    filterPages(currentSearchTerm);
  }

  function getVisiblePageItems() {
    return Array.from(pagesContainer.querySelectorAll('.page-item'));
  }

  function getVisibleSiteItems() {
    return Array.from(pagesContainer.querySelectorAll('.site-item'));
  }

  function isSiteItemExpanded(siteItem) {
    return siteItem.querySelector('.site-toggle')?.getAttribute('aria-expanded') === 'true';
  }

  function areAllVisiblePagesExpanded() {
    // By site, "all expanded" also needs every site open: a closed site's
    // pages are not drawn, so the page check alone would pass over them.
    if (currentViewMode === 'sites') {
      const siteItems = getVisibleSiteItems();
      if (siteItems.length === 0 || !siteItems.every(isSiteItemExpanded)) return false;
    }
    const pageItems = getVisiblePageItems();
    return pageItems.length > 0 && pageItems.every(pageItem => {
      const highlightsContainer = pageItem.querySelector('.page-highlights');
      return highlightsContainer?.style.display === 'block' && highlightsContainer.dataset.complete === 'true';
    });
  }

  function updateExpandCollapseAllButtonState() {
    if (!expandAllBtn) return;

    const hasVisiblePages = currentViewMode === 'sites'
      ? getVisibleSiteItems().length > 0
      : getVisiblePageItems().length > 0;
    const allExpanded = areAllVisiblePagesExpanded();
    const titleKey = allExpanded ? 'collapseAllHighlights' : 'expandAllHighlights';
    const fallbackTitle = allExpanded ? 'Collapse all highlights' : 'Expand all highlights';

    expandAllBtn.disabled = !hasVisiblePages;
    expandAllBtn.setAttribute('aria-pressed', String(allExpanded));
    expandAllBtn.title = getMessage(titleKey, fallbackTitle);
    expandAllBtn.setAttribute('aria-label', expandAllBtn.title);
    expandAllBtn.replaceChildren(createIconSvg(allExpanded ? collapseAllIconPath : expandAllIconPath));

    menuExpandAll.disabled = expandAllBtn.disabled;
    menuExpandAll.querySelector('span').textContent = expandAllBtn.title;
    menuExpandAll.querySelector('svg').replaceWith(
      createIconSvg(allExpanded ? collapseAllIconPath : expandAllIconPath, { hidden: true }));
  }

  function expandAllVisiblePages() {
    if (filteredPages.length === 0) return;

    expandAllActive = true;
    siteExpansion.clear();
    sortAndDisplayPages();
  }

  function collapseAllVisiblePages() {
    expandAllActive = false;

    if (currentViewMode === 'sites') {
      // Closing every site hides every page in it, so there is nothing left
      // to fold page by page.
      getVisibleSiteItems().forEach(siteItem => siteExpansion.set(siteItem.dataset.site, false));
      displayFilteredPages(filteredPages);
      return;
    }

    getVisiblePageItems().forEach(pageItem => {
      const page = filteredPages.find(item => item.url === pageItem.dataset.url);
      if (page) {
        setPageDetailsExpanded(pageItem, page, false, currentSearchTerm);
      }
    });

    updateExpandCollapseAllButtonState();
  }

  function toggleExpandCollapseAllVisiblePages() {
    if (areAllVisiblePagesExpanded()) {
      collapseAllVisiblePages();
      return;
    }

    expandAllVisiblePages();
  }

  // A fold pressed by hand ends "expand all". By site, the sites it opened
  // are pinned open, so the next redraw - a delete, a refresh - leaves them as
  // they are on screen.
  function endExpandAll() {
    if (expandAllActive && currentViewMode === 'sites') {
      getVisibleSiteItems().forEach(siteItem => {
        if (isSiteItemExpanded(siteItem)) siteExpansion.set(siteItem.dataset.site, true);
      });
    }
    expandAllActive = false;
  }

  function siteLabel(site) {
    if (site === LOCAL_FILES_SITE) return getMessage('siteGroupLocalFiles', 'Local files');
    if (site === OTHER_SITE) return getMessage('siteGroupOther', 'Other pages');
    return site;
  }

  // A site is open when the user said so; otherwise when "expand all" is on or
  // a search is showing what it matched.
  function isSiteOpenByDefault(site, term) {
    if (siteExpansion.has(site)) return siteExpansion.get(site);
    return expandAllActive || Boolean(term);
  }

  // A closed site draws none of its pages: with a thousand pages the list
  // would otherwise build every page row only to hide it.
  function setSiteExpanded(siteItem, group, expand, term) {
    const toggle = siteItem.querySelector('.site-toggle');
    const pagesDiv = siteItem.querySelector('.site-pages');
    toggle.setAttribute('aria-expanded', String(expand));
    setIconButtonLabel(toggle, expand ? getMessage('hideSitePages', 'Hide pages')
      : getMessage('showSitePages', 'Show pages'));
    pagesDiv.replaceChildren();
    pagesDiv.hidden = !expand;
    if (expand) group.pages.forEach(page => appendPageItem(pagesDiv, page, term));
  }

  // One site row - fold, favicon, the site's name, its counts, then copy and
  // delete for every page shown under it - with its pages below.
  function appendSiteItem(group, term) {
    const label = siteLabel(group.site);
    const siteItem = document.createElement('div');
    siteItem.className = 'site-item';
    siteItem.dataset.site = group.site;

    const titleRow = document.createElement('div');
    titleRow.className = 'site-title-row';

    const pagesDiv = document.createElement('div');
    pagesDiv.className = 'site-pages';
    pagesDiv.id = `site-pages-${++pageHighlightsIdCounter}`;
    pagesDiv.hidden = true;

    const toggle = createIconButton('page-icon-btn site-toggle', chevronIconPath,
      getMessage('showSitePages', 'Show pages'));
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', pagesDiv.id);

    const favicon = document.createElement('img');
    favicon.className = 'page-favicon';
    favicon.alt = '';
    const faviconConfig = getPageFaviconConfig(group.pages[0]?.url);
    favicon.src = faviconConfig.src;
    favicon.addEventListener('error', () => {
      if (favicon.src !== faviconConfig.fallbackSrc) {
        favicon.src = faviconConfig.fallbackSrc;
      }
    }, { once: true });

    // The name folds the site too: on a phone it is the target a finger finds.
    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'site-title';
    titleBtn.textContent = label;
    titleBtn.setAttribute('aria-controls', pagesDiv.id);

    const countSpan = document.createElement('span');
    countSpan.className = 'site-count';
    countSpan.textContent = getMessage('siteGroupCounts', '$1 pages · $2 highlights',
      [String(group.pageCount), String(group.highlightCount)]);

    const nameBlock = document.createElement('div');
    nameBlock.className = 'site-name';
    nameBlock.append(titleBtn, countSpan);

    titleRow.append(toggle, favicon, nameBlock);

    const copyCount = group.pages.reduce((total, page) =>
      total + copyableHighlights(page.highlights).length, 0);
    if (copyCount > 0) {
      const copySiteBtn = document.createElement('button');
      copySiteBtn.type = 'button';
      copySiteBtn.className = 'copy-icon-btn copy-site-btn';
      copySiteBtn.replaceChildren(createCopyIcon());
      copySiteBtn.title = shareMode
        ? getMessage('shareSiteHighlightsLabel', 'Share all highlights from this site')
        : getMessage('copySiteHighlightsLabel', 'Copy all highlights from this site');
      copySiteBtn.setAttribute('aria-label', copySiteBtn.title);
      titleRow.appendChild(copySiteBtn);
      copySiteBtn.addEventListener('click', async () => {
        await copyMarkdown(
          formatPagesMarkdown(group.pages, copyFormatOptions()),
          copySiteBtn,
          getMessage('copySiteHighlightsSuccess', 'Copied $1 highlights from this site.', [String(copyCount)]),
          label,
        );
      });
    }

    const deleteBtn = createIconButton('page-icon-btn btn-delete-site', deleteIconPath,
      getMessage('deleteSite', 'Delete this site'));
    titleRow.appendChild(deleteBtn);

    siteItem.append(titleRow, pagesDiv);
    pagesContainer.appendChild(siteItem);

    setSiteExpanded(siteItem, group, isSiteOpenByDefault(group.site, term), term);

    const toggleSite = () => {
      endExpandAll();
      const expand = !isSiteItemExpanded(siteItem);
      siteExpansion.set(group.site, expand);
      setSiteExpanded(siteItem, group, expand, term);
      updateExpandCollapseAllButtonState();
    };
    toggle.addEventListener('click', toggleSite);
    titleBtn.addEventListener('click', toggleSite);

    // Deletes the pages this row stands for - during a search, the matching
    // ones only - which is the number the question names.
    deleteBtn.addEventListener('click', async () => {
      const confirmMessage = getMessage('confirmDeleteSite',
        'Delete all highlights on $1 pages from $2?', [String(group.pageCount), label]);
      const confirmed = await showConfirmModal(confirmMessage, { danger: true });
      if (confirmed) {
        await deletePagesHighlights(group.pages.map(page => page.url));
      }
    });
  }

  // One page row, with its fold, copy and delete, appended to `container`:
  // the list itself, or the open site the page belongs to.
  function appendPageItem(container, page, term) {
    const pageItem = document.createElement('div');
    pageItem.className = 'page-item';
    pageItem.dataset.url = page.url;

    // Use saved title or try to extract title from URL
    let pageTitle = page.title || getMessage('noTitle', '(No title)');
    if (!pageTitle || pageTitle === '' || pageTitle === getMessage('noTitle', '(No title)')) {
      try {
        const urlObj = new URL(page.url);
        pageTitle = urlObj.hostname + urlObj.pathname;
      } catch (e) {
        pageTitle = page.url;
      }
    }

    // Format last updated date
    let lastUpdated = getMessage('unknown', 'Unknown');
    if (page.lastUpdated) {
      try {
        const date = new Date(page.lastUpdated);
        // Determine date format based on current language
        const locale = browserAPI.i18n.getUILanguage ? browserAPI.i18n.getUILanguage() : 'en';
        lastUpdated = date.toLocaleString(locale);
      } catch (e) {
        lastUpdated = page.lastUpdated;
      }
    }

    // Build DOM safely to avoid XSS (no innerHTML)
    // One header row: fold, favicon, the title (which opens the page), the
    // highlight count, then copy and delete. The popup draws its rows the
    // same way, with the quiet actions at the end.
    const infoContainer = document.createElement('div');
    infoContainer.className = 'page-info-container';

    const titleRow = document.createElement('div');
    titleRow.className = 'page-title-row';

    const highlightsDiv = document.createElement('div');
    highlightsDiv.className = 'page-highlights';
    highlightsDiv.id = `page-highlights-${++pageHighlightsIdCounter}`;
    highlightsDiv.style.display = 'none';

    const detailsBtn = createIconButton('page-icon-btn btn-details', chevronIconPath,
      getMessage('showDetails', 'Show Details'));
    detailsBtn.setAttribute('aria-expanded', 'false');
    detailsBtn.setAttribute('aria-controls', highlightsDiv.id);

    const favicon = document.createElement('img');
    favicon.className = 'page-favicon';
    favicon.alt = '';
    const faviconConfig = getPageFaviconConfig(page.url);
    favicon.src = faviconConfig.src;
    favicon.addEventListener('error', () => {
      if (favicon.src !== faviconConfig.fallbackSrc) {
        favicon.src = faviconConfig.fallbackSrc;
      }
    }, { once: true });

    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'page-title btn-view';
    titleBtn.title = getMessage('openPage', 'Open Page');
    appendHighlightedText(titleBtn, pageTitle, currentSearchTerm);

    const countLabel = getMessage('highlightCount', 'Highlights');
    const countSpan = document.createElement('span');
    countSpan.className = 'page-count';
    countSpan.title = countLabel;
    const countHidden = document.createElement('span');
    countHidden.className = 'visually-hidden';
    countHidden.textContent = `${countLabel}: `;
    countSpan.append(countHidden, String(page.highlightCount ?? 0));

    titleRow.append(detailsBtn, favicon, titleBtn, countSpan);

    const pageCopyCount = copyableHighlights(page.highlights).length;
    if (pageCopyCount > 0) {
      const copyPageBtn = document.createElement('button');
      copyPageBtn.type = 'button';
      copyPageBtn.className = 'copy-icon-btn copy-page-btn';
      copyPageBtn.replaceChildren(createCopyIcon());
      copyPageBtn.title = shareMode
        ? getMessage('sharePageHighlightsLabel', 'Share all highlights from this page')
        : getMessage('copyPageHighlightsLabel', 'Copy all highlights from this page');
      copyPageBtn.setAttribute('aria-label', copyPageBtn.title);
      titleRow.appendChild(copyPageBtn);
      copyPageBtn.addEventListener('click', async () => {
        await copyMarkdown(
          formatPageMarkdown(page, page.highlights, copyFormatOptions()),
          copyPageBtn,
          getMessage('copyPageHighlightsSuccess', 'Copied $1 highlights from this page.', [String(pageCopyCount)]),
          pageTitleForCopy(page, getMessage('noTitle', '(No title)')),
        );
      });
    }
    const deleteBtn = createIconButton('page-icon-btn btn-delete', deleteIconPath,
      getMessage('deletePage', 'Delete'));
    titleRow.appendChild(deleteBtn);

    // The search matches titles and highlight text only, so marking the URL
    // would claim a match the filter never made.
    const urlDiv = document.createElement('div');
    urlDiv.className = 'page-url';
    urlDiv.textContent = page.url;
    urlDiv.title = page.url;

    const infoDiv = document.createElement('div');
    infoDiv.className = 'page-info';
    infoDiv.textContent = lastUpdated;
    infoDiv.title = getMessage('lastUpdated', 'Last Updated');

    const metaRow = document.createElement('div');
    metaRow.className = 'page-meta';
    metaRow.appendChild(urlDiv);
    metaRow.appendChild(infoDiv);

    infoContainer.appendChild(titleRow);
    infoContainer.appendChild(metaRow);
    const titleOnlyMatch = term && !(page.highlights || []).some(group =>
      (group.text || '').toLowerCase().includes(term));
    if (titleOnlyMatch) {
      const label = document.createElement('div');
      label.className = 'title-match-label';
      label.textContent = getMessage('highlightTitleMatch', 'Title match');
      infoContainer.appendChild(label);
    }

    pageItem.appendChild(infoContainer);
    pageItem.appendChild(highlightsDiv);

    container.appendChild(pageItem);

    const shouldAutoExpand = expandAllActive || (Boolean(term) && !titleOnlyMatch);
    if (shouldAutoExpand) {
      setPageDetailsExpanded(pageItem, page, true, currentSearchTerm, expandAllActive);
    }

    detailsBtn.addEventListener('click', function () {
      endExpandAll();
      const isExpanded = highlightsDiv.style.display === 'block';
      setPageDetailsExpanded(pageItem, page, !isExpanded, currentSearchTerm);
      updateExpandCollapseAllButtonState();
    });

    titleBtn.addEventListener('click', function () {
      browserAPI.tabs.create({ url: page.url });
    });

    deleteBtn.addEventListener('click', async function () {
      const confirmMessage = getMessage('confirmDeletePage', 'Delete all highlights for this page?');
      const confirmed = await showConfirmModal(confirmMessage, { danger: true });
      if (confirmed) {
        deletePageHighlights(page.url);
      }
    });
  }

  // Display filtered pages
  function displayFilteredPages(pages) {
    const term = normalizeSearchTerm(currentSearchTerm);
    const matchCount = pages.reduce((count, page) => count + (page.highlights || [])
      .filter(group => (group.text || '').toLowerCase().includes(term)).length, 0);
    searchSummaryRow.hidden = !term;
    searchSummary.hidden = !term;
    searchSummary.textContent = term ? getMessage('highlightSearchSummary', '$1 pages · $2 matching highlights',
      [String(pages.length), String(matchCount)]) : '';
    copySearchResultsBtn.hidden = !term || matchCount === 0;
    copySearchResultsBtn.title = shareMode
      ? getMessage('shareSearchResultsLabel', 'Share matching highlights')
      : getMessage('copySearchResultsLabel', 'Copy matching highlights');
    copySearchResultsBtn.setAttribute('aria-label', copySearchResultsBtn.title);
    if (pages.length > 0) {
      noPages.style.display = 'none';
      pagesContainer.innerHTML = '';

      if (currentViewMode === 'sites') {
        groupPagesBySite(pages).forEach(group => appendSiteItem(group, term));
      } else {
        pages.forEach(page => appendPageItem(pagesContainer, page, term));
      }
    } else {
      noPages.style.display = 'block';
      pagesContainer.innerHTML = '';
      pagesContainer.appendChild(noPages);
    }

    updateExpandCollapseAllButtonState();
  }

  // Delete all highlights for a page
  async function deletePageHighlights(url) {
    const response = await sendToBackground({
      action: 'clearAllHighlights',
      url: url,
      notifyRefresh: false  // No need to notify as we're not on the page
    });

    if (response && response.success) {
      debugLog('All highlights cleared through background for page:', url);
      await loadAllHighlightedPages();  // Refresh the page list
    } else {
      debugLog('Error clearing highlights:', response);
    }
  }

  // Delete all highlights for several pages, one page at a time through the
  // same message a page's own delete sends, then redraw once.
  async function deletePagesHighlights(urls) {
    for (const url of urls) {
      const response = await sendToBackground({ action: 'clearAllHighlights', url, notifyRefresh: false });
      if (!response || !response.success) {
        debugLog('Error clearing highlights:', url, response);
      }
    }
    await loadAllHighlightedPages();
  }

  // Function to delete all highlighted pages
  async function deleteAllPages() {
    const response = await sendToBackground({ action: 'deleteAllHighlightedPages' });

    if (response && response.success) {
      debugLog('All pages deleted successfully, count:', response.deletedCount);
      // Clear the UI immediately without reloading from storage
      displayPages([]);
    } else {
      debugLog('Error deleting all pages:', response);
      // On error, refresh the list to show current state
      await loadAllHighlightedPages();
    }
  }

  // Initialization
  localizeStaticElements();  // Localize static elements

  // Get button DOM elements (now created directly in HTML)
  const deleteAllBtn = document.getElementById('delete-all-btn');
  const refreshBtn = document.getElementById('refresh-btn');
  const expandAllBtn = document.getElementById('expand-all-btn');
  const exportAllBtn = document.getElementById('export-all-btn');
  const exportMarkdownBtn = document.getElementById('export-markdown-btn');
  const importBtn = document.getElementById('import-btn');
  const importFileInput = document.getElementById('import-file');
  const searchInput = document.getElementById('search-input');
  const sortBtn = document.getElementById('sort-btn');
  const moreMenuBtn = document.getElementById('more-menu-btn');
  const moreMenu = document.getElementById('more-menu');
  const menuSortNewest = document.getElementById('menu-sort-newest');
  const menuSortOldest = document.getElementById('menu-sort-oldest');
  const menuViewMode = document.getElementById('menu-view-mode');
  const menuExpandAll = document.getElementById('menu-expand-all');
  const menuRefresh = document.getElementById('menu-refresh');
  const menuDeleteAll = document.getElementById('menu-delete-all');

  // Search and sort state
  let allPages = [];
  let filteredPages = [];
  let currentSortMode = 'timeDesc'; // 'timeDesc' or 'timeAsc'
  let currentSearchTerm = '';
  let expandAllActive = false;
  let pageHighlightsIdCounter = 0;
  // 'pages' lists every page; 'sites' lists one row per site, with its pages
  // under it. Remembered on this device in storage.local.
  let currentViewMode = 'pages';
  // Sites the user opened (true) or closed (false) by hand. A site not in it
  // follows expand-all and the search.
  const siteExpansion = new Map();

  function getMoreMenuItems() {
    return moreMenu ? Array.from(moreMenu.querySelectorAll('.menu-item:not([hidden]):not(:disabled)')) : [];
  }

  function focusMoreMenuItem(index) {
    const items = getMoreMenuItems();
    if (items.length === 0) return;
    items[(index + items.length) % items.length].focus();
  }

  // `focusIndex` moves focus into the opened menu (-1 = last item), following
  // the WAI-ARIA menu button pattern.
  function setMoreMenuOpen(open, focusIndex = null) {
    if (!moreMenu || !moreMenuBtn) return;

    moreMenu.hidden = !open;
    moreMenuBtn.setAttribute('aria-expanded', String(open));
    if (open && focusIndex !== null) focusMoreMenuItem(focusIndex);
  }

  function closeMoreMenu() {
    // Hiding the menu would drop focus to <body>; give it back to the button.
    const focusWasInMenu = moreMenu?.contains(document.activeElement);
    setMoreMenuOpen(false);
    if (focusWasInMenu) moreMenuBtn?.focus();
  }

  if (moreMenuBtn) {
    moreMenuBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      // Only a keyboard activation (detail 0) moves focus into the menu, so a
      // mouse click does not paint a focus ring on the first item.
      setMoreMenuOpen(moreMenu ? moreMenu.hidden : false, event.detail === 0 ? 0 : null);
    });

    moreMenuBtn.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      setMoreMenuOpen(true, event.key === 'ArrowDown' ? 0 : -1);
    });
  }

  if (moreMenu) {
    moreMenu.addEventListener('keydown', function (event) {
      const items = getMoreMenuItems();
      const current = items.indexOf(document.activeElement);
      switch (event.key) {
        case 'ArrowDown':
          focusMoreMenuItem(current + 1);
          break;
        case 'ArrowUp':
          focusMoreMenuItem(current < 0 ? -1 : current - 1);
          break;
        case 'Home':
          focusMoreMenuItem(0);
          break;
        case 'End':
          focusMoreMenuItem(-1);
          break;
        case 'Tab':
          // Tab leaves the menu like any other control. Hide it after the
          // browser has moved focus, so the move starts from the menu item.
          setTimeout(() => setMoreMenuOpen(false), 0);
          return;
        default:
          return;
      }
      event.preventDefault();
    });
  }

  document.addEventListener('click', function (event) {
    if (!moreMenu || !moreMenuBtn) return;

    const menuContainer = moreMenuBtn.closest('.more-menu-container');
    if (menuContainer && !menuContainer.contains(event.target)) {
      closeMoreMenu();
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !moreMenu || moreMenu.hidden) return;

    closeMoreMenu();
    moreMenuBtn?.focus();
  });

  // Import highlights event
  if (importBtn && importFileInput) {
    importBtn.addEventListener('click', function () {
      closeMoreMenu();
      importFileInput.value = '';
      importFileInput.click();
    });

    importFileInput.addEventListener('change', function (event) {
      const file = event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async function (e) {
        try {
          const json = JSON.parse(e.target.result);
          if (!json.pages || !Array.isArray(json.pages)) {
            await showAlertModal(getMessage('importInvalidFormat', 'Invalid import file format. Please choose a JSON backup file.'));
            return;
          }
          // Filter out pages with unsafe URLs
          const safePages = json.pages.filter(page => isSafeOpenUrl(page.url));
          const skippedCount = json.pages.length - safePages.length;
          if (skippedCount > 0) {
            await showAlertModal(getMessage('importUnsafeUrlSkipped', `${skippedCount} page(s) with invalid or unsafe URLs were skipped.`, [skippedCount]));
          }
          if (safePages.length === 0) {
            await showAlertModal(getMessage('importAllUnsafeUrl', 'No pages could be imported because all URLs are invalid or unsafe.'));
            return;
          }

          // Validate and normalize schema before writing to storage.
          const validation = validateImportPayload({ pages: safePages });
          if (!validation.valid) {
            await showAlertModal(getMessage('importInvalidFormat', 'Invalid import file format. Please choose a JSON backup file.'));
            return;
          }

          if (validation.pages.length === 0) {
            await showAlertModal(getMessage('importAllInvalidSchema', 'No pages could be imported because all data failed schema validation.'));
            return;
          }

          const schemaDrops = validation.stats.rejectedPages + validation.stats.rejectedHighlights + validation.stats.rejectedSpans;
          if (schemaDrops > 0) {
            const schemaWarning = getMessage(
              'importSchemaInvalidItemsSkipped',
              '$1 invalid item(s) were skipped during import.',
              [String(schemaDrops)],
            );
            await showAlertModal(schemaWarning);
          }

          const validatedPages = validation.pages;

          // Get all current storage to check for overlap
          const existing = await sendToBackground({ action: 'getAllHighlightedPages' });
          if (!existing || !existing.success) {
            await showAlertModal(getMessage('importError', 'Import failed.'));
            return;
          }

          const existingUrls = existing.pages.map(p => p.url);
          const importUrls = validatedPages.map(p => p.url);
          const overlap = importUrls.filter(url => existingUrls.includes(url));
          if (overlap.length > 0) {
            const confirmMsg = getMessage('importOverwriteConfirm', 'Some pages already have highlights. Existing highlights for those pages will be deleted and replaced with imported data. Proceed?');
            const proceed = await showConfirmModal(confirmMsg, { danger: true });
            if (!proceed) return;
          }

          // The background writes it: replacing a page also means tombstoning
          // the groups it drops, telling storage.sync and the open tabs.
          const imported = await sendToBackground({ action: 'importPages', pages: validatedPages });
          if (!imported || !imported.success) {
            await showAlertModal(getMessage('importError', 'Import failed.'));
            return;
          }
          await showAlertModal(getMessage('importSuccess', 'Import completed.'));
          await loadAllHighlightedPages();
        } catch (err) {
          await showAlertModal(getMessage('importInvalidFormat', 'Invalid import file format. Please choose a JSON backup file.'));
        }
      };
      reader.readAsText(file);
    });
  }

  // Search input event
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      filterPages(this.value);
    });

    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        searchInput.value = '';
        filterPages('');
      }
    });
  }

  if (copySearchResultsBtn) {
    copySearchResultsBtn.addEventListener('click', async function () {
      const term = normalizeSearchTerm(currentSearchTerm);
      if (!term) return;
      const pages = filteredPages.map(page => ({
        ...page,
        highlights: (page.highlights || []).filter(group =>
          (group.text || '').toLowerCase().includes(term)),
      })).filter(page => page.highlights.length > 0);
      const count = pages.reduce((total, page) => total + page.highlights.length, 0);
      await copyMarkdown(
        formatPagesMarkdown(pages, copyFormatOptions()),
        copySearchResultsBtn,
        getMessage('copySearchResultsSuccess', 'Copied $1 matching highlights.', [String(count)]),
      );
    });
  }

  function applySortMode() {
    menuSortNewest.setAttribute('aria-checked', String(currentSortMode === 'timeDesc'));
    menuSortOldest.setAttribute('aria-checked', String(currentSortMode === 'timeAsc'));
  }

  function setSortMode(mode) {
    if (mode === currentSortMode) return;
    currentSortMode = mode;
    applySortMode();

    // Update button appearance and tooltip
    if (sortBtn) {
      if (currentSortMode === 'timeAsc') {
        sortBtn.innerHTML = `<svg viewBox="0 0 24 24">
          <path d="M3 6h6v2H3V6zm0 5h12v2H3v-2zm0 5h18v2H3v-2z"/>
        </svg>`;
        sortBtn.title = getMessage('sortOldestFirst', 'Sort by time (oldest first)');
        sortBtn.classList.add('sort-active');
      } else {
        sortBtn.innerHTML = `<svg viewBox="0 0 24 24">
          <path d="M3 6h18v2H3V6zm0 5h12v2H3v-2zm0 5h6v2H3v-2z"/>
        </svg>`;
        sortBtn.title = getMessage('sortNewestFirst', 'Sort by time (newest first)');
        sortBtn.classList.remove('sort-active');
      }
    }

    sortAndDisplayPages();
  }

  applySortMode();

  // Sort button event
  sortBtn?.addEventListener('click', () => setSortMode(currentSortMode === 'timeDesc' ? 'timeAsc' : 'timeDesc'));

  // Expand/collapse all currently visible page highlights
  if (expandAllBtn) {
    expandAllBtn.addEventListener('click', function () {
      toggleExpandCollapseAllVisiblePages();
    });
  }

  // By page / by site: one toolbar button that flips between the two. It is
  // pressed while the list is grouped by site, and its icon is the view on
  // screen - a stack of page cards, or a folder of them.
  const viewModeBtn = document.getElementById('view-mode-btn');
  const pageViewIconPath = 'M4 4h16v6H4V4Zm0 10h16v6H4v-6Z';
  const siteViewIconPath = 'M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2Z';

  function normalizeViewMode(value) {
    return value === 'sites' ? 'sites' : 'pages';
  }

  function applyViewModeButton() {
    if (!viewModeBtn) return;
    const bySite = currentViewMode === 'sites';
    viewModeBtn.setAttribute('aria-pressed', String(bySite));
    viewModeBtn.title = getMessage('groupBySiteLabel', 'Group by site');
    viewModeBtn.setAttribute('aria-label', viewModeBtn.title);
    menuViewMode.setAttribute('aria-checked', String(bySite));
    viewModeBtn.replaceChildren(createIconSvg(bySite ? siteViewIconPath : pageViewIconPath, { hidden: true }));
  }

  async function loadViewMode() {
    try {
      const result = await browserAPI.storage.local.get([STORAGE_KEYS.PAGES_LIST_VIEW]);
      currentViewMode = normalizeViewMode(result && result[STORAGE_KEYS.PAGES_LIST_VIEW]);
    } catch (error) {
      currentViewMode = 'pages';
    }
    applyViewModeButton();
  }

  async function setViewMode(mode) {
    const next = normalizeViewMode(mode);
    if (next === currentViewMode) return;
    currentViewMode = next;
    expandAllActive = false;
    siteExpansion.clear();
    applyViewModeButton();
    displayFilteredPages(filteredPages);
    try {
      await browserAPI.storage.local.set({ [STORAGE_KEYS.PAGES_LIST_VIEW]: next });
    } catch (error) {
      debugLog('Could not save the list view:', error);
    }
  }

  viewModeBtn?.addEventListener('click', () => setViewMode(currentViewMode === 'sites' ? 'pages' : 'sites'));

  // Export all highlights event
  if (exportAllBtn) {
    exportAllBtn.addEventListener('click', async function () {
      closeMoreMenu();
      const response = await sendToBackground({ action: 'getAllHighlightedPages' });

      if (!response || !response.success) {
        await showAlertModal(getMessage('exportError', 'Export failed.'));
        return;
      }

      const exportData = response.pages;
      if (exportData.length === 0) {
        await showAlertModal(getMessage('noHighlightsToExport', 'No highlights to export.'));
        return;
      }

      downloadTextFile(
        JSON.stringify({ exportedAt: new Date().toISOString(), pages: exportData }, null, 2),
        'all-highlights-' + new Date().getTime() + '.json',
        'application/json',
      );
    });
  }

  // Markdown export: every page in the list's current order, as one document
  // for reading or pasting into notes. It works from the pages the list already
  // holds rather than asking the background again, so on a phone the share
  // sheet opens inside the click's user activation.
  if (exportMarkdownBtn) {
    exportMarkdownBtn.addEventListener('click', async function () {
      closeMoreMenu();
      if (copyPending) return;
      const now = new Date();
      const title = getMessage('markdownExportTitle', 'Marks highlights');
      const text = formatMarkdownExport(sortPagesInPlace([...allPages]), {
        ...copyFormatOptions(),
        title,
        exportedOn: getMessage('markdownExportedOn', 'Exported on $1', [localDateStamp(now)]),
      });

      if (!text) {
        await showAlertModal(getMessage('noHighlightsToExport', 'No highlights to export.'));
        return;
      }

      copyPending = true;
      try {
        if (shareMode) {
          const result = await shareText({ text, title });
          if (result === 'shared' || result === 'cancelled') return;
        }
        downloadTextFile(text, markdownExportFilename(now), 'text/markdown;charset=utf-8');
      } finally {
        copyPending = false;
      }
    });
  }

  function applyShareMode() {
    copySearchResultsBtn.replaceChildren(createCopyIcon());
    if (!exportMarkdownBtn || !shareMode) return;
    exportMarkdownBtn.title = getMessage('shareMarkdownTooltip', 'Share all highlights as Markdown text');
    exportMarkdownBtn.querySelector('svg')?.replaceWith(createIconSvg(shareIconPath));
    const label = exportMarkdownBtn.querySelector('[data-i18n]');
    if (label) label.textContent = getMessage('shareMarkdown', 'Share (Markdown)');
  }

  // Connect Delete All button events
  if (deleteAllBtn) {
    deleteAllBtn.addEventListener('click', async function () {
      const confirmMessage = getMessage('confirmDeleteAllPages', 'Delete ALL highlighted pages?');
      const confirmed = await showConfirmModal(confirmMessage, { danger: true });
      if (confirmed) {
        deleteAllPages();
      }
    });
  }

  // Connect Refresh button events
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      currentSearchTerm = '';
      expandAllActive = false;
      if (searchInput) {
        searchInput.value = '';
      }
      loadAllHighlightedPages();
    });
  }

  // --- Toolbar on touch ---
  // The toolbar's icons are named only by their tooltips, which a finger cannot
  // bring up. Where touch is the main pointer they give way to items of the more
  // menu, which carry their names. Sorting is two items there rather than one:
  // a name that says how the list is sorted now would read as what a tap does.
  const touchQuery = window.matchMedia('(pointer: coarse)');

  function applyToolbarPointer() {
    const touch = touchQuery.matches;
    [sortBtn, viewModeBtn, expandAllBtn, refreshBtn, deleteAllBtn].forEach(button => {
      if (button) button.hidden = touch;
    });
    moreMenu.querySelectorAll('.touch-menu-item').forEach(item => { item.hidden = !touch; });
  }

  function onMenuItem(item, action) {
    item.addEventListener('click', () => {
      closeMoreMenu();
      action();
    });
  }

  onMenuItem(menuSortNewest, () => setSortMode('timeDesc'));
  onMenuItem(menuSortOldest, () => setSortMode('timeAsc'));
  onMenuItem(menuViewMode, () => viewModeBtn.click());
  onMenuItem(menuExpandAll, () => expandAllBtn.click());
  onMenuItem(menuRefresh, () => refreshBtn.click());
  onMenuItem(menuDeleteAll, () => deleteAllBtn.click());

  applyToolbarPointer();
  touchQuery.addEventListener('change', applyToolbarPointer);

  // Refresh page list via message
  browserAPI.runtime.onMessage.addListener(function (request) {
    if (request.action === 'refreshPagesList') {
      loadAllHighlightedPages();
    }
  });

  // The list waits for the platform answer so its copy buttons are drawn once,
  // as copy or as share. getPlatformInfo answers from the page itself, without
  // waking the background.
  // The saved view is read alongside, so the first draw is already the one
  // the user left the list in.
  Promise.all([detectShareMode(), loadViewMode()]).then(([mode]) => {
    shareMode = mode;
    applyShareMode();
    return loadAllHighlightedPages();
  });
});
