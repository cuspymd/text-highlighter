(() => {
  const BLOCK_TAGS = [
    'DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'NAV',
    'ASIDE', 'MAIN', 'BLOCKQUOTE', 'PRE', 'UL', 'OL',
    'LI', 'TABLE', 'TR', 'TD', 'TH', 'TBODY', 'THEAD',
    'TFOOT', 'FORM', 'FIELDSET', 'ADDRESS',
  ];

  // Elements whose text is not page text to highlight: code, styles, fallback
  // markup, and form fields, whose value the user is editing.
  const NON_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT']);

  function isNonTextElement(element) {
    return Boolean(element && element.tagName && NON_TEXT_TAGS.has(element.tagName.toUpperCase()));
  }

  /**
   * @typedef {Object} HighlightSpan
   * @property {string} spanId
   * @property {string} text
   * @property {number} position
   */

  /**
   * @typedef {Object} HighlightGroup
   * @property {string} groupId
   * @property {string} color
   * @property {string} text
   * @property {number} updatedAt
   * @property {HighlightSpan[]} spans
   */

  /**
   * @typedef {Object} SelectionSnapshot
   * @property {Range} range
   * @property {string} text
   */

  /**
   * Move range boundaries that sit on elements onto the text nodes they mean.
   *
   * Browsers hand back element boundaries for triple-clicks, shift-clicks and
   * selections that end right after an inline element: `(p, 2)` for "after the
   * second child of p". The highlighter walks text nodes and reads boundaries
   * as text offsets, so an element boundary either drops the element's selected
   * children or highlights the ones before the offset. A boundary that already
   * sits in a text node is left alone; the same range object comes back when
   * nothing needed moving.
   *
   * Whitespace-only nodes are skipped in both directions: the last text node
   * before a "next paragraph, offset 0" boundary is usually the indentation
   * between the two blocks, and highlighting from it would give the saved quote
   * a stray trailing space.
   *
   * @param {Range} range
   * @returns {Range}
   */
  function clampRangeToTextNodes(range) {
    const startIsText = range.startContainer.nodeType === Node.TEXT_NODE;
    const endIsText = range.endContainer.nodeType === Node.TEXT_NODE;
    if (startIsText && endIsText) return range;

    const root = range.commonAncestorContainer;
    if (root.nodeType === Node.TEXT_NODE) return range;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return node.nodeValue && node.nodeValue.trim() !== ''
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    }, false);

    let first = null;
    let last = null;
    let node;
    while (node = walker.nextNode()) {
      const startInside = range.comparePoint(node, 0) === 0;
      const endInside = range.comparePoint(node, node.nodeValue.length) === 0;
      if (!first && startInside) first = node;
      if (endInside) last = node;
    }

    const startNode = startIsText ? range.startContainer : first;
    const endNode = endIsText ? range.endContainer : last;
    if (!startNode || !endNode) return range;

    const converted = document.createRange();
    converted.setStart(startNode, startIsText ? range.startOffset : 0);
    converted.setEnd(endNode, endIsText ? range.endOffset : endNode.nodeValue.length);
    if (converted.collapsed) return range;
    return converted;
  }

  /**
   * Convert selection range when all containers are the same node.
   * @param {Range} range
   * @param {Function} logger
   * @returns {Range}
   */
  function convertSelectionRange(range, logger = () => {}) {
    function normalizeText(text) {
      return (text || '').replace(/\s+/g, ' ').trim();
    }

    function getExactSelectionRoot(node, selectedText) {
      let current = node && node.nodeType === Node.TEXT_NODE ? node.parentNode : node;
      while (current && current !== document.body && current !== document.documentElement) {
        if (current.nodeType === Node.ELEMENT_NODE && normalizeText(current.textContent) === selectedText) {
          return current;
        }
        current = current.parentNode;
      }
      return null;
    }

    function getSelectionRootFromStartBoundary(startNode, startOffset, selectedText) {
      if (!startNode || startNode.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }

      const candidateChild = startNode.childNodes && startNode.childNodes[startOffset];
      let candidate = candidateChild && candidateChild.nodeType === Node.TEXT_NODE
        ? candidateChild.parentNode
        : candidateChild;

      while (candidate && candidate !== startNode) {
        if (candidate.nodeType === Node.ELEMENT_NODE && normalizeText(candidate.textContent) === selectedText) {
          return candidate;
        }
        candidate = candidate.parentNode;
      }

      return null;
    }

    function findMatchingElementInSubtree(root, selectedText) {
      if (!root || root.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }

      if (normalizeText(root.textContent) === selectedText) {
        return root;
      }

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null, false);
      let currentNode;
      while (currentNode = walker.nextNode()) {
        if (normalizeText(currentNode.textContent) === selectedText) {
          return currentNode;
        }
      }

      return null;
    }

    function getSelectionRootFromBoundaryRange(container, startOffset, endOffset, selectedText) {
      if (!container || container.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }

      const maxOffset = Math.min(endOffset, container.childNodes.length);
      for (let index = startOffset; index < maxOffset; index++) {
        const child = container.childNodes[index];
        if (!child) continue;

        if (child.nodeType === Node.ELEMENT_NODE) {
          const match = findMatchingElementInSubtree(child, selectedText);
          if (match) {
            return match;
          }
        } else if (child.nodeType === Node.TEXT_NODE) {
          const parent = child.parentNode;
          if (
            parent
            && parent !== container
            && parent.nodeType === Node.ELEMENT_NODE
            && normalizeText(parent.textContent) === selectedText
          ) {
            return parent;
          }
        }
      }

      return null;
    }

    function findLastSelectableTextNode(root) {
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            const parent = node.parentNode;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.classList && parent.classList.contains('text-highlighter-extension')) {
              return NodeFilter.FILTER_REJECT;
            }
            if (isNonTextElement(parent)) {
              return NodeFilter.FILTER_REJECT;
            }
            return node.textContent && node.textContent.trim() !== ''
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_REJECT;
          }
        },
        false
      );

      let lastNode = null;
      let currentNode;
      while (currentNode = walker.nextNode()) {
        lastNode = currentNode;
      }
      return lastNode;
    }

    function findFirstSelectableTextNode(root) {
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            const parent = node.parentNode;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.classList && parent.classList.contains('text-highlighter-extension')) {
              return NodeFilter.FILTER_REJECT;
            }
            if (isNonTextElement(parent)) {
              return NodeFilter.FILTER_REJECT;
            }
            return node.textContent && node.textContent.trim() !== ''
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_REJECT;
          }
        },
        false
      );

      return walker.nextNode();
    }

    function getVisibleTextStartOffset(text) {
      for (let i = 0; i < text.length; i++) {
        if (!/\s/.test(text[i])) {
          return i;
        }
      }
      return 0;
    }

    function getVisibleTextEndOffset(text) {
      for (let i = text.length - 1; i >= 0; i--) {
        if (!/\s/.test(text[i])) {
          return i + 1;
        }
      }
      return text.length;
    }

    const commonAncestor = range.commonAncestorContainer;
    const startContainer = range.startContainer;
    const selectedText = normalizeText(range.toString());
    const selectionRoot = selectedText !== ''
      ? (
          getExactSelectionRoot(startContainer, selectedText)
          || getSelectionRootFromStartBoundary(startContainer, range.startOffset, selectedText)
          || getSelectionRootFromBoundaryRange(startContainer, range.startOffset, range.endOffset, selectedText)
        )
      : null;

    // Triple-click selections on some pages can resolve to element boundaries:
    // start on the selected element itself and end at the next sibling block with
    // offset 0. Rebuild the range from the first/last text nodes of the exact
    // selected container before mutating the DOM.
    if (selectionRoot) {
      const firstTextNode = findFirstSelectableTextNode(selectionRoot);
      const lastTextNode = findLastSelectableTextNode(selectionRoot);
      if (firstTextNode && lastTextNode) {
        const startOffset = getVisibleTextStartOffset(firstTextNode.textContent || '');
        const endOffset = getVisibleTextEndOffset(lastTextNode.textContent || '');
        const convertedRange = document.createRange();
        convertedRange.setStart(firstTextNode, startOffset);
        convertedRange.setEnd(lastTextNode, endOffset);

        logger('Clamped Range To Selected Root:', {
          commonAncestorContainer: convertedRange.commonAncestorContainer,
          startContainer: convertedRange.startContainer,
          endContainer: convertedRange.endContainer,
          startOffset: convertedRange.startOffset,
          endOffset: convertedRange.endOffset,
        });

        return convertedRange;
      }
    }

    if (commonAncestor === startContainer) {
      if (commonAncestor.childNodes && range.startOffset < commonAncestor.childNodes.length) {
        const childNode = commonAncestor.childNodes[range.startOffset];

        if (childNode && childNode.nodeType === Node.TEXT_NODE) {
          const convertedRange = document.createRange();
          convertedRange.setStart(childNode, 0);
          convertedRange.setEnd(range.endContainer, range.endOffset);

          logger('Converted Range:', {
            commonAncestorContainer: convertedRange.commonAncestorContainer,
            startContainer: convertedRange.startContainer,
            endContainer: convertedRange.endContainer,
            startOffset: convertedRange.startOffset,
            endOffset: convertedRange.endOffset,
          });

          return clampRangeToTextNodes(convertedRange);
        }
      }
    }

    return clampRangeToTextNodes(range);
  }

  /**
   * Process selection range using tree traversal algorithm.
   * @param {Range} range
   * @param {string} color
   * @param {string} groupId
   * @returns {HTMLElement[]}
   */
  function processSelectionRange(range, color, groupId) {
    // The walk below reads both boundaries as text offsets.
    range = clampRangeToTextNodes(range);

    const commonAncestor = range.commonAncestorContainer;
    const startContainer = range.startContainer;
    const endContainer = range.endContainer;
    const startOffset = range.startOffset;
    const endOffset = range.endOffset;

    const highlightSpans = [];
    let currentSpan = null;
    let processingStarted = false;
    let spanCounter = 0;

    function createNewSpan() {
      const span = document.createElement('span');
      span.className = 'text-highlighter-extension';
      // color-core.js is injected first; a test that imports this file alone
      // gets the background without the derived text colour.
      const colorCore = window.TextHighlighterColorCore;
      if (colorCore) {
        colorCore.paintHighlight(span, color);
      } else {
        span.style.backgroundColor = color;
      }
      span.dataset.groupId = groupId;
      span.dataset.spanId = `${groupId}_${spanCounter++}`;
      return span;
    }

    function finalizeCurrentSpan() {
      if (currentSpan && currentSpan.textContent.trim() !== '') {
        highlightSpans.push(currentSpan);
      }
      currentSpan = null;
    }

    function isBlockElement(node) {
      return node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.includes(node.tagName);
    }

    function shouldSkipNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (isNonTextElement(node)) return true;
        if (node.classList && node.classList.contains('text-highlighter-extension')) {
          return true;
        }
      }
      return false;
    }

    function traverseNode(node) {
      if (processingStarted && node === endContainer) {
        if (node.nodeType === Node.TEXT_NODE) {
          if (!currentSpan) {
            currentSpan = createNewSpan();
          }

          const textContent = node.textContent;
          const selectedText = textContent.substring(0, endOffset);

          if (selectedText.trim() !== '') {
            const newTextNode = document.createTextNode(selectedText);
            currentSpan.appendChild(newTextNode);

            const remainingText = textContent.substring(endOffset);
            const parent = node.parentNode;

            if (remainingText) {
              const remainingTextNode = document.createTextNode(remainingText);
              parent.insertBefore(currentSpan, node);
              parent.insertBefore(remainingTextNode, node);
              parent.removeChild(node);
            } else {
              parent.replaceChild(currentSpan, node);
            }

            finalizeCurrentSpan();
          } else {
            finalizeCurrentSpan();
          }
        }
        return true;
      }

      if (!processingStarted && node === startContainer) {
        processingStarted = true;

        if (node.nodeType === Node.TEXT_NODE) {
          const textContent = node.textContent;

          if (startContainer === endContainer) {
            const selectedText = textContent.substring(startOffset, endOffset);

            if (selectedText.trim() !== '') {
              currentSpan = createNewSpan();
              const newTextNode = document.createTextNode(selectedText);
              currentSpan.appendChild(newTextNode);

              const beforeText = textContent.substring(0, startOffset);
              const afterText = textContent.substring(endOffset);

              const parent = node.parentNode;
              if (beforeText) {
                const beforeTextNode = document.createTextNode(beforeText);
                parent.insertBefore(beforeTextNode, node);
              }

              parent.insertBefore(currentSpan, node);

              if (afterText) {
                const afterTextNode = document.createTextNode(afterText);
                parent.insertBefore(afterTextNode, node);
              }

              parent.removeChild(node);
              finalizeCurrentSpan();
            }
            return true;
          } else {
            const selectedText = textContent.substring(startOffset);

            if (selectedText.trim() !== '') {
              currentSpan = createNewSpan();
              const newTextNode = document.createTextNode(selectedText);
              currentSpan.appendChild(newTextNode);

              const beforeText = textContent.substring(0, startOffset);
              const parent = node.parentNode;

              if (beforeText) {
                const beforeTextNode = document.createTextNode(beforeText);
                parent.insertBefore(beforeTextNode, node);
              }

              parent.replaceChild(currentSpan, node);
              finalizeCurrentSpan();
              currentSpan = createNewSpan();
            }
          }
        }
        return false;
      }

      if (processingStarted) {
        if (shouldSkipNode(node)) {
          return false;
        }

        if (range.comparePoint(node, 0) === 1) {
          return true;
        }

        if (node.nodeType === Node.TEXT_NODE) {
          const textContent = node.textContent;
          if (textContent.trim() !== '') {
            if (!currentSpan) {
              currentSpan = createNewSpan();
            }

            const newTextNode = document.createTextNode(textContent);
            currentSpan.appendChild(newTextNode);
            node.parentNode.replaceChild(currentSpan, node);
            finalizeCurrentSpan();
            currentSpan = createNewSpan();
          }
        } else if (node.nodeType === Node.ELEMENT_NODE && isBlockElement(node)) {
          finalizeCurrentSpan();
          currentSpan = null;
        }
      }

      return false;
    }

    function depthFirstTraversal(node) {
      if (traverseNode(node)) {
        return true;
      }

      // Nothing under a <style>, <script> or form field is page text. Wrapping
      // the CSS of an inline <style> (Wikipedia templates put one mid-sentence)
      // would also drop its rules: a stylesheet reads only its own text nodes.
      if (isNonTextElement(node)) {
        return false;
      }

      const children = Array.from(node.childNodes);
      for (const child of children) {
        if (depthFirstTraversal(child)) {
          return true;
        }
      }

      return false;
    }

    depthFirstTraversal(commonAncestor);
    finalizeCurrentSpan();
    bridgeHighlightGaps(highlightSpans);

    return highlightSpans;
  }

  // Inline elements that may sit between two spans of one highlight without
  // breaking the line, such as the <a> a link's text lives in.
  const INLINE_JOIN_TAGS = new Set([
    'A', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'INS',
    'CODE', 'KBD', 'SAMP', 'VAR', 'MARK', 'SMALL', 'BIG', 'SUB', 'SUP', 'ABBR',
    'ACRONYM', 'CITE', 'DFN', 'Q', 'TIME', 'DATA', 'FONT', 'LABEL', 'BDI', 'BDO',
  ]);

  // A gap between two spans of one highlight holds only whitespace and the
  // shells of inline elements; past this many nodes it is not one we join.
  const MAX_GAP_NODES = 32;

  // Elements that never render, so a gap may hold them without breaking the
  // line. Wikipedia templates drop a <style> in mid-sentence, for one.
  const INVISIBLE_GAP_TAGS = new Set(['STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META']);

  /**
   * What lies between two spans of one highlight, walked node by node. No
   * Range here: every live Range in the document is updated on each later DOM
   * change, and a restore makes thousands of them, so the cost went quadratic.
   * @param {Node} current
   * @param {Node} following
   * @returns {{text: string, textNodes: Text[]} | null} null when the two are
   *   not on one line: something other than inline formatting sits between
   *   them, such as a <br>, an image or a block boundary.
   */
  function inlineGapBetween(current, following) {
    if (!current.isConnected || !following.isConnected) return null;

    const isInline = node => node.nodeType !== Node.ELEMENT_NODE
      || INLINE_JOIN_TAGS.has(node.tagName.toUpperCase());

    let text = '';
    const textNodes = [];
    let node = current;
    let steps = 0;

    // Leave `node`'s subtree for the next node in document order. Every element
    // closed on the way out is a boundary the gap crosses.
    const advancePast = (from) => {
      let cursor = from;
      while (cursor && !cursor.nextSibling) {
        cursor = cursor.parentNode;
        if (!cursor || !isInline(cursor)) return null;
      }
      return cursor ? cursor.nextSibling : null;
    };

    node = advancePast(node);
    while (node && node !== following) {
      if (++steps > MAX_GAP_NODES) return null;

      if (node.nodeType === Node.ELEMENT_NODE
        && INVISIBLE_GAP_TAGS.has(node.tagName.toUpperCase())
        && !node.contains(following)) {
        node = advancePast(node);
        continue;
      }

      if (!isInline(node)) return null;

      if (node.nodeType === Node.TEXT_NODE) {
        text += node.nodeValue;
        textNodes.push(node);
      }

      // Enter elements, both inline shells in the gap and the ones that lead
      // down to `following`.
      node = node.firstChild || advancePast(node);
    }

    return node === following ? { text, textNodes } : null;
  }

  /**
   * A highlight is one span per text node, so text that runs into a link
   * becomes separate spans, each with its own margin, padding, rounded corners
   * and hover ring. Mark the sides where two spans of the same highlight touch,
   * with no text, line break or block between them, so the stylesheet can draw
   * them as one band.
   * @param {HTMLElement[]} spans - one highlight's spans in document order
   */
  function markHighlightJoins(spans) {
    if (!spans) return;
    const list = Array.from(spans);
    const joins = list.map(() => ({ prev: false, next: false }));

    for (let i = 0; i < list.length - 1; i++) {
      const gap = inlineGapBetween(list[i], list[i + 1]);
      if (!gap || gap.text !== '') continue;

      joins[i].next = true;
      joins[i + 1].prev = true;
    }

    list.forEach((span, index) => {
      const { prev, next } = joins[index];
      const value = [prev && 'prev', next && 'next'].filter(Boolean).join(' ');
      if (value) {
        span.dataset.thJoin = value;
      } else if (span.dataset.thJoin !== undefined) {
        delete span.dataset.thJoin;
      }
    });
  }

  /**
   * The walk that builds a highlight skips whitespace-only text nodes, so the
   * space between two adjacent links (`<a>one</a> <a>two</a>`) stays unpainted
   * and splits the band. Paint such a space with a filler span of the same
   * group, then mark the joins.
   *
   * Fillers are left out of `spans`, so they are not saved as span records:
   * the legacy restore matches saved span texts by search, and a lone space
   * would match anywhere. They still carry the group id, so removing,
   * recolouring and hovering the group reach them.
   * @param {HTMLElement[]} spans - one highlight's spans in document order
   * @returns {HTMLElement[]} the filler spans it added
   */
  function bridgeHighlightGaps(spans) {
    if (!spans) return [];
    const list = Array.from(spans);
    // One span means nothing to join; most highlights end here.
    if (list.length < 2) return [];

    const ordered = [];
    const fillers = [];

    for (let i = 0; i < list.length; i++) {
      ordered.push(list[i]);
      if (i === list.length - 1) break;

      const gap = inlineGapBetween(list[i], list[i + 1]);
      if (!gap || gap.text === '' || gap.text.trim() !== '') continue;

      gap.textNodes.forEach(textNode => {
        if (textNode.nodeValue === '') return;
        const filler = list[i].cloneNode(false);
        delete filler.dataset.spanId;
        filler.dataset.thFiller = 'true';
        textNode.parentNode.insertBefore(filler, textNode);
        filler.appendChild(textNode);
        ordered.push(filler);
        fillers.push(filler);
      });
    }

    markHighlightJoins(ordered);
    return fillers;
  }

  /**
   * @param {Range} range
   * @returns {boolean}
   */
  function selectionOverlapsHighlight(range) {
    const existingHighlights = document.querySelectorAll('.text-highlighter-extension');
    for (const highlight of existingHighlights) {
      if (range.intersectsNode(highlight)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The groups whose spans the range touches, in document order.
   * @param {Range} range
   * @returns {Set<string>}
   */
  function overlappingHighlightGroupIds(range) {
    const groupIds = new Set();
    document.querySelectorAll('.text-highlighter-extension[data-group-id]').forEach(highlight => {
      if (range.intersectsNode(highlight)) {
        groupIds.add(highlight.dataset.groupId);
      }
    });
    return groupIds;
  }

  /**
   * Create a memoized "is this element rendered" test for one tree walk.
   *
   * getComputedStyle forces a style recalc, and walking every text node's
   * ancestor chain re-resolves the same elements once per sibling. The returned
   * function stops at the first cached ancestor and writes the outcome back onto
   * every element on the path, so later text nodes under the same ancestors
   * resolve in a single lookup.
   *
   * Layout cannot change during a synchronous walk, but it can between walks, so
   * callers must create a resolver per pass rather than sharing a long-lived one.
   *
   * @returns {function(Element): boolean}
   */
  function createVisibilityResolver() {
    const cache = new Map();

    return function isDisplayed(element) {
      const path = [];
      let el = element;
      let displayed = true;

      while (el && el !== document.body && el !== document.documentElement) {
        const cached = cache.get(el);
        if (cached !== undefined) {
          displayed = cached;
          break;
        }

        path.push(el);

        if (window.getComputedStyle(el).display === 'none') {
          displayed = false;
          break;
        }

        el = el.parentNode;
      }

      path.forEach(visited => cache.set(visited, displayed));

      return displayed;
    };
  }

  /**
   * Build a normalized text model from a root node.
   * @param {Node} root - The root element to build the model from (e.g., document.body).
   * @param {Object} [options]
   * @param {boolean} [options.includeHighlightedText] - Count text already inside
   *   highlight spans as page text. A restore needs this, so that a pass running
   *   after some highlights are applied still sees the offsets and surrounding
   *   context the saved selectors were resolved against.
   * @returns {Object} { text: string, segments: Array }
   */
  function buildNormalizedTextModel(root, options = {}) {
    const includeHighlightedText = options.includeHighlightedText === true;
    let normalizedText = '';
    const segments = [];
    let currentLength = 0;

    const isDisplayed = createVisibilityResolver();

    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: function(node) {
          const parent = node.parentNode;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (!includeHighlightedText
            && parent.classList
            && parent.classList.contains('text-highlighter-extension')) {
            return NodeFilter.FILTER_REJECT;
          }
          if (isNonTextElement(parent)) {
            return NodeFilter.FILTER_REJECT;
          }
          if (!isDisplayed(parent)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      },
      false
    );

    let currentNode;
    while (currentNode = walker.nextNode()) {
      const rawText = currentNode.nodeValue;
      if (!rawText) continue;

      let nText = '';
      const mapping = [];

      for (let i = 0; i < rawText.length; i++) {
        const char = rawText[i];
        if (/\s/.test(char)) {
          if (nText.length === 0 || nText[nText.length - 1] !== ' ') {
            nText += ' ';
            mapping.push(i);
          }
        } else {
          nText += char;
          mapping.push(i);
        }
      }

      if (nText.length > 0) {
        segments.push({
          node: currentNode,
          normalizedStart: currentLength,
          normalizedEnd: currentLength + nText.length,
          normalizedToRaw: mapping,
        });
        normalizedText += nText;
        currentLength += nText.length;
      }
    }

    return { text: normalizedText, segments };
  }

  /**
   * Convert a DOM range to a text position using the normalized model.
   * @param {Object} model - The normalized text model.
   * @param {Range} range - The DOM range.
   * @returns {Object|null} { start: number, end: number }
   */
  function rangeToTextPosition(model, range) {
    // An element boundary has no offset in the model. It used to be estimated
    // from the raw selection string, whose newlines and indentation made the
    // saved quote longer than the text on screen - it spilled into the next
    // block, or started before the selection when the start was the element.
    range = clampRangeToTextNodes(range);
    if (
      range.startContainer.nodeType !== Node.TEXT_NODE
      || range.endContainer.nodeType !== Node.TEXT_NODE
    ) {
      return null;
    }

    let startPos = -1;
    let endPos = -1;

    // Helper to find normalized offset for a node and raw offset
    function findNormalizedOffset(node, offset) {
      for (const segment of model.segments) {
        if (segment.node === node) {
          if (offset === 0) return segment.normalizedStart;
          if (offset >= node.nodeValue.length) return segment.normalizedEnd;

          for (let i = 0; i < segment.normalizedToRaw.length; i++) {
            if (segment.normalizedToRaw[i] === offset) {
              return segment.normalizedStart + i;
            }
          }
          // Fallback if exactly matching offset not in mapping (e.g. collapsed spaces)
          for (let i = 0; i < segment.normalizedToRaw.length; i++) {
            if (segment.normalizedToRaw[i] > offset) {
              return segment.normalizedStart + i;
            }
          }
          return segment.normalizedEnd;
        }
      }
      return -1;
    }

    startPos = findNormalizedOffset(range.startContainer, range.startOffset);
    endPos = findNormalizedOffset(range.endContainer, range.endOffset);

    if (startPos !== -1 && endPos !== -1 && endPos >= startPos) {
      return { start: startPos, end: endPos };
    }
    return null;
  }

  /**
   * Build a quote selector for a range.
   * @param {Object} model - The normalized text model.
   * @param {Range} range - The DOM range.
   * @param {Object} [options]
   * @returns {Object|null} { exact: string, prefix: string, suffix: string }
   */
  function buildQuoteSelector(model, range, options = {}) {
    const pos = rangeToTextPosition(model, range);
    if (!pos) return null;

    const prefixLen = options.prefixLen || 24;
    const suffixLen = options.suffixLen || 24;

    const exact = model.text.substring(pos.start, pos.end);
    let prefixStart = pos.start - prefixLen;
    if (prefixStart < 0) prefixStart = 0;
    const prefix = model.text.substring(prefixStart, pos.start);

    let suffixEnd = pos.end + suffixLen;
    if (suffixEnd > model.text.length) suffixEnd = model.text.length;
    const suffix = model.text.substring(pos.end, suffixEnd);

    return { exact, prefix, suffix };
  }

  /**
   * Resolve a quote selector against a text model.
   * @param {Object} model - The normalized text model.
   * @param {Object} selector - The quote selector { exact, prefix, suffix }.
   * @param {string} exactText - The exact text to find.
   * @param {Object} [hints] - Optional hints like { textPosition: { start, end } }.
   * @returns {Object|null} { start: number, end: number }
   */
  function resolveQuoteSelector(model, selector, exactText, hints = {}) {
    if (!selector || !exactText) return null;

    const candidates = [];
    let searchIdx = 0;

    // 1. Find all exact match candidates
    while (searchIdx < model.text.length) {
      const idx = model.text.indexOf(exactText, searchIdx);
      if (idx === -1) break;

      candidates.push({ start: idx, end: idx + exactText.length });
      searchIdx = idx + 1; // can be +exactText.length if we assume no overlap
    }

    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    // 2. Score candidates based on prefix/suffix match and position hint
    let bestCandidate = candidates[0];
    let maxScore = -1;

    for (const c of candidates) {
      let score = 0;

      // Score prefix
      if (selector.prefix) {
        const expectedPrefixStart = Math.max(0, c.start - selector.prefix.length);
        const actualPrefix = model.text.substring(expectedPrefixStart, c.start);
        if (actualPrefix.endsWith(selector.prefix)) {
          score += 100;
        } else {
          // Partial match score could be added here
          // simple overlap match
          for(let i = Math.min(selector.prefix.length, actualPrefix.length); i > 0; i--) {
             if (actualPrefix.endsWith(selector.prefix.substring(selector.prefix.length - i))) {
                score += i;
                break;
             }
          }
        }
      }

      // Score suffix
      if (selector.suffix) {
        const expectedSuffixEnd = Math.min(model.text.length, c.end + selector.suffix.length);
        const actualSuffix = model.text.substring(c.end, expectedSuffixEnd);
        if (actualSuffix.startsWith(selector.suffix)) {
          score += 100;
        } else {
           for(let i = Math.min(selector.suffix.length, actualSuffix.length); i > 0; i--) {
             if (actualSuffix.startsWith(selector.suffix.substring(0, i))) {
                score += i;
                break;
             }
          }
        }
      }

      // Tie-breaker: textPosition hint
      if (hints.textPosition && hints.textPosition.start !== undefined) {
         const dist = Math.abs(c.start - hints.textPosition.start);
         // subtract distance penalty
         score -= Math.min(50, dist / 100);
      }

      if (score > maxScore) {
        maxScore = score;
        bestCandidate = c;
      }
    }

    return bestCandidate;
  }

  /**
   * Convert normalized text offsets back to a DOM Range.
   * @param {Object} model - The normalized text model.
   * @param {number} start - The start normalized offset.
   * @param {number} end - The end normalized offset.
   * @returns {Range|null}
   */
  function normalizedOffsetsToRange(model, start, end) {
    if (start < 0 || end > model.text.length || start >= end) return null;

    let startNode = null;
    let startRawOffset = 0;
    let endNode = null;
    let endRawOffset = 0;

    for (const segment of model.segments) {
      // Find start
      if (!startNode && start >= segment.normalizedStart && start < segment.normalizedEnd) {
        startNode = segment.node;
        const localOffset = start - segment.normalizedStart;
        startRawOffset = segment.normalizedToRaw[localOffset];
      }

      // Find end
      if (!endNode && end > segment.normalizedStart && end <= segment.normalizedEnd) {
        endNode = segment.node;
        const localOffset = end - segment.normalizedStart - 1;
        // The end is exclusive, so we find the raw index of the last character
        // and add 1 to it.
        endRawOffset = segment.normalizedToRaw[localOffset] + 1;
      }

      if (startNode && endNode) break;
    }

    if (startNode && endNode) {
      const range = document.createRange();
      try {
        range.setStart(startNode, startRawOffset);
        range.setEnd(endNode, endRawOffset);
        return range;
      } catch (e) {
        return null;
      }
    }

    return null;
  }

  /**
   * The region of page text a group's spans cover, in the model's offsets.
   *
   * The spans are the group's live elements in document order. The region runs
   * from the first text in the first span to the last text in the last span, so
   * it also covers any unhighlighted text between spans of the same group -
   * which is the text a merge with that group should keep. The model must
   * include highlighted text, or the spans' own text nodes are not in it.
   *
   * @param {Object} model
   * @param {HTMLElement[]} spans
   * @returns {{start: number, end: number}|null}
   */
  function highlightGroupTextRegion(model, spans) {
    if (!spans || spans.length === 0) return null;

    const range = document.createRange();
    range.setStart(spans[0], 0);
    range.setEnd(spans[spans.length - 1], spans[spans.length - 1].childNodes.length);

    return rangeToTextPosition(model, range);
  }

  /**
   * @param {object} params
   * @param {string} params.groupId
   * @param {string} params.color
   * @param {string} params.selectedText
   * @param {HTMLElement[]} params.highlightSpans
   * @param {Object} [params.selectors]
   * @param {function(HTMLElement): number} [params.getSpanPosition]
   * @returns {HighlightGroup}
   */
  function buildHighlightGroup({
    groupId,
    color,
    selectedText,
    highlightSpans,
    selectors,
    getSpanPosition,
  }) {
    const resolvePosition = getSpanPosition || ((span) => {
      const rect = span.getBoundingClientRect();
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      return rect.top + scrollTop;
    });

    const group = {
      groupId,
      color,
      text: selectedText,
      updatedAt: Date.now(),
      spans: [],
    };

    if (selectors) {
      group.selectors = selectors;
    }

    highlightSpans.forEach((span, index) => {
      const spanId = `${groupId}_${index}`;
      span.dataset.groupId = groupId;
      span.dataset.spanId = spanId;
      group.spans.push({
        spanId,
        text: span.textContent,
        position: resolvePosition(span),
      });
    });

    return group;
  }

  window.TextHighlighterCore = {
    isNonTextElement,
    clampRangeToTextNodes,
    convertSelectionRange,
    processSelectionRange,
    markHighlightJoins,
    bridgeHighlightGaps,
    selectionOverlapsHighlight,
    overlappingHighlightGroupIds,
    highlightGroupTextRegion,
    buildHighlightGroup,
    createVisibilityResolver,
    buildNormalizedTextModel,
    rangeToTextPosition,
    buildQuoteSelector,
    resolveQuoteSelector,
    normalizedOffsetsToRange,
  };
})();
