// Shared with the other content scripts, which the manifest runs in one scope.
/* exported MinimapManager */

// The minimap is a rail of ticks on the right edge, one per cluster of
// highlights, with a band for the viewport and one shared preview card.
//
// Cost is bounded by the rail, not by the page: highlights a pointer could not
// tell apart share a tick (minimap-core.js), so the DOM holds at most a
// hundred-odd ticks however many highlights there are. Layout is read once per
// rebuild, in one batch; scrolling reads only scrollY and writes one transform
// plus the ticks whose in-view state changed. Preview text is built on demand.
// Paint a tick or a preview bar in highlight colours. Important, as
// paintHighlight() makes the highlight's own background: dark-mode extensions
// such as Dark Reader recolour inline backgrounds with an !important stylesheet
// rule, which only an inline !important declaration outranks. Without it the
// highlights kept their colours and their ticks turned dark.
// Longhands rather than the shorthand: they are what Dark Reader overrides, and
// a gradient tick needs its image cleared or kept as deliberately as its colour.
function paintSwatch(element, color, image = 'none') {
  element.style.setProperty('background-color', color, 'important');
  element.style.setProperty('background-image', image, 'important');
}

class MinimapManager {
  constructor() {
    this.container = null;
    this.track = null;
    this.band = null;
    this.tickLayer = null;
    this.peek = null;
    this.card = null;

    this.visible = true;
    this.groups = [];
    this.clusters = [];
    this.tickElements = [];
    this.inViewFlags = [];
    this.activeIndex = -1;
    this.documentHeight = 0;
    this.railHeight = 0;
    // Used when the rail cannot be measured, e.g. before first layout.
    this.defaultMinimapHeight = 300;

    this.rebuildFrame = null;
    this.scrollFrame = null;
    this.awakeTimer = null;
    this.hideTimer = null;
    this.touchTimer = null;
    this.touchOpenDuration = 4000;
    this.scrubbing = false;
    this.lastPointerType = 'mouse';

    // How far from a tick a mouse still picks it, in rail pixels.
    this.pointerReach = 28;
    // A cluster can hold hundreds of highlights on a dense page. The list draws
    // this many rows at a time and adds the next batch as it scrolls near the
    // end, so every one stays reachable without drawing them all on hover.
    this.listBatchSize = 60;
    // How close to the end of the list, in pixels, the next batch is added.
    this.listLoadMargin = 48;

    this.onOutsidePointerDown = this.onOutsidePointerDown.bind(this);
  }

  get core() {
    return window.TextHighlighterMinimapCore;
  }

  // Initialize minimap
  init() {
    if (this.container) return;

    this.createContainer();
    this.setupObservers();
  }

  createContainer() {
    const container = document.createElement('div');
    container.className = 'text-highlighter-minimap';
    // A pointer aid; the popup's list is the accessible way to the same places.
    container.setAttribute('aria-hidden', 'true');
    container.style.display = 'none';

    const track = document.createElement('div');
    track.className = 'text-highlighter-minimap-track';

    const band = document.createElement('div');
    band.className = 'text-highlighter-minimap-band';

    const tickLayer = document.createElement('div');
    tickLayer.className = 'text-highlighter-minimap-ticks';

    track.append(band, tickLayer);

    const peek = document.createElement('div');
    peek.className = 'text-highlighter-minimap-peek';

    const card = document.createElement('div');
    card.className = 'text-highlighter-minimap-card';
    peek.appendChild(card);

    container.append(track, peek);

    this.container = container;
    this.track = track;
    this.band = band;
    this.tickLayer = tickLayer;
    this.peek = peek;
    this.card = card;

    this.bindEvents();
    document.body.appendChild(container);
  }

  bindEvents() {
    const { track, peek, card } = this;

    track.addEventListener('pointerdown', (e) => {
      this.lastPointerType = e.pointerType;
      if (e.pointerType !== 'touch' || !this.isTouchOpen()) return;
      // Once open, a finger on the rail scrubs it rather than scrolling the
      // page. Closed, the rail lets swipes through: people flick near the edge.
      this.scrubbing = true;
      try { track.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      this.setActive(this.nearestAt(e.clientY, Infinity));
      this.restartTouchTimer();
    });

    track.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (!this.scrubbing) return;
        this.setActive(this.nearestAt(e.clientY, Infinity));
        return;
      }
      // Over empty rail, leave a pending hide alone: setActive(-1) only
      // schedules one on the move that leaves a tick, not on later moves.
      const index = this.nearestAt(e.clientY, this.pointerReach);
      if (index >= 0) this.cancelHide();
      this.setActive(index);
    });

    const endScrub = () => {
      if (!this.scrubbing) return;
      this.scrubbing = false;
      this.restartTouchTimer();
    };
    track.addEventListener('pointerup', endScrub);
    track.addEventListener('pointercancel', endScrub);

    track.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.lastPointerType === 'touch') {
        // A tap opens the rail and previews; the jump is a tap on the card, so
        // a finger that misses its tick does not throw the reader elsewhere.
        if (!this.isTouchOpen()) this.openTouch();
        this.setActive(this.nearestAt(e.clientY, Infinity));
        this.restartTouchTimer();
        return;
      }
      const index = this.nearestAt(e.clientY, this.pointerReach);
      if (index < 0) return;
      this.jumpTo(this.clusters[index].first);
    });

    [track, peek].forEach((element) => {
      element.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'touch') this.cancelHide();
      });
      element.addEventListener('pointerleave', (e) => {
        if (e.pointerType !== 'touch') this.scheduleHide();
      });
    });

    // An open touch rail closes after a spell of inactivity, not of use: a
    // finger browsing the card counts as activity, as rail touches do.
    ['pointerdown', 'pointermove'].forEach((type) => {
      peek.addEventListener(type, (e) => {
        if (e.pointerType === 'touch') this.restartTouchTimer();
      });
    });

    card.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = e.target.closest('[data-index]');
      if (!item || !card.contains(item)) return;
      this.jumpTo(Number(item.dataset.index));
    });
  }

  setupObservers() {
    // Layout changes move highlights; rebuild once the burst is over.
    if ('ResizeObserver' in window) {
      this.resizeObserver = new ResizeObserver(this.throttle(() => {
        this.scheduleRebuild();
      }, 100));
      this.resizeObserver.observe(document.body);
    }

    // Scrolling only moves the band, so it runs every frame and reads nothing
    // but scrollY.
    window.addEventListener('scroll', () => {
      if (this.scrollFrame !== null || !this.clusters.length) return;
      this.scrollFrame = this.requestFrame(() => {
        this.scrollFrame = null;
        this.updateViewport();
        this.wake();
      });
    }, { passive: true });

    window.addEventListener('resize', this.throttle(() => {
      this.scheduleRebuild();
    }, 200));
  }

  requestFrame(callback) {
    if (typeof window.requestAnimationFrame === 'function') {
      return window.requestAnimationFrame(callback);
    }
    return setTimeout(callback, 16);
  }

  // Callers report every change; a restore of hundreds of highlights becomes
  // one rebuild in the next frame.
  updateMarkers() {
    if (!this.container) return;
    this.updateVisibility();
    this.scheduleRebuild();
  }

  scheduleRebuild() {
    if (this.rebuildFrame !== null) return;
    this.rebuildFrame = this.requestFrame(() => {
      this.rebuildFrame = null;
      this.rebuild();
    });
  }

  rebuild() {
    if (!this.container) return;
    const core = this.core;
    const keepElement = this.container.classList.contains('is-peeking') ? this.activeElement() : null;

    const spans = document.querySelectorAll('.text-highlighter-extension');
    this.updateVisibility(spans.length > 0);
    if (!spans.length || !this.visible) {
      this.groups = [];
      this.clusters = [];
      this.renderTicks();
      return;
    }

    // One pass groups the spans; the old per-group lookup rescanned the page
    // for every group.
    const byKey = new Map();
    const groups = [];
    spans.forEach((element) => {
      const key = element.dataset.groupId || element;
      let group = byKey.get(key);
      if (!group) {
        group = { id: element.dataset.groupId || null, elements: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.elements.push(element);
    });

    // Read every rect before writing anything, so the page lays out once.
    const scrollTop = window.scrollY || document.documentElement.scrollTop;
    const placed = [];
    groups.forEach((group) => {
      const first = group.elements[0].getBoundingClientRect();
      const lastElement = group.elements[group.elements.length - 1];
      const last = lastElement === group.elements[0] ? first : lastElement.getBoundingClientRect();
      // A span inside collapsed or hidden content has no box; it would
      // otherwise pile up at the top of the rail.
      if (!first.width && !first.height && !last.width && !last.height) return;
      group.top = first.top + scrollTop;
      group.bottom = Math.max(first.bottom, last.bottom) + scrollTop;
      group.color = group.elements[0].style.backgroundColor;
      group.text = null;
      placed.push(group);
    });
    placed.sort((a, b) => a.top - b.top);

    this.documentHeight = this.getDocumentHeight();
    this.railHeight = this.track.clientHeight || this.defaultMinimapHeight;
    this.groups = placed;
    this.clusters = core.clusterGroups(placed, this.documentHeight, this.railHeight);
    this.renderTicks(keepElement);
  }

  // The first span of the highlight the preview shows, or null.
  activeElement() {
    const cluster = this.clusters[this.activeIndex];
    const group = cluster && this.groups[cluster.first];
    return group ? group.elements[0] : null;
  }

  renderTicks(keepElement = null) {
    const core = this.core;
    const fragment = document.createDocumentFragment();
    this.tickElements = this.clusters.map((cluster) => {
      const tick = document.createElement('div');
      tick.className = 'text-highlighter-minimap-tick';
      tick.style.top = `${cluster.y}px`;
      tick.style.height = `${cluster.height}px`;
      paintSwatch(
        tick,
        cluster.colors[0],
        cluster.colors.length > 1 ? core.tickBackground(cluster.colors) : 'none'
      );
      fragment.appendChild(tick);
      return tick;
    });
    this.tickLayer.replaceChildren(fragment);
    this.inViewFlags = [];
    this.activeIndex = -1;
    this.updateViewport();

    // A rebuild comes from layout - an image loading, a font swapping - not
    // from the reader, so an open preview stays on the same highlight.
    const groupIndex = keepElement ? this.groups.findIndex(group => group.elements[0] === keepElement) : -1;
    const keepIndex = groupIndex < 0
      ? -1
      : this.clusters.findIndex(cluster => cluster.first <= groupIndex && groupIndex <= cluster.last);
    if (keepIndex >= 0) this.setActive(keepIndex);
    else this.hidePeek();
  }

  // Calculate document height
  getDocumentHeight() {
    return Math.max(
      document.body.scrollHeight,
      document.body.offsetHeight,
      document.documentElement.clientHeight,
      document.documentElement.scrollHeight,
      document.documentElement.offsetHeight
    );
  }

  updateViewport() {
    if (!this.clusters.length) return;
    const core = this.core;
    const scrollTop = window.scrollY || document.documentElement.scrollTop;
    const viewportHeight = window.innerHeight;

    const band = core.viewportBand(scrollTop, viewportHeight, this.documentHeight, this.railHeight);
    this.band.style.transform = `translateY(${band.y}px)`;
    this.band.style.height = `${band.height}px`;

    const viewBottom = scrollTop + viewportHeight;
    this.clusters.forEach((cluster, index) => {
      const inView = core.isClusterInView(cluster, scrollTop, viewBottom);
      if (this.inViewFlags[index] === inView) return;
      this.inViewFlags[index] = inView;
      this.tickElements[index].classList.toggle('is-in-view', inView);
    });
  }

  // Scrolling brightens the rail for a moment, the way an overlay scrollbar
  // does, then it settles back out of the reader's way.
  wake() {
    this.container.classList.add('is-awake');
    clearTimeout(this.awakeTimer);
    this.awakeTimer = setTimeout(() => {
      this.container.classList.remove('is-awake');
    }, 1200);
  }

  // Index of the cluster nearest a viewport y, or -1.
  nearestAt(clientY, reach) {
    if (!this.clusters.length) return -1;
    const y = clientY - this.track.getBoundingClientRect().top;
    return this.core.findNearestCluster(this.clusters, y, reach);
  }

  setActive(index) {
    if (index === this.activeIndex) return;
    const previous = this.tickElements[this.activeIndex];
    if (previous) previous.classList.remove('is-active');
    this.activeIndex = index;

    if (index < 0) {
      if (!this.isTouchOpen()) this.scheduleHide();
      return;
    }
    this.tickElements[index].classList.add('is-active');
    this.showPeek(this.clusters[index]);
  }

  groupText(group, limit) {
    if (group.text === null || group.text === undefined) {
      group.text = this.core.snippet(group.elements.map((element) => element.textContent), 400);
    }
    return group.text.length > limit ? `${group.text.slice(0, limit - 1).trimEnd()}…` : group.text;
  }

  createItem(index, limit) {
    const group = this.groups[index];
    const item = document.createElement('div');
    item.className = 'text-highlighter-minimap-item';
    item.dataset.index = String(index);

    const bar = document.createElement('span');
    bar.className = 'text-highlighter-minimap-bar';
    paintSwatch(bar, group.color);

    const text = document.createElement('span');
    text.className = 'text-highlighter-minimap-text';
    text.dir = 'auto';
    text.textContent = this.groupText(group, limit) || '…';

    item.append(bar, text);
    return item;
  }

  showPeek(cluster) {
    this.cancelHide();
    const { card } = this;
    const total = this.groups.length;
    const count = cluster.last - cluster.first + 1;

    card.replaceChildren();
    card.classList.toggle('is-list', count > 1);

    if (count === 1) {
      card.appendChild(this.createItem(cluster.first, 280));
    } else {
      const list = document.createElement('div');
      list.className = 'text-highlighter-minimap-list';
      let next = cluster.first;
      const appendBatch = () => {
        const end = Math.min(cluster.last, next + this.listBatchSize - 1);
        for (; next <= end; next += 1) {
          list.appendChild(this.createItem(next, 160));
        }
      };
      appendBatch();
      // The list is rebuilt on every preview, so its listener goes with it.
      list.addEventListener('scroll', () => {
        // Momentum keeps the list scrolling after the finger lifts.
        this.restartTouchTimer();
        if (next > cluster.last) return;
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - this.listLoadMargin) {
          appendBatch();
        }
      }, { passive: true });
      card.appendChild(list);
    }

    const meta = document.createElement('div');
    meta.className = 'text-highlighter-minimap-meta';
    meta.textContent = count === 1
      ? `${cluster.first + 1} / ${total}`
      : `${cluster.first + 1}–${cluster.last + 1} / ${total}`;
    card.appendChild(meta);

    // Centre the card on its tick, kept inside the viewport.
    const margin = 8;
    const trackTop = this.track.getBoundingClientRect().top;
    const containerTop = this.container.getBoundingClientRect().top;
    const cardHeight = card.offsetHeight;
    const center = trackTop + cluster.y + cluster.height / 2;
    const top = Math.min(
      Math.max(margin, center - cardHeight / 2),
      Math.max(margin, window.innerHeight - cardHeight - margin)
    );
    this.peek.style.transform = `translateY(${Math.round(top - containerTop)}px)`;
    this.container.classList.add('is-peeking');
  }

  hidePeek() {
    this.cancelHide();
    if (!this.container) return;
    this.container.classList.remove('is-peeking');
    const active = this.tickElements[this.activeIndex];
    if (active) active.classList.remove('is-active');
    this.activeIndex = -1;
  }

  scheduleHide() {
    this.cancelHide();
    this.hideTimer = setTimeout(() => this.hidePeek(), 180);
  }

  cancelHide() {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  jumpTo(groupIndex) {
    const group = this.groups[groupIndex];
    if (!group) return;
    this.scrollToHighlight(group.elements[0]);
    this.highlightTemporarily(group.elements[0]);
    if (this.isTouchOpen()) this.closeTouch();
    else this.hidePeek();
  }

  // Scroll to highlight (shared helper in content-common.js)
  scrollToHighlight(highlightElement) {
    scrollToHighlightElement(highlightElement);
  }

  // Temporary emphasis effect for highlight group (shared helper in content-common.js)
  highlightTemporarily(highlightElement) {
    flashHighlightGroup(highlightElement);
  }

  // Set minimap visibility
  setVisibility(visible) {
    this.visible = visible;
    this.updateVisibility();
    if (visible) this.scheduleRebuild();
  }

  // Show the rail only when it is turned on and the page has highlights.
  updateVisibility(hasHighlights) {
    if (!this.container) return;
    const present = hasHighlights !== undefined
      ? hasHighlights
      : document.querySelector('.text-highlighter-extension') !== null;

    if (present && this.visible) {
      this.container.style.display = 'block';
    } else {
      this.closeTouch();
      this.container.style.display = 'none';
    }
  }

  isTouchOpen() {
    return !!this.container && this.container.classList.contains('is-touch-open');
  }

  openTouch() {
    this.container.classList.add('is-touch-open');
    document.addEventListener('pointerdown', this.onOutsidePointerDown, true);
    this.restartTouchTimer();
  }

  restartTouchTimer() {
    if (!this.isTouchOpen()) return;
    clearTimeout(this.touchTimer);
    this.touchTimer = null;
    // A finger on the rail is in use however long it scrubs or rests there;
    // the countdown starts again when it lifts (endScrub).
    if (this.scrubbing) return;
    this.touchTimer = setTimeout(() => this.closeTouch(), this.touchOpenDuration);
  }

  closeTouch() {
    clearTimeout(this.touchTimer);
    this.touchTimer = null;
    this.scrubbing = false;
    document.removeEventListener('pointerdown', this.onOutsidePointerDown, true);
    if (!this.container) return;
    this.container.classList.remove('is-touch-open');
    this.hidePeek();
  }

  onOutsidePointerDown(e) {
    if (this.container && this.container.contains(e.target)) return;
    this.closeTouch();
  }

  // Run callback at most once per delay, at the end of the window, so it reads
  // the page as it is after the burst. Each throttled function keeps its own
  // timer: with one shared timer, a scroll that arrived first swallowed the
  // resize that followed it, and the markers stayed where they were.
  throttle(callback, delay) {
    let timer = null;
    return () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        callback();
      }, delay);
    };
  }
}
