// The server's entry point: `node dist/main.js` (built by `vite build`) or `pnpm dev`.
import { pathToFileURL } from 'node:url';
import { configFromEnv } from './config';
import { createCollabServer } from './server';
import { checkSigningKeys } from './signing-keys';

export type RunningServer = {
  port: number;
  /** How many signing keys the project published at startup (task 3.2). */
  signingKeys: number;
  /** Stores pending changes, closes every connection and the database pool. */
  stop(): Promise<void>;
};

/** Starts the collaboration server from environment variables (see `.env.example`). */
export async function startServer(env: Record<string, string | undefined>): Promise<RunningServer> {
  const config = configFromEnv(env);
  const server = createCollabServer(config);
  let signingKeys: number;
  try {
    await server.checkDatabase();
    await server.checkRole();
    signingKeys = await checkSigningKeys(config.supabaseUrl);
  } catch (error) {
    await server.destroy();
    throw error;
  }
  const { port } = await server.listen();
  return { port, signingKeys, stop: () => server.destroy() };
}

async function main(): Promise<void> {
  const server = await startServer(process.env);
  console.log('collab server: database reachable, LISTEN ok');
  console.log('collab server: queries run as collab_server');
  console.log(`collab server: signing keys found (${server.signingKeys})`);
  console.log(`collab server listening on port ${server.port}`);
  const shutdown = () => {
    void server.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error('collab server: shutdown failed', error);
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    // The message only: a postgres error object can carry the connection options.
    console.error(`collab server: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
