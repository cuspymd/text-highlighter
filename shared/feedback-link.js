/**
 * The "Send Feedback" link on the settings page.
 *
 * It opens a Google Form that anyone can answer without an account, so people
 * who would never open a GitHub issue can still report a problem. The form has
 * two optional fields this module fills in through the address: the Marks
 * version and the browser. Those two are all it carries - never a page address,
 * a highlight or anything else of the user's. The user reads the form and
 * decides whether to send it, so nothing leaves the browser by itself, which is
 * why the Firefox manifest's data collection declaration can stay "none".
 *
 * Kept free of extension APIs so a test can call it directly; settings.js
 * passes in what it read from the browser.
 */

export const FEEDBACK_FORM_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSciaqrCf7bZyUnByFfefTQNi0dtI2-DLeKjipDtF73KDp60BA/viewform';

// The form's own ids for its "Marks version" and "Browser" questions.
const VERSION_ENTRY = 'entry.1980918190';
const BROWSER_ENTRY = 'entry.498184352';

// runtime.getPlatformInfo().os, as people call it.
const OS_NAMES = {
  android: 'Android',
  cros: 'ChromeOS',
  fuchsia: 'Fuchsia',
  ios: 'iOS',
  linux: 'Linux',
  mac: 'macOS',
  openbsd: 'OpenBSD',
  win: 'Windows',
};

// Checked in order: Chromium browsers that rename themselves keep "Chrome/" in
// their user agent too, so their own token has to win before Chrome's.
const BROWSER_TOKENS = [
  ['Firefox', /\bFirefox\/(\d+)/],
  ['Edge', /\bEdg(?:A|iOS)?\/(\d+)/],
  ['Opera', /\bOPR\/(\d+)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
  ['Whale', /\bWhale\/(\d+)/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/],
];

// Only used when getPlatformInfo did not answer.
const UA_OS_TOKENS = [
  ['Android', /\bAndroid\b/],
  ['ChromeOS', /\bCrOS\b/],
  ['iOS', /\b(?:iPhone|iPad)\b/],
  ['Windows', /\bWindows\b/],
  ['macOS', /\bMac OS X\b|\bMacintosh\b/],
  ['Linux', /\bLinux\b/],
];

/**
 * A short label for the browser, like "Firefox 162 / Android".
 *
 * @param {string} userAgent navigator.userAgent
 * @param {string} [os] runtime.getPlatformInfo().os, when the browser gave it
 * @returns {string} the label, or '' when nothing could be told
 */
export function describeBrowser(userAgent, os) {
  const ua = typeof userAgent === 'string' ? userAgent : '';

  let browser = '';
  for (const [name, pattern] of BROWSER_TOKENS) {
    const match = ua.match(pattern);
    if (match) {
      browser = `${name} ${match[1]}`;
      break;
    }
  }

  let system = (os && OS_NAMES[os]) || '';
  if (!system) {
    const found = UA_OS_TOKENS.find(([, pattern]) => pattern.test(ua));
    system = found ? found[0] : '';
  }

  return [browser, system].filter(Boolean).join(' / ');
}

/**
 * The form's address with the version and browser filled in. A value that is
 * empty is left out, so the field stays blank rather than holding junk.
 *
 * @param {{ version?: string, browser?: string }} [details]
 * @returns {string}
 */
export function buildFeedbackUrl({ version, browser } = {}) {
  const params = new URLSearchParams();
  if (version) params.set(VERSION_ENTRY, version);
  if (browser) params.set(BROWSER_ENTRY, browser);
  if ([...params.keys()].length === 0) return FEEDBACK_FORM_URL;

  // URLSearchParams writes spaces as "+", which Google Forms also reads as a
  // space, but %20 is what the form's own prefilled links use.
  return `${FEEDBACK_FORM_URL}?usp=pp_url&${params.toString().replace(/\+/g, '%20')}`;
}
