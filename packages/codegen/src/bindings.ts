// Types for `{ bind }` paths, from the PropSpec of each place they are used.
// `user.name` and `user.nickname` merge into `user: { name: string; nickname: string }`.
import type { NodeId } from '@linkly/ir';
import type { DataFieldType, PropSpec } from '@linkly/registry';
import ts from 'typescript';
import { CodegenError } from './errors';
import { byCodeUnit } from './names';
import { printNode } from './print';
import { propertyName } from './values';

const f = ts.factory;

/** What one use of a binding needs. `node` is a slot (`ReactNode`). */
export type BindType =
  | { kind: 'string' | 'number' | 'boolean' | 'node' }
  | { kind: 'literals'; options: readonly string[] }
  | {
      kind: 'array' | 'object';
      fields?: Readonly<Record<string, DataFieldType>> | undefined;
    };

/** A binding path segment: used right here as a value (a leaf) or with fields read below it. */
export interface BindTree {
  /** The first node (tree order) that used this path or a path below it. */
  nodeId: NodeId;
  /** Each use of this path as a value, in tree order. */
  uses: { type: BindType; nodeId: NodeId }[];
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

const sameFields = (
  a: Readonly<Record<string, DataFieldType>>,
  b: Readonly<Record<string, DataFieldType>>,
): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([name, field]) => Object.hasOwn(b, name) && b[name] === field);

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
  const bFields = (b as typeof a).fields;
  if (a.fields === undefined) return b;
  if (bFields === undefined) return a;
  return sameFields(a.fields, bFields) ? a : undefined;
}

/**
 * Records that `node` uses `parts` as `type`. Throws INVALID_BINDING when a
 * path is used both as a value and as an object with fields (`user` and
 * `user.name`), and BIND_TYPE_CONFLICT when no one type fits all its uses
 * (see narrowerType).
 */
export function addBinding(
  roots: Map<string, BindTree>,
  parts: readonly string[],
  type: BindType,
  nodeId: NodeId,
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
  leaf.uses.push({ type, nodeId });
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

const fieldsType = (fields: Readonly<Record<string, DataFieldType>>): ts.TypeNode =>
  objectType(
    Object.entries(fields).map(([name, field]) =>
      f.createPropertySignature(
        undefined,
        propertyName(name),
        undefined,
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
          type.fields === undefined ? anyRecord() : fieldsType(type.fields),
        ]),
      ];
    case 'object':
      return [type.fields === undefined ? anyRecord() : fieldsType(type.fields)];
  }
}

const sortedEntries = (map: Map<string, BindTree>): [string, BindTree][] =>
  [...map.entries()].sort(([a], [b]) => byCodeUnit(a, b));

/** `string`, `'a' | 'b'`: a type as the generated file writes it, for messages. */
const describe = (type: BindType): string => typeNodes(type).map(printNode).join(' | ');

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

/** An empty value of the binding's type, for the developer file. */
export function bindExample(tree: BindTree): ts.Expression {
  if (tree.children.size > 0) {
    return f.createObjectLiteralExpression(
      sortedEntries(tree.children).map(([name, child]) =>
        f.createPropertyAssignment(propertyName(name), bindExample(child)),
      ),
      false,
    );
  }
  return typeExample(tree.type as BindType);
}
