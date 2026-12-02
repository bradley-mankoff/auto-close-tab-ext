/**
 * Trust boundary: privileged background ops require an extension sender.
 * Content/web senders get { ok: false } and no side effect.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let listener: ((msg: unknown, sender: Record<string, unknown>) => Promise<unknown> | undefined) | null = null;

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      getURL: (p: string) => `chrome-extension://self/${p}`,
      onMessage: { addListener: (fn: typeof listener) => { listener = fn; } },
    },
    tabs: { sendMessage: vi.fn(async () => {}) },
  },
}));

const storageMocks = vi.hoisted(() => ({
  saveSettings: vi.fn(async (s: unknown) => s),
  lockTab: vi.fn(async () => []),
  exportAllData: vi.fn(async () => '{}'),
  importData: vi.fn(async () => {}),
}));

vi.mock('../shared/storage', () => ({
  getSettings: vi.fn(async () => ({})),
  saveSettings: storageMocks.saveSettings,
  getGraveyard: vi.fn(async () => []),
  getLockedTabs: vi.fn(async () => []),
  lockTab: storageMocks.lockTab,
  unlockTab: vi.fn(async () => []),
  exportAllData: storageMocks.exportAllData,
  importData: storageMocks.importData,
}));

vi.mock('../background/graveyard', () => ({
  restoreTab: vi.fn(async () => {}),
  removeEntry: vi.fn(async () => {}),
  clearAll: vi.fn(async () => {}),
  syncBadge: vi.fn(async () => {}),
}));

vi.mock('../background/tab-tracker', () => ({
  getAllTrackedTabIds: vi.fn(() => []),
  getLastAccessed: vi.fn(),
  getStage: vi.fn(),
  ensureReady: vi.fn(async () => {}),
  isPaused: vi.fn(() => false),
  setPause: vi.fn(async () => {}),
  getVisitedTabIds: vi.fn(() => []),
}));

vi.mock('../background/timer-manager', () => ({
  refreshVisualsForAllTabs: vi.fn(async () => {}),
  currentAgingMessageFor: vi.fn(async () => null),
}));

const CONTENT_SENDER = { tab: { id: 7 }, url: 'https://evil.example/' };
const EXT_SENDER = { url: 'chrome-extension://self/options/options.html' };

describe('messaging trust boundary', () => {
  beforeEach(async () => {
    listener = null;
    vi.clearAllMocks();
    vi.resetModules();
    // Dynamic import: listener capture requires fresh module registry per test.
    const { setupMessageListener } = await import('../background/messaging');
    setupMessageListener();
    expect(listener).not.toBeNull();
  });

  it('content sender cannot SAVE_SETTINGS', async () => {
    const res = await listener!({ type: 'SAVE_SETTINGS', settings: { timeoutMinutes: 1 } }, CONTENT_SENDER);
    expect(res).toEqual({ ok: false });
    expect(storageMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('extension sender can SAVE_SETTINGS', async () => {
    const res = await listener!({ type: 'SAVE_SETTINGS', settings: { timeoutMinutes: 1 } }, EXT_SENDER);
    expect(storageMocks.saveSettings).toHaveBeenCalled();
    expect(res).toEqual({ timeoutMinutes: 1 });
  });

  it('content sender cannot LOCK_TAB or EXPORT_DATA', async () => {
    expect(await listener!({ type: 'LOCK_TAB', tabId: 7 }, CONTENT_SENDER)).toEqual({ ok: false });
    expect(await listener!({ type: 'EXPORT_DATA' }, CONTENT_SENDER)).toEqual({ ok: false });
    expect(storageMocks.lockTab).not.toHaveBeenCalled();
    expect(storageMocks.exportAllData).not.toHaveBeenCalled();
  });

  it('unknown message types are ignored while known types are handled', async () => {
    // The listener gates on a hand-kept KNOWN_MESSAGE_TYPES set that copies
    // the ExtensionMessage union: a type added to the union later but not to
    // the set must stay ignored (undefined) rather than reaching the switch.
    expect(await listener!({ type: 'NO_SUCH_TYPE' }, EXT_SENDER)).toBeUndefined();
    expect(await listener!(null, EXT_SENDER)).toBeUndefined();
    expect(await listener!({ type: 'GET_GRAVEYARD' }, EXT_SENDER)).toEqual([]);
  });

  it('IMPORT_DATA failure returns ok:false instead of rejecting', async () => {
    storageMocks.importData.mockRejectedValueOnce(new Error('Unexpected token'));
    const res = await listener!({ type: 'IMPORT_DATA', data: '{{{' }, EXT_SENDER) as { ok: boolean; error?: string };
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Unexpected token');
  });
});
