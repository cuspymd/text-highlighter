import '../content-scripts/site-core.js';

describe('site-core', () => {
  const site = window.TextHighlighterSiteCore;

  describe('siteKeyForUrl', () => {
    it('names a page by its host', () => {
      expect(site.siteKeyForUrl('https://news.example.com/a/b?c=1#d')).toBe('news.example.com');
    });

    it('treats www. and the bare host as one site', () => {
      expect(site.siteKeyForUrl('https://www.example.com/')).toBe('example.com');
      expect(site.siteKeyForUrl('http://example.com/')).toBe('example.com');
    });

    it('keeps other subdomains apart', () => {
      expect(site.siteKeyForUrl('https://blog.example.com/')).not.toBe(site.siteKeyForUrl('https://example.com/'));
    });

    it('ignores case, the port and a trailing dot', () => {
      expect(site.siteKeyForUrl('https://WWW.Example.COM:8443/')).toBe('example.com');
      expect(site.siteKeyForUrl('https://example.com./')).toBe('example.com');
    });

    it.each([
      'chrome://extensions/',
      'about:blank',
      'file:///home/user/page.html',
      'moz-extension://abc/popup.html',
      'not a url',
      '',
      undefined,
    ])('has no site for %s', url => {
      expect(site.siteKeyForUrl(url)).toBeNull();
    });
  });

  describe('isSiteDisabled', () => {
    const stored = { 'example.com': 1000 };

    it('is true on every page of a turned-off site, www. or not', () => {
      expect(site.isSiteDisabled(stored, 'https://example.com/a')).toBe(true);
      expect(site.isSiteDisabled(stored, 'https://www.example.com/b')).toBe(true);
    });

    it('is false on another site or subdomain', () => {
      expect(site.isSiteDisabled(stored, 'https://news.example.com/')).toBe(false);
      expect(site.isSiteDisabled(stored, 'https://example.org/')).toBe(false);
    });

    it.each([undefined, null, [], 'example.com', 42])('reads %p as nothing turned off', value => {
      expect(site.isSiteDisabled(value, 'https://example.com/')).toBe(false);
    });

    it('does not take an inherited name for a site', () => {
      expect(site.isSiteDisabled({}, 'https://constructor/')).toBe(false);
    });
  });

  describe('withSiteDisabled', () => {
    it('adds a site with the time it was turned off', () => {
      expect(site.withSiteDisabled(undefined, 'example.com', true, 5)).toEqual({ 'example.com': 5 });
    });

    it('removes a site that is turned back on and keeps the rest', () => {
      const stored = { 'example.com': 1, 'example.org': 2 };
      expect(site.withSiteDisabled(stored, 'example.com', false, 9)).toEqual({ 'example.org': 2 });
    });

    it('leaves the map it was given as it was', () => {
      const stored = { 'example.com': 1 };
      site.withSiteDisabled(stored, 'example.org', true, 2);
      site.withSiteDisabled(stored, 'example.com', false, 2);
      expect(stored).toEqual({ 'example.com': 1 });
    });

    it('changes nothing without a site', () => {
      expect(site.withSiteDisabled({ 'example.com': 1 }, null, true, 2)).toEqual({ 'example.com': 1 });
    });
  });

  describe('listDisabledSites', () => {
    it('lists the most recently turned off first, then by name', () => {
      const stored = { 'b.example': 1, 'a.example': 1, 'c.example': 3 };
      expect(site.listDisabledSites(stored).map(entry => entry.site)).toEqual(['c.example', 'a.example', 'b.example']);
    });

    it('is empty when nothing is stored', () => {
      expect(site.listDisabledSites(undefined)).toEqual([]);
    });
  });
});
