// A new password for the hosted `collab_server` login, and the statement that sets it
// (task 3.2, the guided script's stage 6). Run with `node apps/server/src/collab-password.ts`.
//
// The statement carries only the password's SCRAM-SHA-256 verifier, which Postgres stores as
// given. So the SQL editor's history, and any statement log, never holds the password
// itself; the password goes only into Render's DATABASE_URL. Not part of the server bundle.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** 48 hex digits: strong, and needs no percent-encoding in a connection string. */
export function newCollabPassword(): string {
  return randomBytes(24).toString('hex');
}

/** The verifier Postgres stores for `password` (RFC 5802, as Postgres formats it). */
export function scramVerifier(password: string, salt = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const password = newCollabPassword();
  console.log(`password: ${password}`);
  console.log('');
  console.log(`alter role collab_server login password '${scramVerifier(password)}';`);
}
