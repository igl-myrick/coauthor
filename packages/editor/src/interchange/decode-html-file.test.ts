import { expect, test } from 'vitest';
import { decodeHtmlFile } from './decode-html-file';

const utf8 = (text: string) => new TextEncoder().encode(text);
const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

test('decodes utf-8 by default', () => {
  expect(decodeHtmlFile(utf8('<!doctype html><p>שלום</p>'))).toBe('<!doctype html><p>שלום</p>');
});

test('a byte-order mark wins', () => {
  const html = '<html><head><meta charset="windows-1256"></head><body>é</body></html>';
  expect(decodeHtmlFile(join(Uint8Array.of(0xef, 0xbb, 0xbf), utf8(html)))).toBe(html);
  const utf16 = Uint8Array.from([
    0xff,
    0xfe,
    ...[...'<html>ש'].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8]),
  ]);
  expect(decodeHtmlFile(utf16)).toBe('<html>ש');
});

test('decodes windows-1256 from meta charset', () => {
  const bytes = join(
    latin('<html><head><meta charset="windows-1256"></head><body>'),
    Uint8Array.of(0xc7, 0xe1, 0xda, 0xd1, 0xc8, 0xed, 0xc9),
  );
  expect(decodeHtmlFile(bytes)?.endsWith('<body>العربية')).toBe(true);
});

test('reads http-equiv', () => {
  const bytes = join(
    latin(
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1255"></head><body>',
    ),
    Uint8Array.of(0xf9, 0xec, 0xe5, 0xed),
  );
  expect(decodeHtmlFile(bytes)?.endsWith('<body>שלום')).toBe(true);
});

test('an unknown label falls back to utf-8', () => {
  const html = '<html><head><meta charset="nope"></head><body>ä</body></html>';
  expect(decodeHtmlFile(utf8(html))).toBe(html);
});

test("refuses what isn't HTML", () => {
  expect(decodeHtmlFile(new Uint8Array())).toBeNull();
  expect(decodeHtmlFile(join(latin('PK\x03\x04'), Uint8Array.of(0x14, 0, 0, 0)))).toBeNull();
  expect(decodeHtmlFile(utf8('plain text'))).toBeNull();
  expect(decodeHtmlFile(utf8('  <!-- c -->\n<HTML><body>x</body></HTML>'))).not.toBeNull();
});

test('a declared utf-16 with no byte-order mark reads as utf-8, as browsers do', () => {
  const html = '<html><head><meta charset="utf-16"></head><body>שלום</body></html>';
  expect(decodeHtmlFile(utf8(html))).toBe(html);
  const le = '<html><head><meta charset="UTF-16LE"></head><body>a</body></html>';
  expect(decodeHtmlFile(utf8(le))).toBe(le);
});

test('a declared x-user-defined reads as windows-1252, as browsers do', () => {
  const bytes = join(
    latin('<html><head><meta charset="x-user-defined"></head><body>'),
    Uint8Array.of(0xe9, 0x80),
  );
  expect(decodeHtmlFile(bytes)?.endsWith('<body>é€')).toBe(true);
});
