// What the app reads out of a failed Supabase RPC.

/**
 * The reason an RPC refused: its error's message, up to the detail some database functions
 * add after a colon.
 */
export function reasonOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('message' in error)) return null;
  return typeof error.message === 'string' ? (error.message.split(':')[0] ?? null) : null;
}

/** PostgREST's codes for a missing, invalid or expired JWT. */
const AUTH_CODES = new Set(['PGRST301', 'PGRST302', 'PGRST303']);

/** Whether the server refused the session itself, rather than what was asked. */
export function isAuthRefusal(error: { code?: string }, status: number): boolean {
  return status === 401 || (error.code !== undefined && AUTH_CODES.has(error.code));
}
