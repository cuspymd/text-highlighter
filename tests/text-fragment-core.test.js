import '../content-scripts/text-fragment-core.js';

const { buildTextDirective, appendTextDirective } = window.TextHighlighterTextFragmentCore;

describe('text fragment directive for a highlight', () => {
  it('quotes a short one-line highlight whole', () => {
    expect(buildTextDirective({ text: 'quick brown fox' })).toBe('text=quick%20brown%20fox');
  });

  it('collapses whitespace and encodes the characters the directive uses', () => {
    expect(buildTextDirective({ text: '  well-known,\t fish & chips ' }))
      .toBe('text=well%2Dknown%2C%20fish%20%26%20chips');
  });

  it('widens a highlight that starts or ends inside a word to the whole word', () => {
    expect(buildTextDirective({
      text: 'ick brown fo',
      prefix: 'The qu',
      suffix: 'x jumps',
    })).toBe('text=quick%20brown%20fox');
  });

  it('leaves the edges alone when they already fall between words', () => {
    expect(buildTextDirective({
      text: 'brown fox',
      prefix: 'The quick ',
      suffix: ', jumps',
    })).toBe('text=brown%20fox');
  });

  it('turns a highlight across paragraphs into a start,end range', () => {
    expect(buildTextDirective({
      text: 'First paragraph has several words\n\nSecond one ends right here',
    })).toBe('text=First%20paragraph%20has,ends%20right%20here');
  });

  it('turns a very long one-line highlight into a range', () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    expect(buildTextDirective({ text: words }))
      .toBe('text=word0%20word1%20word2,word77%20word78%20word79');
  });

  it('cuts range edges of text without spaces by length', () => {
    const line = '你'.repeat(200) + '\n' + '好'.repeat(200);
    const directive = buildTextDirective({ text: line });
    const [start, end] = directive.slice('text='.length).split(',').map(decodeURIComponent);
    expect(start).toBe('你'.repeat(40));
    expect(end).toBe('好'.repeat(40));
  });

  it('adds the words before the highlight only when the quote is ambiguous', () => {
    const pageText = 'See the note. Read the note. Keep the note.';
    expect(buildTextDirective({
      text: 'the note',
      prefix: 'See the note. Read ',
      pageText,
    })).toBe('text=the%20note.%20Read-,the%20note');

    expect(buildTextDirective({
      text: 'Keep the note',
      prefix: 'note. Read the note. ',
      pageText,
    })).toBe('text=Keep%20the%20note');
  });

  it('gives no directive for blank text', () => {
    expect(buildTextDirective({ text: ' \n ' })).toBeNull();
    expect(buildTextDirective()).toBeNull();
  });
});

describe('appending the directive to the page URL', () => {
  it('starts a fragment when the URL has none', () => {
    expect(appendTextDirective('https://example.com/a?b=1', 'text=x'))
      .toBe('https://example.com/a?b=1#:~:text=x');
  });

  it('keeps the page fragment that is already there', () => {
    expect(appendTextDirective('https://example.com/a#section', 'text=x'))
      .toBe('https://example.com/a#section:~:text=x');
  });

  it('replaces a directive the URL already carries', () => {
    expect(appendTextDirective('https://example.com/a#:~:text=old', 'text=new'))
      .toBe('https://example.com/a#:~:text=new');
  });
});
