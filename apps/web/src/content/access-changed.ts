// The server's stateless message to a connection whose write access was lowered while
// connected (access changes design). The payload comes from the network: parse it, never
// trust its shape.

import type { AccessChangedMessage } from '@coauthor/shared';

/** True only for `{"type":"access_changed","readOnly":true}`. */
export function parseAccessChangedMessage(payload: string): boolean {
  let message: unknown;
  try {
    message = JSON.parse(payload);
  } catch {
    return false;
  }
  if (typeof message !== 'object' || message === null) return false;
  const type: AccessChangedMessage['type'] = 'access_changed';
  return (
    'type' in message && message.type === type && 'readOnly' in message && message.readOnly === true
  );
}
