// Which sites Marks is turned off on. No extension API is used here, so the
// popup and the settings page import this file as well as the content scripts
// reading it off `window`.
(() => {
  // Kept in step with STORAGE_KEYS.DISABLED_SITES in constants/storage-keys.js,
  // which the content scripts cannot import.
  const DISABLED_SITES_KEY = 'disabledSites';

  /**
   * The name a site is turned off under: the page's host, lower-cased, with a
   * leading `www.` dropped, so `www.example.com` and `example.com` are one site.
   * Other subdomains stay apart - `news.example.com` is its own site.
   *
   * Only http and https pages have one. Anything else - the browser's own
   * pages, `file:` urls, extension pages - returns null and cannot be turned
   * off, because there is no host to name it by.
   *
   * @param {string} url
   * @returns {string|null}
   */
  function siteKeyForUrl(url) {
    if (typeof url !== 'string' || url === '') return null;
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host) return null;
    const site = host.startsWith('www.') ? host.slice(4) : host;
    return site || null;
  }

  /**
   * The stored value as a plain map of site to the time it was turned off.
   * Anything else - nothing stored yet, or a value of the wrong shape - reads
   * as no site turned off rather than throwing in a content script.
   *
   * @param {unknown} value
   * @returns {Record<string, number>}
   */
  function normalizeDisabledSites(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const sites = {};
    Object.keys(value).forEach((site) => {
      const disabledAt = Number(value[site]);
      sites[site] = Number.isFinite(disabledAt) ? disabledAt : 0;
    });
    return sites;
  }

  /**
   * Whether Marks is turned off on the page at `url`.
   *
   * @param {unknown} disabledSites  The stored value.
   * @param {string} url
   * @returns {boolean}
   */
  function isSiteDisabled(disabledSites, url) {
    const site = siteKeyForUrl(url);
    if (!site) return false;
    return Object.prototype.hasOwnProperty.call(normalizeDisabledSites(disabledSites), site);
  }

  /**
   * A copy of the stored map with `site` turned off or back on. The map it was
   * given is left as it was.
   *
   * @param {unknown} disabledSites
   * @param {string} site  A site key, as siteKeyForUrl gives it.
   * @param {boolean} disabled
   * @param {number} now  When it was turned off, in milliseconds.
   * @returns {Record<string, number>}
   */
  function withSiteDisabled(disabledSites, site, disabled, now) {
    const sites = normalizeDisabledSites(disabledSites);
    if (!site) return sites;
    if (disabled) {
      sites[site] = now;
    } else {
      delete sites[site];
    }
    return sites;
  }

  /**
   * The turned-off sites for the settings list, the most recently turned off
   * first and by name after that.
   *
   * @param {unknown} disabledSites
   * @returns {{ site: string, disabledAt: number }[]}
   */
  function listDisabledSites(disabledSites) {
    const sites = normalizeDisabledSites(disabledSites);
    return Object.keys(sites)
      .map(site => ({ site, disabledAt: sites[site] }))
      .sort((a, b) => (b.disabledAt - a.disabledAt) || a.site.localeCompare(b.site));
  }

  window.TextHighlighterSiteCore = {
    DISABLED_SITES_KEY,
    siteKeyForUrl,
    normalizeDisabledSites,
    isSiteDisabled,
    withSiteDisabled,
    listDisabledSites,
  };
})();
