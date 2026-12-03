// The same tag rules as packages/renderer/src/tags.ts, so the generated page
// uses the tags the canvas draws. tests/codegen checks the two lists match.

/** HTML tags a frame, text or element node may use. Anything else becomes `div`. */
export const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  'div',
  'section',
  'header',
  'footer',
  'main',
  'nav',
  'aside',
  'article',
  'p',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'a',
  'button',
  'label',
  'form',
  'img',
  'strong',
  'em',
  'small',
  'blockquote',
  'figure',
  'figcaption',
  'hr',
  'br',
]);

/** Allowed tags that may not have children. */
export const VOID_TAGS: ReadonlySet<string> = new Set(['img', 'hr', 'br']);

export const safeTag = (tag: string): string => (ALLOWED_TAGS.has(tag) ? tag : 'div');

export const isVoidTag = (tag: string): boolean => VOID_TAGS.has(tag);
