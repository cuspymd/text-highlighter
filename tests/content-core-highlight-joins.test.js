import '../content-scripts/content-core.js';

// A highlight that runs into a link is one span per text node. The sides where
// two of its spans touch are marked so the stylesheet can draw one band.
describe('markHighlightJoins', () => {
  const core = window.TextHighlighterCore;

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function highlightAcross(startNode, startOffset, endNode, endOffset) {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return core.processSelectionRange(range, '#FFEB3B', 'g1');
  }

  it('joins the spans on either side of a link', () => {
    document.body.innerHTML = '<p>Read the <a href="#">official docs</a> before asking.</p>';
    const p = document.querySelector('p');
    const spans = highlightAcross(p.firstChild, 2, p.lastChild, 10);

    expect(spans.map(span => span.textContent)).toEqual(['ad the ', 'official docs', ' before as']);
    expect(spans.map(span => span.dataset.thJoin)).toEqual(['next', 'prev next', 'prev']);
  });

  it('joins a link nested in inline formatting', () => {
    document.body.innerHTML = '<p>See <strong><a href="#">this</a></strong> page.</p>';
    const p = document.querySelector('p');
    const spans = highlightAcross(p.firstChild, 0, p.lastChild, 5);

    expect(spans.map(span => span.dataset.thJoin)).toEqual(['next', 'prev next', 'prev']);
  });

  it('leaves a single-span highlight unmarked', () => {
    document.body.innerHTML = '<p>Plain sentence.</p>';
    const text = document.querySelector('p').firstChild;
    const spans = highlightAcross(text, 0, text, 5);

    expect(spans).toHaveLength(1);
    expect(spans[0].dataset.thJoin).toBeUndefined();
  });

  it('paints the space between adjacent links with a filler and joins through it', () => {
    document.body.innerHTML = '<p><a href="#">one</a> <a href="#">two</a></p>';
    const [first, second] = document.querySelectorAll('a');
    const spans = highlightAcross(first.firstChild, 0, second.firstChild, 3);

    // The returned spans, the ones saved, stay text-only.
    expect(spans.map(span => span.textContent)).toEqual(['one', 'two']);

    const all = Array.from(document.querySelectorAll('.text-highlighter-extension'));
    expect(all.map(span => span.textContent)).toEqual(['one', ' ', 'two']);
    expect(all.map(span => span.dataset.thJoin)).toEqual(['next', 'prev next', 'prev']);

    const filler = all[1];
    expect(filler.dataset.thFiller).toBe('true');
    expect(filler.dataset.groupId).toBe('g1');
    expect(filler.dataset.spanId).toBeUndefined();
    expect(filler.style.backgroundColor).toBe(spans[0].style.backgroundColor);
    expect(filler.parentNode).toBe(document.querySelector('p'));
  });

  it('paints whitespace nested in inline elements between links', () => {
    document.body.innerHTML = '<p><a href="#">one</a><span>\n  </span><a href="#">two</a></p>';
    const [first, second] = document.querySelectorAll('a');
    highlightAcross(first.firstChild, 0, second.firstChild, 3);

    const all = Array.from(document.querySelectorAll('.text-highlighter-extension'));
    expect(all.map(span => span.textContent)).toEqual(['one', '\n  ', 'two']);
    expect(all[1].parentNode.tagName).toBe('SPAN');
  });

  it('does not paint whitespace between blocks', () => {
    document.body.innerHTML = '<div><p>first</p>\n  <p>second</p></div>';
    const [first, second] = document.querySelectorAll('p');
    highlightAcross(first.firstChild, 0, second.firstChild, 6);

    const all = Array.from(document.querySelectorAll('.text-highlighter-extension'));
    expect(all.map(span => span.textContent)).toEqual(['first', 'second']);
  });

  it('joins across an inline <style>, as Wikipedia templates insert', () => {
    document.body.innerHTML = '<p>See <a href="#">Ink</a><style>.x{color:red}</style>'
      + '<sup><a href="#">[note]</a></sup> here.</p>';
    const p = document.querySelector('p');
    highlightAcross(p.firstChild, 0, p.lastChild, 5);

    const all = Array.from(document.querySelectorAll('.text-highlighter-extension'));
    expect(all.map(span => span.textContent)).toEqual(['See ', 'Ink', '[note]', ' here']);
    expect(all.map(span => span.dataset.thJoin)).toEqual(['next', 'prev next', 'prev next', 'prev']);
    // The stylesheet keeps its own text node, so its rules still apply.
    const style = document.querySelector('style');
    expect(style.childNodes).toHaveLength(1);
    expect(style.firstChild.nodeType).toBe(Node.TEXT_NODE);
    expect(style.textContent).toBe('.x{color:red}');
  });

  it('does not paint a gap that holds text', () => {
    document.body.innerHTML = '<p><a href="#">one</a> and <a href="#">two</a></p>';
    const [first, second] = document.querySelectorAll('a');
    highlightAcross(first.firstChild, 0, second.firstChild, 3);

    const all = Array.from(document.querySelectorAll('.text-highlighter-extension'));
    expect(all.some(span => span.dataset.thFiller)).toBe(false);
  });

  it('does not join across a block boundary', () => {
    document.body.innerHTML = '<div><p>first</p><p>second</p></div>';
    const [first, second] = document.querySelectorAll('p');
    const spans = highlightAcross(first.firstChild, 0, second.firstChild, 6);

    expect(spans).toHaveLength(2);
    expect(spans.map(span => span.dataset.thJoin)).toEqual([undefined, undefined]);
  });

  it('does not join across a line break', () => {
    document.body.innerHTML = '<p><b>first</b><br><b>second</b></p>';
    const [first, second] = document.querySelectorAll('b');
    const spans = highlightAcross(first.firstChild, 0, second.firstChild, 6);

    expect(spans).toHaveLength(2);
    expect(spans.map(span => span.dataset.thJoin)).toEqual([undefined, undefined]);
  });

  it('marks spans the restore path built by itself', () => {
    document.body.innerHTML = '<p><span class="text-highlighter-extension">a</span>'
      + '<a href="#"><span class="text-highlighter-extension">b</span></a></p>';
    const spans = Array.from(document.querySelectorAll('.text-highlighter-extension'));
    core.markHighlightJoins(spans);

    expect(spans.map(span => span.dataset.thJoin)).toEqual(['next', 'prev']);
  });
});
