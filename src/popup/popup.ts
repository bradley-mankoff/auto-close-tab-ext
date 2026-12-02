import browser from 'webextension-polyfill';
import type { GraveyardEntry } from '../shared/types';
import { sortGraveyard } from '../shared/pure';
import type { GraveyardSortMode } from '../shared/pure';
import { createEntryElement } from '../shared/graveyard-ui';
import { msg, applyI18n } from '../shared/i18n';

applyI18n();

const searchInput = document.getElementById('search') as HTMLInputElement;
const sortSelect = document.getElementById('sort-mode') as HTMLSelectElement;
const listEl = document.getElementById('graveyard-list')!;
const countEl = document.getElementById('graveyard-count')!;
const btnClear = document.getElementById('btn-clear')!;
const btnOptions = document.getElementById('btn-options')!;
const btnPause = document.getElementById('btn-pause') as HTMLButtonElement;
const btnStash = document.getElementById('btn-stash') as HTMLButtonElement;
const pauseBanner = document.getElementById('pause-banner')!;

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

function applyFilters(): void {
  const sortMode = sortSelect.value as GraveyardSortMode;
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
    const target = e.target as HTMLElement;
    const item = target.closest('.graveyard-item') as HTMLElement | null;

    if (!item) {return;}

    if (target.classList.contains('btn-remove')) {
      e.stopPropagation();
      const id = item.dataset.entryId!;
      await browser.runtime.sendMessage({ type: 'REMOVE_GRAVEYARD_ENTRY', id });
      await loadGraveyard();

      return;
    }

    const url = item.dataset.url;
    const id = item.dataset.entryId!;

    if (url) {
      await browser.runtime.sendMessage({ type: 'RESTORE_TAB', url });
      await browser.runtime.sendMessage({ type: 'REMOVE_GRAVEYARD_ENTRY', id });
      window.close();
    }
  })().catch((error: unknown) => {
    console.warn('[Aging Tabs] Graveyard click failed:', error);
  });
});

searchInput.addEventListener('input', scheduleFilter);

sortSelect.addEventListener('change', applyFilters);

btnClear.addEventListener('click', () => {
  void (async () => {
    if (allEntries.length === 0) {return;}

    await browser.runtime.sendMessage({ type: 'CLEAR_GRAVEYARD' });
    await loadGraveyard();
  })().catch((error: unknown) => {
    console.warn('[Aging Tabs] Clear graveyard failed:', error);
  });
});

btnOptions.addEventListener('click', () => {
  void browser.runtime.openOptionsPage().catch((error: unknown) => {
    console.warn('[Aging Tabs] Open options failed:', error);
  });
});

btnStash.addEventListener('click', () => {
  void (async () => {
    btnStash.setAttribute('disabled', '');

    try {
      const res = await browser.runtime.sendMessage({ type: 'STASH_CURRENT_TAB' }) as { ok?: boolean; error?: string } | undefined;

      if (res?.ok) {await loadGraveyard();}
      else if (res?.error) {btnStash.title = res.error;}
    } catch {
      // Cold background — next open retries; keep popup usable.
    } finally {
      btnStash.removeAttribute('disabled');
    }
  })().catch((error: unknown) => {
    console.warn('[Aging Tabs] Stash tab failed:', error);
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
    const state = await browser.runtime.sendMessage({ type: 'GET_PAUSE_STATE' }) as { paused?: boolean } | undefined;
    applyPauseState(!!state?.paused);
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
      const res = await browser.runtime.sendMessage({
        type: 'SET_PAUSE_STATE',
        paused: next,
      }) as { ok?: boolean; paused?: boolean } | undefined;

      // Reconcile with server-reported state (in case of error)
      if (res && typeof res.paused === 'boolean') {
        applyPauseState(res.paused);
      }
    } catch {
      // Revert on error
      applyPauseState(currentlyPaused);
    }
  })().catch((error: unknown) => {
    console.warn('[Aging Tabs] Pause toggle failed:', error);
  });
});

void loadGraveyard().catch((error: unknown) => {
  console.warn('[Aging Tabs] Load graveyard failed:', error);
});

void loadPauseState().catch((error: unknown) => {
  console.warn('[Aging Tabs] Load pause state failed:', error);
});
