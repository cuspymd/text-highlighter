import { jest } from '@jest/globals';
import { loadContentScripts, resetContentScriptEnvironment } from './helpers/content-script.js';

describe('flashHighlightGroup', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetContentScriptEnvironment();
    loadContentScripts(['common']);
  });

  afterEach(() => {
    jest.useRealTimers();
    resetContentScriptEnvironment();
  });

  function addHighlightSpan(groupId, text) {
    const span = document.createElement('span');
    span.className = 'text-highlighter-extension';
    span.dataset.groupId = groupId;
    span.textContent = text;
    document.body.appendChild(span);
    return span;
  }

  it('flashes every span in the group', () => {
    const first = addHighlightSpan('12345', 'first');
    const second = addHighlightSpan('12345', 'second');

    window.flashHighlightGroup(first);

    expect(first.getAttribute('data-highlighted')).toBe('true');
    expect(second.getAttribute('data-highlighted')).toBe('true');

    jest.advanceTimersByTime(1500);

    expect(first.hasAttribute('data-highlighted')).toBe(false);
    expect(second.hasAttribute('data-highlighted')).toBe(false);
  });

  it('holds the gleam while the page scrolls, then plays it and cleans up', () => {
    const first = addHighlightSpan('g1', 'first');
    const second = addHighlightSpan('g1', 'second');

    window.flashHighlightGroup(first);
    expect(first.dataset.thFlash).toBe('wait');
    expect(first.style.getPropertyValue('--th-flash-x0')).toMatch(/px$/);
    expect(second.style.getPropertyValue('--th-flash-x1')).toMatch(/px$/);

    // The smooth scroll keeps going: still waiting.
    for (let i = 0; i < 5; i++) {
      jest.advanceTimersByTime(100);
      window.dispatchEvent(new Event('scroll'));
    }
    expect(first.dataset.thFlash).toBe('wait');

    // Quiet for a moment: the gleam plays.
    jest.advanceTimersByTime(120);
    expect(first.dataset.thFlash).toBeUndefined();
    expect(first.getAttribute('data-highlighted')).toBe('true');

    jest.advanceTimersByTime(1000);
    for (const span of [first, second]) {
      expect(span.hasAttribute('data-highlighted')).toBe(false);
      expect(span.dataset.thFlash).toBeUndefined();
      expect(span.style.getPropertyValue('--th-flash-x0')).toBe('');
    }
  });

  it('does not wait forever for a page that keeps scrolling', () => {
    const span = addHighlightSpan('g1', 'text');
    window.flashHighlightGroup(span);

    for (let i = 0; i < 12; i++) {
      jest.advanceTimersByTime(100);
      window.dispatchEvent(new Event('scroll'));
    }
    expect(span.dataset.thFlash).toBeUndefined();
  });

  it('lets a second flash of the same highlight run its full length', () => {
    const span = addHighlightSpan('g1', 'text');

    window.flashHighlightGroup(span);
    jest.advanceTimersByTime(600);
    window.flashHighlightGroup(span);

    // The first flash's end would have fallen here.
    jest.advanceTimersByTime(400);
    expect(span.getAttribute('data-highlighted')).toBe('true');

    jest.advanceTimersByTime(1000);
    expect(span.hasAttribute('data-highlighted')).toBe(false);
  });

  it('does not throw for group ids containing CSS selector syntax', () => {
    const trickyId = "grp']\\\"x";
    const first = addHighlightSpan(trickyId, 'first');
    const second = addHighlightSpan(trickyId, 'second');

    expect(() => window.flashHighlightGroup(first)).not.toThrow();

    expect(first.getAttribute('data-highlighted')).toBe('true');
    expect(second.getAttribute('data-highlighted')).toBe('true');
  });
});
