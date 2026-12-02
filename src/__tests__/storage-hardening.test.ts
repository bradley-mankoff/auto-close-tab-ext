/**
 * Hardening for settings read/write and graveyard import.
 * Regression coverage for NaN bypass + corrupt-storage + import validation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fromAny } from '@total-typescript/shoehorn';
import type browser from 'webextension-polyfill';
import type { Settings, GraveyardEntry } from '../shared/types';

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

type StorageGetKeys = Parameters<typeof browser.storage.local.get>[0];

function isStringKey(value: StorageGetKeys): value is string {
  return typeof value === 'string';
}

function isRemoveString(value: string | Array<string>): value is string {
  return typeof value === 'string';
}

function isIdList(value: FakeStoredValue | undefined): value is Array<GraveyardEntry> {
  if (!Array.isArray(value)) {
    return false;
  }

  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }

    if (!('id' in entry)) {
      return false;
    }

    const id: unknown = entry.id;

    if (typeof id !== 'string') {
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
        get: vi.fn(async (keys: StorageGetKeys) => {
          if (keys === null || keys === undefined) {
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
        remove: vi.fn(async (keys: string | Array<string>) => {
          const list = isRemoveString(keys) ? [keys] : keys;

          for (const k of list) {
            delete store[k];
          }
        }),
      },
    },
  },
}));

describe('storage hardening', () => {
  beforeEach(() => {
    for (const key of Object.keys(store)) {
      delete store[key];
    }

    vi.resetModules();
  });

  it('saveSettings rejects NaN minTabCount/graveyardMaxSize (floor bypass)', async () => {
    // Dynamic import: vi.resetModules per test requires fresh module registry.
    const { saveSettings } = await import('../shared/storage');
    const updated = await saveSettings({ minTabCount: Number.NaN, graveyardMaxSize: Number.NaN });
    expect(Number.isFinite(updated.minTabCount)).toBe(true);
    expect(Number.isFinite(updated.graveyardMaxSize)).toBe(true);
    expect(updated.minTabCount).toBe(3);
    expect(updated.graveyardMaxSize).toBe(200);
  });

  it('saveSettings rejects string garbage for numeric fields', async () => {
    // Dynamic import: vi.resetModules per test requires fresh module registry.
    const { saveSettings } = await import('../shared/storage');
    // A JS caller ignoring types passes strings; fromAny carries that payload
    // without an assertion while keeping the declared parameter type.
    const updated = await saveSettings(fromAny<Partial<Settings>, unknown>({ minTabCount: 'abc', timeoutMinutes: 'xyz' }));
    expect(updated.minTabCount).toBe(3);
    expect(updated.timeoutMinutes).toBe(30);
  });

  it('getSettings sanitizes corrupt persisted values (no close-all)', async () => {
    // Corrupt persisted payload: fromAny carries it without an assertion.
    store['settings'] = fromAny<FakeStoredValue, unknown>({ timeoutMinutes: -5, minTabCount: -5, whitelistedDomains: 'evil' });
    // Dynamic import: vi.resetModules per test requires fresh module registry.
    const { getSettings } = await import('../shared/storage');
    const s = await getSettings();
    expect(s.timeoutMinutes).toBeGreaterThanOrEqual(1);
    expect(s.minTabCount).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(s.whitelistedDomains)).toBe(true);
  });

  it('defaults the per-window floor to off', async () => {
    const { getSettings } = await import('../shared/storage');
    const s = await getSettings();
    expect(s.countTabsPerWindow).toBe(false);
  });

  it('coerces a stored per-window floor to a boolean', async () => {
    // Corrupt persisted payload (number where a boolean belongs).
    store['settings'] = fromAny<FakeStoredValue, unknown>({ countTabsPerWindow: 1 });
    const { getSettings } = await import('../shared/storage');
    const s = await getSettings();
    expect(s.countTabsPerWindow).toBe(true);
  });

  it('importData drops entries with non-finite closedAt and dedupes locks', async () => {
    // Dynamic import: vi.resetModules per test requires fresh module registry.
    const { importData } = await import('../shared/storage');

    const payload = JSON.stringify({
      graveyard: [
        { id: 'good', url: 'https://a.com', title: 'A', closedAt: Date.now() },
        { id: 'nan', url: 'https://b.com', title: 'B', closedAt: Number.NaN },
        { id: 'inf', url: 'https://c.com', title: 'C', closedAt: Infinity },
        { url: 5, title: 'bad', closedAt: 1 },
      ],
      lockedTabs: [3, 'x', Number.NaN, Infinity, -1, 3],
    });

    await importData(payload);
    const stored = store['graveyard'];

    if (!isIdList(stored)) {
      throw new Error('expected graveyard to persist as an id list');
    }

    expect(stored.length).toBe(1);
    expect(stored[0].id).toBe('good');
    expect(store['lockedTabs']).toEqual([3]);
  });

  it('importData rejects malformed JSON', async () => {
    // Dynamic import: vi.resetModules per test requires fresh module registry.
    const { importData } = await import('../shared/storage');
    await expect(importData('not-json{{{')).rejects.toThrow();
  });
});
