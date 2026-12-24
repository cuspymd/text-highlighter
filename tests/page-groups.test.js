import {
  groupPagesBySite,
  LOCAL_FILES_SITE,
  OTHER_SITE,
  siteKeyForPageUrl,
} from '../shared/page-groups.js';

describe('siteKeyForPageUrl', () => {
  it.each([
    ['https://example.com/a', 'example.com'],
    ['https://www.example.com/a', 'example.com'],
    ['https://m.example.com/a', 'example.com'],
    ['http://WWW.Example.COM./a?b#c', 'example.com'],
    ['https://example.com:8443/a', 'example.com'],
  ])('folds %s into %s', (url, site) => {
    expect(siteKeyForPageUrl(url)).toBe(site);
  });

  it('keeps other subdomains apart', () => {
    expect(siteKeyForPageUrl('https://news.example.com/a')).toBe('news.example.com');
    expect(siteKeyForPageUrl('https://www.news.example.com/a')).toBe('news.example.com');
  });

  it('drops a prefix only when a dotted host is left', () => {
    expect(siteKeyForPageUrl('https://m.com/a')).toBe('m.com');
    expect(siteKeyForPageUrl('https://www.com/a')).toBe('www.com');
  });

  it('puts every file: page in one group', () => {
    expect(siteKeyForPageUrl('file:///home/me/a.html')).toBe(LOCAL_FILES_SITE);
    expect(siteKeyForPageUrl('file:///C:/b.html')).toBe(LOCAL_FILES_SITE);
  });

  it.each([undefined, '', 'not a url', 'about:blank', 'data:text/html,hi'])(
    'puts %p in the other group', url => {
      expect(siteKeyForPageUrl(url)).toBe(OTHER_SITE);
    },
  );
});

describe('groupPagesBySite', () => {
  const page = (url, highlightCount, extra = {}) => ({ url, highlightCount, highlights: [], ...extra });

  it('orders sites by their first page and keeps each site\'s pages in order', () => {
    const pages = [
      page('https://a.test/new', 1),
      page('https://b.test/x', 2),
      page('https://www.a.test/mid', 3),
      page('https://m.a.test/old', 4),
    ];

    const groups = groupPagesBySite(pages);

    expect(groups.map(group => group.site)).toEqual(['a.test', 'b.test']);
    expect(groups[0].pages.map(p => p.url)).toEqual([
      'https://a.test/new', 'https://www.a.test/mid', 'https://m.a.test/old',
    ]);
    expect(groups[0]).toMatchObject({ pageCount: 3, highlightCount: 8 });
    expect(groups[1]).toMatchObject({ pageCount: 1, highlightCount: 2 });
  });

  it('counts the highlight list when a page has no count', () => {
    const [group] = groupPagesBySite([{ url: 'https://a.test/', highlights: [{}, {}] }]);
    expect(group.highlightCount).toBe(2);
  });

  it('returns no groups for no pages', () => {
    expect(groupPagesBySite([])).toEqual([]);
    expect(groupPagesBySite(undefined)).toEqual([]);
  });
});
