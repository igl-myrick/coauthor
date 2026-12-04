import { expect, it } from 'vitest';
import { isAllowedLinkUri } from './links';

it.each([
  'https://a.example',
  'http://a.example',
  'mailto:x@a.example',
  'a.example/path',
  'HTTPS://A.EXAMPLE',
])('allows %s', (u) => expect(isAllowedLinkUri(u)).toBe(true));

it.each([
  'javascript:alert(1)',
  '  JavaScript:alert(1)',
  'data:text/html,x',
  'file:///etc/passwd',
  'vbscript:x',
  'ftp://a.example',
])('refuses %s', (u) => expect(isAllowedLinkUri(u)).toBe(false));

it.each([
  'java\tscript:alert(1)',
  'java\nscript:alert(1)',
  'java\rscript:x',
  '\u0000javascript:x',
  '\u001fjavascript:x',
])('refuses a scheme split or prefixed by control characters: %j', (u) =>
  expect(isAllowedLinkUri(u)).toBe(false),
);
