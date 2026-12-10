// A stand-in for a Supabase project's JWKS endpoint, for the signing key check's tests.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type JwksServer = {
  /** `http://127.0.0.1:<port>`, used as the check's Supabase URL. */
  base: string;
  /** The path of every request received, in order. */
  paths: string[];
  close(): Promise<void>;
};

/**
 * Answers every request with `status` and `body`; with `body` null it never answers,
 * like a host that accepted the connection and stalled.
 */
export async function startJwksServer(status: number, body: string | null): Promise<JwksServer> {
  const paths: string[] = [];
  const server: Server = createServer((request, response) => {
    paths.push(request.url ?? '');
    if (body === null) return;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    paths,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
