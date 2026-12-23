import fs from 'fs';
import {
  FEEDBACK_FORM_URL,
  buildFeedbackUrl,
  describeBrowser,
} from '../shared/feedback-link.js';

const UA = {
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0',
  firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0',
  chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  opera: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 OPR/127.0.0.0',
  whale: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Whale/4.35.351.12 Safari/537.36',
  chromeOS: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
};

describe('describeBrowser', () => {
  it('names the browser, its major version and the system', () => {
    expect(describeBrowser(UA.firefoxAndroid, 'android')).toBe('Firefox 162 / Android');
    expect(describeBrowser(UA.chromeWindows, 'win')).toBe('Chrome 143 / Windows');
  });

  it('prefers the token of a Chromium browser that renames itself over Chrome', () => {
    expect(describeBrowser(UA.edge, 'win')).toBe('Edge 143 / Windows');
    expect(describeBrowser(UA.opera, 'win')).toBe('Opera 127 / Windows');
    expect(describeBrowser(UA.whale, 'win')).toBe('Whale 4 / Windows');
  });

  it('takes the system from getPlatformInfo over the user agent', () => {
    expect(describeBrowser(UA.chromeMac, 'linux')).toBe('Chrome 143 / Linux');
  });

  it('falls back to the user agent when getPlatformInfo gave nothing', () => {
    expect(describeBrowser(UA.firefoxAndroid)).toBe('Firefox 162 / Android');
    expect(describeBrowser(UA.firefoxWindows, undefined)).toBe('Firefox 162 / Windows');
    expect(describeBrowser(UA.chromeMac, 'unknown-os')).toBe('Chrome 143 / macOS');
    expect(describeBrowser(UA.chromeOS)).toBe('Chrome 143 / ChromeOS');
  });

  it('keeps whatever part it could tell, and is empty when it could tell nothing', () => {
    expect(describeBrowser('SomethingElse/1.0', 'mac')).toBe('macOS');
    expect(describeBrowser(UA.chromeWindows.replace('Windows NT 10.0; Win64; x64', 'X'))).toBe('Chrome 143');
    expect(describeBrowser('')).toBe('');
    expect(describeBrowser(undefined)).toBe('');
  });
});

describe('buildFeedbackUrl', () => {
  it('fills in the version and the browser, URL-encoded', () => {
    expect(buildFeedbackUrl({ version: '2.17.0', browser: 'Firefox 162 / Android' })).toBe(
      `${FEEDBACK_FORM_URL}?usp=pp_url&entry.1980918190=2.17.0&entry.498184352=Firefox%20162%20%2F%20Android`,
    );
  });

  it('carries the two fields and nothing else', () => {
    const url = new URL(buildFeedbackUrl({ version: '2.17.0', browser: 'Chrome 143 / Windows' }));
    expect(url.origin + url.pathname).toBe(FEEDBACK_FORM_URL);
    expect([...url.searchParams.keys()]).toEqual(['usp', 'entry.1980918190', 'entry.498184352']);
    expect(url.searchParams.get('entry.498184352')).toBe('Chrome 143 / Windows');
  });

  it('encodes characters that would break the address', () => {
    const url = new URL(buildFeedbackUrl({ version: '1+2&x=y', browser: 'A #b' }));
    expect(url.searchParams.get('entry.1980918190')).toBe('1+2&x=y');
    expect(url.searchParams.get('entry.498184352')).toBe('A #b');
    expect(url.hash).toBe('');
  });

  it('leaves out a field it has no value for', () => {
    expect(buildFeedbackUrl({ version: '2.17.0', browser: '' })).toBe(
      `${FEEDBACK_FORM_URL}?usp=pp_url&entry.1980918190=2.17.0`,
    );
    expect(buildFeedbackUrl({})).toBe(FEEDBACK_FORM_URL);
    expect(buildFeedbackUrl()).toBe(FEEDBACK_FORM_URL);
  });

  it('is the address settings.html links to before the script runs', () => {
    const html = fs.readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
    const link = html.match(/id="feedback-link"[\s\S]*?href="([^"]+)"/);
    expect(link?.[1]).toBe(FEEDBACK_FORM_URL);
  });
});
