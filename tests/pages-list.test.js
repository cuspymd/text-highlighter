import { jest } from '@jest/globals';
import chrome from '../mocks/chrome.js';
import {
  loadPageScript,
  readPageBody,
  stubPageEnvironment,
} from './helpers/extension-page.js';

const PAGES_LIST_BODY = readPageBody(new URL('../pages-list.html', import.meta.url));

const OLDER = {
  url: 'https://example.com/older',
  title: 'Older article',
  lastUpdated: '2026-01-01T00:00:00.000Z',
  highlightCount: 2,
  highlights: [
    { groupId: 'a1', text: 'second sentence', color: '#ffd54f', spans: [{ position: 2 }] },
    { groupId: 'a2', text: 'first sentence', color: '#80cbc4', spans: [{ position: 1 }] },
  ],
};

const NEWER = {
  url: 'https://example.com/newer',
  title: 'Newer notes',
  lastUpdated: '2026-06-01T00:00:00.000Z',
  highlightCount: 1,
  highlights: [
    { groupId: 'b1', text: 'a quotable line', color: '#ef9a9a', spans: [{ position: 1 }] },
  ],
};

describe('pages-list', () => {
  let openPagesList;

  beforeAll(async () => {
    stubPageEnvironment();
    const runHandler = await loadPageScript(() => import('../pages-list.js'));

    // The handler kicks the first load off without awaiting it, so opening the
    // page has to settle that too. Flushing here rather than in every test
    // keeps the tests independent of how many awaits the load path happens to
    // go through.
    openPagesList = async () => {
      await runHandler();
      await flush();
    };
  });

  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = PAGES_LIST_BODY;

    chrome.i18n.getMessage.mockImplementation(key => key);
    chrome.runtime.getURL.mockImplementation(path => `chrome-extension://test/${path}`);
    chrome.runtime.getPlatformInfo.mockImplementation(() => Promise.resolve({ os: 'mac' }));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: jest.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    respondToBackground(() => ({ success: true, pages: [OLDER, NEWER] }));
  });

  /**
   * Answer the page's background messages with `handler(message)`.
   *
   * The page still sends these in the callback form, so the mock answers both
   * ways: it calls the callback and returns the response as a promise. That
   * keeps these tests pointed at the behaviour rather than the call shape, so
   * moving the page to `await` does not rewrite them.
   */
  function respondToBackground(handler) {
    chrome.runtime.sendMessage.mockImplementation((message, callback) => {
      const response = handler(message);
      if (typeof callback === 'function') callback(response);
      return Promise.resolve(response);
    });
  }

  // Let the page's awaited work - modal promises, async message callbacks -
  // run to completion before asserting.
  function flush() {
    return new Promise(resolve => setTimeout(resolve, 0));
  }

  /**
   * Wait until `predicate` holds, one macrotask at a time.
   *
   * A single flush is enough for the page's own promises, but not for work that
   * hangs off a browser callback of its own - `FileReader` delivers on its own
   * schedule, and how many ticks that takes varies with what else the suite is
   * running. Leaving it unfinished lets the alert it raises land in the middle
   * of the next test.
   */
  async function waitFor(predicate, description) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (predicate()) return;
      await flush();
    }
    throw new Error(`Timed out waiting for ${description}`);
  }

  /**
   * A background that is asleep or restarting, which rejects rather than
   * answering. Every path has to reach the same place an unsuccessful answer
   * would, instead of ending in an unhandled rejection that leaves the click
   * looking like it did nothing.
   */
  function backgroundIsAway() {
    chrome.runtime.sendMessage.mockRejectedValue(new Error('Receiving end does not exist'));
  }

  function backgroundMessages(action) {
    return chrome.runtime.sendMessage.mock.calls.filter(([message]) => message.action === action);
  }

  function pageItems() {
    return [...document.querySelectorAll('.page-item')];
  }

  function renderedUrls() {
    return pageItems().map(item => item.dataset.url);
  }

  function itemFor(url) {
    return pageItems().find(item => item.dataset.url === url);
  }

  function highlightTextsIn(item) {
    return [...item.querySelectorAll('.page-highlights .highlight-text')].map(el => el.textContent);
  }

  function isExpanded(item) {
    return item.querySelector('.page-highlights').style.display === 'block';
  }

  async function confirmModal(accept) {
    await flush();
    const button = document.querySelector(accept ? '.modal-confirm' : '.modal-cancel');
    expect(button).not.toBeNull();
    button.click();
    await flush();
  }

  function alertText() {
    return document.querySelector('.modal-content p')?.textContent ?? null;
  }

  // The page awaits each alert, so a run that raises one stops there until it is
  // acknowledged. Dismiss it to let the rest of the work continue.
  async function dismissAlert() {
    await flush();
    const button = document.querySelector('.modal-confirm');
    expect(button).not.toBeNull();
    button.click();
    await flush();
  }

  function typeSearch(term) {
    const input = document.getElementById('search-input');
    input.value = term;
    input.dispatchEvent(new Event('input'));
    return input;
  }

  // ===================================================================
  // Loading
  // ===================================================================

  describe('loading the list', () => {
    // The empty state lives inside the container the list clears, so rendering
    // pages takes it out of the document rather than hiding it in place. It is
    // put back by the branch below.
    it('renders an item per stored page', async () => {
      await openPagesList();

      expect(pageItems()).toHaveLength(2);
      expect(document.getElementById('no-pages')).toBeNull();
    });

    it('shows the empty state when the background reports no pages', async () => {
      respondToBackground(() => ({ success: true, pages: [] }));
      await openPagesList();

      expect(pageItems()).toHaveLength(0);
      expect(document.getElementById('no-pages').style.display).toBe('block');
    });

    it('falls back to the empty state when the background fails', async () => {
      respondToBackground(() => ({ success: false, error: 'storage unavailable' }));
      await openPagesList();

      expect(pageItems()).toHaveLength(0);
      expect(document.getElementById('no-pages').style.display).toBe('block');
    });

    it('shows the page title, url and highlight count', async () => {
      await openPagesList();
      const item = itemFor(NEWER.url);

      expect(item.querySelector('.page-title').textContent).toBe('Newer notes');
      expect(item.querySelector('.page-url').textContent).toBe(NEWER.url);
      expect(item.querySelector('.page-count').textContent).toBe('highlightCount: 1');
    });

    it('falls back to host and path when a page has no title', async () => {
      respondToBackground(() => ({
        success: true,
        pages: [{ ...NEWER, title: '' }],
      }));
      await openPagesList();

      expect(document.querySelector('.page-title').textContent).toBe('example.com/newer');
    });

    it('reloads when the background asks the list to refresh', async () => {
      await openPagesList();
      const listener = chrome.runtime.onMessage.addListener.mock.calls.at(-1)[0];

      respondToBackground(() => ({ success: true, pages: [NEWER] }));
      listener({ action: 'refreshPagesList' });
      await flush();

      expect(renderedUrls()).toEqual([NEWER.url]);
    });
  });

  // ===================================================================
  // Sorting
  // ===================================================================

  describe('sorting', () => {
    it('lists the most recently updated page first', async () => {
      await openPagesList();

      expect(renderedUrls()).toEqual([NEWER.url, OLDER.url]);
    });

    it('reverses the order when the sort button is pressed', async () => {
      await openPagesList();
      document.getElementById('sort-btn').click();

      expect(renderedUrls()).toEqual([OLDER.url, NEWER.url]);
    });

    it('returns to newest-first on a second press', async () => {
      await openPagesList();
      const sortBtn = document.getElementById('sort-btn');
      sortBtn.click();
      sortBtn.click();

      expect(renderedUrls()).toEqual([NEWER.url, OLDER.url]);
    });
  });

  // ===================================================================
  // Search
  // ===================================================================

  describe('search', () => {
    it('shows only matching sentences first and expands the remaining sentences on request', async () => {
      await openPagesList();
      typeSearch('second');
      let item = itemFor(OLDER.url);
      expect(highlightTextsIn(item)).toEqual(['second sentence']);
      expect(document.getElementById('expand-all-btn').getAttribute('aria-pressed')).toBe('false');
      item.querySelector('.other-highlights-toggle').click();
      expect(highlightTextsIn(item)).toEqual(['second sentence', 'first sentence']);
      item.querySelector('.other-highlights-toggle').click();
      expect(highlightTextsIn(item)).toEqual(['second sentence']);
      document.getElementById('expand-all-btn').click();
      item = itemFor(OLDER.url);
      expect(highlightTextsIn(item)).toEqual(['second sentence', 'first sentence']);
      expect(document.getElementById('expand-all-btn').getAttribute('aria-pressed')).toBe('true');
    });

    it('keeps title-only matches collapsed and counts only matching sentences', async () => {
      chrome.i18n.getMessage.mockImplementation((key, values) => values ? `${key}:${values.join(',')}` : key);
      await openPagesList();
      typeSearch('older');
      expect(isExpanded(itemFor(OLDER.url))).toBe(false);
      expect(itemFor(OLDER.url).querySelector('.title-match-label').textContent).toBe('highlightTitleMatch');
      expect(document.getElementById('search-summary').textContent).toBe('highlightSearchSummary:1,0');
      typeSearch('sentence');
      expect(document.getElementById('search-summary').textContent).toBe('highlightSearchSummary:1,2');
      typeSearch('no such text');
      expect(document.getElementById('search-summary').textContent).toBe('highlightSearchSummary:0,0');
      typeSearch('');
      expect(document.getElementById('search-summary').hidden).toBe(true);
    });

    it('opens a sentence by keyboard and suppresses duplicate clicks while navigating', async () => {
      const tab = { id: 9, url: OLDER.url, status: 'complete' };
      chrome.tabs.query.mockResolvedValue([tab]);
      chrome.tabs.update.mockResolvedValue(tab);
      chrome.tabs.get.mockResolvedValue(tab);
      chrome.tabs.sendMessage.mockImplementation(async (_, message) => message.action === 'getRestoredGroupIds'
        ? { success: true, groupIds: ['a1'] } : { success: true });
      await openPagesList();
      typeSearch('second');
      const item = itemFor(OLDER.url).querySelector('.highlight-main');
      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      item.click();
      await flush();
      expect(chrome.tabs.query).toHaveBeenCalledTimes(1);
      expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(9, { action: 'scrollToHighlight', groupId: 'a1' });
      expect(document.getElementById('navigation-status').textContent).toBe('highlightNavigationSuccess');
      expect(item.hasAttribute('aria-busy')).toBe(false);
    });

    it('does not navigate when the user selects text inside a sentence', async () => {
      await openPagesList();
      typeSearch('second');
      const item = itemFor(OLDER.url).querySelector('.highlight-main');
      const range = document.createRange();
      range.selectNodeContents(item.querySelector('.highlight-text'));
      window.getSelection().addRange(range);
      item.click();
      expect(chrome.tabs.query).not.toHaveBeenCalled();
      window.getSelection().removeAllRanges();
    });

    it('keeps only pages whose title matches', async () => {
      await openPagesList();
      typeSearch('older');

      expect(renderedUrls()).toEqual([OLDER.url]);
    });

    it('matches on highlight text as well as title', async () => {
      await openPagesList();
      typeSearch('quotable');

      expect(renderedUrls()).toEqual([NEWER.url]);
    });

    it('marks the matching run inside the title', async () => {
      await openPagesList();
      typeSearch('notes');

      const marks = [...document.querySelectorAll('.page-title mark.search-match')];
      expect(marks.map(mark => mark.textContent)).toEqual(['notes']);
    });

    it('expands matching pages so the matched highlight is visible', async () => {
      await openPagesList();
      typeSearch('quotable');

      const item = itemFor(NEWER.url);
      expect(isExpanded(item)).toBe(true);
      expect(highlightTextsIn(item)).toEqual(['a quotable line']);
    });

    it('restores the full list when the term is cleared', async () => {
      await openPagesList();
      typeSearch('older');
      typeSearch('');

      expect(renderedUrls()).toEqual([NEWER.url, OLDER.url]);
    });

    it('clears the term on Escape', async () => {
      await openPagesList();
      const input = typeSearch('older');

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      expect(input.value).toBe('');
      expect(renderedUrls()).toEqual([NEWER.url, OLDER.url]);
    });
  });

  // ===================================================================
  // Details
  // ===================================================================

  describe('page details', () => {
    it('starts collapsed and opens on the details button', async () => {
      await openPagesList();
      const item = itemFor(OLDER.url);

      expect(isExpanded(item)).toBe(false);
      item.querySelector('.btn-details').click();

      expect(isExpanded(item)).toBe(true);
    });

    it('orders highlights by their position on the page', async () => {
      await openPagesList();
      const item = itemFor(OLDER.url);
      item.querySelector('.btn-details').click();

      expect(highlightTextsIn(item)).toEqual(['first sentence', 'second sentence']);
    });

    it('says so when an entry has no highlights left', async () => {
      respondToBackground(() => ({
        success: true,
        pages: [{ ...NEWER, highlights: [] }],
      }));
      await openPagesList();

      document.querySelector('.btn-details').click();

      expect(highlightTextsIn(pageItems()[0])).toEqual(['noHighlights']);
    });

    it('reports on the details button whether its highlights are shown', async () => {
      await openPagesList();
      const item = itemFor(OLDER.url);
      const details = item.querySelector('.btn-details');

      expect(details.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(details.getAttribute('aria-controls')))
        .toBe(item.querySelector('.page-highlights'));

      details.click();
      expect(details.getAttribute('aria-expanded')).toBe('true');

      details.click();
      expect(details.getAttribute('aria-expanded')).toBe('false');
    });

    it('collapses again on a second press', async () => {
      await openPagesList();
      const item = itemFor(OLDER.url);
      const details = item.querySelector('.btn-details');

      details.click();
      details.click();

      expect(isExpanded(item)).toBe(false);
    });

    it('expands every page at once, then collapses them', async () => {
      await openPagesList();
      const expandAll = document.getElementById('expand-all-btn');

      expandAll.click();
      expect(pageItems().every(isExpanded)).toBe(true);
      expect(expandAll.getAttribute('aria-pressed')).toBe('true');

      expandAll.click();
      expect(pageItems().some(isExpanded)).toBe(false);
      expect(expandAll.getAttribute('aria-pressed')).toBe('false');
    });

    it('disables expand-all when there is nothing to expand', async () => {
      respondToBackground(() => ({ success: true, pages: [] }));
      await openPagesList();

      expect(document.getElementById('expand-all-btn').disabled).toBe(true);
    });
  });

  // ===================================================================
  // Opening and deleting
  // ===================================================================

  describe('page actions', () => {
    it('opens the page in a new tab', async () => {
      await openPagesList();
      itemFor(NEWER.url).querySelector('.btn-view').click();

      expect(chrome.tabs.create).toHaveBeenCalledWith({ url: NEWER.url });
    });

    it('copies every sentence on a page in document order even during a search', async () => {
      await openPagesList();
      typeSearch('second');

      const item = itemFor(OLDER.url);
      const pageCopy = item.querySelector('.copy-page-btn');
      expect(pageCopy.closest('.page-title-row')).not.toBeNull();
      expect(pageCopy.textContent).toBe('');
      expect(pageCopy.title).toBe('copyPageHighlightsLabel');
      expect(item.querySelector('.copy-highlight-btn')).toBeNull();
      pageCopy.click();
      await flush();

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        '## [Older article](https://example.com/older)\n\n> first sentence\n\n> second sentence',
      );
      expect(document.getElementById('copy-status').textContent).toBe('copyPageHighlightsSuccess');
    });

    it('copies only matching sentences from search results', async () => {
      await openPagesList();
      typeSearch('first');

      const copyResults = document.getElementById('copy-search-results-btn');
      expect(copyResults.hidden).toBe(false);
      expect(copyResults.textContent).toBe('');
      expect(copyResults.title).toBe('copySearchResultsLabel');
      expect(copyResults.innerHTML).toBe(itemFor(OLDER.url).querySelector('.copy-page-btn').innerHTML);
      copyResults.click();
      await flush();

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        '## [Older article](https://example.com/older)\n\n> first sentence',
      );
      typeSearch('');
      expect(copyResults.hidden).toBe(true);
    });

    it('reports a clipboard failure without changing the stored list', async () => {
      navigator.clipboard.writeText.mockRejectedValue(new Error('denied'));
      document.execCommand = jest.fn(() => false);
      await openPagesList();

      itemFor(NEWER.url).querySelector('.copy-page-btn').click();
      await flush();

      expect(alertText()).toBe('copyHighlightsFailed');
      expect(pageItems()).toHaveLength(2);
      expect(chrome.storage.local.set).not.toHaveBeenCalled();
    });

    it('clears one page after the confirmation is accepted', async () => {
      await openPagesList();
      itemFor(OLDER.url).querySelector('.btn-delete').click();
      await confirmModal(true);

      expect(backgroundMessages('clearAllHighlights')).toHaveLength(1);
      expect(backgroundMessages('clearAllHighlights')[0][0]).toMatchObject({ url: OLDER.url });
    });

    it('leaves the page alone when the confirmation is cancelled', async () => {
      await openPagesList();
      itemFor(OLDER.url).querySelector('.btn-delete').click();
      await confirmModal(false);

      expect(backgroundMessages('clearAllHighlights')).toHaveLength(0);
    });

    it('empties the list once every page is deleted', async () => {
      await openPagesList();
      document.getElementById('delete-all-btn').click();
      await confirmModal(true);

      expect(backgroundMessages('deleteAllHighlightedPages')).toHaveLength(1);
      expect(pageItems()).toHaveLength(0);
      expect(document.getElementById('no-pages').style.display).toBe('block');
    });

    it('deletes nothing when the delete-all confirmation is cancelled', async () => {
      await openPagesList();
      document.getElementById('delete-all-btn').click();
      await confirmModal(false);

      expect(backgroundMessages('deleteAllHighlightedPages')).toHaveLength(0);
      expect(pageItems()).toHaveLength(2);
    });

    it('reloads the list when deleting everything fails', async () => {
      await openPagesList();
      respondToBackground(message => (
        message.action === 'deleteAllHighlightedPages'
          ? { success: false }
          : { success: true, pages: [NEWER] }
      ));

      document.getElementById('delete-all-btn').click();
      await confirmModal(true);

      expect(renderedUrls()).toEqual([NEWER.url]);
    });

    it('drops the search term when the list is refreshed', async () => {
      await openPagesList();
      typeSearch('older');
      expect(renderedUrls()).toEqual([OLDER.url]);

      document.getElementById('refresh-btn').click();
      await flush();

      expect(document.getElementById('search-input').value).toBe('');
      expect(renderedUrls()).toEqual([NEWER.url, OLDER.url]);
    });
  });

  // ===================================================================
  // Favicons
  // ===================================================================

  describe('favicons', () => {
    async function faviconFor(url) {
      respondToBackground(() => ({ success: true, pages: [{ ...NEWER, url }] }));
      await openPagesList();
      return document.querySelector('.page-favicon');
    }

    it('asks the favicon service for a web page, by host only', async () => {
      const favicon = await faviconFor('https://example.com/a/deep/path?q=secret');

      expect(favicon.src).toContain('https://www.google.com/s2/favicons');
      expect(favicon.src).toContain(encodeURIComponent('example.com'));
      expect(favicon.src).not.toContain('secret');
    });

    it('uses a local icon for a file url, with no outbound request', async () => {
      const favicon = await faviconFor('file:///home/reader/notes.html');

      expect(favicon.src.startsWith('data:image/svg+xml')).toBe(true);
    });

    it('falls back to a generic icon when the url will not parse', async () => {
      const favicon = await faviconFor('not-a-url');

      expect(favicon.src.startsWith('data:image/svg+xml')).toBe(true);
    });

    it('swaps in the fallback when the remote icon fails to load', async () => {
      const favicon = await faviconFor('https://example.com/article');
      const remoteSrc = favicon.src;

      favicon.dispatchEvent(new Event('error'));

      expect(favicon.src).not.toBe(remoteSrc);
      expect(favicon.src.startsWith('data:image/svg+xml')).toBe(true);
    });
  });

  // ===================================================================
  // Import and export
  // ===================================================================

  describe('import', () => {
    // The input's `files` is read-only, so the test puts the picked file there
    // the way the file dialog would before announcing the change.
    async function importFile(contents, name = 'highlights.json', type = 'application/json') {
      const input = document.getElementById('import-file');
      const file = new File([contents], name, { type });
      Object.defineProperty(input, 'files', { value: [file], configurable: true });

      input.dispatchEvent(new Event('change'));
      await settled();
    }

    function importJson(payload) {
      return importFile(JSON.stringify(payload));
    }

    // Every import path ends either at a modal - a warning, or the overwrite
    // question - or at the import request itself.
    function settled() {
      return waitFor(
        () => alertText() !== null || importRequests().length > 0,
        'the import to reach a modal or the background',
      );
    }

    // The page hands the write to the background; it never writes storage
    // itself, which would skip the tombstones, storage.sync and the open tabs.
    function importRequests() {
      return chrome.runtime.sendMessage.mock.calls
        .map(([message]) => message)
        .filter(message => message.action === 'importPages');
    }

    function importedUrls() {
      return importRequests()[0].pages.map(page => page.url);
    }

    function importablePage(url) {
      return {
        url,
        title: 'Imported',
        lastUpdated: '2026-05-01T00:00:00.000Z',
        highlights: [
          {
            groupId: 'i1',
            color: '#ffd54f',
            text: 'imported text',
            spans: [{ text: 'imported text', position: 1, spanId: 's1' }],
          },
        ],
      };
    }

    it('hands the imported pages to the background and reports success', async () => {
      await openPagesList();
      await importJson({ pages: [importablePage('https://example.com/imported')] });
      await waitFor(() => alertText() !== null, 'the import to report');

      expect(importRequests()).toHaveLength(1);
      expect(importRequests()[0].pages).toEqual([
        expect.objectContaining({ url: 'https://example.com/imported', title: 'Imported' }),
      ]);
      expect(chrome.storage.local.set).not.toHaveBeenCalled();
      expect(alertText()).toBe('importSuccess');
    });

    it('reports the failure when the background could not write the import', async () => {
      respondToBackground(message => (message.action === 'importPages'
        ? { success: false, error: 'quota' }
        : { success: true, pages: [OLDER, NEWER] }));
      await openPagesList();
      await importJson({ pages: [importablePage('https://example.com/imported')] });
      await waitFor(() => alertText() !== null, 'the import to report');

      expect(alertText()).toBe('importError');
    });

    it('turns away a Markdown export as any other file that is not a JSON backup', async () => {
      await openPagesList();
      await importFile('# Marks highlights\n\n## [Page](https://example.com/)\n\n> quote\n',
        'marks-highlights-2026-12-17.md', '');

      expect(alertText()).toBe('importInvalidFormat');
      expect(importRequests()).toHaveLength(0);
    });

    it('rejects a file that is not an export at all', async () => {
      await openPagesList();
      await importJson({ notPages: true });

      expect(alertText()).toBe('importInvalidFormat');
      expect(importRequests()).toHaveLength(0);
    });

    it('skips pages whose url is not safe to open', async () => {
      await openPagesList();
      await importJson({
        pages: [
          importablePage('javascript:alert(1)'),
          importablePage('https://example.com/safe'),
        ],
      });

      expect(alertText()).toBe('importUnsafeUrlSkipped');
      await dismissAlert();
      await waitFor(() => importRequests().length > 0, 'the safe page to be imported');

      expect(importedUrls()).toEqual(['https://example.com/safe']);
    });

    it('imports nothing when every url is unsafe', async () => {
      await openPagesList();
      await importJson({ pages: [importablePage('javascript:alert(1)')] });

      expect(alertText()).toBe('importUnsafeUrlSkipped');
      await dismissAlert();

      expect(alertText()).toBe('importAllUnsafeUrl');
      expect(importRequests()).toHaveLength(0);
    });

    it('replaces existing highlights only after the overwrite is confirmed', async () => {
      await openPagesList();
      await importJson({ pages: [importablePage(OLDER.url)] });
      await confirmModal(true);
      await waitFor(() => importRequests().length > 0, 'the import to be sent');

      expect(importedUrls()).toEqual([OLDER.url]);
    });

    it('writes nothing when the overwrite is declined', async () => {
      await openPagesList();
      await importJson({ pages: [importablePage(OLDER.url)] });
      await confirmModal(false);

      expect(importRequests()).toHaveLength(0);
    });

    it('reports a file that is not valid json', async () => {
      await openPagesList();
      await importFile('{ not json');

      expect(alertText()).toBe('importInvalidFormat');
    });
  });

  describe('export', () => {
    let objectUrls;
    let savedUrlMethods;

    // jsdom implements neither of these, so the download path needs them stood up.
    beforeEach(() => {
      objectUrls = [];
      savedUrlMethods = {
        create: URL.createObjectURL,
        revoke: URL.revokeObjectURL,
      };
      URL.createObjectURL = jest.fn(blob => {
        objectUrls.push(blob);
        return 'blob:highlights';
      });
      URL.revokeObjectURL = jest.fn();
    });

    afterEach(() => {
      URL.createObjectURL = savedUrlMethods.create;
      URL.revokeObjectURL = savedUrlMethods.revoke;
      jest.restoreAllMocks();
    });

    it('offers the stored pages as a download', async () => {
      await openPagesList();
      const clicked = [];
      jest.spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(function () { clicked.push(this.download); });

      document.getElementById('export-all-btn').click();
      await flush();

      expect(objectUrls).toHaveLength(1);
      expect(clicked[0]).toMatch(/^all-highlights-\d+\.json$/);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:highlights');
    });

    it('says there is nothing to export when the list is empty', async () => {
      respondToBackground(() => ({ success: true, pages: [] }));
      await openPagesList();

      document.getElementById('export-all-btn').click();
      await flush();

      expect(alertText()).toBe('noHighlightsToExport');
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it('closes the overflow menu it was launched from', async () => {
      await openPagesList();
      jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      document.getElementById('more-menu-btn').click();
      document.getElementById('export-all-btn').click();
      await flush();

      expect(document.getElementById('more-menu').hidden).toBe(true);
    });

    describe('as Markdown', () => {
      function readBlob(blob) {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsText(blob);
        });
      }

      function captureDownloads() {
        const names = [];
        jest.spyOn(HTMLAnchorElement.prototype, 'click')
          .mockImplementation(function () { names.push(this.download); });
        return names;
      }

      const NEWER_SECTION = '## [Newer notes](https://example.com/newer)\n\n> a quotable line';
      const OLDER_SECTION = '## [Older article](https://example.com/older)\n\n> first sentence\n\n> second sentence';

      it('downloads every page as one dated file, in the order the list shows', async () => {
        await openPagesList();
        const names = captureDownloads();

        document.getElementById('more-menu-btn').click();
        document.getElementById('export-markdown-btn').click();
        await flush();

        expect(document.getElementById('more-menu').hidden).toBe(true);
        expect(names).toHaveLength(1);
        expect(names[0]).toMatch(/^marks-highlights-\d{4}-\d{2}-\d{2}\.md$/);
        expect(objectUrls[0].type).toBe('text/markdown;charset=utf-8');
        const markdown = await readBlob(objectUrls[0]);
        expect(markdown).toMatch(/^# markdownExportTitle\n\nmarkdownExportedOn\n\n/);
        expect(markdown).toContain(`${NEWER_SECTION}\n\n---\n\n${OLDER_SECTION}\n`);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:highlights');
        expect(backgroundMessages('getAllHighlightedPages')).toHaveLength(1);
      });

      it('follows the sort order and ignores the search term', async () => {
        await openPagesList();
        const names = captureDownloads();
        typeSearch('quotable');
        document.getElementById('sort-btn').click();

        document.getElementById('export-markdown-btn').click();
        await flush();

        expect(names).toHaveLength(1);
        const markdown = await readBlob(objectUrls[0]);
        expect(markdown.indexOf(OLDER_SECTION)).toBeGreaterThan(0);
        expect(markdown.indexOf(OLDER_SECTION)).toBeLessThan(markdown.indexOf(NEWER_SECTION));
      });

      it('says there is nothing to export when no page has text', async () => {
        respondToBackground(() => ({ success: true, pages: [] }));
        await openPagesList();

        document.getElementById('export-markdown-btn').click();
        await flush();

        expect(alertText()).toBe('noHighlightsToExport');
        expect(URL.createObjectURL).not.toHaveBeenCalled();
      });
    });
  });

  // ===================================================================
  // Firefox for Android: share instead of copy and download
  // ===================================================================

  describe('on a phone with a share sheet', () => {
    let objectUrls;
    let savedUrlMethods;

    function onAndroid(share = jest.fn().mockResolvedValue(undefined)) {
      chrome.runtime.getPlatformInfo.mockImplementation(() => Promise.resolve({ os: 'android' }));
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      return share;
    }

    beforeEach(() => {
      objectUrls = [];
      savedUrlMethods = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
      URL.createObjectURL = jest.fn(blob => {
        objectUrls.push(blob);
        return 'blob:highlights';
      });
      URL.revokeObjectURL = jest.fn();
    });

    afterEach(() => {
      delete navigator.share;
      delete navigator.canShare;
      URL.createObjectURL = savedUrlMethods.create;
      URL.revokeObjectURL = savedUrlMethods.revoke;
      jest.restoreAllMocks();
    });

    it('labels the copy buttons and the Markdown export as sharing', async () => {
      onAndroid();
      await openPagesList();
      typeSearch('first');

      expect(itemFor(OLDER.url).querySelector('.copy-page-btn').title).toBe('sharePageHighlightsLabel');
      expect(document.getElementById('copy-search-results-btn').title).toBe('shareSearchResultsLabel');
      const exportMarkdown = document.getElementById('export-markdown-btn');
      expect(exportMarkdown.textContent.trim()).toBe('shareMarkdown');
      expect(exportMarkdown.title).toBe('shareMarkdownTooltip');
      expect(document.getElementById('export-all-btn').textContent.trim()).toBe('exportAll');
    });

    it('keeps copying on a desktop browser that also has a share sheet', async () => {
      Object.defineProperty(navigator, 'share', { value: jest.fn(), configurable: true });
      await openPagesList();

      itemFor(NEWER.url).querySelector('.copy-page-btn').click();
      await flush();

      expect(itemFor(NEWER.url).querySelector('.copy-page-btn').title).toBe('copyPageHighlightsLabel');
      expect(navigator.share).not.toHaveBeenCalled();
      expect(navigator.clipboard.writeText).toHaveBeenCalled();
    });

    it('shares a page instead of copying it, with no copied message', async () => {
      const share = onAndroid();
      await openPagesList();

      itemFor(OLDER.url).querySelector('.copy-page-btn').click();
      await flush();

      expect(share).toHaveBeenCalledWith({
        title: 'Older article',
        text: '## [Older article](https://example.com/older)\n\n> first sentence\n\n> second sentence',
      });
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      expect(document.getElementById('copy-status').textContent).toBe('');
      expect(itemFor(OLDER.url).querySelector('.copy-page-btn').classList.contains('is-copied')).toBe(false);
    });

    it('shares only the matching sentences from search results', async () => {
      const share = onAndroid();
      await openPagesList();
      typeSearch('first');

      document.getElementById('copy-search-results-btn').click();
      await flush();

      expect(share).toHaveBeenCalledWith({
        text: '## [Older article](https://example.com/older)\n\n> first sentence',
      });
    });

    it('does nothing more when the share sheet is closed', async () => {
      onAndroid(jest.fn().mockRejectedValue(new DOMException('dismissed', 'AbortError')));
      await openPagesList();

      itemFor(OLDER.url).querySelector('.copy-page-btn').click();
      await flush();

      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      expect(alertText()).toBeNull();
    });

    it('offers a copy button when the share fails', async () => {
      onAndroid(jest.fn().mockRejectedValue(new DOMException('no activation', 'NotAllowedError')));
      await openPagesList();

      itemFor(OLDER.url).querySelector('.copy-page-btn').click();
      await flush();

      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      expect(alertText()).toBe('shareFailedCopyPrompt');
      expect(document.querySelector('.modal-confirm').textContent).toBe('copyHighlightsAction');

      await confirmModal(true);

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        '## [Older article](https://example.com/older)\n\n> first sentence\n\n> second sentence',
      );
      expect(document.getElementById('copy-status').textContent).toBe('copyPageHighlightsSuccess');
    });

    it('copies nothing when the copy offer after a failed share is declined', async () => {
      onAndroid(jest.fn().mockRejectedValue(new TypeError('share failed')));
      await openPagesList();

      itemFor(OLDER.url).querySelector('.copy-page-btn').click();
      await confirmModal(false);

      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      expect(document.getElementById('copy-status').textContent).toBe('');
    });

    it('copies straight away when the text is too long to share', async () => {
      const share = onAndroid();
      await openPagesList();
      Object.defineProperty(navigator, 'canShare', { value: jest.fn().mockReturnValue(false), configurable: true });

      itemFor(OLDER.url).querySelector('.copy-page-btn').click();
      await flush();

      expect(share).not.toHaveBeenCalled();
      expect(alertText()).toBeNull();
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    });

    it('shares the Markdown export as text without asking the background again', async () => {
      const share = onAndroid();
      await openPagesList();
      jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      document.getElementById('export-markdown-btn').click();
      await flush();

      expect(share).toHaveBeenCalledTimes(1);
      const { title, text } = share.mock.calls[0][0];
      expect(title).toBe('markdownExportTitle');
      expect(text).toMatch(/^# markdownExportTitle\n\nmarkdownExportedOn\n\n## \[Newer notes\]/);
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(backgroundMessages('getAllHighlightedPages')).toHaveLength(1);
    });

    it('downloads the Markdown file when the share fails', async () => {
      onAndroid(jest.fn().mockRejectedValue(new TypeError('share failed')));
      await openPagesList();
      const names = [];
      jest.spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(function () { names.push(this.download); });

      document.getElementById('export-markdown-btn').click();
      await flush();

      expect(names).toEqual([expect.stringMatching(/^marks-highlights-.*\.md$/)]);
    });

    it('still downloads the JSON backup as a file', async () => {
      const share = onAndroid();
      await openPagesList();
      const names = [];
      jest.spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(function () { names.push(this.download); });

      document.getElementById('export-all-btn').click();
      await flush();

      expect(share).not.toHaveBeenCalled();
      expect(names).toEqual([expect.stringMatching(/^all-highlights-\d+\.json$/)]);
    });
  });

  // ===================================================================
  // A background that never answers
  // ===================================================================

  describe('when the background does not answer', () => {
    it('shows the empty state instead of hanging on load', async () => {
      backgroundIsAway();
      await openPagesList();

      expect(pageItems()).toHaveLength(0);
      expect(document.getElementById('no-pages').style.display).toBe('block');
    });

    it('reports the failure when exporting', async () => {
      await openPagesList();
      backgroundIsAway();

      document.getElementById('export-all-btn').click();
      await flush();

      expect(alertText()).toBe('exportError');
    });

    it('refreshes the list when deleting everything gets no answer', async () => {
      await openPagesList();
      backgroundIsAway();

      document.getElementById('delete-all-btn').click();
      await confirmModal(true);

      expect(pageItems()).toHaveLength(0);
    });

    it('leaves the list alone when deleting one page gets no answer', async () => {
      await openPagesList();
      backgroundIsAway();

      itemFor(OLDER.url).querySelector('.btn-delete').click();
      await confirmModal(true);

      expect(renderedUrls()).toEqual([NEWER.url, OLDER.url]);
    });

    it('reports the failure when an import cannot check what is already stored', async () => {
      await openPagesList();
      const input = document.getElementById('import-file');
      const payload = {
        pages: [{
          url: 'https://example.com/imported',
          title: 'Imported',
          lastUpdated: '2026-05-01T00:00:00.000Z',
          highlights: [{
            groupId: 'i1',
            color: '#ffd54f',
            text: 'imported text',
            spans: [{ text: 'imported text', position: 1, spanId: 's1' }],
          }],
        }],
      };
      const file = new File([JSON.stringify(payload)], 'highlights.json', {
        type: 'application/json',
      });
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      backgroundIsAway();

      input.dispatchEvent(new Event('change'));
      await waitFor(() => alertText() !== null, 'the import to report something');

      expect(alertText()).toBe('importError');
      expect(chrome.storage.local.set).not.toHaveBeenCalled();
    });
  });

  // ===================================================================
  // Overflow menu
  // ===================================================================

  describe('the more menu', () => {
    it('opens on its button and closes on Escape', async () => {
      await openPagesList();
      const button = document.getElementById('more-menu-btn');
      const menu = document.getElementById('more-menu');

      button.click();
      expect(menu.hidden).toBe(false);
      expect(button.getAttribute('aria-expanded')).toBe('true');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      expect(menu.hidden).toBe(true);
      expect(button.getAttribute('aria-expanded')).toBe('false');
    });

    function menuItems() {
      return [...document.querySelectorAll('#more-menu .menu-item:not([hidden])')];
    }

    function press(target, key) {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    }

    it('keeps its items out of the Tab order', async () => {
      await openPagesList();

      expect(menuItems().map(item => item.id)).toEqual(['export-markdown-btn', 'export-all-btn', 'import-btn']);
      expect(menuItems().map(item => item.tabIndex)).toEqual([-1, -1, -1]);
    });

    it('moves focus to the first item when opened from the keyboard', async () => {
      await openPagesList();
      const button = document.getElementById('more-menu-btn');

      // A keyboard press on a button fires click with detail 0.
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));

      expect(document.activeElement).toBe(menuItems()[0]);
    });

    it('leaves focus alone when opened with the mouse', async () => {
      await openPagesList();
      const button = document.getElementById('more-menu-btn');
      button.focus();

      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));

      expect(document.getElementById('more-menu').hidden).toBe(false);
      expect(document.activeElement).toBe(button);
    });

    it('opens on ArrowDown and ArrowUp at the first and last item', async () => {
      await openPagesList();
      const button = document.getElementById('more-menu-btn');

      press(button, 'ArrowDown');
      expect(document.activeElement).toBe(menuItems()[0]);

      press(document.activeElement, 'Escape');
      press(button, 'ArrowUp');
      expect(document.activeElement).toBe(menuItems()[2]);
    });

    it('moves between items with the arrow, Home and End keys, wrapping at the ends', async () => {
      await openPagesList();
      press(document.getElementById('more-menu-btn'), 'ArrowDown');
      const [first, middle, last] = menuItems();

      press(document.activeElement, 'ArrowDown');
      expect(document.activeElement).toBe(middle);
      press(document.activeElement, 'ArrowDown');
      expect(document.activeElement).toBe(last);
      press(document.activeElement, 'ArrowDown');
      expect(document.activeElement).toBe(first);
      press(document.activeElement, 'ArrowUp');
      expect(document.activeElement).toBe(last);
      press(document.activeElement, 'Home');
      expect(document.activeElement).toBe(first);
      press(document.activeElement, 'End');
      expect(document.activeElement).toBe(last);
    });

    it('closes when Tab leaves it', async () => {
      await openPagesList();
      document.getElementById('more-menu-btn').click();
      expect(document.getElementById('more-menu').hidden).toBe(false);

      press(document.activeElement, 'Tab');
      // The menu hides on the next task, once the browser has moved focus.
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(document.getElementById('more-menu').hidden).toBe(true);
      expect(document.getElementById('more-menu-btn').getAttribute('aria-expanded')).toBe('false');
    });

    it('gives focus back to its button when an item closes it', async () => {
      await openPagesList();
      press(document.getElementById('more-menu-btn'), 'ArrowUp');

      // Import: it only opens the file chooser, which jsdom ignores.
      menuItems()[2].click();

      expect(document.getElementById('more-menu').hidden).toBe(true);
      expect(document.activeElement).toBe(document.getElementById('more-menu-btn'));
    });

    it('closes when a click lands outside it', async () => {
      await openPagesList();
      const button = document.getElementById('more-menu-btn');
      const menu = document.getElementById('more-menu');

      button.click();
      expect(menu.hidden).toBe(false);

      document.body.click();

      expect(menu.hidden).toBe(true);
    });
  });

  // ===================================================================
  // By site
  // ===================================================================

  describe('the toolbar on touch', () => {
    const TOOLBAR_ICONS = ['sort-btn', 'view-mode-btn', 'expand-all-btn', 'refresh-btn', 'delete-all-btn'];
    const byId = id => document.getElementById(id);

    function mediaQueries(coarse) {
      const listeners = [];
      const query = {
        matches: coarse,
        addEventListener: (type, listener) => listeners.push(listener),
        removeEventListener: jest.fn(),
      };
      window.matchMedia.mockImplementation(text => (text === '(pointer: coarse)' ? query : {
        matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn(),
      }));
      return { change(matches) { query.matches = matches; listeners.forEach(listener => listener()); } };
    }

    afterEach(() => mediaQueries(false));

    function titles() {
      return [...document.querySelectorAll('.page-title')].map(title => title.textContent);
    }

    function pick(id) {
      byId('more-menu-btn').click();
      byId(id).click();
    }

    it('keeps the icons in the toolbar when the pointer is a mouse', async () => {
      mediaQueries(false);
      await openPagesList();

      expect(TOOLBAR_ICONS.every(id => !byId(id).hidden)).toBe(true);
      expect([...document.querySelectorAll('.touch-menu-item')].every(item => item.hidden)).toBe(true);
    });

    it('moves the icons into the menu, each with its name', async () => {
      mediaQueries(true);
      await openPagesList();

      expect(TOOLBAR_ICONS.every(id => byId(id).hidden)).toBe(true);
      const names = [...document.querySelectorAll('#more-menu .menu-item:not([hidden]) span')]
        .map(label => label.textContent);
      expect(names).toEqual([
        'sortNewestFirst', 'sortOldestFirst', 'groupBySiteLabel', 'expandAllHighlights', 'refresh',
        'exportMarkdown', 'exportAll', 'importHighlights', 'deleteAllPages',
      ]);
    });

    it('follows a change of pointer while the page is open', async () => {
      const media = mediaQueries(true);
      await openPagesList();

      media.change(false);

      expect(byId('sort-btn').hidden).toBe(false);
      expect(byId('menu-refresh').hidden).toBe(true);
    });

    it('sorts by the order picked, checks it, and closes the menu', async () => {
      mediaQueries(true);
      await openPagesList();
      expect(byId('menu-sort-newest').getAttribute('aria-checked')).toBe('true');

      pick('menu-sort-oldest');

      expect(titles()).toEqual(['Older article', 'Newer notes']);
      expect(byId('menu-sort-oldest').getAttribute('aria-checked')).toBe('true');
      expect(byId('menu-sort-newest').getAttribute('aria-checked')).toBe('false');
      expect(byId('more-menu').hidden).toBe(true);

      pick('menu-sort-oldest');
      expect(titles()).toEqual(['Older article', 'Newer notes']);
    });

    it('groups by site and shows it with a check', async () => {
      mediaQueries(true);
      await openPagesList();

      pick('menu-view-mode');

      expect(document.querySelectorAll('.site-item')).toHaveLength(1);
      expect(byId('menu-view-mode').getAttribute('aria-checked')).toBe('true');
    });

    it('expands every page, then offers to collapse them', async () => {
      mediaQueries(true);
      await openPagesList();

      pick('menu-expand-all');

      expect([...document.querySelectorAll('.page-highlights')].every(el => el.style.display === 'block')).toBe(true);
      expect(byId('menu-expand-all').textContent.trim()).toBe('collapseAllHighlights');
    });

    it('asks before deleting every page', async () => {
      mediaQueries(true);
      await openPagesList();

      pick('menu-delete-all');
      await flush();

      expect(document.querySelector('.custom-modal')).not.toBeNull();
      expect(chrome.runtime.sendMessage.mock.calls
        .some(([message]) => message.action === 'deleteAllHighlightedPages')).toBe(false);
    });
  });

  describe('by site', () => {
    const WWW = {
      url: 'https://www.example.com/www',
      title: 'Www page',
      lastUpdated: '2026-02-01T00:00:00.000Z',
      highlightCount: 1,
      highlights: [{ groupId: 'd1', text: 'www line', color: '#ffd54f', spans: [{ position: 1 }] }],
    };
    const MOBILE = {
      url: 'https://m.blog.test/post',
      title: 'Blog post',
      lastUpdated: '2026-03-01T00:00:00.000Z',
      highlightCount: 1,
      highlights: [{ groupId: 'c1', text: 'blog line', color: '#ffd54f', spans: [{ position: 1 }] }],
    };
    const LOCAL = {
      url: 'file:///home/me/notes.html',
      title: 'Notes',
      lastUpdated: '2025-12-01T00:00:00.000Z',
      highlightCount: 1,
      highlights: [{ groupId: 'e1', text: 'local line', color: '#ffd54f', spans: [{ position: 1 }] }],
    };

    const defaultLocalGet = (keys, callback) => {
      const result = {};
      if (callback) callback(result);
      return Promise.resolve(result);
    };

    function savedView(value) {
      chrome.storage.local.get.mockImplementation((keys, callback) => {
        const result = { pagesListView: value };
        if (callback) callback(result);
        return Promise.resolve(result);
      });
    }

    beforeEach(() => {
      // Show substitutions, so a count or a site name in a message is visible.
      chrome.i18n.getMessage.mockImplementation((key, subs) =>
        (subs ? `${key}:${[].concat(subs).join(',')}` : key));
      respondToBackground(message => (message.action === 'getAllHighlightedPages'
        ? { success: true, pages: [OLDER, NEWER, WWW, MOBILE] }
        : { success: true }));
    });

    afterEach(() => {
      chrome.storage.local.get.mockImplementation(defaultLocalGet);
    });

    function siteItems() {
      return [...document.querySelectorAll('.site-item')];
    }

    function renderedSites() {
      return siteItems().map(item => item.dataset.site);
    }

    function siteFor(site) {
      return siteItems().find(item => item.dataset.site === site);
    }

    function isSiteOpen(site) {
      return siteFor(site).querySelector('.site-toggle').getAttribute('aria-expanded') === 'true';
    }

    function urlsIn(site) {
      return [...siteFor(site).querySelectorAll('.page-item')].map(item => item.dataset.url);
    }

    async function openBySite() {
      await openPagesList();
      document.getElementById('view-mode-btn').click();
      await flush();
    }

    function viewModeButton() {
      return document.getElementById('view-mode-btn');
    }

    it('starts by page, with the group-by-site button in the toolbar and not pressed', async () => {
      await openPagesList();

      const button = viewModeButton();
      expect(button.closest('.action-buttons')).not.toBeNull();
      expect(button.previousElementSibling.id).toBe('sort-btn');
      expect(button.getAttribute('aria-pressed')).toBe('false');
      expect(button.title).toBe('groupBySiteLabel');
      expect(button.getAttribute('aria-label')).toBe('groupBySiteLabel');
      expect(siteItems()).toHaveLength(0);
      expect(renderedUrls()).toEqual([NEWER.url, MOBILE.url, WWW.url, OLDER.url]);
    });

    it('draws one row per site, newest site first, folding www. and m. into the site', async () => {
      await openBySite();

      expect(viewModeButton().getAttribute('aria-pressed')).toBe('true');
      expect(renderedSites()).toEqual(['example.com', 'blog.test']);
      expect(siteFor('example.com').querySelector('.site-title').textContent).toBe('example.com');
      expect(siteFor('example.com').querySelector('.site-count').textContent).toBe('siteGroupCounts:3,4');
      expect(siteFor('blog.test').querySelector('.site-count').textContent).toBe('siteGroupCounts:1,1');
    });

    it('keeps sites closed until opened, then lists their pages newest first', async () => {
      await openBySite();

      expect(pageItems()).toHaveLength(0);
      expect(isSiteOpen('example.com')).toBe(false);

      siteFor('example.com').querySelector('.site-toggle').click();

      expect(isSiteOpen('example.com')).toBe(true);
      expect(urlsIn('example.com')).toEqual([NEWER.url, WWW.url, OLDER.url]);
      expect(siteFor('example.com').querySelector('.site-toggle').getAttribute('aria-label')).toBe('hideSitePages');

      siteFor('example.com').querySelector('.site-title').click();

      expect(isSiteOpen('example.com')).toBe(false);
      expect(pageItems()).toHaveLength(0);
    });

    it('remembers the view on this device and opens in it next time', async () => {
      await openBySite();

      expect(chrome.storage.local.set).toHaveBeenCalledWith({ pagesListView: 'sites' });

      savedView('sites');
      document.body.innerHTML = PAGES_LIST_BODY;
      await openPagesList();

      expect(viewModeButton().getAttribute('aria-pressed')).toBe('true');
      expect(renderedSites()).toEqual(['example.com', 'blog.test']);
    });

    it('treats a stored value it does not know as by page', async () => {
      savedView('bogus');
      await openPagesList();

      expect(siteItems()).toHaveLength(0);
      expect(pageItems()).toHaveLength(4);
    });

    it('shows the view on screen in the button\'s icon', async () => {
      await openPagesList();
      const pageIcon = viewModeButton().querySelector('path').getAttribute('d');

      viewModeButton().click();
      await flush();

      const siteIcon = viewModeButton().querySelector('path').getAttribute('d');
      expect(siteIcon).not.toBe(pageIcon);
      expect(viewModeButton().querySelector('svg').getAttribute('aria-hidden')).toBe('true');
    });

    it('goes back to the page list on a second press', async () => {
      await openBySite();
      viewModeButton().click();
      await flush();

      expect(siteItems()).toHaveLength(0);
      expect(renderedUrls()).toEqual([NEWER.url, MOBILE.url, WWW.url, OLDER.url]);
      expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ pagesListView: 'pages' });
      expect(viewModeButton().getAttribute('aria-pressed')).toBe('false');
    });

    it('follows the sort button for sites and their pages', async () => {
      await openBySite();
      document.getElementById('sort-btn').click();
      siteFor('example.com').querySelector('.site-toggle').click();

      expect(renderedSites()).toEqual(['example.com', 'blog.test']);
      expect(urlsIn('example.com')).toEqual([OLDER.url, WWW.url, NEWER.url]);

      respondToBackground(() => ({ success: true, pages: [NEWER, MOBILE] }));
      document.getElementById('refresh-btn').click();
      await flush();

      // Oldest first, blog.test's only page is older than example.com's.
      expect(renderedSites()).toEqual(['blog.test', 'example.com']);
    });

    it('shows only sites with matching pages during a search, opened', async () => {
      await openBySite();
      typeSearch('www line');

      expect(renderedSites()).toEqual(['example.com']);
      expect(isSiteOpen('example.com')).toBe(true);
      expect(urlsIn('example.com')).toEqual([WWW.url]);
      expect(siteFor('example.com').querySelector('.site-count').textContent).toBe('siteGroupCounts:1,1');
      expect(isExpanded(itemFor(WWW.url))).toBe(true);

      typeSearch('');

      expect(renderedSites()).toEqual(['example.com', 'blog.test']);
      expect(isSiteOpen('example.com')).toBe(false);
    });

    it('keeps a site the user closed closed while the search stays the same', async () => {
      await openBySite();
      typeSearch('line');
      siteFor('blog.test').querySelector('.site-toggle').click();

      const listener = chrome.runtime.onMessage.addListener.mock.calls.at(-1)[0];
      listener({ action: 'refreshPagesList' });
      await flush();

      expect(isSiteOpen('blog.test')).toBe(false);
      expect(isSiteOpen('example.com')).toBe(true);
    });

    it('keeps an opened site open when the list reloads', async () => {
      await openBySite();
      siteFor('blog.test').querySelector('.site-toggle').click();

      const listener = chrome.runtime.onMessage.addListener.mock.calls.at(-1)[0];
      listener({ action: 'refreshPagesList' });
      await flush();

      expect(isSiteOpen('blog.test')).toBe(true);
      expect(isSiteOpen('example.com')).toBe(false);
    });

    it('expands every site and page at once, then closes every site', async () => {
      await openBySite();
      const expandAll = document.getElementById('expand-all-btn');
      expect(expandAll.disabled).toBe(false);

      expandAll.click();
      expect(siteItems().every(item => isSiteOpen(item.dataset.site))).toBe(true);
      expect(pageItems()).toHaveLength(4);
      expect(pageItems().every(isExpanded)).toBe(true);
      expect(expandAll.getAttribute('aria-pressed')).toBe('true');

      expandAll.click();
      expect(siteItems().some(item => isSiteOpen(item.dataset.site))).toBe(false);
      expect(pageItems()).toHaveLength(0);
      expect(expandAll.getAttribute('aria-pressed')).toBe('false');
    });

    it('does not count a closed site as expanded', async () => {
      await openBySite();
      siteFor('blog.test').querySelector('.site-toggle').click();
      itemFor(MOBILE.url).querySelector('.btn-details').click();

      expect(document.getElementById('expand-all-btn').getAttribute('aria-pressed')).toBe('false');
    });

    it('copies every page of a site as Markdown, in list order', async () => {
      await openBySite();
      const copySite = siteFor('example.com').querySelector('.copy-site-btn');
      expect(copySite.title).toBe('copySiteHighlightsLabel');

      copySite.click();
      await flush();

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith([
        '## [Newer notes](https://example.com/newer)\n\n> a quotable line',
        '## [Www page](https://www.example.com/www)\n\n> www line',
        '## [Older article](https://example.com/older)\n\n> first sentence\n\n> second sentence',
      ].join('\n\n---\n\n'));
      expect(document.getElementById('copy-status').textContent).toBe('copySiteHighlightsSuccess:4');
    });

    it('deletes every page of a site after a confirmation that names it', async () => {
      await openBySite();
      siteFor('example.com').querySelector('.btn-delete-site').click();
      await flush();

      expect(alertText()).toBe('confirmDeleteSite:3,example.com');
      await confirmModal(true);
      await flush();

      expect(backgroundMessages('clearAllHighlights').map(([message]) => message.url))
        .toEqual([NEWER.url, WWW.url, OLDER.url]);
      expect(backgroundMessages('clearAllHighlights').every(([message]) => message.notifyRefresh === false))
        .toBe(true);
      // Reloaded once, after the last page.
      expect(backgroundMessages('getAllHighlightedPages')).toHaveLength(2);
    });

    it('deletes nothing when the site confirmation is cancelled', async () => {
      await openBySite();
      siteFor('example.com').querySelector('.btn-delete-site').click();
      await confirmModal(false);

      expect(backgroundMessages('clearAllHighlights')).toHaveLength(0);
    });

    it('deletes only the pages a search shows under the site', async () => {
      await openBySite();
      typeSearch('sentence');
      siteFor('example.com').querySelector('.btn-delete-site').click();
      await flush();

      expect(alertText()).toBe('confirmDeleteSite:1,example.com');
      await confirmModal(true);
      await flush();

      expect(backgroundMessages('clearAllHighlights').map(([message]) => message.url)).toEqual([OLDER.url]);
    });

    it('keeps going through the other pages when one delete fails', async () => {
      respondToBackground(message => {
        if (message.action === 'getAllHighlightedPages') return { success: true, pages: [OLDER, NEWER, WWW, MOBILE] };
        return message.url === NEWER.url ? { success: false } : { success: true };
      });
      await openBySite();
      siteFor('example.com').querySelector('.btn-delete-site').click();
      await confirmModal(true);
      await flush();

      expect(backgroundMessages('clearAllHighlights')).toHaveLength(3);
      expect(backgroundMessages('getAllHighlightedPages')).toHaveLength(2);
    });

    it('puts local files in one group under its own name', async () => {
      respondToBackground(() => ({ success: true, pages: [NEWER, LOCAL] }));
      await openBySite();

      const local = siteItems().find(item => item.dataset.site === 'file:');
      expect(local.querySelector('.site-title').textContent).toBe('siteGroupLocalFiles');
    });

    it('shares a site on a phone, titled with the site name', async () => {
      chrome.runtime.getPlatformInfo.mockImplementation(() => Promise.resolve({ os: 'android' }));
      const share = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      try {
        await openBySite();
        const copySite = siteFor('blog.test').querySelector('.copy-site-btn');
        expect(copySite.title).toBe('shareSiteHighlightsLabel');

        copySite.click();
        await flush();

        expect(share).toHaveBeenCalledWith({
          title: 'blog.test',
          text: '## [Blog post](https://m.blog.test/post)\n\n> blog line',
        });
        expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
      } finally {
        delete navigator.share;
      }
    });
  });
});
