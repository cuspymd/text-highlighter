import { jest } from '@jest/globals';
import { loadContentScripts, resetContentScriptEnvironment } from './helpers/content-script.js';

// jsdom lays nothing out, so each span reports the page offset in its markup.
function renderGroups(groups) {
  document.body.innerHTML = groups
    .map(([id, top, color = 'rgb(255, 255, 0)', text = id]) =>
      `<span class="text-highlighter-extension" data-group-id="${id}" data-top="${top}" style="background-color: ${color}">${text}</span>`)
    .join('');
  document.querySelectorAll('.text-highlighter-extension').forEach((span) => {
    span.getBoundingClientRect = () => {
      const top = Number(span.dataset.top);
      if (top < 0) return { top: 0, bottom: 0, width: 0, height: 0 };
      return { top: top - window.scrollY, bottom: top - window.scrollY + 18, width: 50, height: 18 };
    };
  });
}

describe('MinimapManager', () => {
  let manager;

  beforeEach(() => {
    jest.useFakeTimers();
    resetContentScriptEnvironment();
    window.scrollY = 0;
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true });

    // content-common.js is stubbed, so scrollToHighlightElement and
    // flashHighlightGroup are mocks the jump assertions read.
    const page = loadContentScripts(['minimap']);
    manager = new page.MinimapManager();
    manager.init();
    manager.getDocumentHeight = () => 10000;
    // The rail as laid out: 500px tall, starting at the top of the viewport.
    manager.track.getBoundingClientRect = () => ({ top: 0, bottom: 500, left: 0, right: 18 });
    Object.defineProperty(manager.track, 'clientHeight', { value: 500, configurable: true });
  });

  afterEach(() => {
    jest.useRealTimers();
    resetContentScriptEnvironment();
  });

  const ticks = () => [...manager.container.querySelectorAll('.text-highlighter-minimap-tick')];
  const pointer = (type, target, y, pointerType = 'mouse') =>
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientY: y, pointerType, pointerId: 1 }));

  it('stays hidden on a page without highlights', () => {
    manager.rebuild();
    expect(manager.container.style.display).toBe('none');
  });

  it('coalesces a burst of updates into one rebuild', async () => {
    renderGroups([['a', 100]]);
    const rebuild = jest.spyOn(manager, 'rebuild');

    manager.updateMarkers();
    manager.updateMarkers();
    manager.updateMarkers();
    await jest.advanceTimersByTimeAsync(20);

    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(manager.container.style.display).toBe('block');
  });

  it('draws one tick per cluster and orders groups by position', () => {
    renderGroups([['late', 8000], ['early', 100], ['near-early', 110]]);
    manager.rebuild();

    expect(manager.groups.map(g => g.id)).toEqual(['early', 'near-early', 'late']);
    expect(ticks()).toHaveLength(2);
  });

  // Dark Reader recolours inline backgrounds with an !important stylesheet
  // rule; only an inline !important declaration keeps the highlight colours.
  it('paints ticks and preview bars as important, so dark-mode extensions keep their colours', () => {
    renderGroups([['a', 1000, 'rgb(255, 0, 0)']]);
    manager.rebuild();
    pointer('pointermove', manager.track, 50);

    const tick = ticks()[0];
    const bar = manager.card.querySelector('.text-highlighter-minimap-bar');
    [tick, bar].forEach((element) => {
      expect(element.style.backgroundColor).toBe('rgb(255, 0, 0)');
      expect(element.style.getPropertyPriority('background-color')).toBe('important');
      expect(element.style.getPropertyPriority('background-image')).toBe('important');
    });
  });

  it('paints a shared tick as bands of its colours, as important as a single one', () => {
    renderGroups([['a', 5000, 'red'], ['b', 5010, 'blue']]);
    // jsdom drops any gradient it is given, so record the declaration instead.
    const setProperty = jest.spyOn(CSSStyleDeclaration.prototype, 'setProperty');
    manager.rebuild();

    const image = setProperty.mock.calls.find(([name, value]) => name === 'background-image' && value !== 'none');
    expect(image).toEqual(['background-image', expect.stringMatching(/^linear-gradient\(.*red.*blue/), 'important']);
    setProperty.mockRestore();
  });

  it('keeps the tick count bounded with thousands of highlights', () => {
    renderGroups(Array.from({ length: 3000 }, (_, i) => [`g${i}`, i * 3]));
    manager.rebuild();

    expect(manager.groups).toHaveLength(3000);
    expect(ticks().length).toBeLessThan(150);
    expect(ticks().length).toBeGreaterThan(10);
  });

  it('leaves out highlights that have no box', () => {
    renderGroups([['shown', 100], ['hidden', -1]]);
    manager.rebuild();

    expect(manager.groups.map(g => g.id)).toEqual(['shown']);
  });

  it('marks the ticks on screen and follows scrolling', async () => {
    renderGroups([['top', 100], ['bottom', 8000]]);
    manager.rebuild();
    expect(ticks().map(t => t.classList.contains('is-in-view'))).toEqual([true, false]);

    window.scrollY = 7500;
    window.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(20);

    expect(ticks().map(t => t.classList.contains('is-in-view'))).toEqual([false, true]);
    expect(manager.band.style.transform).toBe('translateY(375px)');
    expect(manager.container.classList.contains('is-awake')).toBe(true);
  });

  it('previews the nearest highlight on hover and jumps on click', () => {
    renderGroups([['a', 1000, 'rgb(255, 0, 0)', 'Alpha text'], ['b', 6000, 'rgb(0, 0, 255)', 'Beta text']]);
    manager.rebuild();

    pointer('pointermove', manager.track, 302);
    expect(manager.container.classList.contains('is-peeking')).toBe(true);
    expect(manager.card.textContent).toContain('Beta text');
    expect(manager.card.textContent).toContain('2 / 2');
    expect(ticks()[1].classList.contains('is-active')).toBe(true);

    pointer('click', manager.track, 302);
    const target = document.querySelector('[data-group-id="b"]');
    expect(window.scrollToHighlightElement).toHaveBeenCalledWith(target);
    expect(window.flashHighlightGroup).toHaveBeenCalledWith(target);
    expect(manager.container.classList.contains('is-peeking')).toBe(false);
  });

  it('keeps an open preview on its highlight when layout rebuilds the rail', () => {
    renderGroups([['a', 1000, 'red', 'Alpha'], ['b', 6000, 'blue', 'Beta']]);
    manager.rebuild();
    pointer('pointermove', manager.track, 302);

    // Content above loads and pushes everything down.
    document.querySelectorAll('.text-highlighter-extension').forEach((span) => {
      span.dataset.top = String(Number(span.dataset.top) + 1000);
    });
    manager.rebuild();

    expect(manager.container.classList.contains('is-peeking')).toBe(true);
    expect(manager.card.textContent).toContain('Beta');
    expect(ticks()[1].classList.contains('is-active')).toBe(true);
  });

  it('ignores a pointer far from any tick', () => {
    renderGroups([['a', 100]]);
    manager.rebuild();

    pointer('click', manager.track, 400);
    expect(window.scrollToHighlightElement).not.toHaveBeenCalled();
  });

  it('hides the preview once the pointer keeps moving through empty rail space', () => {
    renderGroups([['a', 1000, 'red', 'Alpha']]);
    manager.rebuild();

    pointer('pointermove', manager.track, 50);
    expect(manager.container.classList.contains('is-peeking')).toBe(true);

    // Off the tick, then a little further before the hide delay runs out.
    pointer('pointermove', manager.track, 300);
    jest.advanceTimersByTime(50);
    pointer('pointermove', manager.track, 310);
    jest.advanceTimersByTime(1000);

    expect(manager.container.classList.contains('is-peeking')).toBe(false);
    expect(ticks()[0].classList.contains('is-active')).toBe(false);
  });

  it('lists every highlight of a cluster and jumps to the one picked', () => {
    renderGroups([['a', 5000, 'red', 'First'], ['b', 5010, 'blue', 'Second'], ['c', 5020, 'red', 'Third']]);
    manager.rebuild();
    expect(ticks()).toHaveLength(1);

    pointer('pointermove', manager.track, 251);
    const items = [...manager.card.querySelectorAll('.text-highlighter-minimap-item')];
    expect(items.map(i => i.textContent)).toEqual(['First', 'Second', 'Third']);
    expect(manager.card.textContent).toContain('1–3 / 3');

    items[1].dispatchEvent(new Event('click', { bubbles: true }));
    expect(window.scrollToHighlightElement).toHaveBeenCalledWith(document.querySelector('[data-group-id="b"]'));
  });

  it('adds the rest of a large cluster as its list scrolls, so every highlight stays reachable', () => {
    const count = manager.listBatchSize + 40;
    renderGroups(Array.from({ length: count }, (_, i) => [`g${i}`, 5000 + i, 'red', `Item ${i}`]));
    manager.rebuild();
    expect(ticks()).toHaveLength(1);

    pointer('pointermove', manager.track, 251);
    const list = manager.card.querySelector('.text-highlighter-minimap-list');
    const items = () => manager.card.querySelectorAll('.text-highlighter-minimap-item');
    expect(items()).toHaveLength(manager.listBatchSize);
    expect(manager.card.textContent).toContain(`1–${count} / ${count}`);

    // jsdom lays nothing out, so every scroll counts as reaching the end.
    list.dispatchEvent(new Event('scroll'));
    expect(items()).toHaveLength(count);
    list.dispatchEvent(new Event('scroll'));
    expect(items()).toHaveLength(count);

    items()[count - 1].dispatchEvent(new Event('click', { bubbles: true }));
    expect(window.scrollToHighlightElement).toHaveBeenCalledWith(document.querySelector(`[data-group-id="g${count - 1}"]`));
  });

  it('on touch, the first tap previews and only a tap on the card jumps', () => {
    renderGroups([['a', 1000, 'red', 'Alpha']]);
    manager.rebuild();

    pointer('pointerdown', manager.track, 50, 'touch');
    pointer('click', manager.track, 50, 'touch');
    expect(manager.container.classList.contains('is-touch-open')).toBe(true);
    expect(manager.container.classList.contains('is-peeking')).toBe(true);
    expect(window.scrollToHighlightElement).not.toHaveBeenCalled();

    manager.card.querySelector('.text-highlighter-minimap-item').dispatchEvent(new Event('click', { bubbles: true }));
    expect(window.scrollToHighlightElement).toHaveBeenCalledTimes(1);
    expect(manager.container.classList.contains('is-touch-open')).toBe(false);
  });

  it('on touch, closes when the page is touched elsewhere or after a while', () => {
    renderGroups([['a', 1000]]);
    manager.rebuild();

    pointer('pointerdown', manager.track, 50, 'touch');
    pointer('click', manager.track, 50, 'touch');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(manager.container.classList.contains('is-touch-open')).toBe(false);

    pointer('pointerdown', manager.track, 50, 'touch');
    pointer('click', manager.track, 50, 'touch');
    jest.advanceTimersByTime(manager.touchOpenDuration);
    expect(manager.container.classList.contains('is-touch-open')).toBe(false);
  });

  it('on touch, stays open through a long scrub and closes a while after the finger lifts', () => {
    renderGroups([['a', 1000, 'red', 'Alpha'], ['b', 6000, 'blue', 'Beta']]);
    manager.rebuild();
    const isOpen = () => manager.container.classList.contains('is-touch-open');

    pointer('pointerdown', manager.track, 50, 'touch');
    pointer('click', manager.track, 50, 'touch');
    pointer('pointerdown', manager.track, 50, 'touch');

    // Scrub back and forth, then hold still, for well past the timeout.
    for (let step = 0; step < 8; step += 1) {
      jest.advanceTimersByTime(manager.touchOpenDuration / 4);
      pointer('pointermove', manager.track, step % 2 ? 50 : 302, 'touch');
    }
    jest.advanceTimersByTime(manager.touchOpenDuration * 2);
    expect(isOpen()).toBe(true);
    pointer('pointermove', manager.track, 302, 'touch');
    expect(ticks()[1].classList.contains('is-active')).toBe(true);

    pointer('pointerup', manager.track, 302, 'touch');
    jest.advanceTimersByTime(manager.touchOpenDuration - 1);
    expect(isOpen()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(isOpen()).toBe(false);
  });

  it('on touch, stays open while its list is browsed and closes once browsing stops', () => {
    const count = manager.listBatchSize + 40;
    renderGroups(Array.from({ length: count }, (_, i) => [`g${i}`, 5000 + i, 'red', `Item ${i}`]));
    manager.rebuild();

    pointer('pointerdown', manager.track, 251, 'touch');
    pointer('click', manager.track, 251, 'touch');
    const list = manager.card.querySelector('.text-highlighter-minimap-list');
    const isOpen = () => manager.container.classList.contains('is-touch-open');

    // A finger lands in the card just before the timeout, then the list scrolls.
    jest.advanceTimersByTime(manager.touchOpenDuration - 1000);
    pointer('pointerdown', list, 300, 'touch');
    jest.advanceTimersByTime(manager.touchOpenDuration - 1000);
    expect(isOpen()).toBe(true);
    list.dispatchEvent(new Event('scroll'));
    jest.advanceTimersByTime(manager.touchOpenDuration - 1000);
    expect(isOpen()).toBe(true);
    expect(manager.card.querySelectorAll('.text-highlighter-minimap-item')).toHaveLength(count);

    jest.advanceTimersByTime(1000);
    expect(isOpen()).toBe(false);
  });

  it('hides when turned off and comes back when turned on', async () => {
    renderGroups([['a', 100]]);
    manager.rebuild();

    manager.setVisibility(false);
    expect(manager.container.style.display).toBe('none');

    manager.setVisibility(true);
    await jest.advanceTimersByTimeAsync(20);
    expect(manager.container.style.display).toBe('block');
    expect(ticks()).toHaveLength(1);
  });
});
