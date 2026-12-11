// DIAGNOSTIC BUILD ONLY (issue #165) - not for release.
//
// Shows, on screen, what happens between a tap on the selection icon and the
// palette closing, so a screen recording from the reporter's device carries the
// trace. It changes nothing the extension does:
// - every listener is passive and capture-phase on window/document, and never
//   calls preventDefault or stopPropagation;
// - the overlay takes no pointer events, so a touch on it reaches the page;
// - the palette functions are wrapped only to note when, and from where, they
//   run; each wrapper calls the original with the same arguments and returns
//   its result.
// Declared in controls.js but not in its exported list; this file is the only
// one that reaches for them.
/* global selectionControlsContainer:readonly, showSelectionControls:writable, hideSelectionControls:writable, createHighlightWithColor:writable */
(() => {
  const MAX_LINES = 18;
  const records = [];
  let tapT0 = null; // time of the last pointerdown on the selection icon
  const now = () => performance.now();

  const short = (node) => {
    if (!node) return '-';
    if (node.nodeType !== 1) return node.nodeName.toLowerCase();
    const cls = typeof node.className === 'string' ? node.className : '';
    const th = cls.match(/text-highlighter-([a-z-]+)/g);
    if (th) return 'TH:' + th.map((c) => c.replace('text-highlighter-', '')).slice(-1)[0];
    let s = node.tagName.toLowerCase();
    if (node.id) s += '#' + node.id.slice(0, 12);
    else if (cls.trim()) s += '.' + cls.trim().split(/\s+/)[0].slice(0, 14);
    return s;
  };
  const rectStr = (r) => (r ? `${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}` : '-');
  const selLen = () => {
    const s = window.getSelection();
    return s ? s.toString().length : 0;
  };
  const palOpen = () => !!(typeof selectionControlsContainer !== 'undefined' && selectionControlsContainer);
  // Caller of the wrapped function, from the stack: "fn:line".
  const caller = () => {
    const lines = (new Error().stack || '').split('\n').filter(Boolean);
    // [0] caller(), [1] wrapper, [2] the code that called the wrapped function
    const frames = lines.slice(2, 4).map((l) => {
      const m = l.match(/^([^@]*)@.*\/([^/]+\.js):(\d+)/);
      return m ? `${m[1] || 'anon'}:${m[2].replace('.js', '')}:${m[3]}` : l.slice(0, 30);
    });
    return frames.join(' < ');
  };

  // ---- overlay -----------------------------------------------------------
  // A closed shadow root keeps page styles and recolouring add-ons (Dark
  // Reader rewrites inline colours) away from the overlay.
  const box = document.createElement('div');
  box.setAttribute('data-th-diag', '');
  box.style.cssText = [
    'all: initial', 'position: fixed', 'z-index: 2147483647', 'right: 4px', 'top: 4px',
    'width: min(96vw, 440px)', 'pointer-events: none',
  ].join(';');
  const shadow = box.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = 'pre { margin: 0; max-height: 70vh; overflow: hidden; background: #000; color: #fff;'
    + ' opacity: .85; font: 10px/1.25 monospace; white-space: pre-wrap; padding: 4px 6px; border-radius: 4px;'
    + ' user-select: none; -webkit-user-select: none; pointer-events: none; }';
  const pre = document.createElement('pre');
  shadow.append(style, pre);
  const header = () => {
    const ver = (() => { try { return browser.runtime.getManifest().version; } catch (_) { return '?'; } })();
    const ff = (navigator.userAgent.match(/Firefox\/([\d.]+)/) || [])[1] || '?';
    const vv = window.visualViewport;
    return `Marks diag ${ver} FF${ff} vw${innerWidth}x${innerHeight} scr${screen.width}x${screen.height} dpr${devicePixelRatio.toFixed(2)} zoom${vv ? vv.scale.toFixed(2) : '?'}\n  ms  event  x,y  target  src prevented sel-length palette`;
  };
  let scheduled = false;
  const render = () => {
    scheduled = false;
    if (!box.isConnected) document.documentElement.appendChild(box);
    // Events are written a tick late, so order by when they happened.
    const shown = records.slice(-MAX_LINES).sort((a, b) => a.t - b.t);
    pre.textContent = [header(), ...shown.map((r) => r.text)].join('\n');
  };
  // t: when it happened (events are written down a tick later, once their
  // defaultPrevented is final). Times count from the last tap on the icon.
  const add = (text, t = now()) => {
    const rel = tapT0 === null ? '' : `+${Math.round(t - tapT0)}`;
    records.push({ t, text: `${rel.padStart(5)} ${text}` });
    if (records.length > 300) records.splice(0, records.length - 300);
    if (!scheduled) { scheduled = true; requestAnimationFrame(render); }
  };

  // ---- input events --------------------------------------------------------
  const srcName = { 1: 'M', 5: 'T', 0: '?' };
  const abbrev = {
    pointerdown: 'pdown', pointerup: 'pup', pointercancel: 'pcancel', touchstart: 'tstart',
    touchend: 'tend', touchcancel: 'tcancel', mousedown: 'MDOWN', mouseup: 'mup', click: 'CLICK', contextmenu: 'ctxmenu',
  };
  const onEvent = (e) => {
    const target = e.composedPath ? e.composedPath()[0] : e.target;
    const isIconDown = e.type === 'pointerdown' && target && target.closest && target.closest('.text-highlighter-selection-icon');
    if (isIconDown) {
      tapT0 = now();
      const ic = target.closest('.text-highlighter-selection-icon').getBoundingClientRect();
      const sel = window.getSelection();
      let sr = null;
      if (sel && sel.rangeCount) sr = sel.getRangeAt(0).getBoundingClientRect();
      add(`---- ICON TAP icon[${rectStr(ic)}] sel[${rectStr(sr)}]`);
    }
    // Only the window around a tap matters; outside it, log presses only.
    const sinceTap = tapT0 === null ? Infinity : now() - tapT0;
    if (sinceTap > 3000 && !/down|start/.test(e.type)) return;
    const p = e.changedTouches ? e.changedTouches[0] : e;
    const xy = p ? `${Math.round(p.clientX)},${Math.round(p.clientY)}` : '';
    const src = e.mozInputSource !== undefined ? srcName[e.mozInputSource] || e.mozInputSource : '';
    const t = now();
    // defaultPrevented is final only after the event has gone through the page;
    // sel and palette are read then too, so they show the state the event left.
    setTimeout(() => {
      add(`${abbrev[e.type].padEnd(7)} ${xy.padEnd(8)} ${short(target).slice(0, 18).padEnd(18)} ${src} p${e.defaultPrevented ? 1 : 0} s${selLen()} P${palOpen() ? 1 : 0}`, t);
    }, 0);
  };
  ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel',
    'mousedown', 'mouseup', 'click', 'contextmenu'].forEach((type) => {
    window.addEventListener(type, onEvent, { capture: true, passive: true });
  });

  let lastSel = -1;
  document.addEventListener('selectionchange', () => {
    const n = selLen();
    if (n === lastSel) return; // handle drags fire many; log only length changes
    lastSel = n;
    // Growing a selection by dragging is noise; a selection emptying, or any
    // change around a tap or while the palette is open, is what matters.
    const nearTap = tapT0 !== null && now() - tapT0 < 3000;
    if (n > 0 && !nearTap && !palOpen()) return;
    add(`selchange s${n} P${palOpen() ? 1 : 0}`);
  }, { capture: true, passive: true });

  document.addEventListener('focusin', (e) => add(`focusin ${short(e.target)}`), { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => add(`visibility ${document.visibilityState}`), { passive: true });
  window.addEventListener('blur', () => add('window blur'), { passive: true });
  window.addEventListener('focus', () => add('window focus'), { passive: true });
  let lastScroll = 0;
  window.addEventListener('scroll', () => {
    const t = now();
    if (t - lastScroll < 150) return;
    lastScroll = t;
    if (tapT0 !== null && t - tapT0 < 3000) add(`scroll y=${Math.round(scrollY)}`);
  }, { capture: true, passive: true });

  // ---- palette open/close and paint ------------------------------------------
  const origShow = showSelectionControls;
  showSelectionControls = function (...args) {
    const result = origShow.apply(this, args);
    const pal = palOpen() ? selectionControlsContainer.getBoundingClientRect() : null;
    add(`PALETTE OPEN [${rectStr(pal)}]`);
    return result;
  };
  const origHide = hideSelectionControls;
  hideSelectionControls = function (...args) {
    const wasOpen = palOpen();
    if (wasOpen) add(`PALETTE CLOSE by ${caller()} sel=${selLen()}`);
    return origHide.apply(this, args);
  };
  const origPaint = createHighlightWithColor;
  createHighlightWithColor = function (...args) {
    add(`PAINT ${args[0]} by ${caller()}`);
    return origPaint.apply(this, args);
  };

  add('diag trace ready');
})();
