const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto']);

/**
 * Whether a link may be stored: `http:`, `https:`, `mailto:`, or no scheme (Tiptap then adds
 * `https:`). Matches the schemes the desktop app will open (CLAUDE.md "Electron rules").
 */
export function isAllowedLinkUri(url: string): boolean {
  const scheme = SCHEME.exec(url.trim())?.[1];
  return scheme === undefined || ALLOWED_SCHEMES.has(scheme.toLowerCase());
}
