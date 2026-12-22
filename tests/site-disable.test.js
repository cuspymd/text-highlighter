import { jest } from '@jest/globals';
import chrome from '../mocks/chrome.js';
import '../content-scripts/content-core.js';
import {
  loadContentScripts,
  respondToBackground,
  respondToStorage,
  resetContentScriptEnvironment,
} from './helpers/content-script.js';

// Turning Marks off on a site (the popup's switch) stops everything the
// content script draws or adds there, and keeps what is stored. jsdom's page
// is http://localhost/, so the site is "localhost".
describe('Marks turned off on a site', () => {
  const core = window.TextHighlighterCore;
  const OFF_HERE = { localhost: 1000 };
  const OFF_ELSEWHERE = { 'example.com': 1000 };

  let page = null;
  let highlightRequests = 0;
  let storedGroups = [];

  function makeGroup(groupId, exactText) {
    const model = core.buildNormalizedTextModel(document.body);
    const start = model.text.indexOf(exactText);
    if (start === -1) throw new Error(`"${exactText}" not found in page text`);
    const end = start + exactText.length;
    const range = core.normalizedOffsetsToRange(model, start, end);
    const quote = core.buildQuoteSelector(model, range, { prefixLen: 20, suffixLen: 20 });
    return {
      groupId,
      color: '#ffff00',
      text: exactText,
      selectors: { quote, textPosition: { start, end } },
      spans: [{ text: exactText, position: 0 }],
    };
  }

  async function loadWith(disabledSites) {
    respondToBackground(message => {
      if (message.action === 'getColors') return { colors: [] };
      if (message.action === 'getHighlights') {
        highlightRequests += 1;
        return { highlights: storedGroups };
      }
      return { success: true };
    });
    respondToStorage({ minimapVisible: false, disabledSites });
    page = loadContentScripts(['common', 'content']);
    // Past the deferred first restore.
    await jest.advanceTimersByTimeAsync(600);
  }

  // The storage.local.onChanged listener the content script registered. That
  // event passes the changes alone, with no area name.
  function changeDisabledSites(newValue) {
    const listeners = chrome.storage.local.onChanged.addListener.mock.calls.map(([listener]) => listener);
    expect(listeners.length).toBeGreaterThan(0);
    listeners.forEach(listener => listener({ disabledSites: { newValue } }));
  }

  function highlightedGroupIds() {
    return [...new Set([...document.querySelectorAll('.text-highlighter-extension')].map(span => span.dataset.groupId))];
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    resetContentScriptEnvironment();
    document.body.innerHTML = '<p>The quick brown fox jumps over the lazy dog.</p>';
    highlightRequests = 0;
    storedGroups = [makeGroup('g1', 'quick brown fox')];
  });

  afterEach(() => {
    jest.useRealTimers();
    resetContentScriptEnvironment();
  });

  it('restores as usual on a site that is not turned off', async () => {
    await loadWith(OFF_ELSEWHERE);

    expect(highlightRequests).toBe(1);
    expect(highlightedGroupIds()).toEqual(['g1']);
    expect(window.TextHighlighterContentAPI.isSiteDisabled()).toBe(false);
  });

  it('draws nothing and does not ask for the highlights on a turned-off site', async () => {
    await loadWith(OFF_HERE);

    expect(highlightRequests).toBe(0);
    expect(highlightedGroupIds()).toEqual([]);
    expect(window.TextHighlighterContentAPI.isSiteDisabled()).toBe(true);
  });

  it('reports no restore as pending and says why nothing is restored', async () => {
    await loadWith(OFF_HERE);

    const response = await page.sendToContentScript({ action: 'getRestoredGroupIds' });
    expect(response).toEqual(expect.objectContaining({ groupIds: [], pendingRestoreMs: 0, siteDisabled: true }));
  });

  it('refuses the shortcuts and the right-click menu', async () => {
    await loadWith(OFF_HERE);

    const text = document.querySelector('p').firstChild;
    const range = document.createRange();
    range.setStart(text, 4);
    range.setEnd(text, 9);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);

    const response = await page.sendToContentScript({ action: 'highlight', color: '#ffff00' });

    expect(response).toEqual({ success: false, reason: 'site-disabled' });
    expect(highlightedGroupIds()).toEqual([]);
    const saves = chrome.runtime.sendMessage.mock.calls.filter(([message]) => message.action === 'saveHighlights');
    expect(saves).toHaveLength(0);
  });

  it('does not paint a refresh that arrives while the site is off', async () => {
    await loadWith(OFF_HERE);

    await page.sendToContentScript({ action: 'refreshHighlights', highlights: storedGroups });

    expect(highlightedGroupIds()).toEqual([]);
  });

  it('takes the highlights off an open tab when the site is turned off, without touching storage', async () => {
    await loadWith(OFF_ELSEWHERE);
    expect(highlightedGroupIds()).toEqual(['g1']);

    changeDisabledSites({ ...OFF_ELSEWHERE, ...OFF_HERE });

    expect(highlightedGroupIds()).toEqual([]);
    expect(document.body.textContent).toContain('The quick brown fox jumps');
    expect(window.dismissSelectionUi).toHaveBeenCalled();
    const writes = chrome.runtime.sendMessage.mock.calls.filter(([message]) =>
      ['saveHighlights', 'deleteHighlight', 'clearAllHighlights'].includes(message.action));
    expect(writes).toHaveLength(0);
  });

  it('brings the highlights back when the site is turned back on', async () => {
    await loadWith(OFF_HERE);

    changeDisabledSites({});
    await jest.advanceTimersByTimeAsync(0);

    expect(window.TextHighlighterContentAPI.isSiteDisabled()).toBe(false);
    expect(highlightRequests).toBe(1);
    expect(highlightedGroupIds()).toEqual(['g1']);
  });

  it('ignores a change to another site', async () => {
    await loadWith(OFF_ELSEWHERE);

    changeDisabledSites({ ...OFF_ELSEWHERE, 'example.org': 2000 });

    expect(highlightedGroupIds()).toEqual(['g1']);
  });

  // A message can reach a page that has only just loaded before it has read
  // which sites are turned off. Handled then, a refresh painted and a highlight
  // command saved on a turned-off site, and nothing took them back.
  describe('before the turned-off sites have been read', () => {
    let finishRead;

    // Load with the disabled-sites read held open until finishRead is called.
    function loadWithPendingRead() {
      respondToBackground(message => {
        if (message.action === 'getColors') return { colors: [] };
        if (message.action === 'getHighlights') return { highlights: [] };
        return { success: true };
      });
      const read = new Promise(resolve => { finishRead = resolve; });
      chrome.storage.local.get.mockImplementation((keys, callback) => {
        if (typeof callback === 'function') {
          callback({ minimapVisible: false });
          return undefined;
        }
        return keys.includes('disabledSites') ? read : Promise.resolve({});
      });
      page = loadContentScripts(['common', 'content']);
    }

    function selectQuick() {
      const text = document.querySelector('p').firstChild;
      const range = document.createRange();
      range.setStart(text, 4);
      range.setEnd(text, 9);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    }

    function saves() {
      return chrome.runtime.sendMessage.mock.calls.filter(([message]) => message.action === 'saveHighlights');
    }

    it('holds a refresh until the read and then paints nothing on a turned-off site', async () => {
      loadWithPendingRead();
      const answered = page.sendToContentScript({ action: 'refreshHighlights', highlights: storedGroups });
      await jest.advanceTimersByTimeAsync(50);
      expect(highlightedGroupIds()).toEqual([]);

      finishRead({ disabledSites: OFF_HERE });
      await jest.advanceTimersByTimeAsync(600);

      await expect(answered).resolves.toEqual({ success: true });
      expect(highlightedGroupIds()).toEqual([]);
    });

    it('paints a held refresh once the read says the site is on', async () => {
      loadWithPendingRead();
      const answered = page.sendToContentScript({ action: 'refreshHighlights', highlights: storedGroups });
      await jest.advanceTimersByTimeAsync(50);

      finishRead({ disabledSites: OFF_ELSEWHERE });
      await expect(answered).resolves.toEqual({ success: true });

      expect(highlightedGroupIds()).toEqual(['g1']);
    });

    it('refuses a held highlight command on a turned-off site, and saves nothing', async () => {
      loadWithPendingRead();
      selectQuick();
      const answered = page.sendToContentScript({ action: 'highlight', color: '#ffff00' });
      await jest.advanceTimersByTimeAsync(50);
      expect(saves()).toHaveLength(0);

      finishRead({ disabledSites: OFF_HERE });
      await jest.advanceTimersByTimeAsync(600);

      await expect(answered).resolves.toEqual({ success: false, reason: 'site-disabled' });
      expect(saves()).toHaveLength(0);
      expect(highlightedGroupIds()).toEqual([]);
    });

    it('carries out a held highlight command once the read says the site is on', async () => {
      loadWithPendingRead();
      selectQuick();
      const answered = page.sendToContentScript({ action: 'highlight', color: '#ffff00' });
      await jest.advanceTimersByTimeAsync(50);

      finishRead({ disabledSites: OFF_ELSEWHERE });
      await expect(answered).resolves.toEqual({ success: true });

      expect(saves()).toHaveLength(1);
    });

    it('shows no selection icon until the read is in', async () => {
      loadWithPendingRead();
      expect(window.TextHighlighterContentAPI.isSiteDisabled()).toBe(true);

      finishRead({ disabledSites: OFF_ELSEWHERE });
      await jest.advanceTimersByTimeAsync(0);

      expect(window.TextHighlighterContentAPI.isSiteDisabled()).toBe(false);
    });
  });
});
