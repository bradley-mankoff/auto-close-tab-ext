/**
 * Manual stash: save a tab to the graveyard without closing it.
 * Covers http-only validation, duplicate-URL rejection, and badge sync.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import browser from 'webextension-polyfill';
import { stashTab } from '../background/graveyard';

const shared = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  badgeText: '',
  tabsById: {
    7: { id: 7, url: 'https://example.com/page', title: 'Example Page', favIconUrl: '' },
    9: { id: 9, url: 'about:blank', title: 'New Tab', favIconUrl: '' },
  } as Record<number, Record<string, unknown>>,
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { getURL: (p: string) => `safari-web-extension://self/${p}` },
    tabs: {
      get: vi.fn(async (id: number) => shared.tabsById[id] ?? null),
    },
    action: {
      setBadgeText: vi.fn(async ({ text }: { text: string }) => { shared.badgeText = text; }),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
    storage: {
      local: {
        get: vi.fn(async (key: string | string[] | null) => {
          if (key === null) return { ...shared.store };
          const keys = Array.isArray(key) ? key : [key];
          return Object.fromEntries(keys.map((k) => [k, shared.store[k]]));
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => { Object.assign(shared.store, obj); }),
      },
    },
  },
}));

vi.mock('../background/tab-tracker', () => ({
  ensureReady: vi.fn(async () => {}),
  isPaused: vi.fn(() => false),
}));

function entries(): Array<Record<string, unknown>> {
  return (shared.store.graveyard as Array<Record<string, unknown>>) ?? [];
}

beforeEach(() => {
  for (const k of Object.keys(shared.store)) delete shared.store[k];
  shared.badgeText = '';
  vi.clearAllMocks();
});

describe('stashTab', () => {
  it('saves an http tab without closing it', async () => {
    expect(await stashTab(7)).toEqual({ ok: true });
    expect(entries()).toHaveLength(1);
    expect(entries()[0].url).toBe('https://example.com/page');
    expect(entries()[0].title).toBe('Example Page');
    expect(shared.badgeText).toBe('1');
    expect(browser.tabs.get).toHaveBeenCalledWith(7);
  });

  it('rejects a second stash of the same URL', async () => {
    expect(await stashTab(7)).toEqual({ ok: true });
    expect((await stashTab(7)).ok).toBe(false);
    expect(entries()).toHaveLength(1);
  });

  it('rejects non-http tabs', async () => {
    expect((await stashTab(9)).ok).toBe(false);
    expect(entries()).toHaveLength(0);
  });

  it('rejects unknown tab ids', async () => {
    expect((await stashTab(99)).ok).toBe(false);
    expect(entries()).toHaveLength(0);
  });
});
