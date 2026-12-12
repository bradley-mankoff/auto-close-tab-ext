import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionLaunchOptions, prepareLocalizedExtension } from '../../scenarios/extension-launch.mjs';

const EXT_PATH = '/built/chrome-extension';

function makeSourceExtension() {
  const source = mkdtempSync(join(tmpdir(), 'aging-tabs-ext-source-'));

  mkdirSync(join(source, '_locales', 'en'), { recursive: true });
  mkdirSync(join(source, '_locales', 'ru'), { recursive: true });
  writeFileSync(join(source, 'manifest.json'), JSON.stringify({ default_locale: 'en', name: 'Aging Tabs' }));
  writeFileSync(join(source, '_locales', 'en', 'messages.json'), '{"searchPlaceholder":{"message":"Search"}}');
  writeFileSync(join(source, '_locales', 'ru', 'messages.json'), '{"searchPlaceholder":{"message":"Poisk"}}');

  return source;
}

describe('scenario launch options', () => {
  it('launches the built extension in a hidden Chromium', () => {
    const options = extensionLaunchOptions({ extensionPath: EXT_PATH });

    expect(options.headless).toBe(true);
    expect(options.channel).toBe('chromium');
    expect(options.args).toContain(`--load-extension=${EXT_PATH}`);
    expect(options.args).toContain(`--disable-extensions-except=${EXT_PATH}`);
  });

  it('keeps a Russian-locale launch hidden', () => {
    const options = extensionLaunchOptions({
      extensionPath: EXT_PATH,
      locale: 'ru-RU',
      extraArgs: ['--lang=ru'],
    });

    expect(options.headless).toBe(true);
    expect(options.channel).toBe('chromium');
    expect(options.locale).toBe('ru-RU');
    expect(options.args).toContain('--lang=ru');
    expect(options.args).toContain(`--load-extension=${EXT_PATH}`);
  });

  it('prepares a copy whose default locale is the requested catalog', () => {
    const source = makeSourceExtension();
    let prepared;

    try {
      prepared = prepareLocalizedExtension(source, 'ru');

      const manifest = JSON.parse(readFileSync(join(prepared, 'manifest.json'), 'utf8'));
      expect(manifest.default_locale).toBe('ru');
      expect(readFileSync(join(prepared, '_locales', 'ru', 'messages.json'), 'utf8')).toContain('Poisk');
      expect(existsSync(join(prepared, '_locales', 'en', 'messages.json'))).toBe(false);
    } finally {
      if (prepared) { rmSync(prepared, { recursive: true, force: true }); }

      rmSync(source, { recursive: true, force: true });
    }
  });

  it('leaves the built extension untouched when preparing a localized copy', () => {
    const source = makeSourceExtension();
    let prepared;

    try {
      prepared = prepareLocalizedExtension(source, 'ru');

      const original = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
      expect(original.default_locale).toBe('en');
      expect(existsSync(join(source, '_locales', 'en', 'messages.json'))).toBe(true);
    } finally {
      if (prepared) { rmSync(prepared, { recursive: true, force: true }); }

      rmSync(source, { recursive: true, force: true });
    }
  });

  it('fails when a scenario launch asks for a visible browser', () => {
    expect(() => extensionLaunchOptions({ extensionPath: EXT_PATH, headless: false }))
      .toThrow(/hidden/i);
  });

  it('fails when no extension path is given', () => {
    expect(() => extensionLaunchOptions({}))
      .toThrow(/extensionPath/);
  });
});
