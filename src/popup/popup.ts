import browser from 'webextension-polyfill';
import type { GraveyardEntry } from '../shared/types';
import { sortGraveyard } from '../shared/pure';
import type { GraveyardSortMode } from '../shared/pure';
import { createEntryElement } from '../shared/graveyard-ui';
import { msg, applyI18n } from '../shared/i18n';
import { requireElement } from '../shared/dom';
import { logFailure } from '../shared/log';

applyI18n();

const searchInput = requireElement('search', HTMLInputElement);
const sortSelect = requireElement('sort-mode', HTMLSelectElement);
const listEl = requireElement('graveyard-list', HTMLElement);
const countEl = requireElement('graveyard-count', HTMLElement);
const btnClear = requireElement('btn-clear', HTMLButtonElement);
const btnOptions = requireElement('btn-options', HTMLButtonElement);
const btnPause = requireElement('btn-pause', HTMLButtonElement);
const btnStash = requireElement('btn-stash', HTMLButtonElement);
const pauseBanner = requireElement('pause-banner', HTMLElement);

/** STASH_CURRENT_TAB and pause results: parsed at the boundary. */
function isOkResult(value: unknown): value is { ok?: boolean; error?: string; paused?: boolean } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  if ('ok' in value) {
    const ok: unknown = value.ok;

    if (ok !== undefined && typeof ok !== 'boolean') {
      return false;
    }
  }

  if ('error' in value) {
    const failure: unknown = value.error;

    if (failure !== undefined && typeof failure !== 'string') {
      return false;
    }
  }

  if ('paused' in value) {
    const paused: unknown = value.paused;

    if (paused !== undefined && typeof paused !== 'boolean') {
      return false;
    }
  }

  return true;
}

/** GET_PAUSE_STATE result: the one field the popup reads. */
function isPauseState(value: unknown): value is { paused: boolean } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  if (!('paused' in value)) {
    return false;
  }

  const paused: unknown = value.paused;

  return typeof paused === 'boolean';
}

let allEntries: Array<GraveyardEntry> = [];

async function loadGraveyard(): Promise<void> {
  // Safari can drop the first message to a cold background page — retry once
  // before rendering an empty list the badge would then contradict.
  try {
    allEntries = await browser.runtime.sendMessage({ type: 'GET_GRAVEYARD' }) || [];
  } catch {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 400);
    });

    try {
      allEntries = await browser.runtime.sendMessage({ type: 'GET_GRAVEYARD' }) || [];
    } catch {
      allEntries = [];
    }
  }

  applyFilters();
}

const RENDER_LIMIT = 200;
let filterTimer: number | undefined;

function readSortMode(): GraveyardSortMode {
  const raw = sortSelect.value;

  if (raw === 'domain' || raw === 'alpha') {
    return raw;
  }

  return 'recent';
}

function applyFilters(): void {
  const sortMode = readSortMode();
  let entries = sortGraveyard(allEntries, sortMode);

  const query = searchInput.value.toLowerCase().trim();

  if (query) {
    entries = entries.filter(e =>
      e.title.toLowerCase().includes(query) ||
      e.url.toLowerCase().includes(query) ||
      e.domain.toLowerCase().includes(query)
    );
  }

  render(entries);
}

function scheduleFilter(): void {
  clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    filterTimer = undefined;
    applyFilters();
  }, 150);
}

function createPopupEntry(entry: GraveyardEntry): HTMLElement {
  return createEntryElement(entry, { storeEntryId: true, showRemoveButton: true });
}

function render(entries: Array<GraveyardEntry>): void {
  const total = entries.length;
  const plural = total !== 1 ? 's' : '';
  countEl.textContent = msg('tabCount', String(total), plural);

  while (listEl.firstChild) {
    listEl.removeChild(listEl.firstChild);
  }

  if (total === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = msg('noClosedTabs');
    listEl.append(empty);

    return;
  }

  const fragment = document.createDocumentFragment();
  const visible = entries.slice(0, RENDER_LIMIT);

  for (const entry of visible) {
    fragment.append(createPopupEntry(entry));
  }

  listEl.append(fragment);

  if (total > RENDER_LIMIT) {
    const more = document.createElement('div');
    more.className = 'empty-state';
    more.textContent = `Showing ${RENDER_LIMIT} of ${total} — refine search`;
    listEl.append(more);
  }
}

// --- Event handlers ---

listEl.addEventListener('click', (e) => {
  void (async () => {
    // oxlint-disable-next-line @nkzw/no-instanceof -- delegated click target arrives as EventTarget; instanceof HTMLElement is the narrow that replaces an as assertion.
    if (!(e.target instanceof HTMLElement)) {
      return;
    }

    const target = e.target;
    const item = target.closest('.graveyard-item');

    // oxlint-disable-next-line @nkzw/no-instanceof -- closest() returns Element|null; instanceof HTMLElement is the narrow that replaces an as HTMLElement|null assertion.
    if (!(item instanceof HTMLElement)) {
      return;
    }

    if (target.classList.contains('btn-remove')) {
      e.stopPropagation();
      const id = item.dataset.entryId;

      if (!id) {
        return;
      }

      await browser.runtime.sendMessage({ type: 'REMOVE_GRAVEYARD_ENTRY', id });
      await loadGraveyard();

      return;
    }

    const url = item.dataset.url;
    const id = item.dataset.entryId;

    if (url && id) {
      await browser.runtime.sendMessage({ type: 'RESTORE_TAB', url });
      await browser.runtime.sendMessage({ type: 'REMOVE_GRAVEYARD_ENTRY', id });
      window.close();
    }
  })().catch((cause: unknown) => {
    logFailure('Graveyard click failed', cause);
  });
});

searchInput.addEventListener('input', scheduleFilter);

sortSelect.addEventListener('change', applyFilters);

btnClear.addEventListener('click', () => {
  void (async () => {
    if (allEntries.length === 0) {
      return;
    }

    await browser.runtime.sendMessage({ type: 'CLEAR_GRAVEYARD' });
    await loadGraveyard();
  })().catch((cause: unknown) => {
    logFailure('Clear graveyard failed', cause);
  });
});

btnOptions.addEventListener('click', () => {
  void browser.runtime.openOptionsPage().catch((cause: unknown) => {
    logFailure('Open options failed', cause);
  });
});

btnStash.addEventListener('click', () => {
  void (async () => {
    btnStash.setAttribute('disabled', '');

    try {
      const res: unknown = await browser.runtime.sendMessage({ type: 'STASH_CURRENT_TAB' });

      if (isOkResult(res)) {
        if (res.ok) {
          await loadGraveyard();
        } else if (res.error) {
          btnStash.title = res.error;
        }
      }
    } catch {
      // Cold background — next open retries; keep popup usable.
    } finally {
      btnStash.removeAttribute('disabled');
    }
  })().catch((cause: unknown) => {
    logFailure('Stash tab failed', cause);
  });
});

// --- Pause toggle ---

function applyPauseState(paused: boolean): void {
  btnPause.classList.toggle('is-paused', paused);
  btnPause.setAttribute('aria-pressed', paused ? 'true' : 'false');
  btnPause.title = msg(paused ? 'resumeAging' : 'pauseAging');

  if (paused) {
    pauseBanner.removeAttribute('hidden');
  } else {
    pauseBanner.setAttribute('hidden', '');
  }
}

async function loadPauseState(): Promise<void> {
  try {
    const state: unknown = await browser.runtime.sendMessage({ type: 'GET_PAUSE_STATE' });

    if (isPauseState(state)) {
      applyPauseState(state.paused);
    } else {
      applyPauseState(false);
    }
  } catch {
    applyPauseState(false);
  }
}

btnPause.addEventListener('click', () => {
  void (async () => {
    const currentlyPaused = btnPause.classList.contains('is-paused');
    const next = !currentlyPaused;
    // Optimistic UI update
    applyPauseState(next);

    try {
      const res: unknown = await browser.runtime.sendMessage({
        type: 'SET_PAUSE_STATE',
        paused: next,
      });

      // Reconcile with server-reported state (in case of error)
      if (isOkResult(res) && res.paused !== undefined) {
        applyPauseState(res.paused);
      }
    } catch {
      // Revert on error
      applyPauseState(currentlyPaused);
    }
  })().catch((cause: unknown) => {
    logFailure('Pause toggle failed', cause);
  });
});

void loadGraveyard().catch((cause: unknown) => {
  logFailure('Load graveyard failed', cause);
});

void loadPauseState().catch((cause: unknown) => {
  logFailure('Load pause state failed', cause);
});
