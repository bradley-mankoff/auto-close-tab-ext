/**
 * The "keep at least N tabs open" floor, counted per window behind the
 * "Count tabs per window" setting, and the front tab of every window.
 */
import { describe, it, expect } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import type browser from 'webextension-polyfill';
import { buildImmunityContext, isImmune } from '../background/immunity';
import { DEFAULT_SETTINGS } from '../shared/constants';
import type { Settings } from '../shared/types';

const settings = (over: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...over });

/** `count` plain tabs in one window; the first is that window's front tab. */
function windowTabs(windowId: number, count: number): Array<browser.Tabs.Tab> {
  return Array.from({ length: count }, (_, i) => fromPartial<browser.Tabs.Tab>({
    id: windowId * 100 + i + 1,
    windowId,
    active: i === 0,
    pinned: false,
    audible: false,
    url: `https://site${windowId}-${i + 1}.test/`,
  }));
}

const ctxFor = (tabs: Array<browser.Tabs.Tab>, over: Partial<Settings> = {}) =>
  buildImmunityContext(settings(over), tabs);

describe('front tab of every window', () => {
  it('keeps every window\'s front tab immune with the setting off', () => {
    const first = windowTabs(1, 5);
    const second = windowTabs(2, 5);
    const ctx = ctxFor([...first, ...second]);

    // Ten tabs across two windows clears the floor of three, so only the
    // front-tab gate can protect them.
    expect(isImmune(first[0], ctx)).toBe(true);
    expect(isImmune(second[0], ctx)).toBe(true);
  });

  it('keeps every window\'s front tab immune with the setting on', () => {
    const first = windowTabs(1, 5);
    const second = windowTabs(2, 5);
    const ctx = ctxFor([...first, ...second], { countTabsPerWindow: true });

    expect(isImmune(first[0], ctx)).toBe(true);
    expect(isImmune(second[0], ctx)).toBe(true);
  });
});

describe('count tabs per window', () => {
  it('treats each window of three tabs as at the floor when the setting is on', () => {
    const tabs = [...windowTabs(1, 3), ...windowTabs(2, 3)];
    const ctx = ctxFor(tabs, { countTabsPerWindow: true });

    // Window 1 holds three tabs, so its back-bench tabs are at the floor even
    // though six tabs are open in the browser.
    expect(isImmune(tabs[1], ctx)).toBe(true);
  });

  it('counts every window together when the setting is off', () => {
    const tabs = [...windowTabs(1, 3), ...windowTabs(2, 3)];
    const ctx = ctxFor(tabs, { countTabsPerWindow: false });

    // Six tabs clear the floor of three, so window 1's back bench ages.
    expect(isImmune(tabs[1], ctx)).toBe(false);
  });
});
