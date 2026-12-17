import { isValidHandlerName, type CanvasDocument } from '@linkly/ir';
import ts from 'typescript';

const f = ts.factory;

/**
 * `{ token: string }` or `{ bind: string }` with nothing else (the renderer's
 * rule); a binding in props may also carry `sample`.
 */
export function refName(value: unknown, key: 'token' | 'bind'): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const extra = keys.length === 2 && key === 'bind' && keys.includes('sample');
  if (!keys.includes(key) || (keys.length !== 1 && !extra)) return undefined;
  const name: unknown = (value as Record<string, unknown>)[key];
  return typeof name === 'string' ? name : undefined;
}

/** Own-property lookup, so names such as 'constructor' never hit Object.prototype. */
export const lookup = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** The parts of a `{ bind }` path, or undefined when one of them is not a JS identifier. */
export function bindPath(path: string): string[] | undefined {
  const parts = path.split('.');
  return parts.every(isValidHandlerName) ? parts : undefined;
}

/** `props.a.b` */
export const propsAccess = (parts: readonly string[]): ts.Expression =>
  parts.reduce<ts.Expression>(
    (target, part) => f.createPropertyAccessExpression(target, part),
    f.createIdentifier('props'),
  );

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function numberLiteral(n: number): ts.Expression {
  if (Number.isNaN(n)) return f.createIdentifier('NaN');
  const abs = Math.abs(n);
  const positive = Number.isFinite(abs)
    ? f.createNumericLiteral(String(abs))
    : f.createIdentifier('Infinity');
  return n < 0 || Object.is(n, -0)
    ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, positive)
    : positive;
}

export function propertyName(key: string): ts.PropertyName {
  // `{ __proto__: x }` would set the prototype instead of a property.
  if (key === '__proto__') return f.createComputedPropertyName(f.createStringLiteral(key));
  return IDENTIFIER.test(key) ? f.createIdentifier(key) : f.createStringLiteral(key);
}

/** A JSON-like value as a JS literal. Keys keep the document's order. */
export function literal(value: unknown): ts.Expression {
  if (typeof value === 'string') return f.createStringLiteral(value);
  if (typeof value === 'number') return numberLiteral(value);
  if (typeof value === 'boolean') return value ? f.createTrue() : f.createFalse();
  if (value === null) return f.createNull();
  if (Array.isArray(value)) return f.createArrayLiteralExpression(value.map(literal), false);
  if (typeof value === 'object') {
    return f.createObjectLiteralExpression(
      Object.entries(value).map(([key, item]) =>
        f.createPropertyAssignment(propertyName(key), literal(item)),
      ),
      false,
    );
  }
  // Not representable in a JSON document (undefined, functions, …).
  return f.createIdentifier('undefined');
}

/** A resolved prop value: omitted, a binding, or a fixed value. */
export type Resolved =
  { kind: 'omit' } | { kind: 'bind'; parts: string[] } | { kind: 'fixed'; value: unknown };

/**
 * A prop value as code sees it: a token becomes its value (a missing token
 * is left out), a binding its path. `invalidBind` is called with the path
 * when a part of it is not a JS identifier.
 */
export function resolve(
  value: unknown,
  tokens: CanvasDocument['tokens'],
  invalidBind: (path: string) => never,
): Resolved {
  const token = refName(value, 'token');
  if (token !== undefined) {
    const found = lookup(tokens, token);
    return found === undefined ? { kind: 'omit' } : { kind: 'fixed', value: found.value };
  }
  const bind = refName(value, 'bind');
  if (bind !== undefined) return { kind: 'bind', parts: bindPath(bind) ?? invalidBind(bind) };
  return { kind: 'fixed', value };
}

/**
 * The JSX attribute value for a fixed value: undefined for `true` (name
 * only), null for `false` (left out). JSX decodes `&…;` entities in string
 * attributes and has no escapes, so a string holding `&` or a control or
 * line-separator character goes in braces as a JS string literal.
 */
export function fixedAttributeValue(value: unknown): ts.JsxAttributeValue | undefined | null {
  if (value === true) return undefined;
  if (value === false) return null;
  if (typeof value === 'string' && !needsStringLiteral(value)) return f.createStringLiteral(value);
  return f.createJsxExpression(undefined, literal(value));
}

const isControl = (char: string): boolean => {
  const code = char.charCodeAt(0);
  return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
};

/** `&`, control characters and U+2028/2029: not safe as raw JSX attribute or text. */
export const needsStringLiteral = (text: string): boolean =>
  [...text].some((char) => char === '&' || isControl(char));
