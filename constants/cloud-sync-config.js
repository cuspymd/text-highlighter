// Base URL of the deployed Cloudflare Worker (see worker/README.md for deployment steps).
// Replace this placeholder with your actual *.workers.dev URL after `wrangler deploy`,
// and update the matching host_permissions entry in manifest.json / manifest-firefox.json.
export const CLOUD_SYNC_ENDPOINT_BASE = 'https://text-highlighter-sync.cuspymd.workers.dev';

export const CLOUD_SYNC_ALARM_NAME = 'cloudSyncAlarm';
export const CLOUD_SYNC_ALARM_PERIOD_MINUTES = 15;
export const CLOUD_SYNC_MAX_BODY_BYTES = 1_000_000;

// The stored sync error when the server could not be reached at all. Browsers
// word that failure differently, and in English only, so the settings page
// recognises this value and says it in the user's language.
export const CLOUD_SYNC_NETWORK_ERROR = 'network-error';

// Share of CLOUD_SYNC_MAX_BODY_BYTES at which the settings page starts warning
// that the cloud copy is nearly full. Past the limit the oldest pages are left
// out of the cloud copy (trimBlobToFit), so the warning has to come early
// enough for the user to act before that happens.
export const CLOUD_SYNC_USAGE_WARNING_RATIO = 0.8;

// The page a "connect a phone" QR code opens: the Marks docs site on GitHub
// Pages (docs/pair/). The sync code rides in the URL fragment, which browsers
// never send to the server. content-scripts/sync-pair-link.js runs on this page
// only (its manifest match must stay in step with these two values) and hands
// the fragment to the background, which asks for confirmation on the settings
// page before pairing.
export const SYNC_PAIR_PAGE_ORIGIN = 'https://cuspymd.github.io';
export const SYNC_PAIR_PAGE_PATH = '/text-highlighter/pair/';
// How long the settings page shows the QR code before taking it down.
export const SYNC_PAIR_QR_DISPLAY_SECONDS = 60;
// How long a scanned link waits for its confirmation on the settings page.
export const SYNC_PAIR_REQUEST_TTL_MS = 5 * 60 * 1000;
