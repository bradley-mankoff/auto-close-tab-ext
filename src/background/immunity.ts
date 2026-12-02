import type browser from 'webextension-polyfill';
import type { Settings } from '../shared/types';
import { extractDomain, isDomainWhitelisted, isRestrictedUrl } from '../shared/pure';

export interface ImmunityContext {
  settings: Settings;
  // Every window's front tab: a window the user is not looking at is still
  // showing its tab, so it must not age (only one of them is `active` in the
  // browser's sense of a single focused window, so this is a set).
  activeTabIds: Set<number>;
  // Tabs left in each floor group, for one aging pass.
  floor: TabFloor;
  lockedTabIds: Set<number>;
  visitedTabIds: Set<number>;
}

/**
 * The "keep at least N tabs open" floor during one aging pass: how many tabs
 * are left in each group, where a group is one window with "Count tabs per
 * window" on, or the whole browser with it off. The aging pass closes tabs
 * through it, so a group stops at the floor without spending its neighbours'
 * tabs, and the pass never handles the grouping or its counts directly.
 */
export interface TabFloor {
  /** Tabs still open in the group this tab counts against. */
  countFor(tab: Pick<browser.Tabs.Tab, 'windowId'>): number;
  /** Record that a tab closed: its group has one fewer. */
  noteClosed(tab: Pick<browser.Tabs.Tab, 'windowId'>): void;
}

// The shared floor group: every window together when the setting is off, and
// the fallback for a tab the browser reports without a window id.
const ALL_WINDOWS = 'all';

type FloorGroup = number | typeof ALL_WINDOWS;

/**
 * Which set of tabs the floor counts this tab against: its own window with
 * "Count tabs per window" on, otherwise one shared group. A tab with no window
 * id cannot be counted per window, so it falls into the shared group too rather
 * than being counted alone.
 */
function floorGroupOf(tab: Pick<browser.Tabs.Tab, 'windowId'>, settings: Settings): FloorGroup {
  return settings.countTabsPerWindow && tab.windowId !== undefined
    ? tab.windowId
    : ALL_WINDOWS;
}

/**
 * Whether the tab belongs to a live tab group. webextension-polyfill's Tab
 * type predates the groupId field, so read it through an `in` narrow plus a
 * number guard instead of an assertion.
 */
function isGroupedTab(tab: browser.Tabs.Tab): tab is browser.Tabs.Tab & { groupId: number } {
  if (!('groupId' in tab)) {return false;}

  const groupId: unknown = tab.groupId;

  return typeof groupId === 'number' && groupId !== -1;
}

const EMPTY_TAB_URLS = new Set(['about:blank', 'about:newtab', 'chrome://newtab/']);

export function buildImmunityContext(
  settings: Settings,
  tabs: Array<browser.Tabs.Tab>,
  lockedTabIds: Array<number> = [],
  visitedTabIds: Array<number> = []
): ImmunityContext {
  const activeTabIds = new Set<number>();
  const counts = new Map<FloorGroup, number>();

  for (const tab of tabs) {
    if (tab.active && tab.id !== undefined) {activeTabIds.add(tab.id);}

    const group = floorGroupOf(tab, settings);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }

  const floor: TabFloor = {
    countFor: tab => counts.get(floorGroupOf(tab, settings)) ?? 0,
    noteClosed: tab => {
      const group = floorGroupOf(tab, settings);
      counts.set(group, (counts.get(group) ?? 0) - 1);
    },
  };

  return {
    settings,
    activeTabIds,
    floor,
    lockedTabIds: new Set(lockedTabIds),
    visitedTabIds: new Set(visitedTabIds),
  };
}

export function isImmune(
  tab: browser.Tabs.Tab,
  ctx: ImmunityContext
): boolean {
  if (tab.id !== undefined && ctx.activeTabIds.has(tab.id)) {return true;}

  if (tab.pinned) {return true;}

  if (tab.audible) {return true;}

  if (tab.id !== undefined && ctx.lockedTabIds.has(tab.id)) {return true;}

  // Protect a tab that has never been focused this session (opt-in): its aging
  // clock should start when you first look at it, not when it was opened.
  if (ctx.settings.protectUnvisited && tab.id !== undefined && !ctx.visitedTabIds.has(tab.id)) {
    return true;
  }

  if (ctx.floor.countFor(tab) <= ctx.settings.minTabCount) {return true;}

  // Tab groups protection (FF 138+ / Chrome)
  if (ctx.settings.protectGroupedTabs && isGroupedTab(tab)) {
    return true;
  }

  if (tab.url && ctx.settings.whitelistedDomains.length > 0) {
    const hostname = extractDomain(tab.url);

    if (hostname && isDomainWhitelisted(hostname, ctx.settings.whitelistedDomains)) {
      return true;
    }
  }

  if (tab.url && EMPTY_TAB_URLS.has(tab.url)) {
    return !ctx.settings.closeEmptyTabs;
  }

  if (isRestrictedUrl(tab.url)) {return true;}

  return false;
}
