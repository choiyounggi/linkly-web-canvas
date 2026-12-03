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

/** A binding path segment: the types used right here (a leaf) or the fields read below it. */
export interface BindTree {
  /** The first node (tree order) that used this path or a path below it. */
  nodeId: NodeId;
  types: BindType[];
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

/**
 * Records that `node` uses `parts` as `type`. Throws INVALID_BINDING when a
 * path is used both as a value and as an object with fields (`user` and
 * `user.name`): no one type fits both.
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
      tree = { nodeId, types: [], children: new Map() };
      level.set(part, tree);
    }
    const isLeaf = index === parts.length - 1;
    if (isLeaf ? tree.children.size > 0 : tree.types.length > 0) {
      const path = parts.slice(0, index + 1).join('.');
      throw new CodegenError(
        'INVALID_BINDING',
        `binding ${parts.join('.')} on node ${nodeId} uses ${path} both as a value and as an object with fields (first used by node ${tree.nodeId})`,
        nodeId,
      );
    }
    level = tree.children;
  });
  (tree as BindTree).types.push(type);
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

/** A leaf's types as one type (a union when they differ), an object type for fields read below. */
export function bindTypeNode(tree: BindTree): ts.TypeNode {
  if (tree.children.size > 0) {
    return objectType(
      sortedEntries(tree.children).map(([name, child]) =>
        f.createPropertySignature(undefined, propertyName(name), undefined, bindTypeNode(child)),
      ),
    );
  }
  const unique = new Map<string, ts.TypeNode>();
  for (const node of tree.types.flatMap(typeNodes)) {
    const key = printNode(node);
    if (!unique.has(key)) unique.set(key, node);
  }
  const nodes = [...unique.values()];
  return nodes.length === 1 ? (nodes[0] as ts.TypeNode) : f.createUnionTypeNode(nodes);
}

/** Whether the binding needs `ReactNode` from react. */
export const usesNode = (tree: BindTree): boolean =>
  tree.types.some((type) => type.kind === 'node') || [...tree.children.values()].some(usesNode);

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

/** An empty value of the binding's type (its first type when a union), for the developer file. */
export function bindExample(tree: BindTree): ts.Expression {
  if (tree.children.size > 0) {
    return f.createObjectLiteralExpression(
      sortedEntries(tree.children).map(([name, child]) =>
        f.createPropertyAssignment(propertyName(name), bindExample(child)),
      ),
      false,
    );
  }
  return typeExample(tree.types[0] as BindType);
}
