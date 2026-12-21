/** What the document menu's Export as HTML and Print show (import/export design, "The ⋯ menu"). */
export type ExportAvailability = { kind: 'hidden' } | { kind: 'ready' } | { kind: 'blocked' };

/**
 * Whether the open document can be exported or printed. It reads local content, so being
 * offline, in Trash, a rejected create and the owner's copy setting don't matter: the setting
 * only removes Make a copy.
 */
export function exportAvailability(input: {
  /** The open content has loaded: there is something to export. */
  loaded: boolean;
  /** The server refused the connection: the no-access banner says why. */
  refused: boolean;
  appOutdated: boolean;
  contentError: boolean;
}): ExportAvailability {
  if (!input.loaded || input.refused) return { kind: 'hidden' };
  // Content this app can't read in full would be exported with parts missing (ADR 0004).
  if (input.appOutdated || input.contentError) return { kind: 'blocked' };
  return { kind: 'ready' };
}
