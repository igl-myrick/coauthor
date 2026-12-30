/**
 * Logs a failed database write. As a page closes, the browser can cancel its writes while its
 * code still runs, before any event says it is closing (seen in Firefox). That is expected, and
 * looks like any other cancelled write, so those are logged only if the page is still there a
 * second later.
 */
export function warnUnlessClosing(message: string, error: unknown): void {
  const warn = () => {
    console.warn(message, error);
  };
  if (error instanceof Error && error.name === 'AbortError') setTimeout(warn, 1000);
  else warn();
}
