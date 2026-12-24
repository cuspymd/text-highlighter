// Grouping the pages list by site. No extension API is used here, so the
// grouping is tested directly rather than through the page script.

// The group every file: page goes into. Neither key can be a host name, so
// they never meet a real site.
export const LOCAL_FILES_SITE = 'file:';
// Anything with no host and not a file: an unparseable url, or a scheme with
// no host of its own.
export const OTHER_SITE = '';

// Prefixes that name the same site rather than a different one: the www. host
// and the mobile m. host of a site show the same pages.
const SAME_SITE_PREFIXES = ['www.', 'm.'];

/**
 * The site a page belongs to in the pages list: its host, lower-cased, with a
 * leading `www.` or `m.` dropped, so `www.example.com`, `m.example.com` and
 * `example.com` are one site. Other subdomains stay apart - `news.example.com`
 * is its own site.
 *
 * A prefix is dropped only when what is left still has a dot, so `m.com` stays
 * `m.com` rather than becoming `com`.
 *
 * This is a looser key than the one Marks is turned off by
 * (`content-scripts/site-core.js`), which keeps `m.` apart: grouping only
 * changes how the list is drawn, so folding the mobile host in costs nothing.
 *
 * @param {string} url
 * @returns {string} The host, LOCAL_FILES_SITE or OTHER_SITE.
 */
export function siteKeyForPageUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (error) {
    return OTHER_SITE;
  }
  if (parsed.protocol === 'file:') return LOCAL_FILES_SITE;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return OTHER_SITE;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return OTHER_SITE;
  for (const prefix of SAME_SITE_PREFIXES) {
    if (host.startsWith(prefix) && host.slice(prefix.length).includes('.')) {
      return host.slice(prefix.length);
    }
  }
  return host;
}

function pageHighlightCount(page) {
  if (Number.isFinite(page?.highlightCount)) return page.highlightCount;
  return Array.isArray(page?.highlights) ? page.highlights.length : 0;
}

/**
 * The pages, grouped by site.
 *
 * Groups come in the order their first page appears, and each group keeps its
 * pages in the order given. The list hands them over already sorted, so with
 * newest first the site with the most recent highlight leads, and with oldest
 * first the site with the oldest one does - the sort button means the same in
 * both views.
 *
 * @param {Array<object>} pages
 * @returns {Array<{site: string, pages: Array<object>, pageCount: number, highlightCount: number}>}
 */
export function groupPagesBySite(pages) {
  const groups = new Map();
  for (const page of pages || []) {
    const site = siteKeyForPageUrl(page?.url);
    let group = groups.get(site);
    if (!group) {
      group = { site, pages: [], pageCount: 0, highlightCount: 0 };
      groups.set(site, group);
    }
    group.pages.push(page);
    group.pageCount += 1;
    group.highlightCount += pageHighlightCount(page);
  }
  return [...groups.values()];
}
