import { expect, test } from 'vitest';
import { inviteMessage } from './invite-message';

const details = {
  title: 'Trip plan',
  email: 'ana@example.com',
  // No zone: midday wherever the test runs.
  expiresAt: '2027-01-14T12:00:00',
  origin: 'https://coauthor.example',
  locale: 'en-US',
};

test('the message names the document, the app, the address to use and the expiry', () => {
  expect(inviteMessage(details)).toBe(
    'I\'ve shared "Trip plan" with you on coauthor. Sign in at https://coauthor.example with a Google or GitHub account that uses ana@example.com, and you\'ll find it in your documents. This invite expires on January 14, 2027.',
  );
});

test('an untitled document is "a document"', () => {
  expect(inviteMessage({ ...details, title: '  ' })).toContain(
    "I've shared a document with you on coauthor. Sign in at",
  );
});
