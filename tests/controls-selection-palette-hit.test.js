import { jest } from '@jest/globals';
import chrome from '../mocks/chrome.js';
import {
  loadContentScripts,
  respondToBackground,
  resetContentScriptEnvironment,
} from './helpers/content-script.js';

// The selection bar opens on the pointerdown of the press on the icon, while
// that press is still down. Its stylesheet keeps it out of hit testing until
// the 'visible' class lands on a timer, so a press that lifted inside that gap
// went to the page underneath: the selection collapsed and the bar closed
// (seen on Firefox for Android). The bar has to take presses at once, and the
// lift of the opening press must still not paint.
describe('selection bar right after it opens', () => {
  const api = {
    highlightSelection: jest.fn(),
    removeHighlightByElement: jest.fn(),
    changeHighlightColor: jest.fn(),
    refreshColors: jest.fn(),
  };
  const defaultColors = [
    { color: '#ffff00', nameKey: 'yellow' },
    { color: '#aaffaa', nameKey: 'green' },
  ];

  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  beforeAll(async () => {
    resetContentScriptEnvironment();
    respondToBackground(message => {
      if (message.action === 'getPlatformInfo') return { isMobile: false };
      return {};
    });
    chrome.storage.local.get.mockResolvedValue({ selectionControlsVisible: true });
    chrome.i18n.getMessage.mockImplementation(() => '');

    window.Range.prototype.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20,
    });

    window.currentColors = defaultColors.slice();
    window.TextHighlighterContentAPI = api;

    loadContentScripts(['common', 'controls']);
    await wait(0);
  });

  afterAll(() => {
    resetContentScriptEnvironment();
  });

  async function pressIcon() {
    // Close a bar an earlier test left open: an empty selection takes it down.
    window.getSelection().removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));

    document.body.innerHTML = '<p id="para">sample paragraph</p>';
    const paragraph = document.getElementById('para');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);

    paragraph.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 40 }));
    await wait(20);
    const icon = document.querySelector('.text-highlighter-selection-icon');
    expect(icon).not.toBeNull();
    icon.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 40, clientY: 40 }));
    return document.querySelector('.text-highlighter-selection-controls');
  }

  it('takes presses before its visible class has landed', async () => {
    const bar = await pressIcon();

    expect(bar).not.toBeNull();
    expect(bar.classList.contains('visible')).toBe(false);
    expect(bar.style.pointerEvents).toBe('auto');
  });

  it('does not paint with the lift of the press that opened it', async () => {
    api.highlightSelection.mockClear();
    const bar = await pressIcon();

    bar.querySelector('.color-button').click();

    expect(api.highlightSelection).not.toHaveBeenCalled();
    expect(document.querySelector('.text-highlighter-selection-controls')).toBe(bar);
  });

  // What a reporter's tablet logged (#165): pointerdown on the icon opens the
  // bar, and the mouse events of that same tap arrive on a colour button
  // 309-451 ms after it, with no pointerdown of their own.
  describe('when the mouse events of the opening tap arrive late', () => {
    it('keeps the late mousedown from collapsing the selection', async () => {
      const bar = await pressIcon();
      await wait(350);

      const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      bar.querySelector('.color-button').dispatchEvent(mousedown);

      expect(mousedown.defaultPrevented).toBe(true);
    });

    it('does not paint with a click that arrives after 450 ms', async () => {
      api.highlightSelection.mockClear();
      const bar = await pressIcon();
      await wait(450);

      bar.querySelector('.color-button').click();

      expect(api.highlightSelection).not.toHaveBeenCalled();
      expect(document.querySelector('.text-highlighter-selection-controls')).toBe(bar);
    });

    it('paints at once with a press that starts on the bar', async () => {
      api.highlightSelection.mockClear();
      const bar = await pressIcon();
      const button = bar.querySelector('.color-button');

      button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      button.click();

      expect(api.highlightSelection).toHaveBeenCalledTimes(1);
    });

    it('takes a click without a pointerdown once the late one can no longer come', async () => {
      // Assistive technology can click without any pointer event.
      api.highlightSelection.mockClear();
      const bar = await pressIcon();
      await wait(1050);

      bar.querySelector('.color-button').click();

      expect(api.highlightSelection).toHaveBeenCalledTimes(1);
    });
  });
});
