/**
 * Typed DOM lookup for the extension's pages.
 *
 * Every page lookup goes through requireElement so a missing element fails
 * with the element's id instead of a TypeError three calls later. The
 * instanceof check is the parse: callers receive the concrete element type
 * with no assertion at each site.
 */
export function requireElement<T extends Element>(
  id: string,
  kind: new (...args: Array<never>) => T,
): T {
  const el = document.getElementById(id);

  // oxlint-disable-next-line @nkzw/no-instanceof -- DOM lookup narrowing: instanceof against the expected element interface is the parse that replaces an as assertion at every call site.
  if (el instanceof kind) {
    return el;
  }

  throw new Error(`[Aging Tabs] Missing page element: ${id}`);
}
