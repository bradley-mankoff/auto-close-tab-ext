/**
 * Manual stash: save the current tab to the graveyard and close it, exactly as
 * an expired tab closes. Covers http-only validation, duplicate-URL rejection,
 * the close notification with click-to-restore, and badge sync.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type browser from 'webextension-polyfill';
import type { Settings, GraveyardEntry } from '../shared/types';
import { stashTab, setupNotificationListener } from '../background/graveyard';
import type { GraveyardTracker } from '../background/graveyard';

const tracker: GraveyardTracker = {
  ensureReady: async () => {},
  isPaused: () => false,
};

type FakeStoredValue =
  | Settings
  | Partial<Settings>
  | Record<number, number>
  | Array<number>
  | Array<GraveyardEntry>
  | number
  | boolean
  | string
  | null;

interface SharedState {
  store: Record<string, FakeStoredValue>;
  badgeText: string;
  tabsById: Record<number, browser.Tabs.Tab>;
  removed: Array<number>;
  notifications: Array<{ id: string; options: { title: string; message: string } }>;
  createdTabs: Array<{ url: string; active: boolean }>;
  notificationClick: null | ((id: string) => Promise<void> | void);
}

const shared: SharedState = vi.hoisted((): SharedState => ({
  store: {},
  badgeText: '',
  tabsById: {
    7: { id: 7, index: 0, highlighted: false, active: false, pinned: false, incognito: false, url: 'https://example.com/page', title: 'Example Page', favIconUrl: '' },
    9: { id: 9, index: 0, highlighted: false, active: false, pinned: false, incognito: false, url: 'about:blank', title: 'New Tab', favIconUrl: '' },
  },
  removed: [],
  notifications: [],
  createdTabs: [],
  notificationClick: null,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- webextension-polyfill is the browser platform boundary
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { getURL: (p: string) => `safari-web-extension://self/${p}` },
    tabs: {
      get: vi.fn(async (id: number) => shared.tabsById[id] ?? null),
      remove: vi.fn(async (id: number) => { shared.removed.push(id); }),
      create: vi.fn(async (props: { url: string; active: boolean }) => {
        shared.createdTabs.push(props);

        return { id: 100, ...props };
      }),
    },
    action: {
      setBadgeText: vi.fn(async ({ text }: { text: string }) => { shared.badgeText = text; }),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
    i18n: {
      getMessage: (key: string) => key === 'notifTabClosed' ? 'Tab closed' : key,
    },
    notifications: {
      create: vi.fn(async (id: string, options: { title: string; message: string }) => {
        shared.notifications.push({ id, options });

        return id;
      }),
      clear: vi.fn(async () => {}),
      onClicked: { addListener: (fn: (id: string) => Promise<void> | void) => { shared.notificationClick = fn; } },
    },
    alarms: {
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    },
    storage: {
      local: {
        get: vi.fn(async (key: string | Array<string> | null) => {
          if (key === null) {
            return { ...shared.store };
          }

          const keys = Array.isArray(key) ? key : [key];

          return Object.fromEntries(keys.map((k) => [k, shared.store[k]]));
        }),
        set: vi.fn(async (obj: Record<string, FakeStoredValue>) => { Object.assign(shared.store, obj); }),
      },
    },
  },
}));

function isGraveyardEntries(value: FakeStoredValue | undefined): value is Array<GraveyardEntry> {
  if (!Array.isArray(value)) {
    return false;
  }

  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }

    if (!('id' in entry) || !('url' in entry)) {
      return false;
    }

    const id: unknown = entry.id;
    const url: unknown = entry.url;

    if (typeof id !== 'string' || typeof url !== 'string') {
      return false;
    }
  }

  return true;
}

function entries(): Array<GraveyardEntry> {
  const graveyard = shared.store['graveyard'];

  return isGraveyardEntries(graveyard) ? graveyard : [];
}

beforeEach(() => {
  for (const k of Object.keys(shared.store)) {
    delete shared.store[k];
  }

  shared.badgeText = '';
  shared.removed = [];
  shared.notifications = [];
  shared.createdTabs = [];
  shared.notificationClick = null;
  vi.clearAllMocks();
});

describe('stashTab', () => {
  it('saves an http tab to the closed-tabs list', async () => {
    expect(await stashTab(7, tracker)).toEqual({ ok: true });
    expect(entries()).toHaveLength(1);
    expect(entries()[0].url).toBe('https://example.com/page');
    expect(entries()[0].title).toBe('Example Page');
    expect(shared.badgeText).toBe('1');
  });

  it('closes the stashed tab', async () => {
    expect(await stashTab(7, tracker)).toEqual({ ok: true });
    expect(shared.removed).toEqual([7]);
  });

  it('offers to restore the closed tab in a notification', async () => {
    expect(await stashTab(7, tracker)).toEqual({ ok: true });
    expect(shared.notifications).toHaveLength(1);
    expect(shared.notifications[0].options.title).toBe('Tab closed');
    expect(shared.notifications[0].options.message).toBe('Example Page (example.com)');
  });

  it('restores the stashed tab when its close notification is clicked', async () => {
    expect(await stashTab(7, tracker)).toEqual({ ok: true });
    setupNotificationListener(tracker);
    void shared.notificationClick!(shared.notifications[0].id);
    await vi.waitFor(() => {
      expect(shared.createdTabs).toEqual([{ url: 'https://example.com/page', active: true }]);
    });
    expect(entries()).toHaveLength(0);
  });

  it('leaves the tab open when it is already stashed', async () => {
    // The tab is open again (say, reopened by hand) while its URL is still in
    // the list; stashing it would add a duplicate, so nothing may close.
    shared.store['graveyard'] = [{
      id: 'stashed-earlier',
      url: 'https://example.com/page',
      title: 'Example Page',
      faviconUrl: '',
      closedAt: 0,
      domain: 'example.com',
    }];
    expect(await stashTab(7, tracker)).toEqual({ ok: false, error: 'Already stashed' });
    expect(shared.removed).toEqual([]);
    expect(shared.notifications).toEqual([]);
    expect(entries()).toHaveLength(1);
  });

  it('leaves a non-http tab open', async () => {
    expect(await stashTab(9, tracker)).toEqual({ ok: false, error: 'Only http(s) tabs can be stashed' });
    expect(shared.removed).toEqual([]);
    expect(entries()).toHaveLength(0);
  });

  it('rejects unknown tab ids without closing anything', async () => {
    expect(await stashTab(99, tracker)).toEqual({ ok: false, error: 'No such tab' });
    expect(shared.removed).toEqual([]);
    expect(entries()).toHaveLength(0);
  });
});
