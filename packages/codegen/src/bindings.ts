// Types for `{ bind }` paths, from the PropSpec of each place they are used.
// `user.name` and `user.nickname` merge into `user: { name: string; nickname: string }`.
import type { NodeId } from '@linkly/ir';
import type { DataFieldType, PropSpec } from '@linkly/registry';
import ts from 'typescript';
import { CodegenError } from './errors';
import { byCodeUnit } from './names';
import { printNode } from './print';
import type { DataType } from './samples';
import { literal as jsonLiteral, propertyName } from './values';

const f = ts.factory;

/** What one use of a binding needs. `node` is a slot (`ReactNode`); data is a DataType. */
export type BindType =
  | { kind: 'string' | 'number' | 'boolean' | 'node' }
  | { kind: 'literals'; options: readonly string[] }
  | DataType;

/** A prop's manifest default: what the canvas shows while a binding has no value. */
export type BindDefault = string | number | boolean;

/** A binding path segment: used right here as a value (a leaf) or with fields read below it. */
export interface BindTree {
  /** The first node (tree order) that used this path or a path below it. */
  nodeId: NodeId;
  /**
   * Each use of this path as a value, in tree order, with its prop's default
   * if it has one and the binding's example data (`sample`) if it has some.
   */
  uses: { type: BindType; nodeId: NodeId; fallback?: BindDefault; sample?: unknown }[];
  /** The one type that fits every use (set once there is a use). */
  type?: BindType;
  children: Map<string, BindTree>;
}

export function bindTypeOf(spec: Exclude<PropSpec, { type: 'event' }>): BindType {
  switch (spec.type) {
    case 'text':
      return { kind: 'string' };
    case 'enum':
      return { kind: 'literals', options: spec.options };
    case 'number':
    case 'boolean':
      return { kind: spec.type };
    case 'slot':
      return { kind: 'node' };
    case 'data':
      return { kind: spec.shape, fields: spec.fields };
  }
}

/** The spec's default, for the prop kinds that have one. */
export function defaultOf(spec: Exclude<PropSpec, { type: 'event' }>): BindDefault | undefined {
  switch (spec.type) {
    case 'text':
    case 'enum':
    case 'number':
    case 'boolean':
      return spec.default;
    default:
      return undefined;
  }
}

const sameKeys = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((key) => b.includes(key));

/** Same fields, types and optional fields (the order does not matter). */
const sameFields = (a: DataType, b: DataType): boolean => {
  const aFields = a.fields ?? {};
  const bFields = b.fields ?? {};
  return (
    sameKeys(Object.keys(aFields), Object.keys(bFields)) &&
    Object.entries(aFields).every(([name, field]) => bFields[name] === field) &&
    sameKeys(a.optional ?? [], b.optional ?? [])
  );
};

/**
 * The narrower of two types when one fits where the other is expected, so a
 * value of it can be passed to both uses; undefined when neither does. Two
 * enums give the options they share (none: undefined). A union would not do:
 * `number | string` fits neither a number prop nor a text prop.
 */
export function narrowerType(a: BindType, b: BindType): BindType | undefined {
  // A ReactNode slot takes text, numbers, booleans and enum values, not data.
  if (a.kind === 'node') return b.kind === 'array' || b.kind === 'object' ? undefined : b;
  if (b.kind === 'node') return narrowerType(b, a);
  if (a.kind === 'literals' && b.kind === 'literals') {
    const options = a.options.filter((option) => b.options.includes(option));
    return options.length > 0 ? { kind: 'literals', options } : undefined;
  }
  if (a.kind === 'literals') return b.kind === 'string' ? a : undefined;
  if (b.kind === 'literals') return narrowerType(b, a);
  if (a.kind !== b.kind) return undefined;
  if (a.kind !== 'array' && a.kind !== 'object') return a;
  // Data of one shape: fields fit `Record<string, unknown>`, so they are narrower.
  const bData = b as typeof a;
  if (a.fields === undefined) return b;
  if (bData.fields === undefined) return a;
  return sameFields(a, bData) ? a : undefined;
}

/**
 * Records that `node` uses `parts` as `type`; `fallback` is the prop's
 * default and `sample` the binding's example data (see bindExample). Throws INVALID_BINDING when a
 * path is used both as a value and as an object with fields (`user` and
 * `user.name`), and BIND_TYPE_CONFLICT when no one type fits all its uses
 * (see narrowerType).
 */
export function addBinding(
  roots: Map<string, BindTree>,
  parts: readonly string[],
  type: BindType,
  nodeId: NodeId,
  fallback?: BindDefault,
  sample?: unknown,
): void {
  let level = roots;
  let tree: BindTree | undefined;
  parts.forEach((part, index) => {
    tree = level.get(part);
    if (tree === undefined) {
      tree = { nodeId, uses: [], children: new Map() };
      level.set(part, tree);
    }
    const isLeaf = index === parts.length - 1;
    if (isLeaf ? tree.children.size > 0 : tree.uses.length > 0) {
      const path = parts.slice(0, index + 1).join('.');
      throw new CodegenError(
        'INVALID_BINDING',
        `binding ${parts.join('.')} on node ${nodeId} uses ${path} both as a value and as an object with fields (first used by node ${tree.nodeId})`,
        nodeId,
      );
    }
    level = tree.children;
  });
  const leaf = tree as BindTree;
  const merged = leaf.type === undefined ? type : narrowerType(leaf.type, type);
  if (merged === undefined) {
    // The first earlier use that alone clashes. With none, only the type narrowed from all
    // earlier uses clashes (enums that each share an option with it, but not with every one).
    const other = leaf.uses.find((use) => narrowerType(use.type, type) === undefined);
    const against =
      other === undefined
        ? `${describe(leaf.type as BindType)} narrowed from nodes ${leaf.uses.map((use) => use.nodeId).join(', ')}`
        : `${describe(other.type)} for node ${other.nodeId}`;
    throw new CodegenError(
      'BIND_TYPE_CONFLICT',
      `binding ${parts.join('.')} on node ${nodeId} needs ${describe(type)}, which does not fit ${against}`,
      nodeId,
    );
  }
  leaf.uses.push({
    type,
    nodeId,
    ...(fallback !== undefined && { fallback }),
    ...(sample !== undefined && { sample }),
  });
  leaf.type = merged;
}

const keyword = (kind: ts.KeywordTypeSyntaxKind): ts.TypeNode => f.createKeywordTypeNode(kind);

/** `{ a: string; b: number }` on one line; Prettier breaks it when it is too long. */
export const objectType = (members: readonly ts.TypeElement[]): ts.TypeLiteralNode =>
  ts.setEmitFlags(f.createTypeLiteralNode(members), ts.EmitFlags.SingleLine);

const FIELD_TYPE: Record<DataFieldType, ts.KeywordTypeSyntaxKind> = {
  string: ts.SyntaxKind.StringKeyword,
  number: ts.SyntaxKind.NumberKeyword,
  boolean: ts.SyntaxKind.BooleanKeyword,
};

const fieldsType = (
  fields: Readonly<Record<string, DataFieldType>>,
  optional: readonly string[] = [],
): ts.TypeNode =>
  objectType(
    Object.entries(fields).map(([name, field]) =>
      f.createPropertySignature(
        undefined,
        propertyName(name),
        optional.includes(name) ? f.createToken(ts.SyntaxKind.QuestionToken) : undefined,
        keyword(FIELD_TYPE[field]),
      ),
    ),
  );

/**
 * `Record<string, unknown>`: an item of data without fields. An array of
 * them (not `unknown[]`) fits components typed `Record<string, unknown>[]`,
 * such as ui-kit's Table rows.
 */
const anyRecord = (): ts.TypeNode =>
  f.createTypeReferenceNode('Record', [
    keyword(ts.SyntaxKind.StringKeyword),
    keyword(ts.SyntaxKind.UnknownKeyword),
  ]);

/** One or more type nodes for a use; an enum gives one string literal type per option. */
function typeNodes(type: BindType): ts.TypeNode[] {
  switch (type.kind) {
    case 'string':
      return [keyword(ts.SyntaxKind.StringKeyword)];
    case 'number':
      return [keyword(ts.SyntaxKind.NumberKeyword)];
    case 'boolean':
      return [keyword(ts.SyntaxKind.BooleanKeyword)];
    case 'node':
      return [f.createTypeReferenceNode('ReactNode')];
    case 'literals':
      return type.options.map((option) => f.createLiteralTypeNode(f.createStringLiteral(option)));
    case 'array':
      return [
        f.createTypeReferenceNode('Array', [
          type.fields === undefined ? anyRecord() : fieldsType(type.fields, type.optional),
        ]),
      ];
    case 'object':
      return [type.fields === undefined ? anyRecord() : fieldsType(type.fields, type.optional)];
  }
}

const sortedEntries = (map: Map<string, BindTree>): [string, BindTree][] =>
  [...map.entries()].sort(([a], [b]) => byCodeUnit(a, b));

/** `string`, `'a' | 'b'`: a type as the generated file writes it, for messages. */
const describe = (type: BindType): string => typeNodes(type).map(printNode).join(' | ');

/** The same type, data fields in any order; `Record<string, unknown>` is not `{}`. */
function sameType(a: BindType, b: BindType): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind !== 'array' && a.kind !== 'object') return describe(a) === describe(b);
  const bData = b as typeof a;
  return (a.fields === undefined) === (bData.fields === undefined) && sameFields(a, bData);
}

/** A leaf's type (a union of literals for an enum), an object type for fields read below. */
export function bindTypeNode(tree: BindTree): ts.TypeNode {
  if (tree.children.size > 0) {
    return objectType(
      sortedEntries(tree.children).map(([name, child]) =>
        f.createPropertySignature(undefined, propertyName(name), undefined, bindTypeNode(child)),
      ),
    );
  }
  const nodes = typeNodes(tree.type as BindType);
  return nodes.length === 1 ? (nodes[0] as ts.TypeNode) : f.createUnionTypeNode(nodes);
}

/** Whether the binding needs `ReactNode` from react. */
export const usesNode = (tree: BindTree): boolean =>
  tree.type?.kind === 'node' || [...tree.children.values()].some(usesNode);

const FIELD_EXAMPLE: Record<DataFieldType, () => ts.Expression> = {
  string: () => f.createStringLiteral(''),
  number: () => f.createNumericLiteral(0),
  boolean: () => f.createFalse(),
};

const fieldsExample = (fields: Readonly<Record<string, DataFieldType>>): ts.Expression =>
  f.createObjectLiteralExpression(
    Object.entries(fields).map(([name, field]) =>
      f.createPropertyAssignment(propertyName(name), FIELD_EXAMPLE[field]()),
    ),
    false,
  );

function typeExample(type: BindType): ts.Expression {
  switch (type.kind) {
    case 'string':
      return f.createStringLiteral('');
    case 'number':
      return f.createNumericLiteral(0);
    case 'boolean':
      return f.createFalse();
    case 'node':
      return f.createNull();
    case 'literals':
      // The registry requires at least one option.
      return f.createStringLiteral(type.options[0] ?? '');
    case 'array':
      return f.createArrayLiteralExpression([], false);
    case 'object':
      return type.fields === undefined
        ? f.createObjectLiteralExpression([], false)
        : fieldsExample(type.fields);
  }
}

/** Whether `value` is a value of `type`. A slot (`node`) and data never have a default. */
function fits(value: BindDefault, type: BindType): boolean {
  switch (type.kind) {
    case 'string':
    case 'number':
    case 'boolean':
      return typeof value === type.kind;
    case 'literals':
      return typeof value === 'string' && type.options.includes(value);
    default:
      return false;
  }
}

function literal(value: BindDefault): ts.Expression {
  if (typeof value === 'string') return f.createStringLiteral(value);
  if (typeof value === 'boolean') return value ? f.createTrue() : f.createFalse();
  return value < 0 || Object.is(value, -0)
    ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, f.createNumericLiteral(-value))
    : f.createNumericLiteral(value);
}

/** A row without its null values: a field null in the sample is optional (`?:`), not nullable. */
const withoutNulls = (row: unknown): unknown =>
  typeof row === 'object' && row !== null && !Array.isArray(row)
    ? Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))
    : row;

/**
 * The developer file's example value for a binding, so a just-exported app
 * shows what the canvas showed: for a leaf, the example data (`sample`) of the
 * first use (tree order) that has some; else the default of the first use
 * whose prop has one that is a value of the binding's type; otherwise an
 * empty value of that type.
 */
export function bindExample(tree: BindTree): ts.Expression {
  if (tree.children.size > 0) {
    return f.createObjectLiteralExpression(
      sortedEntries(tree.children).map(([name, child]) =>
        f.createPropertyAssignment(propertyName(name), bindExample(child)),
      ),
      false,
    );
  }
  const type = tree.type as BindType;
  // A sample fits only the type its own use gave: `{}` typed Record<…> does not fit
  // the fields another use of the same binding narrowed it to.
  const sampled = tree.uses.find((use) => use.sample !== undefined && sameType(use.type, type));
  if (sampled !== undefined) {
    const { sample } = sampled;
    return jsonLiteral(Array.isArray(sample) ? sample.map(withoutNulls) : withoutNulls(sample));
  }
  const fallback = tree.uses.find(
    (use) => use.fallback !== undefined && fits(use.fallback, type),
  )?.fallback;
  return fallback === undefined ? typeExample(type) : literal(fallback);
}
