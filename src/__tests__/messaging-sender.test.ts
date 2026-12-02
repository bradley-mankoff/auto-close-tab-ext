/**
 * Trust boundary: privileged background ops require an extension sender.
 * Content/web senders get { ok: false } and no side effect.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import type browser from 'webextension-polyfill';
import type { Settings } from '../shared/types';
import { setupMessageListener } from '../background/messaging';

// oxlint-disable-next-line anti-slop/no-unknown-parameters, quality/no-unknown-returns -- the test calls the real unknown-accepting listener with invalid messages to verify they are ignored, mirroring the runtime-dictated signature in messaging.ts.
let listener: ((msg: unknown, sender: browser.Runtime.MessageSender) => Promise<unknown> | undefined) | null = null;

// oxlint-disable-next-line anti-slop/no-module-mocking -- webextension-polyfill is the browser platform boundary
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      getURL: (p: string) => `chrome-extension://self/${p}`,
      onMessage: { addListener: (fn: typeof listener) => { listener = fn; } },
    },
    tabs: { sendMessage: vi.fn(async () => {}) },
  },
}));

const storageFakes = {
  saveSettings: vi.fn(async (s: Partial<Settings>) => fromPartial<Settings>(s)),
  lockTab: vi.fn(async () => []),
  exportAllData: vi.fn(async () => '{}'),
  importData: vi.fn(async () => {}),
};

const graveyardFakes = {
  syncBadge: vi.fn(async () => {}),
};

const timerFakes = {
  refreshVisualsForAllTabs: vi.fn(async () => {}),
};

function testDeps() {
  return {
    saveSettings: storageFakes.saveSettings,
    getGraveyard: vi.fn(async () => []),
    lockTab: storageFakes.lockTab,
    exportAllData: storageFakes.exportAllData,
    importData: storageFakes.importData,
    syncBadge: graveyardFakes.syncBadge,
    refreshVisualsForAllTabs: timerFakes.refreshVisualsForAllTabs,
  };
}

const CONTENT_SENDER = fromPartial<browser.Runtime.MessageSender>({
  tab: fromPartial<browser.Tabs.Tab>({ id: 7 }),
  url: 'https://evil.example/',
});

const EXT_SENDER = fromPartial<browser.Runtime.MessageSender>({
  url: 'chrome-extension://self/options/options.html',
});

interface ImportFailure {
  ok: boolean;
  error?: string;
}

function isImportFailure(value: unknown): value is ImportFailure {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  if (!('ok' in value)) {
    return false;
  }

  const ok: unknown = value.ok;

  if (typeof ok !== 'boolean') {
    return false;
  }

  if ('error' in value) {
    const failure: unknown = value.error;

    if (failure !== undefined && typeof failure !== 'string') {
      return false;
    }
  }

  return true;
}

describe('messaging trust boundary', () => {
  beforeEach(() => {
    listener = null;
    vi.clearAllMocks();
    setupMessageListener(testDeps());
    expect(listener).not.toBeNull();
  });

  it('content sender cannot SAVE_SETTINGS', async () => {
    const res = await listener!({ type: 'SAVE_SETTINGS', settings: { timeoutMinutes: 1 } }, CONTENT_SENDER);
    expect(res).toEqual({ ok: false });
    expect(storageFakes.saveSettings).not.toHaveBeenCalled();
  });

  it('extension sender can SAVE_SETTINGS', async () => {
    const res = await listener!({ type: 'SAVE_SETTINGS', settings: { timeoutMinutes: 1 } }, EXT_SENDER);
    expect(storageFakes.saveSettings).toHaveBeenCalled();
    expect(res).toEqual({ timeoutMinutes: 1 });
  });

  it('content sender cannot LOCK_TAB or EXPORT_DATA', async () => {
    expect(await listener!({ type: 'LOCK_TAB', tabId: 7 }, CONTENT_SENDER)).toEqual({ ok: false });
    expect(await listener!({ type: 'EXPORT_DATA' }, CONTENT_SENDER)).toEqual({ ok: false });
    expect(storageFakes.lockTab).not.toHaveBeenCalled();
    expect(storageFakes.exportAllData).not.toHaveBeenCalled();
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
    storageFakes.importData.mockRejectedValueOnce(new Error('Unexpected token'));
    const res: unknown = await listener!({ type: 'IMPORT_DATA', data: '{{{' }, EXT_SENDER);

    if (!isImportFailure(res)) {
      throw new Error('expected IMPORT_DATA failure to return an ok/error pair');
    }

    expect(res.ok).toBe(false);
    expect(res.error).toContain('Unexpected token');
  });
});
