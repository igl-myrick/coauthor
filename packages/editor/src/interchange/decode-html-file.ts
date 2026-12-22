const SNIFF_BYTES = 1024;

const CHARSET = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i;

function byteOrderMark(bytes: Uint8Array): { label: string; skip: number } | null {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return { label: 'utf-8', skip: 3 };
  if (a === 0xff && b === 0xfe) return { label: 'utf-16le', skip: 2 };
  if (a === 0xfe && b === 0xff) return { label: 'utf-16be', skip: 2 };
  return null;
}

/**
 * A label from `<meta charset>`, as browsers take it: a meta can't really declare UTF-16 (its
 * own bytes would already be unreadable), so it means UTF-8; `x-user-defined` means
 * windows-1252.
 */
function declared(label: string): string {
  const name = label.toLowerCase();
  if (name.startsWith('utf-16')) return 'utf-8';
  if (name === 'x-user-defined') return 'windows-1252';
  return name;
}

function decoder(label: string): TextDecoder {
  try {
    return new TextDecoder(label);
  } catch {
    // An unknown label: TextDecoder throws a RangeError.
    return new TextDecoder('utf-8');
  }
}

/** Whether the text starts like an HTML document, after whitespace and comments. */
function looksLikeHtml(text: string): boolean {
  const start = text.replace(/^(\s|<!--[\s\S]*?-->)+/, '').toLowerCase();
  if (/^<(!doctype html|html|head)\b/.test(start)) return true;
  return /<body\b/i.test(text.slice(0, SNIFF_BYTES));
}

/**
 * An HTML file's bytes as text, decoded as the file says (import/export design, "Import"): a
 * byte-order mark wins, then a `<meta charset>` or `http-equiv` in the first 1,024 bytes, then
 * UTF-8. `null` when the bytes aren't HTML.
 */
export function decodeHtmlFile(bytes: Uint8Array): string | null {
  const mark = byteOrderMark(bytes);
  let text: string;
  if (mark !== null) {
    text = decoder(mark.label).decode(bytes.subarray(mark.skip));
  } else {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, SNIFF_BYTES));
    text = decoder(declared(CHARSET.exec(head)?.[1] ?? 'utf-8')).decode(bytes);
  }
  return looksLikeHtml(text) ? text : null;
}
