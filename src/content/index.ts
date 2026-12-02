import browser from 'webextension-polyfill';
import type { BgToContentMsg, ContentToBgMsg } from '../shared/types';
import { handleFaviconAging, resetFavicon } from './favicon-aging';
import { handleTitleAging, resetTitle } from './title-aging';

declare global {
  interface Window {
    __agingTabsInjected?: boolean;
  }
}

function applyAging(message: Extract<BgToContentMsg, { type: 'UPDATE_AGING' }>): void {
  // Each effect is gated by its own setting. Reset rather than skip when a
  // setting is off, otherwise turning it off would freeze the page with
  // whatever aging was already painted on it.
  if (message.faviconDimming) {
    handleFaviconAging(message.stage, message.timeRemainingMs);
  } else {
    resetFavicon();
  }

  // Prefix and blink are independent: prefix shows a static emoji, blink pulses
  // the last stages. Either one on means the title is in play; both off leaves
  // it untouched. (Blink used to be reachable only with prefix on — a dead
  // checkbox on the default settings.)
  if (message.titlePrefix || message.titleBlink) {
    handleTitleAging(message.stage, {
      prefix: message.titlePrefix,
      blink: message.titleBlink,
    });
  } else {
    resetTitle();
  }
}

/** Runtime message from the background: parsed at the I/O boundary. */
function isBgMessage(value: unknown): value is BgToContentMsg {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  if (!('type' in value)) {
    return false;
  }

  const type: unknown = value.type;

  return type === 'UPDATE_AGING' || type === 'RESET_AGING' || type === 'FETCH_FAVICON_RESULT';
}

/** Snapshot the background returns to CONTENT_READY: only UPDATE_AGING paints. */
function isUpdateAging(value: unknown): value is Extract<BgToContentMsg, { type: 'UPDATE_AGING' }> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  if (!('type' in value)) {
    return false;
  }

  const type: unknown = value.type;

  return type === 'UPDATE_AGING';
}

// Prevent double-injection (manifest + scripting.executeScript)
if (window.__agingTabsInjected) {
  // Already running — don't register duplicate listeners
} else {
  window.__agingTabsInjected = true;

  browser.runtime.onMessage.addListener(
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- runtime.onMessage dictates this signature; the message is parsed first thing inside by isBgMessage.
    (rawMessage: unknown) => {
      if (!isBgMessage(rawMessage)) {
        return;
      }

      const message = rawMessage;

      switch (message.type) {
        case 'UPDATE_AGING':
          applyAging(message);
          break;

        case 'RESET_AGING':
          resetFavicon();
          resetTitle();
          break;

        case 'FETCH_FAVICON_RESULT':
          // Handled by favicon-aging via pending request resolution
          break;
      }
    },
  );

  // Announce readiness and paint from the snapshot the background returns — a
  // content script injected mid-life (first load or post-update replacement)
  // would otherwise show nothing until the next stage transition.
  void (async () => {
    try {
      const snapshot: unknown = await browser.runtime
        .sendMessage({ type: 'CONTENT_READY' } satisfies ContentToBgMsg);

      if (isUpdateAging(snapshot)) {
        applyAging(snapshot);
      }
    } catch {
      // Background not ready — the next UPDATE_AGING will paint.
    }
  })();
}
