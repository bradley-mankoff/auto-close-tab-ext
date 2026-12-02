/**
 * Log a background failure where an extension's errors are read: the console.
 * Background pages have no UI surface for failures, so every console call in
 * the extension goes through the writer below and the no-console rule stays
 * on everywhere else.
 *
 * The level restores main's split: warn for recoverable failures, error for
 * the startup and alarm paths that used console.error, so they still surface
 * under an errors-only filter.
 */
type LogLevel = 'warn' | 'error';

function writeLog(level: LogLevel, context: string, cause: unknown): void {
  // Not an oxlint disable: no-console only matches static console.warn (and
  // console['warn']), so a disable on the computed dispatch below is reported
  // as unused. This computed call is the extension's single console funnel.
  console[level]('[Aging Tabs] ' + context + ':', cause);
}

/** Recoverable failure: logged as a warning, matching main's console.warn sites. */
export function logFailure(context: string, cause: unknown): void {
  writeLog('warn', context, cause);
}

/** Startup and alarm failures: logged as errors, matching main's console.error sites. */
export function logError(context: string, cause: unknown): void {
  writeLog('error', context, cause);
}
