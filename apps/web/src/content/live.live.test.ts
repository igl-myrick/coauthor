// A check of the live test setup itself: a provider reaches an in-process collab server.
import { createCollabServer, type CollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  seedDocument,
  serverDatabaseUrl,
  supabaseUrl,
} from '@coauthor/server/testing';
import { HocuspocusProvider, type AuthorizedScope } from '@hocuspocus/provider';
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';

let server: CollabServer | undefined;
let provider: HocuspocusProvider | undefined;

afterEach(async () => {
  provider?.destroy();
  await server?.destroy();
});

test('a provider authenticates against the in-process server', async () => {
  server = createCollabServer({
    databaseUrl: serverDatabaseUrl,
    supabaseUrl,
    port: 0,
    debounce: 0,
    maxDebounce: 0,
  });
  const { port } = await server.listen();
  const user = await createSignedInUser();
  const documentId = await seedDocument(user.id);

  const scope = await new Promise<AuthorizedScope>((resolve) => {
    provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${port}?schemaVersion=1`,
      name: `doc:${documentId}`,
      document: new Y.Doc(),
      token: user.token,
      onAuthenticated: ({ scope: s }) => {
        resolve(s);
      },
    });
  });
  expect(scope).toBe('read-write');
});
