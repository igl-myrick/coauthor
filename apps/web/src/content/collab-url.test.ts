import { expect, test } from 'vitest';
import { readCollabUrl } from './collab-url';

test('reads the collab server URL', () => {
  expect(readCollabUrl({ VITE_COLLAB_URL: 'ws://127.0.0.1:1234' })).toBe('ws://127.0.0.1:1234');
});

test.each([
  ['missing', {}],
  ['empty', { VITE_COLLAB_URL: '' }],
  ['not a string', { VITE_COLLAB_URL: 1234 }],
])('throws, naming the setting, when it is %s', (_case, env) => {
  expect(() => readCollabUrl(env)).toThrow('VITE_COLLAB_URL is not set; see apps/web/.env.example');
});
