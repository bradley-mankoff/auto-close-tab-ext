import browser from 'webextension-polyfill';
import type { Settings, GraveyardEntry, AgingStage } from './types';
import { DEFAULT_SETTINGS, STORAGE_KEYS, MIN_TIMEOUT_MINUTES, MAX_TIMEOUT_MINUTES } from './constants';
import { capGraveyard, normalizeStageThresholds } from './pure';

// --- Settings validation ---

function toFiniteNumber(value: unknown, fallback: number): number {
  const n = Number(value);

  return Number.isFinite(n) ? n : fallback;
}

function sanitizeSettings(stored: Partial<Settings> | undefined): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...stored };

  const timeoutMinutes = Math.max(
    MIN_TIMEOUT_MINUTES,
    Math.min(MAX_TIMEOUT_MINUTES, toFiniteNumber(merged.timeoutMinutes, DEFAULT_SETTINGS.timeoutMinutes)),
  );

  return {
    ...merged,
    timeoutMinutes,
    minTabCount: Math.max(0, Math.min(100, Math.round(toFiniteNumber(merged.minTabCount, DEFAULT_SETTINGS.minTabCount)))),
    countTabsPerWindow: !!merged.countTabsPerWindow,
    graveyardMaxSize: Math.max(0, Math.min(10_000, Math.round(toFiniteNumber(merged.graveyardMaxSize, DEFAULT_SETTINGS.graveyardMaxSize)))),
    graveyardRetentionDays: Math.max(0, Math.min(365, Math.round(toFiniteNumber(merged.graveyardRetentionDays, 0)))),
    historySyncEnabled: !!merged.historySyncEnabled,
    faviconDimming: !!merged.faviconDimming,
    titlePrefix: !!merged.titlePrefix,
    titleBlink: !!merged.titleBlink,
    stageThresholdMinutes: normalizeStageThresholds(merged.stageThresholdMinutes, timeoutMinutes),
    closeEmptyTabs: !!merged.closeEmptyTabs,
    protectGroupedTabs: !!merged.protectGroupedTabs,
    protectUnvisited: !!merged.protectUnvisited,
    reprotectRestoredTabs: !!merged.reprotectRestoredTabs,
    expireAction: merged.expireAction === 'discard' ? 'discard' : 'close',
    whitelistedDomains: Array.isArray(merged.whitelistedDomains)
      ? merged.whitelistedDomains.filter((d): d is string => typeof d === 'string').slice(0, 100)
      : DEFAULT_SETTINGS.whitelistedDomains,
  };
}

export async function getSettings(): Promise<Settings> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.SETTINGS);
    const stored = result[STORAGE_KEYS.SETTINGS] as Partial<Settings> | undefined;

    return sanitizeSettings(stored);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(partial: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const merged = { ...current, ...partial };

  // Enforce bounds to prevent abuse via crafted messages.
  // toFiniteNumber: NaN ?? fallback stays NaN, so validate finiteness first.
  const timeoutMinutes = Math.max(MIN_TIMEOUT_MINUTES, Math.min(MAX_TIMEOUT_MINUTES, toFiniteNumber(merged.timeoutMinutes, current.timeoutMinutes)));

  const updated: Settings = {
    ...merged,
    timeoutMinutes,
    minTabCount: Math.max(0, Math.min(100, Math.round(toFiniteNumber(merged.minTabCount, current.minTabCount)))),
    countTabsPerWindow: !!merged.countTabsPerWindow,
    graveyardMaxSize: Math.max(0, Math.min(10_000, Math.round(toFiniteNumber(merged.graveyardMaxSize, current.graveyardMaxSize)))),
    graveyardRetentionDays: Math.max(0, Math.min(365, Math.round(toFiniteNumber(merged.graveyardRetentionDays, 0)))),
    historySyncEnabled: !!merged.historySyncEnabled,
    faviconDimming: !!merged.faviconDimming,
    titlePrefix: !!merged.titlePrefix,
    titleBlink: !!merged.titleBlink,
    // Validated against the timeout being saved, so a stage that could never be
    // reached before closure is rejected rather than stored.
    stageThresholdMinutes: normalizeStageThresholds(merged.stageThresholdMinutes, timeoutMinutes),
    closeEmptyTabs: !!merged.closeEmptyTabs,
    protectGroupedTabs: !!merged.protectGroupedTabs,
    protectUnvisited: !!merged.protectUnvisited,
    reprotectRestoredTabs: !!merged.reprotectRestoredTabs,
    expireAction: merged.expireAction === 'discard' ? 'discard' : 'close',
    whitelistedDomains: Array.isArray(merged.whitelistedDomains)
      ? merged.whitelistedDomains.filter((d): d is string => typeof d === 'string').slice(0, 100)
      : current.whitelistedDomains,
  };

  await browser.storage.local.set({ [STORAGE_KEYS.SETTINGS]: updated });

  return updated;
}

// --- Tab times ---

export async function getTabTimes(): Promise<Record<number, number>> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.TAB_TIMES);

    return (result[STORAGE_KEYS.TAB_TIMES] as Record<number, number> | undefined) ?? {};
  } catch {
    return {};
  }
}

export async function setTabTimes(times: Record<number, number>): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEYS.TAB_TIMES]: times });
}

// --- Tab stages ---

export async function getTabStages(): Promise<Record<number, AgingStage>> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.TAB_STAGES);

    return (result[STORAGE_KEYS.TAB_STAGES] as Record<number, AgingStage> | undefined) ?? {};
  } catch {
    return {};
  }
}

export async function setTabStages(stages: Record<number, AgingStage>): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEYS.TAB_STAGES]: stages });
}

// --- Graveyard ---

export async function getGraveyard(): Promise<Array<GraveyardEntry>> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.GRAVEYARD);
    const data = result[STORAGE_KEYS.GRAVEYARD];

    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function addToGraveyard(entry: GraveyardEntry, maxSize: number): Promise<Array<GraveyardEntry>> {
  const graveyard = await getGraveyard();
  graveyard.unshift(entry);
  const capped = capGraveyard(graveyard, maxSize);
  await browser.storage.local.set({ [STORAGE_KEYS.GRAVEYARD]: capped });

  return capped;
}

export async function removeFromGraveyard(id: string): Promise<Array<GraveyardEntry>> {
  let graveyard = await getGraveyard();
  graveyard = graveyard.filter(e => e.id !== id);
  await browser.storage.local.set({ [STORAGE_KEYS.GRAVEYARD]: graveyard });

  return graveyard;
}

export async function setGraveyard(entries: Array<GraveyardEntry>): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEYS.GRAVEYARD]: entries });
}

export async function clearGraveyard(): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEYS.GRAVEYARD]: [] });
}

// --- Pause state ---

export async function getPausedSince(): Promise<number | null> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.PAUSED_SINCE);
    const value = result[STORAGE_KEYS.PAUSED_SINCE];

    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export async function setPausedSince(value: number | null): Promise<void> {
  if (value === null) {
    await browser.storage.local.remove(STORAGE_KEYS.PAUSED_SINCE);
  } else {
    await browser.storage.local.set({ [STORAGE_KEYS.PAUSED_SINCE]: value });
  }
}

// --- Locked tabs ---

export async function getLockedTabs(): Promise<Array<number>> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.LOCKED_TABS);
    const data = result[STORAGE_KEYS.LOCKED_TABS];

    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function setLockedTabs(tabIds: Array<number>): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEYS.LOCKED_TABS]: tabIds });
}

// --- Visited tabs (tabs that have been focused at least once this session) ---

export async function getVisitedTabs(): Promise<Array<number>> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.VISITED_TABS);
    const data = result[STORAGE_KEYS.VISITED_TABS];

    return Array.isArray(data) ? data.filter((id): id is number => typeof id === 'number') : [];
  } catch {
    return [];
  }
}

export async function setVisitedTabs(tabIds: Array<number>): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEYS.VISITED_TABS]: tabIds });
}

export async function lockTab(tabId: number): Promise<Array<number>> {
  const locked = await getLockedTabs();

  if (!locked.includes(tabId)) {
    locked.push(tabId);
    await setLockedTabs(locked);
  }

  return locked;
}

export async function unlockTab(tabId: number): Promise<Array<number>> {
  let locked = await getLockedTabs();
  locked = locked.filter(id => id !== tabId);
  await setLockedTabs(locked);

  return locked;
}

export async function isTabLocked(tabId: number): Promise<boolean> {
  const locked = await getLockedTabs();

  return locked.includes(tabId);
}

// --- Full export/import ---

export async function exportAllData(): Promise<string> {
  const data = await browser.storage.local.get(null);

  return JSON.stringify(data, null, 2);
}

export async function importData(jsonString: string): Promise<void> {
  const data = JSON.parse(jsonString);

  if (typeof data !== 'object' || data === null) {throw new Error('Invalid data');}

  const toImport: Record<string, unknown> = {};

  // Settings — run through saveSettings validation
  if (data[STORAGE_KEYS.SETTINGS] && typeof data[STORAGE_KEYS.SETTINGS] === 'object') {
    await saveSettings(data[STORAGE_KEYS.SETTINGS]);
  }

  // Graveyard — validate each entry, require finite timestamps, cap to max size
  if (Array.isArray(data[STORAGE_KEYS.GRAVEYARD])) {
    const settings = await getSettings();
    const cap = settings.graveyardMaxSize === 0 ? 10_000 : settings.graveyardMaxSize;
    const seen = new Set<string>();
    const valid = [];

    for (const e of data[STORAGE_KEYS.GRAVEYARD]) {
      if (typeof e !== 'object' || e === null) {continue;}

      const rec = e as Record<string, unknown>;

      if (typeof rec.url !== 'string' || typeof rec.title !== 'string') {continue;}

      if (typeof rec.closedAt !== 'number' || !Number.isFinite(rec.closedAt)) {continue;}

      if (rec.url.length > 8192 || rec.title.length > 1024) {continue;}

      const id = typeof rec.id === 'string' && rec.id.length > 0 && rec.id.length <= 128
        ? rec.id
        : `imported-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      if (seen.has(id)) {continue;}

      seen.add(id);
      valid.push({
        id,
        url: rec.url,
        title: rec.title,
        faviconUrl: typeof rec.faviconUrl === 'string' ? rec.faviconUrl.slice(0, 8192) : '',
        closedAt: rec.closedAt,
        domain: typeof rec.domain === 'string' ? rec.domain.slice(0, 256) : '',
      });

      if (valid.length >= cap) {break;}
    }

    toImport[STORAGE_KEYS.GRAVEYARD] = valid;
  }

  // Locked tabs — positive integer ids only, deduped and bounded
  if (Array.isArray(data[STORAGE_KEYS.LOCKED_TABS])) {
    const seen = new Set<number>();

    for (const id of data[STORAGE_KEYS.LOCKED_TABS]) {
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) {continue;}

      if (seen.size >= 1000) {break;}

      seen.add(id);
    }

    toImport[STORAGE_KEYS.LOCKED_TABS] = [...seen];
  }

  if (Object.keys(toImport).length > 0) {
    await browser.storage.local.set(toImport);
  }
}
