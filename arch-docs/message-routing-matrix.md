# Message Routing Matrix

Source of truth: `background/message-router.js`

| action | request fields | response fields | side effects | handler |
|---|---|---|---|---|
| `getPlatformInfo` | none | `platform`, `isMobile` | none | `handleGetPlatformInfo` |
| `openExtensionPage` | `page` (`pagesList` \| `settings`) | `success`, `opened?`, `error?` | focuses the tab already showing the page, or creates one (refreshes an existing pages list) | `handleOpenExtensionPage` |
| `getColors` | none | `colors` | none | `handleGetColors` |
| `saveSettings` | `minimapVisible?`, `selectionControlsVisible?`, `oneClickHighlightEnabled?` | `success`, `error?` | local storage write, settings broadcast, sync save | `handleSaveSettings` |
| `getHighlights` | `url` | `highlights` | local storage read | `handleGetHighlights` |
| `clearCustomColors` | none | `success`, `noCustomColors?`, `error?` | local storage write, context menu update, tab broadcast | `handleClearCustomColors` |
| `addColor` | `color` | `success`, `colors?`, `error?` | local storage write, context menu update, tab broadcast | `handleAddColor` |
| `updateCustomColor` | `id`, `color` | `success`, `colors?`, `exists?`, `error?` | local storage write, context menu update, tab broadcast | `handleUpdateCustomColor` |
| `updateCustomColorName` | `id`, `name` | `success`, `colors?`, `exists?`, `error?` | local storage write, context menu update, tab broadcast | `handleUpdateCustomColorName` |
| `removeCustomColor` | `id` | `success`, `colors?`, `error?` | local storage write, context menu update, tab broadcast | `handleRemoveCustomColor` |
| `reorderCustomColors` | `ids` | `success`, `colors?`, `mismatch?`, `error?` | local storage write, context menu update, tab broadcast | `handleReorderCustomColors` |
| `getShortcutColorMap` | none | `success`, `shortcutColorMap`, `error?` | local storage read | `handleGetShortcutColorMap` |
| `saveShortcutColorMap` | `shortcutColorMap` | `success`, `error?` | local storage write, context menu update | `handleSaveShortcutColorMap` |
| `saveHighlights` | `url`, `highlights` | `success`, `error?` | local storage write/remove, sync write/remove | `handleSaveHighlights` |
| `deleteHighlight` | `url`, `groupId`, `notifyRefresh?` | `success`, `highlights?`, `error?` | local storage write/remove, sync write/remove, tab broadcast (optional) | `handleDeleteHighlight` |
| `clearAllHighlights` | `url`, `notifyRefresh?` | `success`, `error?` | local storage remove, sync remove, tab broadcast (optional) | `handleClearAllHighlights` |
| `getAllHighlightedPages` | none | `success`, `pages`, `error?` | local storage read | `handleGetAllHighlightedPages` |
| `deleteAllHighlightedPages` | none | `success`, `deletedCount`, `error?` | local storage remove, sync clear | `handleDeleteAllHighlightedPages` |
| `importPages` | `pages` (`url`, `title`, `highlights`) | `success`, `importedCount`, `error?` | local storage write (stamped with the import time, replaced groups tombstoned, url tombstones cleared), sync write, tab broadcast | `handleImportPages` |
| `getCloudSyncStatus` | none | `success`, `enabled`, `code`, `lastSyncedAt`, `lastError`, `lastTrimmedCount` | local storage read | `handleGetCloudSyncStatus` |
| `enableCloudSync` | none | `success`, `code`, `error?` | local storage write, Cloudflare Worker fetch (pull-merge-push) | `handleEnableCloudSync` |
| `pairCloudSync` | `code` | `success`, `error?` | local storage write, Cloudflare Worker fetch (pull-merge-push) | `handlePairCloudSync` |
| `disableCloudSync` | none | `success`, `error?` | local storage write | `handleDisableCloudSync` |
| `resetCloudSyncCode` | none | `success`, `error?` | local storage write | `handleResetCloudSyncCode` |
| `triggerCloudSync` | none | `success`, `error?` | local storage read/write, tab broadcast, Cloudflare Worker fetch (pull-merge-push) | `handleTriggerCloudSync` |
| `openSyncPairLink` | `fragment` (accepted only from the top frame of the pair page, by `sender`) | `success`, `error?` | session storage write (pending code), navigates the sender tab to `settings.html?pair=1` | `handleOpenSyncPairLink` |
| `takeSyncPairRequest` | none (accepted only from an extension page, by `sender`) | `success`, `code` (null when none waits or it expired) | session storage read/remove | `handleTakeSyncPairRequest` |

## Notes
- Unknown actions return `{ success: false, error }`.
- Page-to-page actions (`refreshPagesList`) are not handled here: the router returns without responding so the extension page they target can answer. The pages list listens for it on `runtime.onMessage`.
- All handlers respond asynchronously through `runtime.onMessage`.
