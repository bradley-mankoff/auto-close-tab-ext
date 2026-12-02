/**
 * Hardening for settings read/write and graveyard import.
 * Regression coverage for NaN bypass + corrupt-storage + import validation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Settings } from '../shared/types';

const store: Record<string, unknown> = {};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      local: {
        get: vi.fn(async (keys: string | Array<string> | Record<string, unknown>) => {
          const keyList = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          const result: Record<string, unknown> = {};

          for (const k of keyList) {
            if (k in store) {result[k] = clone(store[k]);}
          }

          return result;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {
            store[k] = clone(v);
          }
        }),
        remove: vi.fn(async (keys: string | Array<string>) => {
          const list = typeof keys === 'string' ? [keys] : keys;

          for (const k of list) {delete store[k];}
        }),
      },
    },
  },
}));

describe('storage hardening', () => {
  beforeEach(() => {
    for (const key of Object.keys(store)) {delete store[key];}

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
    const updated = await saveSettings({ minTabCount: 'abc', timeoutMinutes: 'xyz' } as unknown as Partial<Settings>);
    expect(updated.minTabCount).toBe(3);
    expect(updated.timeoutMinutes).toBe(30);
  });

  it('getSettings sanitizes corrupt persisted values (no close-all)', async () => {
    store['settings'] = { timeoutMinutes: -5, minTabCount: -5, whitelistedDomains: 'evil' };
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
    store['settings'] = { countTabsPerWindow: 1 };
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
    const stored = store['graveyard'] as Array<{ id: string }>;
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
