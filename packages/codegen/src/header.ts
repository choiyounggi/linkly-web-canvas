// The two header lines of a generated file and the hash that tells whether
// someone edited the file by hand. Browser-safe: Web Crypto only.

export const HEADER_TEXT = '자동 생성 파일. 캔버스에서 수정하세요.';

/** `line` for .ts/.tsx (`// …`), `block` for CSS (`/* … *\/`). */
export type CommentStyle = 'line' | 'block';

const comment = (text: string, style: CommentStyle): string =>
  style === 'line' ? `// ${text}` : `/* ${text} */`;

const HEADER_PATTERN: Record<CommentStyle, RegExp> = {
  line: /^\/\/ 자동 생성 파일\. 캔버스에서 수정하세요\.\n\/\/ lc-hash: ([0-9a-f]{16})(?:\n|$)/,
  block:
    /^\/\* 자동 생성 파일\. 캔버스에서 수정하세요\. \*\/\n\/\* lc-hash: ([0-9a-f]{16}) \*\/(?:\n|$)/,
};

export const normalizeNewlines = (text: string): string => text.replace(/\r\n?/g, '\n');

/** `text` without the one UTF-8 byte order mark some editors save at the start of a file. */
export const stripBom = (text: string): string =>
  text.startsWith('\uFEFF') ? text.slice(1) : text;

export const commentStyleFor = (path: string): CommentStyle =>
  path.endsWith('.css') ? 'block' : 'line';

/** The first 16 hex digits of the SHA-256 of `body` with its line breaks as `\n`. */
export async function hashBody(body: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeNewlines(body));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** `body` under the two header lines, the second carrying its hash. */
export async function withHeader(body: string, style: CommentStyle): Promise<string> {
  const hash = await hashBody(body);
  return `${comment(HEADER_TEXT, style)}\n${comment(`lc-hash: ${hash}`, style)}\n${body}`;
}

/**
 * The hash a file's header records and the body after it, or undefined when
 * there is no header. A byte order mark before the header is ignored.
 */
export function readHeader(
  content: string,
  style: CommentStyle,
): { hash: string; body: string } | undefined {
  const normalized = normalizeNewlines(stripBom(content));
  const match = HEADER_PATTERN[style].exec(normalized);
  if (match === null) return undefined;
  return { hash: match[1] as string, body: normalized.slice(match[0].length) };
}
