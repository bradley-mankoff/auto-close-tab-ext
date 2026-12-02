import browser from 'webextension-polyfill';
import type { ExtensionMessage } from '../shared/types';
import { logFailure } from '../shared/log';
import {
  getSettings as realGetSettings,
  saveSettings as realSaveSettings,
  getGraveyard as realGetGraveyard,
  getLockedTabs as realGetLockedTabs,
  lockTab as realLockTab,
  unlockTab as realUnlockTab,
  exportAllData as realExportAllData,
  importData as realImportData,
} from '../shared/storage';
import {
  restoreTab as realRestoreTab,
  removeEntry as realRemoveEntry,
  clearAll as realClearAll,
  stashTab as realStashTab,
  syncBadge as realSyncBadge,
} from './graveyard';
import {
  getAllTrackedTabIds as realGetAllTrackedTabIds,
  getLastAccessed as realGetLastAccessed,
  getStage as realGetStage,
  ensureReady as realEnsureReady,
  isPaused as realIsPaused,
  setPause as realSetPause,
  getVisitedTabIds as realGetVisitedTabIds,
} from './tab-tracker';
import {
  refreshVisualsForAllTabs as realRefreshVisualsForAllTabs,
  currentAgingMessageFor as realCurrentAgingMessageFor,
} from './timer-manager';

/**
 * Port for the background message handler's dependencies. Each field defaults
 * to the real module implementation, so production calls setupMessageListener()
 * with no arguments and tests pass only the stand-ins they need.
 */
export interface MessageHandlerDeps {
  getSettings: typeof realGetSettings;
  saveSettings: typeof realSaveSettings;
  getGraveyard: typeof realGetGraveyard;
  getLockedTabs: typeof realGetLockedTabs;
  lockTab: typeof realLockTab;
  unlockTab: typeof realUnlockTab;
  exportAllData: typeof realExportAllData;
  importData: typeof realImportData;
  restoreTab: typeof realRestoreTab;
  removeEntry: typeof realRemoveEntry;
  clearAll: typeof realClearAll;
  stashTab: typeof realStashTab;
  syncBadge: typeof realSyncBadge;
  getAllTrackedTabIds: typeof realGetAllTrackedTabIds;
  getLastAccessed: typeof realGetLastAccessed;
  getStage: typeof realGetStage;
  ensureReady: typeof realEnsureReady;
  isPaused: typeof realIsPaused;
  setPause: typeof realSetPause;
  getVisitedTabIds: typeof realGetVisitedTabIds;
  refreshVisualsForAllTabs: typeof realRefreshVisualsForAllTabs;
  currentAgingMessageFor: typeof realCurrentAgingMessageFor;
}

const defaultMessageHandlerDeps: MessageHandlerDeps = {
  getSettings: realGetSettings,
  saveSettings: realSaveSettings,
  getGraveyard: realGetGraveyard,
  getLockedTabs: realGetLockedTabs,
  lockTab: realLockTab,
  unlockTab: realUnlockTab,
  exportAllData: realExportAllData,
  importData: realImportData,
  restoreTab: realRestoreTab,
  removeEntry: realRemoveEntry,
  clearAll: realClearAll,
  stashTab: realStashTab,
  syncBadge: realSyncBadge,
  getAllTrackedTabIds: realGetAllTrackedTabIds,
  getLastAccessed: realGetLastAccessed,
  getStage: realGetStage,
  ensureReady: realEnsureReady,
  isPaused: realIsPaused,
  setPause: realSetPause,
  getVisitedTabIds: realGetVisitedTabIds,
  refreshVisualsForAllTabs: realRefreshVisualsForAllTabs,
  currentAgingMessageFor: realCurrentAgingMessageFor,
};

function isExtensionSender(sender: browser.Runtime.MessageSender): boolean {
  const extOrigin = browser.runtime.getURL('');

  return !!sender.url?.startsWith(extOrigin);
}

// Every message type the background handles. An unknown sender can only reach
// the switch below with one of these discriminants; anything else is ignored.
const KNOWN_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'CONTENT_READY',
  'FETCH_FAVICON_REQUEST',
  'GET_GRAVEYARD',
  'GET_SETTINGS',
  'GET_TAB_STATES',
  'RESTORE_TAB',
  'REMOVE_GRAVEYARD_ENTRY',
  'CLEAR_GRAVEYARD',
  'STASH_CURRENT_TAB',
  'SAVE_SETTINGS',
  'LOCK_TAB',
  'UNLOCK_TAB',
  'GET_LOCKED_TABS',
  'GET_VISITED_TABS',
  'GET_PAUSE_STATE',
  'SET_PAUSE_STATE',
  'EXPORT_DATA',
  'IMPORT_DATA',
]);

/** Parse one incoming runtime message at the I/O boundary; typed values flow from here. */
function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (typeof value !== 'object' || value === null) {return false;}

  if (!('type' in value)) {return false;}

  const type: unknown = value.type;

  return typeof type === 'string' && KNOWN_MESSAGE_TYPES.has(type);
}

function isAllowedFaviconUrl(url: string): boolean {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  // Only allow http/https
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  // URL.hostname lower-cases and, for IPv6, wraps in brackets: `[::1]`.
  const host = parsed.hostname.toLowerCase();

  // IPv6: loopback and unique-local (fc00::/7 -> fc.. / fd..). Bracketed form.
  if (host.startsWith('[')) {
    const inner = host.slice(1, -1);

    if (inner === '::1' || inner.startsWith('fc') || inner.startsWith('fd') ||
        inner.startsWith('fe80') /* link-local */) {
      return false;
    }
  }

  // Named hosts that never point at the public internet.
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return false;
  }

  // A bare hostname with no dot (e.g. "router", "nas") resolves only on the
  // local network — reject it; a real public favicon host is always dotted.
  const isIpLiteral = host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host);

  if (!isIpLiteral && !host.includes('.')) {
    return false;
  }

  // Private / internal IPv4 ranges.
  if (
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('0.') ||
    host.startsWith('169.254.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return false;
  }

  // NOTE: a public hostname that resolves (via DNS) to a private address is not
  // caught here — that needs resolution we cannot do in-page. Following no
  // redirects (below) removes the redirect-based rebinding vector; the DNS-name
  // vector is a documented residual limitation.
  return true;
}

const MAX_FAVICON_BYTES = 1024 * 1024; // 1 MB

/**
 * Fetch a favicon from the privileged background context and return it as a
 * data: URL, or null if anything about the response is untrustworthy.
 *
 * Security-relevant choices, all because the URL is page-controlled and this
 * context holds <all_urls>:
 *   - redirects are rejected (redirect:'error'), so a public URL cannot bounce
 *     the privileged fetch onto a private address (SSRF). A 30x favicon
 *     simply isn't dimmed.
 *   - credentials are omitted, so the request carries no cookies.
 *   - the body is read through a reader with a hard byte cap, so a response
 *     with no/By-lying Content-Length cannot buffer unbounded memory.
 *   - only image/* content types are accepted, so arbitrary bytes are never
 *     handed back to be set as an <img> source.
 */
const FAVICON_FETCH_TIMEOUT_MS = 10_000;

async function fetchFaviconDataUrl(url: string): Promise<string | null> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), FAVICON_FETCH_TIMEOUT_MS);

  try {
    // redirect:'error' — do NOT follow redirects. Following them would issue a
    // second, privileged request to a page-chosen location (an internal host,
    // a router endpoint) before any re-validation could run. A favicon that
    // 30x-redirects simply isn't dimmed; correctness costs nothing here.
    const res = await fetch(url, { redirect: 'error', credentials: 'omit', signal: controller.signal });

    if (!res.ok) {return null;}

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

    if (!contentType.startsWith('image/')) {return null;}

    const declared = res.headers.get('content-length');

    if (declared && Number(declared) > MAX_FAVICON_BYTES) {return null;}

    const reader = res.body?.getReader();

    if (!reader) {return null;}

    const chunks: Array<Uint8Array> = [];
    let total = 0;

    for (;;) {
      const { done, value } = await reader.read();

      if (done) {break;}

      if (value) {
        total += value.byteLength;

        if (total > MAX_FAVICON_BYTES) {
          await reader.cancel().catch(() => {});

          return null;
        }

        chunks.push(value);
      }
    }

    const bytes = new Uint8Array(total);
    let offset = 0;

    for (const c of chunks) { bytes.set(c, offset); offset += c.byteLength; }

    let binary = '';

    for (let i = 0; i < bytes.length; i++) {binary += String.fromCharCode(bytes[i]);}

    return `data:${contentType};base64,${btoa(binary)}`;
  } finally {
    clearTimeout(deadline);
  }
}

export function setupMessageListener(overrides: Partial<MessageHandlerDeps> = {}): void {
  const deps: MessageHandlerDeps = { ...defaultMessageHandlerDeps, ...overrides };
  browser.runtime.onMessage.addListener(
    // oxlint-disable-next-line anti-slop/no-unknown-parameters, quality/no-unknown-returns -- runtime.onMessage dictates this signature; the message is parsed first thing inside by isExtensionMessage and each branch returns its own domain type.
    (message: unknown, sender: browser.Runtime.MessageSender): Promise<unknown> | undefined => {
      if (!isExtensionMessage(message)) {return undefined;}

      const msg = message;

      switch (msg.type) {
        // --- Content script messages (any sender) ---

        case 'CONTENT_READY':
          // A freshly injected content script (first load, or replacing an old
          // one after an extension update) holds no state. Hand it the tab's
          // current aging so it paints correctly at once, rather than waiting
          // for the next stage transition — which at stage 4 never comes.
          if (sender.tab?.id === undefined) {return Promise.resolve(null);}

          return deps.currentAgingMessageFor(sender.tab.id).catch(() => null);

        case 'FETCH_FAVICON_REQUEST': {
          const { url, requestId } = msg;

          if (!isAllowedFaviconUrl(url)) {
            return Promise.resolve({ ok: false });
          }

          return fetchFaviconDataUrl(url)
            .then(dataUrl => {
              if (dataUrl && sender.tab?.id) {
                void browser.tabs.sendMessage(sender.tab.id, {
                  type: 'FETCH_FAVICON_RESULT',
                  dataUrl,
                  requestId,
                }).catch((cause: unknown) => {
                  logFailure('Favicon result send failed', cause);
                });

                return { ok: true };
              }

              return { ok: false };
            })
            .catch(() => ({ ok: false }));
        }

        // --- Read-only queries (safe from any sender) ---

        case 'GET_GRAVEYARD':
          // Self-heal: popup open is the one moment the user sees list and
          // badge together, so reconcile a stale badge here. Unsigned Safari
          // rebuilds can wipe storage without clearing badge state. Gated on
          // extension sender — content scripts may read the list but must not
          // trigger badge writes.
          return deps.getGraveyard().then((entries) => {
            if (isExtensionSender(sender)) {deps.syncBadge().catch(() => {});}

            return entries;
          });

        case 'GET_SETTINGS':
          return deps.getSettings();

        case 'GET_TAB_STATES':
          // Wait for tracker init — popup might open during SW cold start
          return deps.ensureReady().then(() => {
            const ids = deps.getAllTrackedTabIds();
            const states: Record<number, { lastAccessed: number; stage: number }> = {};

            for (const id of ids) {
              const lastAccessed = deps.getLastAccessed(id);

              if (lastAccessed !== undefined) {
                states[id] = { lastAccessed, stage: deps.getStage(id) };
              }
            }

            return states;
          });

        // --- Privileged operations (extension pages only) ---

        case 'RESTORE_TAB':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.restoreTab(msg.url).then(() => ({ ok: true }));

        case 'REMOVE_GRAVEYARD_ENTRY':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.removeEntry(msg.id).then(() => ({ ok: true }));

        case 'CLEAR_GRAVEYARD':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.clearAll().then(() => ({ ok: true }));

        case 'STASH_CURRENT_TAB': {
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          // Popup/options ask by role, not id: stash the active tab in the
          // current window. No tabId crosses the wire, so a hostile page
          // cannot stash (or probe) arbitrary tabs.
          return browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
            if (tab?.id === undefined) {return { ok: false, error: 'No active tab' };}

            return deps.stashTab(tab.id);
          });
        }

        case 'SAVE_SETTINGS': {
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.saveSettings(msg.settings).then(stored => {
            // Push the new visuals to every tab now — stage-delta gating would
            // otherwise never repaint tabs already showing an effect the user
            // just turned off. Fire-and-forget; the caller only needs `stored`.
            deps.refreshVisualsForAllTabs().catch(() => {});

            return stored;
          });
        }

        case 'LOCK_TAB':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.lockTab(msg.tabId).then(() => ({ ok: true }));

        case 'UNLOCK_TAB':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.unlockTab(msg.tabId).then(() => ({ ok: true }));

        case 'GET_LOCKED_TABS':
          return deps.getLockedTabs();

        case 'GET_VISITED_TABS':
          return deps.ensureReady().then(() => deps.getVisitedTabIds());

        case 'GET_PAUSE_STATE':
          return deps.ensureReady().then(() => ({ paused: deps.isPaused() }));

        case 'SET_PAUSE_STATE':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.setPause(!!msg.paused)
            .then(() => deps.syncBadge())
            .then(() => ({ ok: true, paused: deps.isPaused() }));

        case 'EXPORT_DATA':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.exportAllData();

        case 'IMPORT_DATA':
          if (!isExtensionSender(sender)) {return Promise.resolve({ ok: false });}

          return deps.importData(msg.data)
            .then(() => deps.syncBadge().catch(() => {}))
            .then(() => ({ ok: true }))
            .catch((cause: unknown) => ({ ok: false, error: cause instanceof Error ? cause.message : 'Invalid data' }));

        default:
          return undefined;
      }
    }
  );
}
