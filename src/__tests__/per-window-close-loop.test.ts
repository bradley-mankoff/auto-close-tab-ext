/**
 * Closing under the "keep at least N tabs open" floor.
 *
 * The floor is browser-wide by default and per-window when "Count tabs per
 * window" is on: a window at the floor must stop closing without disturbing its
 * neighbours. Both are driven through the aging alarm, which is the close loop.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store: Record<string, unknown> = {};
const sessionStore: Record<string, unknown> = {};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
let removed: Array<number> = [];

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      local: {
        get: vi.fn(async (keys: any) => {
          if (keys === null) {return clone(store);}

          const keyList = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          const result: Record<string, unknown> = {};

          for (const k of keyList) {
            if (k in store) {result[k] = clone(store[k]);}
          }

          return result;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {store[k] = clone(v);}
        }),
        remove: vi.fn(async (keys: string | Array<string>) => {
          const list = typeof keys === 'string' ? [keys] : keys;

          for (const k of list) {delete store[k];}
        }),
      },
      session: {
        get: vi.fn(async (key: string) => (key in sessionStore ? { [key]: sessionStore[key] } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {sessionStore[k] = v;}
        }),
      },
    },
    tabs: {
      query: vi.fn(async () => []),
      remove: vi.fn(async (id: number) => { removed.push(id); }),
      sendMessage: vi.fn(async () => {}),
    },
    alarms: {
      get: vi.fn(async () => undefined),
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    },
    notifications: {
      create: vi.fn(async () => 'notif'),
      clear: vi.fn(async () => {}),
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
    i18n: { getMessage: vi.fn(() => '') },
    runtime: { getURL: vi.fn((p: string) => p) },
  },
}));

const MINUTE = 60_000;
const IDLE = 60 * MINUTE; // past the default 30-minute timeout

interface FakeTab {
  id: number;
  windowId: number;
  active: boolean;
  pinned: boolean;
  audible: boolean;
  url: string;
}

/** `count` plain tabs in one window; the first is that window's front tab. */
function windowTabs(windowId: number, count: number): Array<FakeTab> {
  return Array.from({ length: count }, (_, i) => ({
    id: windowId * 100 + i + 1,
    windowId,
    active: i === 0,
    pinned: false,
    audible: false,
    url: `https://site${windowId}-${i + 1}.test/`,
  }));
}

/**
 * Seed the browser and the tracked state.
 * `settings` is merged over defaults by the storage layer.
 */
async function seedBrowser(tabs: Array<FakeTab>, settings: Record<string, unknown>) {
  store['settings'] = settings;
  store['tabTimes'] = Object.fromEntries(tabs.map(t => [t.id, Date.now() - IDLE]));
  store['tabStages'] = Object.fromEntries(tabs.map(t => [t.id, 0]));
  // A recycle inside a live browser: closing is allowed at once.
  sessionStore['swSessionAlive'] = true;

  const browser = (await import('webextension-polyfill')).default;
  vi.mocked(browser.tabs.query).mockResolvedValue(tabs as any);
}

/** One aging alarm pass: the close loop. */
async function runCloseLoop(tabs: Array<FakeTab>, settings: Record<string, unknown>) {
  await seedBrowser(tabs, settings);
  const { onAlarmFired } = await import('../background/timer-manager');
  await onAlarmFired({ name: 'aging-tabs-check' } as any);
}

beforeEach(() => {
  for (const key of Object.keys(store)) {delete store[key];}

  for (const key of Object.keys(sessionStore)) {delete sessionStore[key];}

  removed = [];
  vi.clearAllMocks();
  vi.resetModules();
  // showCloseNotification arms an 8s timer to clear its notification; the test
  // must not wait on it.
  vi.spyOn(globalThis, 'setTimeout').mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the floor with "Count tabs per window" off', () => {
  it('closes down to the browser-wide floor across two windows of three', async () => {
    const tabs = [...windowTabs(1, 3), ...windowTabs(2, 3)];

    await runCloseLoop(tabs, { countTabsPerWindow: false });

    // Six idle tabs, a floor of three, one shared count: three close.
    expect(removed.length).toBe(3);
  });
});

describe('the floor with "Count tabs per window" on', () => {
  it('closes nothing when two windows hold three tabs each', async () => {
    const tabs = [...windowTabs(1, 3), ...windowTabs(2, 3)];

    await runCloseLoop(tabs, { countTabsPerWindow: true });

    // Each window sits exactly at the floor of three.
    expect(removed).toEqual([]);
  });

  it('closes two from a window of five and leaves the window of three alone', async () => {
    const busy = windowTabs(1, 5);
    const settled = windowTabs(2, 3);

    await runCloseLoop([...busy, ...settled], { countTabsPerWindow: true });

    const busyIds = new Set(busy.map(t => t.id));
    expect(removed.length).toBe(2);
    expect(removed.every(id => busyIds.has(id))).toBe(true);
  });
});

describe('a freshly loaded tab asks for its paint', () => {
  it('paints nothing for a tab in a window that sits at the floor', async () => {
    const tabs = [...windowTabs(1, 3), ...windowTabs(2, 3)];
    await seedBrowser(tabs, { countTabsPerWindow: true });

    const { currentAgingMessageFor } = await import('../background/timer-manager');
    const message = await currentAgingMessageFor(102);

    // The alarm pass would leave it alone, so a reload of the page must not
    // paint an hourglass either.
    expect(message).toBeNull();
  });
});
