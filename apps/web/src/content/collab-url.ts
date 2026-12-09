/** Reads the collab server's WebSocket URL from Vite's env (see `.env.example`). */
export function readCollabUrl(env: Record<string, unknown>): string {
  const url = env.VITE_COLLAB_URL;
  if (typeof url !== 'string' || url === '') {
    throw new Error('VITE_COLLAB_URL is not set; see apps/web/.env.example');
  }
  return url;
}
