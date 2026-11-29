import type browser from 'webextension-polyfill';
import type { Settings } from '../shared/types';
import { extractDomain, isDomainWhitelisted, isRestrictedUrl } from '../shared/pure';

export interface ImmunityContext {
  settings: Settings;
  // Every window's front tab: a window the user is not looking at is still
  // showing its tab, so it must not age (only one of them is `active` in the
  // browser's sense of a single focused window, so this is a set).
  activeTabIds: Set<number>;
  // Tabs left in each floor group: one group per window with "Count tabs per
  // window" on, or a single group holding every tab with it off.
  floorGroupCounts: Map<number, number>;
  lockedTabIds: Set<number>;
  visitedTabIds: Set<number>;
}

// The shared floor group: every window together when the setting is off, and
// the fallback for a tab the browser reports without a window id.
const ALL_WINDOWS_GROUP = -1;

/**
 * Which set of tabs the "keep at least N open" floor counts this tab against:
 * its own window with "Count tabs per window" on, otherwise one shared group.
 * A tab with no window id cannot be counted per window, so it falls into the
 * shared group too rather than being counted alone.
 */
export function floorGroupOf(tab: Pick<browser.Tabs.Tab, 'windowId'>, settings: Settings): number {
  return settings.countTabsPerWindow && tab.windowId !== undefined
    ? tab.windowId
    : ALL_WINDOWS_GROUP;
}

const EMPTY_TAB_URLS = ['about:blank', 'about:newtab', 'chrome://newtab/'];

export function buildImmunityContext(
  settings: Settings,
  tabs: browser.Tabs.Tab[],
  lockedTabIds: number[] = [],
  visitedTabIds: number[] = []
): ImmunityContext {
  const activeTabIds = new Set<number>();
  const floorGroupCounts = new Map<number, number>();
  for (const tab of tabs) {
    if (tab.active && tab.id !== undefined) activeTabIds.add(tab.id);
    const group = floorGroupOf(tab, settings);
    floorGroupCounts.set(group, (floorGroupCounts.get(group) ?? 0) + 1);
  }
  return {
    settings,
    activeTabIds,
    floorGroupCounts,
    lockedTabIds: new Set(lockedTabIds),
    visitedTabIds: new Set(visitedTabIds),
  };
}

export function isImmune(
  tab: browser.Tabs.Tab,
  ctx: ImmunityContext
): boolean {
  if (tab.id !== undefined && ctx.activeTabIds.has(tab.id)) return true;
  if (tab.pinned) return true;
  if (tab.audible) return true;
  if (tab.id !== undefined && ctx.lockedTabIds.has(tab.id)) return true;

  // Protect a tab that has never been focused this session (opt-in): its aging
  // clock should start when you first look at it, not when it was opened.
  if (ctx.settings.protectUnvisited && tab.id !== undefined && !ctx.visitedTabIds.has(tab.id)) {
    return true;
  }

  if ((ctx.floorGroupCounts.get(floorGroupOf(tab, ctx.settings)) ?? 0) <= ctx.settings.minTabCount) return true;

  // Tab groups protection (FF 138+ / Chrome)
  if (ctx.settings.protectGroupedTabs && (tab as any).groupId !== undefined && (tab as any).groupId !== -1) {
    return true;
  }

  if (tab.url && ctx.settings.whitelistedDomains.length > 0) {
    const hostname = extractDomain(tab.url);
    if (hostname && isDomainWhitelisted(hostname, ctx.settings.whitelistedDomains)) {
      return true;
    }
  }

  if (tab.url && EMPTY_TAB_URLS.includes(tab.url)) {
    return !ctx.settings.closeEmptyTabs;
  }

  if (isRestrictedUrl(tab.url)) return true;

  return false;
}
