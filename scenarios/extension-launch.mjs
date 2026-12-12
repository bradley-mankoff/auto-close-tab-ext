/**
 * Launch options for the end-to-end scenarios in this folder.
 *
 * Every scenario browser runs hidden: Playwright's bundled Chromium in its
 * new headless mode (the chromium channel with headless on) loads extensions,
 * so the scenarios still load the built Chrome extension, but running them
 * opens no window and takes no keyboard focus on the Mac.
 *
 * The guard at the end is the check at the scenarios seam: a launch that
 * asks for a visible browser — by passing headless: false here, or by anyone
 * changing the defaults below — fails before a browser is launched, instead
 * of popping a window up on the Human's screen.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function extensionLaunchOptions({ extensionPath, extraArgs = [], locale, ...overrides }) {
  if (!extensionPath) {
    throw new Error('extensionPath is required: a scenario launch must name the built extension it loads');
  }

  const options = {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--no-first-run',
      '--disable-default-apps',
      ...extraArgs,
    ],
    viewport: { width: 1280, height: 800 },
    ...overrides,
  };

  if (locale) {
    options.locale = locale;
  }

  if (options.headless !== true || options.channel !== 'chromium') {
    throw new Error(
      `Scenario browsers must run hidden (Playwright Chromium new headless mode) so no window opens or takes focus; got headless=${options.headless}, channel=${options.channel}`,
    );
  }

  return options;
}

/**
 * A copy of the built extension that Chrome resolves messages from the given
 * locale catalog, whatever the machine's UI locale.
 *
 * New headless Chromium on macOS picks the extension catalog from the system
 * UI locale and ignores --lang for it: getUILanguage() follows the launch
 * locale while getMessage() still returns the system-language catalog. So a
 * Russian-locale scenario cannot rely on launch flags alone. The copy keeps
 * every shipped file and message identical; only its _locales folder is
 * reduced to the one catalog and its manifest default_locale names it, so
 * Chrome falls back to that catalog for every key. The built extension is
 * left untouched.
 *
 * Returns the prepared directory; the caller removes it when done.
 */
export function prepareLocalizedExtension(extensionPath, locale) {
  // The prepared directory itself is the temp folder, so the caller's one
  // removal deletes the whole scratch copy and leaves no empty parent.
  const preparedPath = mkdtempSync(join(tmpdir(), 'aging-tabs-locale-'));

  try {
    cpSync(extensionPath, preparedPath, { recursive: true });
    rmSync(join(preparedPath, '_locales'), { recursive: true, force: true });
    cpSync(
      join(extensionPath, '_locales', locale),
      join(preparedPath, '_locales', locale),
      { recursive: true },
    );

    const manifestPath = join(preparedPath, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    manifest.default_locale = locale;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (cause) {
    rmSync(preparedPath, { recursive: true, force: true });
    throw cause;
  }

  return preparedPath;
}
