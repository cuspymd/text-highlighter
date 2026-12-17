import { test as base, chromium } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The extension opens its usage guide on install, and a persistent context is
// a fresh install on every run. The guide arrives as an extra tab and takes the
// active slot, so anything addressing "the active tab" - sendHighlightMessage,
// the popup's own tab lookup - would talk to the guide rather than the page
// under test. Close it the way a user would, before any test starts.
//
// Not finding it is a failure rather than a skip: this is the only place that
// exercises the real install path, so a guide that stopped opening should be
// heard about here.
async function closeOnboardingTab(context, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const guide = context.pages().find(page => page.url().includes('/onboarding.html'));
    if (guide) {
      await guide.close();
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }

  throw new Error(
    'The onboarding guide never opened on install. Tabs: ' +
      context.pages().map(page => page.url()).join(', ')
  );
}

// Now and then Chromium started the unpacked extension without its message
// catalog: every chrome.i18n.getMessage answered "" for the life of that
// browser, in the service worker and in every extension page alike (still empty
// 5 s later), and the pages fell back to the English text written into the
// code. A test that compares the UI with getMessage then failed for a reason
// that has nothing to do with the extension (CI run 49983959109): locally 17 of
// 470 runs of the popup "find again" tests.
//
// With this check - one getMessage asked of the worker right after launch - it
// did not happen once in 720 runs, and no relaunch was needed. Why asking early
// prevents it is not known. If it does happen, the browser is relaunched, as
// one whose service worker never came up is.
async function hasMessageCatalog(background, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const name = await background.evaluate(
        () => (typeof chrome !== 'undefined' && chrome.i18n ? chrome.i18n.getMessage('extensionName') : null)
      );
      if (name) return true;
    } catch {
      // The worker can be suspended between evaluations; ask again.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

export const test = base.extend({
  context: [async ({ }, use) => {
    const pathToExtension = path.join(__dirname, '../');
    const launchOptions = {
      //headless: false,
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${pathToExtension}`,
        `--load-extension=${pathToExtension}`,
      ],
    };
    const maxAttempts = 3;
    let context = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const candidate = await chromium.launchPersistentContext('', launchOptions);
      let background = candidate.serviceWorkers()[0];

      if (!background) {
        try {
          background = await candidate.waitForEvent('serviceworker', { timeout: 15_000 });
        } catch {
          background = candidate.serviceWorkers()[0];
        }
      }

      if (background && await hasMessageCatalog(background)) {
        context = candidate;
        break;
      }

      await candidate.close();
    }

    if (!context) {
      throw new Error(
        `Failed to start the extension with its service worker and message catalog after ${maxAttempts} attempts`
      );
    }

    await closeOnboardingTab(context);

    await use(context);
    await context.close();
  }, { timeout: 70_000 }],
  background: [async ({ context }, use) => {
    let [background] = context.serviceWorkers();
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 30_000 });
    }
    // On Windows, Chrome suspends service workers aggressively. Wait until
    // the chrome APIs are actually available before handing the worker to tests.
    for (let i = 0; i < 50; i++) {
      try {
        const ready = await background.evaluate(
          () => typeof chrome !== 'undefined' && !!chrome.storage
        );
        if (ready) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    await use(background);
  }, { timeout: 40_000 }],
  extensionId: async ({ background }, use) => {
    const extensionId = background.url().split('/')[2];
    await use(extensionId);
  },
});
export const expect = test.expect;

export async function sendHighlightMessage(background, color) {
  await background.evaluate(async (color) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, {
        action: 'highlight',
        color
      });
    } else {
      console.error('Active tab not found to send highlight message.');
    }
  }, color);
}

export async function expectHighlightSpan(spanLocator, { color, text }) {
  await expect(spanLocator).toBeVisible();
  await expect(spanLocator).toHaveCSS('background-color', color);
  if (typeof text === 'string') {
    await expect(spanLocator).toHaveText(text.trim());
  }
}

/**
 * Helper function to select a specific text string within a given element.
 * @param {import('@playwright/test').Locator} locator - The Playwright locator for the element.
 * @param {string} textToSelect - The text string to select within the element.
 */
export async function selectTextInElement(locator, textToSelect) {
  await locator.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let fullText = '';

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const nodeText = node.textContent || '';
      if (nodeText.length > 0) {
        textNodes.push({ node, start: fullText.length, end: fullText.length + nodeText.length });
        fullText += nodeText;
      }
    }

    const startOffset = fullText.indexOf(text);
    if (startOffset === -1) {
      throw new Error(`Text "${text}" not found in element for selection.`);
    }

    const endOffset = startOffset + text.length;
    const startInfo = textNodes.find(info => startOffset >= info.start && startOffset < info.end);
    const endInfo = textNodes.find(info => endOffset > info.start && endOffset <= info.end);

    if (!startInfo || !endInfo) {
      throw new Error(`Unable to map "${text}" to text nodes for selection.`);
    }

    const range = document.createRange();
    range.setStart(startInfo.node, startOffset - startInfo.start);
    range.setEnd(endInfo.node, endOffset - endInfo.start);

    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, textToSelect);
}
