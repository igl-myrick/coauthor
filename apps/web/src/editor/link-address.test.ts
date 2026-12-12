import { expect, test } from 'vitest';
import { linkAddress } from './link-address';

test.each([
  ['example.com', 'https://example.com'],
  ['  example.com/a  ', 'https://example.com/a'],
  ['http://a.example', 'http://a.example'],
  ['ana@example.com', 'mailto:ana@example.com'],
  ['mailto:ana@example.com', 'mailto:ana@example.com'],
])('%s → %s', (input, href) => {
  expect(linkAddress(input)).toBe(href);
});

test('a host with a port is not a scheme', () => {
  expect(linkAddress('example.com:8080/a')).toBe('https://example.com:8080/a');
  expect(linkAddress('localhost:3000')).toBe('https://localhost:3000');
});

test.each(['', '   ', 'javascript:alert(1)', 'file:///etc/passwd'])('refuses %j', (input) => {
  expect(linkAddress(input)).toBeNull();
});
