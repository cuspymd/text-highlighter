(() => {
  // Builds a link that opens the page scrolled to one highlight, for people who
  // do not have Marks: a URL text fragment (`#:~:text=`), which the browser
  // resolves on its own. See https://wicg.github.io/scroll-to-text-fragment/.
  //
  // The browser matches a fragment only on whole words, and a `textStart` with
  // no `textEnd` only inside one block of the page. So a highlight that starts
  // or ends inside a word is widened to the whole word, and one that spans
  // paragraphs - or is too long to quote whole - becomes a start,end range.

  // Same cut-off Chromium's own "Copy link to highlight" uses.
  const MAX_EXACT_LENGTH = 300;
  // Words quoted at each end of a range.
  const RANGE_EDGE_WORDS = 3;
  // An edge longer than this (text without spaces, as in Chinese or Japanese)
  // is cut to this many characters instead.
  const MAX_EDGE_LENGTH = 40;
  // Words of context put in front when the quoted text appears more than once.
  const PREFIX_WORDS = 3;

  const WORD_CHAR = /[\p{L}\p{N}_]/u;
  const TRAILING_WORD = /[\p{L}\p{N}_]+$/u;
  const LEADING_WORD = /^[\p{L}\p{N}_]+/u;

  function collapseWhitespace(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  // encodeURIComponent leaves '-' alone, and '-' is part of the directive's
  // syntax (`prefix-,` and `,-suffix`).
  function encodeTerm(term) {
    return encodeURIComponent(term).replace(/-/g, '%2D');
  }

  function countOccurrences(haystack, needle) {
    if (!haystack || !needle) return 0;
    let count = 0;
    let index = haystack.indexOf(needle);
    while (index !== -1) {
      count++;
      index = haystack.indexOf(needle, index + 1);
    }
    return count;
  }

  function firstWords(line) {
    const words = line.split(' ');
    const head = words.slice(0, RANGE_EDGE_WORDS).join(' ');
    return head.length <= MAX_EDGE_LENGTH ? head : line.slice(0, MAX_EDGE_LENGTH);
  }

  function lastWords(line) {
    const words = line.split(' ');
    const tail = words.slice(-RANGE_EDGE_WORDS).join(' ');
    return tail.length <= MAX_EDGE_LENGTH ? tail : line.slice(-MAX_EDGE_LENGTH);
  }

  // The last few whole words of the context before the highlight. Its first
  // word may have been cut by the selector's fixed length, so it is dropped.
  function prefixWords(prefix) {
    const words = collapseWhitespace(prefix).split(' ').filter(Boolean);
    if (words.length < 2) return '';
    return words.slice(1).slice(-PREFIX_WORDS).join(' ');
  }

  /**
   * Build the `text=` directive for one highlight.
   *
   * @param {Object} input
   * @param {string} input.text     The highlighted text as stored (line breaks
   *                                between blocks kept).
   * @param {string} [input.prefix] Page text just before it (the quote selector's prefix).
   * @param {string} [input.suffix] Page text just after it (the quote selector's suffix).
   * @param {string} [input.pageText] The page's text with whitespace collapsed,
   *                                used to tell whether the quote is ambiguous.
   * @returns {string|null} e.g. `text=foo%20bar`, or null when there is no text.
   */
  function buildTextDirective({ text, prefix = '', suffix = '', pageText = '' } = {}) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map(collapseWhitespace)
      .filter(Boolean);
    if (lines.length === 0) return null;

    // Widen a start or end that falls inside a word to the whole word.
    let before = String(prefix || '');
    let after = String(suffix || '');
    if (WORD_CHAR.test(lines[0][0])) {
      const partial = before.match(TRAILING_WORD);
      if (partial) {
        lines[0] = partial[0] + lines[0];
        before = before.slice(0, -partial[0].length);
      }
    }
    const lastIndex = lines.length - 1;
    if (WORD_CHAR.test(lines[lastIndex][lines[lastIndex].length - 1])) {
      const partial = after.match(LEADING_WORD);
      if (partial) {
        lines[lastIndex] = lines[lastIndex] + partial[0];
        after = after.slice(partial[0].length);
      }
    }

    let textStart;
    let textEnd = null;
    if (lines.length === 1 && lines[0].length <= MAX_EXACT_LENGTH) {
      textStart = lines[0];
    } else {
      textStart = firstWords(lines[0]);
      textEnd = lastWords(lines[lastIndex]);
    }

    // A quote that appears more than once goes to its first occurrence unless
    // the words before it single it out.
    const terms = [];
    const normalizedPage = collapseWhitespace(pageText);
    if (countOccurrences(normalizedPage, textStart) > 1) {
      const context = prefixWords(before);
      if (context) terms.push(`${encodeTerm(context)}-`);
    }
    terms.push(encodeTerm(textStart));
    if (textEnd) terms.push(encodeTerm(textEnd));

    return `text=${terms.join(',')}`;
  }

  /**
   * Append a text directive to a page URL, keeping any fragment the page
   * already has and replacing any directive already there.
   *
   * @param {string} pageUrl
   * @param {string} directive  From buildTextDirective.
   * @returns {string}
   */
  function appendTextDirective(pageUrl, directive) {
    const url = String(pageUrl || '');
    const delimiterIndex = url.indexOf(':~:');
    const base = delimiterIndex === -1 ? url : url.slice(0, delimiterIndex);
    if (!directive) return base;
    return base.includes('#')
      ? `${base}:~:${directive}`
      : `${base}#:~:${directive}`;
  }

  window.TextHighlighterTextFragmentCore = {
    MAX_EXACT_LENGTH,
    buildTextDirective,
    appendTextDirective,
  };
})();
