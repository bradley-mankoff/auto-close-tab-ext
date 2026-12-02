import browser from 'webextension-polyfill';
import type { GraveyardEntry } from '../shared/types';
import { addToGraveyard, getGraveyard, getSettings, setGraveyard, removeFromGraveyard, clearGraveyard as storageClearGraveyard } from '../shared/storage';
import { stripAgingPrefix, extractDomain, expireGraveyardEntries } from '../shared/pure';
import { logFailure } from '../shared/log';
import { BLINK_CLOSING_TEXT } from '../shared/constants';
import { msg } from '../shared/i18n';
import { isPaused as realIsPaused, ensureReady as realEnsureReady } from './tab-tracker';

/** Port for the pause/tracker state behind badge and stash flows; defaults are the real tab-tracker. */
export interface GraveyardTracker {
  ensureReady: typeof realEnsureReady;
  isPaused: typeof realIsPaused;
}

const defaultTracker: GraveyardTracker = {
  ensureReady: realEnsureReady,
  isPaused: realIsPaused,
};

let idCounter = 0;

function generateId(): string {
  return `${Date.now()}-${++idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

async function buryTab(
  tab: browser.Tabs.Tab,
  maxSize: number,
  cachedCleanTitle?: string,
  tracker: GraveyardTracker = defaultTracker,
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
  await updateBadge(graveyard.length, tracker);

  return entry;
}

/**
 * Save an expired or manually stashed tab to the graveyard, close it, and offer
 * restore in the close notification. Both the aging loop and the popup's "+"
 * go through here so a manual stash behaves exactly like an expiry.
 */
export async function closeTabIntoGraveyard(
  tab: browser.Tabs.Tab,
  maxSize: number,
  cachedCleanTitle?: string,
  tracker: GraveyardTracker = defaultTracker,
): Promise<GraveyardEntry> {
  if (tab.id === undefined) {throw new Error('Tab has no id');}

  const entry = await buryTab(tab, maxSize, cachedCleanTitle, tracker);
  await browser.tabs.remove(tab.id);
  showCloseNotification(entry);

  return entry;
}

export async function restoreTab(url: string): Promise<void> {
  const parsed = new URL(url);

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invalid protocol');
  }

  await browser.tabs.create({ url, active: true });
}

/** Stash the caller's tab into the graveyard and close it. */
export async function stashTab(tabId: number, tracker: GraveyardTracker = defaultTracker): Promise<{ ok: boolean; error?: string }> {
  await tracker.ensureReady();
  const tab = await browser.tabs.get(tabId).catch(() => null);

  if (!tab?.url) {return { ok: false, error: 'No such tab' };}

  const parsed = (() => { try { return new URL(tab.url); } catch { return null; } })();

  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return { ok: false, error: 'Only http(s) tabs can be stashed' };
  }

  if ((await getGraveyard()).some((e) => e.url === tab.url)) {
    return { ok: false, error: 'Already stashed' };
  }

  const settings = await getSettings();
  await closeTabIntoGraveyard(tab, settings.graveyardMaxSize, undefined, tracker);

  return { ok: true };
}

export async function removeEntry(id: string, tracker: GraveyardTracker = defaultTracker): Promise<void> {
  const graveyard = await removeFromGraveyard(id);
  await updateBadge(graveyard.length, tracker);
}

export async function clearAll(tracker: GraveyardTracker = defaultTracker): Promise<void> {
  await storageClearGraveyard();
  await updateBadge(0, tracker);
}

export async function removeEntriesByUrls(urls: Array<string>, tracker: GraveyardTracker = defaultTracker): Promise<void> {
  const urlSet = new Set(urls);
  const graveyard = await getGraveyard();
  const filtered = graveyard.filter(e => !urlSet.has(e.url));

  if (filtered.length < graveyard.length) {
    await setGraveyard(filtered);
    await syncBadge(tracker);
  }
}

export async function pruneExpiredEntries(maxAgeDays: number, tracker: GraveyardTracker = defaultTracker): Promise<void> {
  if (maxAgeDays <= 0) {return;}

  const graveyard = await getGraveyard();
  const pruned = expireGraveyardEntries(graveyard, maxAgeDays, Date.now());

  if (pruned.length < graveyard.length) {
    await setGraveyard(pruned);
    await syncBadge(tracker);
  }
}

export async function syncBadge(tracker: GraveyardTracker = defaultTracker): Promise<void> {
  try {
    const graveyard = await getGraveyard();
    await updateBadge(graveyard.length, tracker);
  } catch {
    // Cosmetic only — never break callers on storage/badge failure.
  }
}

const NOTIF_PREFIX = 'aging-tabs-closed-';

// Name the tab from the graveyard entry, not the live tab: buryTab already
// stripped the aging prefix and preferred the cached clean title, so the
// notification cannot disagree with the row it offers to restore.
function showCloseNotification(entry: GraveyardEntry): void {
  const notifId = NOTIF_PREFIX + entry.id;

  browser.notifications.create(notifId, {
    type: 'basic',
    iconUrl: browser.runtime.getURL('icons/icon-128.png'),
    title: msg('notifTabClosed'),
    message: entry.domain ? `${entry.title} (${entry.domain})` : entry.title,
  }).catch((cause: unknown) => {
    logFailure('Notification failed', cause);
  });

  // Chrome clamps alarm delays to a 30s minimum in release builds, so 0.5 is the
  // smallest honored value. Serves as fallback if SW dies before setTimeout fires.
  const clearAlarmName = `clear-notif-${notifId}`;
  void browser.alarms.create(clearAlarmName, { delayInMinutes: 0.5 });

  setTimeout(() => {
    browser.notifications.clear(notifId).catch(() => {});
    browser.alarms.clear(clearAlarmName).catch(() => {});
  }, 8000);
}

export function setupNotificationListener(tracker: GraveyardTracker = defaultTracker): void {
  try {
    if (!browser.notifications?.onClicked) {return;}

    browser.notifications.onClicked.addListener((notifId: string) => {
      void (async () => {
        if (!notifId.startsWith(NOTIF_PREFIX)) {return;}

        const entryId = notifId.slice(NOTIF_PREFIX.length);

        const graveyard = await getGraveyard();
        const entry = graveyard.find(e => e.id === entryId);

        if (entry) {
          await restoreTab(entry.url);
          await removeEntry(entry.id, tracker);
        }

        browser.notifications.clear(notifId).catch(() => {});
      })().catch((cause: unknown) => {
        logFailure('Notification click failed', cause);
      });
    });
  } catch {
    // notifications may not be available
  }
}

async function updateBadge(count: number, tracker: GraveyardTracker = defaultTracker): Promise<void> {
  // Badge is cosmetic: a badge failure must never break bury/remove/clear.
  // A cold Safari background can reject action calls; the next GET_GRAVEYARD
  // (popup open) re-heals the badge, so swallowing here is safe.
  try {
    // Ensure pause state is hydrated — badge updates can fire before the alarm
    // handler calls ensureReady() (e.g., removeEntry from notification click).
    await tracker.ensureReady();

    // Pause indicator takes precedence over graveyard count — it's actionable
    // state the user needs to see immediately.
    if (tracker.isPaused()) {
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
