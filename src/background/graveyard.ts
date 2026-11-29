import browser from 'webextension-polyfill';
import type { GraveyardEntry } from '../shared/types';
import { addToGraveyard, getGraveyard, getSettings, setGraveyard, removeFromGraveyard, clearGraveyard as storageClearGraveyard } from '../shared/storage';
import { stripAgingPrefix, extractDomain, expireGraveyardEntries } from '../shared/pure';
import { BLINK_CLOSING_TEXT } from '../shared/constants';
import { isPaused, ensureReady } from './tab-tracker';

let idCounter = 0;

function generateId(): string {
  return `${Date.now()}-${++idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function buryTab(
  tab: browser.Tabs.Tab,
  maxSize: number,
  cachedCleanTitle?: string,
): Promise<GraveyardEntry> {
  const domain = extractDomain(tab.url);
  // Prefer the cached clean title (captured before stage-4 blink replaced it).
  // Fall back to stripping the aging prefix from the current tab title.
  let title = cachedCleanTitle || stripAgingPrefix(tab.title || 'Untitled');
  if (title === BLINK_CLOSING_TEXT) {
    title = domain || 'Untitled';
  }

  const entry: GraveyardEntry = {
    id: generateId(),
    url: tab.url || '',
    title,
    faviconUrl: tab.favIconUrl || '',
    closedAt: Date.now(),
    domain,
  };

  const graveyard = await addToGraveyard(entry, maxSize);
  await updateBadge(graveyard.length);
  return entry;
}

export async function restoreTab(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invalid protocol');
  }
  await browser.tabs.create({ url, active: true });
}

/** Stash the caller's tab into the graveyard without closing it. */
export async function stashTab(tabId: number): Promise<{ ok: boolean; error?: string }> {
  await ensureReady();
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return { ok: false, error: 'No such tab' };
  const parsed = (() => { try { return new URL(tab.url!); } catch { return null; } })();
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return { ok: false, error: 'Only http(s) tabs can be stashed' };
  }
  const settings = await getSettings();
  const title = stripAgingPrefix(tab.title || 'Untitled');
  const entry: GraveyardEntry = {
    id: generateId(),
    url: tab.url,
    title: title === BLINK_CLOSING_TEXT ? extractDomain(tab.url) || 'Untitled' : title,
    faviconUrl: tab.favIconUrl || '',
    closedAt: Date.now(),
    domain: extractDomain(tab.url),
  };
  if ((await getGraveyard()).some((e) => e.url === entry.url)) {
    return { ok: false, error: 'Already stashed' };
  }
  const graveyard = await addToGraveyard(entry, settings.graveyardMaxSize);
  await updateBadge(graveyard.length);
  return { ok: true };
}
export async function removeEntry(id: string): Promise<void> {
  const graveyard = await removeFromGraveyard(id);
  await updateBadge(graveyard.length);
}

export async function clearAll(): Promise<void> {
  await storageClearGraveyard();
  await updateBadge(0);
}

export async function removeEntriesByUrls(urls: string[]): Promise<void> {
  const urlSet = new Set(urls);
  const graveyard = await getGraveyard();
  const filtered = graveyard.filter(e => !urlSet.has(e.url));
  if (filtered.length < graveyard.length) {
    await setGraveyard(filtered);
    await syncBadge();
  }
}

export async function pruneExpiredEntries(maxAgeDays: number): Promise<void> {
  if (maxAgeDays <= 0) return;
  const graveyard = await getGraveyard();
  const pruned = expireGraveyardEntries(graveyard, maxAgeDays, Date.now());
  if (pruned.length < graveyard.length) {
    await setGraveyard(pruned);
    await syncBadge();
  }
}

export async function syncBadge(): Promise<void> {
  try {
    const graveyard = await getGraveyard();
    await updateBadge(graveyard.length);
  } catch {
    // Cosmetic only — never break callers on storage/badge failure.
  }
}

async function updateBadge(count: number): Promise<void> {
  // Badge is cosmetic: a badge failure must never break bury/remove/clear.
  // A cold Safari background can reject action calls; the next GET_GRAVEYARD
  // (popup open) re-heals the badge, so swallowing here is safe.
  try {
    // Ensure pause state is hydrated — badge updates can fire before the alarm
    // handler calls ensureReady() (e.g., removeEntry from notification click).
    await ensureReady();
    // Pause indicator takes precedence over graveyard count — it's actionable
    // state the user needs to see immediately.
    if (isPaused()) {
      await browser.action.setBadgeText({ text: '‖' }); // ‖ double vertical line
      await browser.action.setBadgeBackgroundColor({ color: '#f59e0b' }); // amber
      return;
    }
    const text = count > 0 ? String(count) : '';
    await browser.action.setBadgeText({ text });
    if (count > 0) {
      await browser.action.setBadgeBackgroundColor({ color: '#6b7280' });
    }
  } catch {
    // Ignore — healed on next popup open.
  }
}
