import browser from 'webextension-polyfill';
import type { Settings, GraveyardEntry, AgingStage } from './types';
import { DEFAULT_SETTINGS, STORAGE_KEYS, MIN_TIMEOUT_MINUTES, MAX_TIMEOUT_MINUTES, MAX_STAGE } from './constants';
import { capGraveyard, normalizeStageThresholds } from './pure';

// --- Storage-decoding guards ---
// typeof checks live in these type guards (where the rule allows them) so the
// readers below branch on domain values instead of representations. Each
// guard's parameter is its predicate subject, which is how
// no-unknown-parameters recognizes boundary parsing.
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** Any object our own code wrote; field-level validation happens downstream. */
function isSettingsObject(value: unknown): value is Partial<Settings> {
  return typeof value === 'object' && value !== null;
}

/** A plain stored object: container shape only, entries are re-checked by callers. */
function isPlainObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAgingStageValue(value: unknown): value is AgingStage {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_STAGE;
}

/** A stored graveyard entry: every field our own code writes, re-checked on read. */
function isStoredGraveyardEntry(value: unknown): value is GraveyardEntry {
  if (typeof value !== 'object' || value === null) {return false;}

  if (!('id' in value) || !('url' in value) || !('title' in value)) {return false;}

  if (!('faviconUrl' in value) || !('closedAt' in value) || !('domain' in value)) {return false;}

  const id: unknown = value.id;
  const url: unknown = value.url;
  const title: unknown = value.title;
  const faviconUrl: unknown = value.faviconUrl;
  const closedAt: unknown = value.closedAt;
  const domain: unknown = value.domain;

  return typeof id === 'string' && typeof url === 'string' && typeof title === 'string'
    && typeof faviconUrl === 'string' && isFiniteNumber(closedAt) && typeof domain === 'string';
}

/** The JSON import document: an object whose known sections are re-validated below. */
interface ImportDocument {
  settings?: unknown;
  graveyard?: unknown;
  lockedTabs?: unknown;
}

/** Payload assembled during import: only sections that validated are present. */
type ImportPayload = {
  graveyard?: Array<GraveyardEntry>;
  lockedTabs?: Array<number>;
};

function isImportDocument(value: unknown): value is ImportDocument {
  return typeof value === 'object' && value !== null;
}

function isUsableImportId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

interface RawGraveyardEntry {
  url: string;
  title: string;
  closedAt: number;
  id?: unknown;
  faviconUrl?: unknown;
  domain?: unknown;
}

/** A graveyard entry from an import file: required fields typed, optionals re-checked by the caller. */
function isRawGraveyardEntry(value: unknown): value is RawGraveyardEntry {
  if (typeof value !== 'object' || value === null) {return false;}

  if (!('url' in value) || !('title' in value) || !('closedAt' in value)) {return false;}

  const url: unknown = value.url;
  const title: unknown = value.title;
  const closedAt: unknown = value.closedAt;

  return typeof url === 'string' && typeof title === 'string' && isFiniteNumber(closedAt);
}

function isLockableTabId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// --- Settings validation ---

function toFiniteNumber(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- toFiniteNumber is the I/O-boundary parser: it coerces unknown stored values to finite numbers so callers branch on domain values.
  value: unknown,
  fallback: number
): number {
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
    const stored: unknown = result[STORAGE_KEYS.SETTINGS];

    return sanitizeSettings(isSettingsObject(stored) ? stored : undefined);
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
    const stored: unknown = result[STORAGE_KEYS.TAB_TIMES];

    // One bad value used to fail the whole record and reset every tab's
    // timer; keep the finite entries and drop only the corrupt ones.
    if (!isPlainObject(stored)) {return {};}

    const times: Record<number, number> = {};

    for (const [k, v] of Object.entries(stored)) {
      if (isFiniteNumber(v)) {times[Number(k)] = v;}
    }

    return times;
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
    const stored: unknown = result[STORAGE_KEYS.TAB_STAGES];

    if (!isPlainObject(stored)) {return {};}

    const stages: Record<number, AgingStage> = {};

    for (const [k, v] of Object.entries(stored)) {
      if (isAgingStageValue(v)) {stages[Number(k)] = v;}
    }

    return stages;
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
    const data: unknown = result[STORAGE_KEYS.GRAVEYARD];

    if (!Array.isArray(data)) {return [];}

    return data.filter(isStoredGraveyardEntry);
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
    const value: unknown = result[STORAGE_KEYS.PAUSED_SINCE];

    return isFiniteNumber(value) ? value : null;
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
    const data: unknown = result[STORAGE_KEYS.LOCKED_TABS];

    if (!Array.isArray(data)) {return [];}

    return data.filter(isLockableTabId);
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
  const data: unknown = JSON.parse(jsonString);

  if (!isImportDocument(data)) {throw new Error('Invalid data');}

  const toImport: ImportPayload = {};

  // Settings — run through saveSettings validation
  if (isSettingsObject(data.settings)) {
    await saveSettings(data.settings);
  }

  // Graveyard — validate each entry, require finite timestamps, cap to max size
  if (Array.isArray(data.graveyard)) {
    const settings = await getSettings();
    const cap = settings.graveyardMaxSize === 0 ? 10_000 : settings.graveyardMaxSize;
    const seen = new Set<string>();
    const valid: Array<GraveyardEntry> = [];

    for (const e of data.graveyard) {
      if (!isRawGraveyardEntry(e)) {continue;}

      if (e.url.length > 8192 || e.title.length > 1024) {continue;}

      const id = isUsableImportId(e.id)
        ? e.id
        : `imported-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      if (seen.has(id)) {continue;}

      seen.add(id);
      valid.push({
        id,
        url: e.url,
        title: e.title,
        faviconUrl: isString(e.faviconUrl) ? e.faviconUrl.slice(0, 8192) : '',
        closedAt: e.closedAt,
        domain: isString(e.domain) ? e.domain.slice(0, 256) : '',
      });

      if (valid.length >= cap) {break;}
    }

    toImport[STORAGE_KEYS.GRAVEYARD] = valid;
  }

  // Locked tabs — positive integer ids only, deduped and bounded
  if (Array.isArray(data.lockedTabs)) {
    const seen = new Set<number>();

    for (const id of data.lockedTabs) {
      if (!isLockableTabId(id)) {continue;}

      if (seen.size >= 1000) {break;}

      seen.add(id);
    }

    toImport[STORAGE_KEYS.LOCKED_TABS] = [...seen];
  }

  if (Object.keys(toImport).length > 0) {
    await browser.storage.local.set(toImport);
  }
}
