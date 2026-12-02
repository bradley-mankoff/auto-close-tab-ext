/**
 * BUG REPRO: recordActivation() resets in-memory state but never flushes
 * to storage. If the MV3 service worker dies before the next alarm tick,
 * init from storage loads stale timestamps — the tab jumps from stage 0
 * to a high stage, skipping all intermediate steps.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import type browser from 'webextension-polyfill';
import type { Settings, GraveyardEntry } from '../shared/types';

// --- Mock browser.storage.local as a simple in-memory store ---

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

const store: Record<string, FakeStoredValue> = {};

function isStringKey(value: string | Array<string> | Record<string, FakeStoredValue> | null): value is string {
  return typeof value === 'string';
}

function isNumberRecord(value: FakeStoredValue | undefined): value is Record<number, number> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  for (const entry of Object.values(value)) {
    if (typeof entry !== 'number') {
      return false;
    }
  }

  return true;
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- webextension-polyfill is the browser platform boundary
vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      local: {
        get: vi.fn(async (keys: string | Array<string> | Record<string, FakeStoredValue> | null) => {
          if (keys === null) {
            return structuredClone(store);
          }

          const keyList = isStringKey(keys) ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          const result: Record<string, FakeStoredValue> = {};

          for (const k of keyList) {
            if (k in store) {
              result[k] = structuredClone(store[k]);
            }
          }

          return result;
        }),
        set: vi.fn(async (items: Record<string, FakeStoredValue>) => {
          for (const [k, v] of Object.entries(items)) {
            store[k] = structuredClone(v);
          }
        }),
      },
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => {}),
    },
    idle: {},
  },
}));

describe('tab-tracker flush on activation', () => {
  beforeEach(() => {
    // Clear store and module cache before each test. This is an in-session SW
    // recycle (not a browser restart), so init preserves the persisted timers.
    for (const key of Object.keys(store)) {
      delete store[key];
    }

    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('BUG: recordActivation does not flush — service worker restart loses the reset', async () => {
    // Seed storage with a tab that has an OLD lastAccessed time (20 min ago)
    const OLD_TIME = Date.now() - 20 * 60 * 1000;
    store['tabTimes'] = { 42: OLD_TIME };
    store['tabStages'] = { 42: 3 }; // stage 3 — already aging

    // Dynamically import so the mock is applied
    const tracker = await import('../background/tab-tracker');
    const mockedBrowser = (await import('webextension-polyfill')).default;

    // Simulate a single open tab so init doesn't prune our test tab
    vi.mocked(mockedBrowser.tabs.query).mockResolvedValue([
      fromPartial<browser.Tabs.Tab>({ id: 42, active: true, pinned: false, url: 'https://example.com' }),
    ]);

    await tracker.initTracker();

    // Verify the old time was loaded
    expect(tracker.getLastAccessed(42)).toBe(OLD_TIME);
    expect(tracker.getStage(42)).toBe(3);

    // User activates tab — this should reset timer to NOW and stage to 0
    await tracker.recordActivation(42);

    const timeAfterActivation = tracker.getLastAccessed(42)!;
    expect(timeAfterActivation).toBeGreaterThan(OLD_TIME);
    expect(tracker.getStage(42)).toBe(0);

    // NOW: simulate MV3 service worker death + restart
    // The key question: was the activation persisted to storage?
    const storedTimesRaw = store['tabTimes'];
    const storedStagesRaw = store['tabStages'];

    if (!isNumberRecord(storedTimesRaw)) {
      throw new Error('expected tabTimes to persist as a number record');
    }

    if (!isNumberRecord(storedStagesRaw)) {
      throw new Error('expected tabStages to persist as a number record');
    }

    // THIS IS THE BUG: storage still has the OLD values because flush was never called
    // After the fix, these should reflect the activation reset
    expect(storedTimesRaw[42]).toBe(timeAfterActivation);  // FAILS before fix — still OLD_TIME
    expect(storedStagesRaw[42]).toBe(0);                     // FAILS before fix — still 3
  });
});
