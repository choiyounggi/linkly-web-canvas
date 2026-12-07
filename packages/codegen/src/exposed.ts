// What a local component's exposed style props become in code: the prop's
// TypeScript type and the inline style that applies an override. Units follow
// @linkly/style: px for lengths, none for lineHeight, fontWeight, opacity and
// zIndex, strings as they are.
import type { StyleKey } from '@linkly/ir';
import ts from 'typescript';

const f = ts.factory;

/** How an exposed style key is written inline: the React style property and the value's unit. */
export interface InlineStyle {
  css: string;
  unit: 'px' | 'none' | 'string';
  /** The values a keyword key takes (its prop type is their union, as React's CSS types need). */
  keywords?: readonly string[];
  /** x and y: only a child of a free layout is positioned. */
  freeChildOnly?: boolean;
}

const px = (css: string): InlineStyle => ({ css, unit: 'px' });
const none = (css: string): InlineStyle => ({ css, unit: 'none' });
const text = (css: string, keywords?: readonly string[]): InlineStyle =>
  keywords === undefined ? { css, unit: 'string' } : { css, unit: 'string', keywords };

/**
 * Every style key a component may expose. Sizes (width, height, min/max) are
 * missing on purpose: fill and hug become flex declarations that depend on
 * the parent's layout, which one inline property cannot reproduce.
 */
const INLINE: Partial<Record<StyleKey, InlineStyle>> = {
  x: { css: 'left', unit: 'px', freeChildOnly: true },
  y: { css: 'top', unit: 'px', freeChildOnly: true },
  paddingTop: px('paddingTop'),
  paddingRight: px('paddingRight'),
  paddingBottom: px('paddingBottom'),
  paddingLeft: px('paddingLeft'),
  background: text('background'),
  color: text('color'),
  borderColor: text('borderColor'),
  borderWidth: px('borderWidth'),
  borderRadius: px('borderRadius'),
  borderStyle: text('borderStyle', ['none', 'solid', 'dashed']),
  opacity: none('opacity'),
  shadow: text('boxShadow'),
  fontFamily: text('fontFamily'),
  fontSize: px('fontSize'),
  lineHeight: none('lineHeight'),
  letterSpacing: px('letterSpacing'),
  fontWeight: none('fontWeight'),
  textAlign: text('textAlign', ['left', 'center', 'right']),
  overflow: text('overflow', ['visible', 'hidden', 'auto']),
  zIndex: none('zIndex'),
};

/** How `key` is written inline, or undefined when a component cannot expose it. */
export const inlineStyleOf = (key: string): InlineStyle | undefined =>
  Object.hasOwn(INLINE, key) ? INLINE[key as StyleKey] : undefined;

/** `number`, `string`, or the keyword union. */
export function inlineStyleType(style: InlineStyle): ts.TypeNode {
  if (style.keywords !== undefined) {
    return f.createUnionTypeNode(
      style.keywords.map((word) => f.createLiteralTypeNode(f.createStringLiteral(word))),
    );
  }
  return f.createKeywordTypeNode(
    style.unit === 'string' ? ts.SyntaxKind.StringKeyword : ts.SyntaxKind.NumberKeyword,
  );
}

/** The inline value for `value`: `` `${value}px` `` for a length, the value itself otherwise. */
export function inlineStyleValue(style: InlineStyle, value: ts.Expression): ts.Expression {
  if (style.unit !== 'px') return value;
  return f.createTemplateExpression(f.createTemplateHead(''), [
    f.createTemplateSpan(value, f.createTemplateTail('px')),
  ]);
}

/** The TypeScript type of a JSON value: string, number or boolean, else unknown. */
export function jsonType(value: unknown): ts.TypeNode {
  switch (typeof value) {
    case 'string':
      return f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
    case 'number':
      return f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
    case 'boolean':
      return f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword);
    default:
      return f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  }
}
