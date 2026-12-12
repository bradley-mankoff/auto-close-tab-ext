import browser from 'webextension-polyfill';
import type { Settings, GraveyardEntry } from '../shared/types';
import { createEntryElement } from '../shared/graveyard-ui';
import { msg, applyI18n } from '../shared/i18n';
import { requireElement } from '../shared/dom';
import { logFailure } from '../shared/log';

applyI18n();

const timeoutInput = requireElement('timeout', HTMLInputElement);
const minTabsInput = requireElement('minTabs', HTMLInputElement);
const countPerWindowToggle = requireElement('countTabsPerWindow', HTMLInputElement);
const expireActionSelect = requireElement('expireAction', HTMLSelectElement);
const closeEmptyToggle = requireElement('closeEmptyTabs', HTMLInputElement);
const protectGroupsToggle = requireElement('protectGroupedTabs', HTMLInputElement);
const protectUnvisitedToggle = requireElement('protectUnvisited', HTMLInputElement);
const reprotectRestoredToggle = requireElement('reprotectRestoredTabs', HTMLInputElement);
const reprotectRestoredField = requireElement('reprotect-restored-field', HTMLElement);
const faviconToggle = requireElement('faviconDimming', HTMLInputElement);
const titleToggle = requireElement('titlePrefix', HTMLInputElement);
const titleBlinkToggle = requireElement('titleBlink', HTMLInputElement);
const customStagesToggle = requireElement('customStages', HTMLInputElement);
const stageField = requireElement('stage-thresholds-field', HTMLElement);
const stageErrorEl = requireElement('stage-error', HTMLElement);

const stageInputs = [1, 2, 3, 4].map(
  n => requireElement(`stage${n}`, HTMLInputElement),
);

const whitelistArea = requireElement('whitelist', HTMLTextAreaElement);
const graveyardSizeInput = requireElement('graveyardSize', HTMLInputElement);
const graveyardCountEl = requireElement('graveyard-count', HTMLElement);
const graveyardListEl = requireElement('graveyard-list', HTMLElement);
const btnExport = requireElement('btn-export', HTMLButtonElement);
const btnImport = requireElement('btn-import', HTMLInputElement);
const btnClear = requireElement('btn-clear', HTMLButtonElement);
const graveyardRetentionSelect = requireElement('graveyardRetention', HTMLSelectElement);
const historySyncToggle = requireElement('historySyncEnabled', HTMLInputElement);
const historySyncField = requireElement('history-sync-field', HTMLElement);
const welcomeBanner = requireElement('welcome-banner', HTMLElement);
const btnWelcomeDismiss = requireElement('btn-welcome-dismiss', HTMLButtonElement);
const saveStatusEl = requireElement('save-status', HTMLElement);

// Autosave state. `activeTypedField` is the typed field currently being
// edited, so a save result never rewrites it mid-typing. Saves are queued
// through `saveInFlight`/`savePending` so two quick changes cannot land out
// of order; the last change wins.
let activeTypedField: HTMLElement | null = null;
let saveInFlight = false;
let savePending = false;
let statusTimer: ReturnType<typeof setTimeout> | undefined;

const TYPING_PAUSE_MS = 500;
const STATUS_MESSAGE_MS = 2000;

/** IMPORT_DATA result: parsed at the boundary so callers branch on domain values. */
function isImportResult(value: unknown): value is { ok: boolean; error?: string } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  if (!('ok' in value)) {
    return false;
  }

  const ok: unknown = value.ok;

  if (typeof ok !== 'boolean') {
    return false;
  }

  if ('error' in value) {
    const failure: unknown = value.error;

    if (failure !== undefined && typeof failure !== 'string') {
      return false;
    }
  }

  return true;
}

/** Write a stored value into a typed field, unless it is the one being edited. */
function setValueUnlessBeingEdited(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  if (activeTypedField !== field) {
    field.value = value;
  }
}

function applySettingsToForm(settings: Settings): void {
  setValueUnlessBeingEdited(timeoutInput, String(settings.timeoutMinutes));
  setValueUnlessBeingEdited(minTabsInput, String(settings.minTabCount));

  countPerWindowToggle.checked = settings.countTabsPerWindow;
  expireActionSelect.value = settings.expireAction;
  closeEmptyToggle.checked = settings.closeEmptyTabs;
  protectGroupsToggle.checked = settings.protectGroupedTabs;
  protectUnvisitedToggle.checked = settings.protectUnvisited;
  reprotectRestoredToggle.checked = settings.reprotectRestoredTabs;
  reprotectRestoredField.hidden = !settings.protectUnvisited;
  faviconToggle.checked = settings.faviconDimming;
  titleToggle.checked = settings.titlePrefix;
  titleBlinkToggle.checked = settings.titleBlink;
  applyStageSettings(settings);

  setValueUnlessBeingEdited(whitelistArea, settings.whitelistedDomains.join('\n'));
  setValueUnlessBeingEdited(graveyardSizeInput, String(settings.graveyardMaxSize));

  graveyardRetentionSelect.value = String(settings.graveyardRetentionDays);
  historySyncToggle.checked = settings.historySyncEnabled;
}

// Four distinct integer stages need a timeout of at least 5 minutes to fit
// below it (marks must be < timeout and strictly ascending). Custom stage
// timings are offered only at or above this.
const MIN_TIMEOUT_FOR_CUSTOM_STAGES = 5;

/**
 * Strictly-ascending default marks, all below the timeout. Built to be valid by
 * construction so enabling custom stages and saving without edits never trips
 * validation with the extension's own prefill.
 */
function evenStages(timeoutMinutes: number): Array<number> {
  const out: Array<number> = [];

  for (let n = 1; n <= 4; n++) {
    const even = Math.round((timeoutMinutes * n) / 5);
    // Keep each at least one above the previous, and at least one below timeout.
    const floor = (out[n - 2] ?? 0) + 1;
    out.push(Math.min(timeoutMinutes - 1, Math.max(floor, even)));
  }

  return out;
}

function customStagesSupported(timeoutMinutes: number): boolean {
  return timeoutMinutes >= MIN_TIMEOUT_FOR_CUSTOM_STAGES;
}

function refreshCustomStageAvailability(): void {
  const timeout = Number(timeoutInput.value) || 30;
  const supported = customStagesSupported(timeout);
  customStagesToggle.disabled = !supported;

  if (!supported) {
    customStagesToggle.checked = false;
    stageField.hidden = true;
  }
}

function applyStageSettings(settings: Settings): void {
  const custom = settings.stageThresholdMinutes;
  customStagesToggle.checked = custom !== null;
  stageField.hidden = custom === null;
  const values = custom ?? evenStages(settings.timeoutMinutes);
  stageInputs.forEach((input, i) => {
    setValueUnlessBeingEdited(input, String(values[i]));
  });
  stageErrorEl.hidden = true;
  refreshCustomStageAvailability();
}

/** null means "use even fractions"; otherwise the raw numbers typed. */
function readStageInputs(): Array<number> | null {
  if (!customStagesToggle.checked) {
    return null;
  }

  return stageInputs.map(input => Number(input.value));
}

/**
 * Mirror of normalizeStageThresholds' rule, including the timeout ceiling, so
 * the form blocks with a visible error instead of letting the backend silently
 * discard the schedule to null under a "Saved" message.
 */
function stageInputsValid(): boolean {
  if (!customStagesToggle.checked) {
    return true;
  }

  const values = readStageInputs();

  if (values === null) {
    return true;
  }

  // Compare against the timeout as it will actually be stored — clamped to the
  // 30-day maximum — so a huge typed timeout can't wave through a stage mark
  // that the backend then rejects as unreachable.
  const timeout = Math.min(43_200, Number(timeoutInput.value) || 30);

  return values.every((v, i) =>
    Number.isFinite(v) && v > 0 && v < timeout && (i === 0 || v > values[i - 1]),
  );
}

customStagesToggle.addEventListener('change', () => {
  stageField.hidden = !customStagesToggle.checked;

  if (customStagesToggle.checked) {
    const timeout = Number(timeoutInput.value) || 30;
    evenStages(timeout).forEach((v, i) => {
      stageInputs[i].value = String(v);
    });
  }

  stageErrorEl.hidden = true;
  requestSave();
});

// A timeout change can make custom stages unavailable, or move the ceiling the
// stage values must sit under.
timeoutInput.addEventListener('input', refreshCustomStageAvailability);

// The restart sub-option only applies when unvisited protection is on.
protectUnvisitedToggle.addEventListener('change', () => {
  reprotectRestoredField.hidden = !protectUnvisitedToggle.checked;
  requestSave();
});

async function loadSettings(): Promise<void> {
  applySettingsToForm(await browser.runtime.sendMessage({ type: 'GET_SETTINGS' }));
}

function clearStatusTimer(): void {
  if (statusTimer !== undefined) {
    clearTimeout(statusTimer);
    statusTimer = undefined;
  }
}

/** Show a transient status message; one timer owns every such message, so a later message replaces (never races) an earlier one. */
function showStatusMessage(message: string): void {
  saveStatusEl.textContent = message;
  clearStatusTimer();
  statusTimer = setTimeout(() => {
    saveStatusEl.textContent = '';
  }, STATUS_MESSAGE_MS);
}

/**
 * Save the current form once. Returns false when the stage-order check
 * blocks the save, so the queue stops instead of spinning on invalid stages;
 * the next valid change requests a fresh save.
 */
async function saveSettings(): Promise<boolean> {
  if (!stageInputsValid()) {
    stageErrorEl.hidden = false;
    clearStatusTimer();
    saveStatusEl.textContent = msg('statusStageOrder');

    return false;
  }

  stageErrorEl.hidden = true;

  const domains = whitelistArea.value
    .split('\n')
    .map(d => d.trim().toLowerCase())
    .filter(d => d.length > 0);

  // Bounds enforced in saveSettings — don't duplicate here
  const settings: Partial<Settings> = {
    timeoutMinutes: Number(timeoutInput.value) || 30,
    minTabCount: Number(minTabsInput.value),
    countTabsPerWindow: countPerWindowToggle.checked,
    expireAction: expireActionSelect.value === 'discard' ? 'discard' : 'close',
    closeEmptyTabs: closeEmptyToggle.checked,
    protectGroupedTabs: protectGroupsToggle.checked,
    protectUnvisited: protectUnvisitedToggle.checked,
    reprotectRestoredTabs: reprotectRestoredToggle.checked,
    faviconDimming: faviconToggle.checked,
    titlePrefix: titleToggle.checked,
    titleBlink: titleBlinkToggle.checked,
    stageThresholdMinutes: readStageInputs(),
    whitelistedDomains: domains,
    graveyardMaxSize: Number(graveyardSizeInput.value),
    graveyardRetentionDays: Number(graveyardRetentionSelect.value) || 0,
    historySyncEnabled: historySyncToggle.checked,
  };

  // SAVE_SETTINGS returns what was actually stored after bounds enforcement.
  // Reflect it back into the form, otherwise "Saved" confirms a value the
  // backend silently clamped and the user never learns their input was capped.
  // Two exceptions keep the typist steady: never rewrite the field being
  // edited (its stored value lands when it is left), and never apply a result
  // a newer change has already overtaken — that change's own save applies
  // its result instead.
  const stored: Settings = await browser.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings });

  if (stored && Number.isFinite(stored.timeoutMinutes) && !savePending) {
    applySettingsToForm(stored);
  }

  showStatusMessage(msg('statusSaved'));

  return true;
}

/**
 * Queue a save of the form as it stands when the save runs. While one save
 * is in flight, further requests collapse into a single follow-up save that
 * reads the latest form, so quick changes land in order and the last wins.
 */
function requestSave(): void {
  if (saveInFlight) {
    savePending = true;

    return;
  }

  saveInFlight = true;
  void (async () => {
    try {
      let saved = true;

      do {
        savePending = false;
        saved = await saveSettings();
      } while (saved && savePending);
    } catch (cause: unknown) {
      logFailure('Save settings failed', cause);
    } finally {
      saveInFlight = false;
    }
  })();
}

async function loadGraveyard(): Promise<void> {
  const entries: Array<GraveyardEntry> = await browser.runtime.sendMessage({ type: 'GET_GRAVEYARD' }) || [];
  const plural = entries.length !== 1 ? 's' : '';
  graveyardCountEl.textContent = msg('graveyardCount', String(entries.length), plural);

  while (graveyardListEl.firstChild) {
    graveyardListEl.removeChild(graveyardListEl.firstChild);
  }

  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = msg('noClosedTabs');
    graveyardListEl.append(empty);

    return;
  }

  const fragment = document.createDocumentFragment();

  for (const entry of entries) {
    fragment.append(createOptionsEntry(entry));
  }

  graveyardListEl.append(fragment);
}

function createOptionsEntry(entry: GraveyardEntry): HTMLElement {
  const item = createEntryElement(entry);
  item.addEventListener('click', () => {
    void (async () => {
      await browser.runtime.sendMessage({ type: 'RESTORE_TAB', url: entry.url });
      await loadGraveyard();
    })().catch((cause: unknown) => {
      logFailure('Restore from options failed', cause);
    });
  });

  return item;
}

async function exportData(): Promise<void> {
  const data: string = await browser.runtime.sendMessage({ type: 'EXPORT_DATA' });
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aging-tabs-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function importDataFromFile(file: File): Promise<void> {
  const text = await file.text();

  try {
    const res: unknown = await browser.runtime.sendMessage({ type: 'IMPORT_DATA', data: text });

    if (isImportResult(res) && res.ok === false) {
      throw new Error(res.error || 'Invalid data');
    }

    await loadSettings();
    await loadGraveyard();
    showStatusMessage(msg('statusImported'));
  } catch (error) {
    const reason = error instanceof Error && error.message ? `: ${error.message}` : '';
    saveStatusEl.textContent = `${msg('statusImportFailed')}${reason}`;
  }
}

// --- Event handlers ---

// Checkboxes and dropdowns save as soon as they change. The history sync
// toggle keeps its permission flow below and requests its save from there.
const immediateSaveFields: Array<HTMLElement> = [
  countPerWindowToggle,
  expireActionSelect,
  closeEmptyToggle,
  protectGroupsToggle,
  reprotectRestoredToggle,
  faviconToggle,
  titleToggle,
  titleBlinkToggle,
  graveyardRetentionSelect,
];

for (const field of immediateSaveFields) {
  field.addEventListener('change', () => {
    requestSave();
  });
}

// Typed fields save about half a second after typing pauses, and again when
// the field is left — leaving shows the stored (possibly capped) value,
// because the field stops being the active one before that save applies.
const typedFields: Array<HTMLElement> = [
  timeoutInput,
  minTabsInput,
  ...stageInputs,
  whitelistArea,
  graveyardSizeInput,
];

const typingPauseTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

function cancelTypingPause(field: HTMLElement): void {
  const pending = typingPauseTimers.get(field);

  if (pending !== undefined) {
    clearTimeout(pending);
    typingPauseTimers.delete(field);
  }
}

for (const field of typedFields) {
  field.addEventListener('focus', () => {
    activeTypedField = field;
  });
  field.addEventListener('input', () => {
    cancelTypingPause(field);
    typingPauseTimers.set(field, setTimeout(() => {
      typingPauseTimers.delete(field);
      requestSave();
    }, TYPING_PAUSE_MS));
  });
  field.addEventListener('focusout', () => {
    if (activeTypedField === field) {
      activeTypedField = null;
    }

    cancelTypingPause(field);
    requestSave();
  });
}

btnClear.addEventListener('click', () => {
  void (async () => {
    await browser.runtime.sendMessage({ type: 'CLEAR_GRAVEYARD' });
    await loadGraveyard();
  })().catch((cause: unknown) => {
    logFailure('Clear graveyard failed', cause);
  });
});

btnExport.addEventListener('click', () => {
  void exportData().catch((cause: unknown) => {
    logFailure('Export failed', cause);
  });
});

btnImport.addEventListener('change', () => {
  const file = btnImport.files?.[0];

  if (file) {
    void importDataFromFile(file).catch((cause: unknown) => {
      logFailure('Import failed', cause);
    });
    btnImport.value = '';
  }
});

// --- History sync permission flow ---

// Hide history sync toggle on browsers without history API (Safari)
try {
  if (!browser.history?.onVisitRemoved) {
    historySyncField.hidden = true;
  }
} catch {
  historySyncField.hidden = true;
}

historySyncToggle.addEventListener('change', () => {
  void (async () => {
    if (historySyncToggle.checked) {
      try {
        const granted = await browser.permissions.request({ permissions: ['history'] });

        if (!granted) {
          historySyncToggle.checked = false;

          return;
        }
      } catch {
        historySyncToggle.checked = false;

        return;
      }
    }

    requestSave();
  })().catch((cause: unknown) => {
    logFailure('History sync toggle failed', cause);
  });
});

// --- Welcome banner ---

if (new URLSearchParams(window.location.search).has('welcome')) {
  welcomeBanner.removeAttribute('hidden');
}

btnWelcomeDismiss.addEventListener('click', () => {
  welcomeBanner.setAttribute('hidden', '');
});

void loadSettings().catch((cause: unknown) => {
  logFailure('Load settings failed', cause);
});

void loadGraveyard().catch((cause: unknown) => {
  logFailure('Load graveyard failed', cause);
});
