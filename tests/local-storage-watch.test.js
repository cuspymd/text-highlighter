import { jest } from '@jest/globals';
import chrome from '../mocks/chrome.js';
import {
  loadContentScripts,
  respondToBackground,
  respondToStorage,
  resetContentScriptEnvironment,
} from './helpers/content-script.js';

// The content scripts watch two storage.local keys: the last used colour
// (controls.js) and the turned-off sites (content.js). They listen on
// storage.local.onChanged rather than the all-areas storage.onChanged, which
// would also hand every tab each storage.sync write - one per highlight save.
describe('content scripts watch storage.local only', () => {
  async function loadPage() {
    respondToBackground(message => {
      if (message.action === 'getPlatformInfo') return { isMobile: false };
      if (message.action === 'getColors') return { colors: [] };
      if (message.action === 'getHighlights') return { highlights: [] };
      return { success: true };
    });
    respondToStorage({ minimapVisible: false, selectionControlsVisible: true });
    // The scripts share these in the extension; in the harness each one has its
    // own scope, so they meet on the window (as in one-click-highlight.test.js).
    window.currentColors = [];
    window.activeHighlightElement = null;
    window.highlightControlsContainer = null;
    loadContentScripts(['common', 'controls', 'content']);
    await jest.advanceTimersByTimeAsync(600);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    resetContentScriptEnvironment();
    document.body.innerHTML = '<p>The quick brown fox jumps over the lazy dog.</p>';
  });

  afterEach(() => {
    jest.useRealTimers();
    resetContentScriptEnvironment();
  });

  it('registers both watchers on storage.local.onChanged and none on storage.onChanged', async () => {
    await loadPage();

    expect(chrome.storage.local.onChanged.addListener).toHaveBeenCalledTimes(2);
    expect(chrome.storage.onChanged.addListener).not.toHaveBeenCalled();
  });

  describe('without storage.local.onChanged', () => {
    let localOnChanged;

    beforeEach(() => {
      localOnChanged = chrome.storage.local.onChanged;
      delete chrome.storage.local.onChanged;
    });

    afterEach(() => {
      chrome.storage.local.onChanged = localOnChanged;
    });

    it('falls back to storage.onChanged', async () => {
      await loadPage();

      expect(chrome.storage.onChanged.addListener).toHaveBeenCalledTimes(2);
    });
  });
});
