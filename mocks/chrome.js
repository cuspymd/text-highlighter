import { jest } from '@jest/globals';

/**
 * Tab messages must go out in the promise form: a callback never runs on Firefox,
 * where the third argument is an options object. Chrome's four-argument overload
 * puts the callback after those options, so every argument past the message has
 * to be checked - a guard that only looks at the third one waves that form
 * through. See "Extension API calls" in AGENTS.md.
 */
export function assertNoTabMessageCallback(optionalArgs) {
  if (optionalArgs.some(arg => typeof arg === 'function')) {
    throw new Error(
      'tabs.sendMessage was called with a callback, which never runs on Firefox. ' +
      'Use the promise form - send tab messages through sendMessageToTab().'
    );
  }
}

/**
 * Background messages go out in the promise form too. The signature differs from
 * the tab one - the callback is the second argument here - but the reason to
 * refuse it is the same: one shape for both browsers, and one shape for the
 * error handling, since a background that is not listening rejects rather than
 * setting lastError.
 */
export function assertNoRuntimeMessageCallback(optionalArgs) {
  if (optionalArgs.some(arg => typeof arg === 'function')) {
    throw new Error(
      'runtime.sendMessage was called with a callback. Use the promise form: ' +
      'await it, and catch the rejection a missing background gives you.'
    );
  }
}

const contextMenuItems = [];

export default {
  runtime: {
    // A mock that only returns a promise stays silent about the callback form,
    // which is the very failure mode being guarded.
    sendMessage: jest.fn((message, ...optionalArgs) => {
      assertNoRuntimeMessageCallback(optionalArgs);
      return Promise.resolve({ success: true });
    }),
    onMessage: {
      addListener: jest.fn(),
    },
    onInstalled: {
      addListener: jest.fn(),
    },
    onStartup: {
      addListener: jest.fn(),
    },
    getPlatformInfo: jest.fn(() => Promise.resolve({ os: 'mac' })),
    getManifest: jest.fn(() => ({ version: '2.17.0' })),
    getURL: jest.fn(path => `chrome-extension://test/${path}`),
    lastError: null,
  },
  i18n: {
    getMessage: jest.fn(key => key),
  },
  storage: {
    local: {
      get: jest.fn((keys, callback) => {
        const result = {};
        if (callback) callback(result);
        return Promise.resolve(result);
      }),
      set: jest.fn((items, callback) => {
        if (callback) callback();
        return Promise.resolve();
      }),
      remove: jest.fn((keys, callback) => {
        if (callback) callback();
        return Promise.resolve();
      }),
      // storage.local's own change event: called with the changes alone, no
      // area name, unlike storage.onChanged below.
      onChanged: {
        addListener: jest.fn(),
      },
    },
    sync: {
      get: jest.fn(() => Promise.resolve({})),
      set: jest.fn(() => Promise.resolve()),
      remove: jest.fn(() => Promise.resolve()),
    },
    onChanged: {
      addListener: jest.fn(),
    }
  },
  // Holds the items like the browser does, across calls and across a module
  // reload - the browser keeps the menu when the background restarts.
  contextMenus: {
    items: contextMenuItems,
    create: jest.fn((item) => {
      contextMenuItems.push({ ...item });
      return item.id;
    }),
    removeAll: jest.fn(() => {
      contextMenuItems.length = 0;
      return Promise.resolve();
    }),
    onClicked: {
      addListener: jest.fn(),
    },
  },
  tabs: {
    query: jest.fn(() => Promise.resolve([])),
    get: jest.fn(tabId => Promise.resolve({ id: tabId, url: 'https://example.com/' })),
    create: jest.fn(() => Promise.resolve({ id: 1 })),
    update: jest.fn(() => Promise.resolve({})),
    // A mock that only returns a promise stays silent about the callback form,
    // which is the very failure mode being guarded.
    sendMessage: jest.fn((tabId, message, ...optionalArgs) => {
      assertNoTabMessageCallback(optionalArgs);
      return Promise.resolve();
    }),
    onActivated: {
      addListener: jest.fn(),
    },
  },
  // Absent on Firefox Android, so pages that use it check for it first.
  windows: {
    getAll: jest.fn(() => Promise.resolve([])),
    create: jest.fn(() => Promise.resolve({ id: 1 })),
    update: jest.fn(() => Promise.resolve({})),
  },
  commands: {
    getAll: jest.fn(() => Promise.resolve([])),
    onCommand: {
      addListener: jest.fn(),
    },
  },
  alarms: {
    create: jest.fn(() => Promise.resolve()),
    get: jest.fn(() => Promise.resolve(undefined)),
    onAlarm: {
      addListener: jest.fn(),
    },
  },
};
