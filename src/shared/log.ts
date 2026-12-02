/**
 * Log a background failure where an extension's errors are read: the console.
 * Background pages have no UI surface for failures, so every console call in
 * the extension goes through this one helper and the no-console rule stays
 * on everywhere else.
 */
export function logFailure(context: string, cause: unknown): void {
  // oxlint-disable-next-line no-console -- the console is where an extension's errors are read; background pages have no UI surface for failures.
  console.warn('[Aging Tabs] ' + context + ':', cause);
}
