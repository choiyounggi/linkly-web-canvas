// Event handler types. A manifest's `signature` string is parsed by
// TypeScript and rebuilt node by node with the factory, so nothing of the
// original text (comments, extra statements) reaches the generated file.
import type { NodeId } from '@linkly/ir';
import ts from 'typescript';
import { objectType } from './bindings';
import { CodegenError } from './errors';

const f = ts.factory;

/** A type form this rebuild does not cover. */
class Unsupported extends Error {}

const KEYWORDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.AnyKeyword,
  ts.SyntaxKind.UnknownKeyword,
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.BigIntKeyword,
  ts.SyntaxKind.SymbolKeyword,
  ts.SyntaxKind.ObjectKeyword,
  ts.SyntaxKind.VoidKeyword,
  ts.SyntaxKind.UndefinedKeyword,
  ts.SyntaxKind.NeverKeyword,
]);

/**
 * Global types a generated file can name without an import. Any other name
 * (`TableRow`, `React.MouseEvent`) would not resolve there.
 */
const GLOBAL_TYPES = new Map([
  ['Array', 1],
  ['ReadonlyArray', 1],
  ['Record', 2],
  ['Partial', 1],
  ['Readonly', 1],
  ['Promise', 1],
  ['Date', 0],
]);

/** The name, if it is a global type given exactly its number of type arguments. */
function typeName(name: ts.EntityName, typeArgumentCount: number): ts.Identifier {
  if (!ts.isIdentifier(name) || GLOBAL_TYPES.get(name.text) !== typeArgumentCount) {
    throw new Unsupported();
  }
  return f.createIdentifier(name.text);
}

function propertyName(name: ts.PropertyName): ts.PropertyName {
  if (ts.isIdentifier(name)) return f.createIdentifier(name.text);
  if (ts.isStringLiteral(name)) return f.createStringLiteral(name.text);
  if (ts.isNumericLiteral(name)) return f.createNumericLiteral(name.text);
  throw new Unsupported();
}

function literal(node: ts.LiteralTypeNode['literal']): ts.LiteralTypeNode['literal'] {
  switch (node.kind) {
    case ts.SyntaxKind.StringLiteral:
      return f.createStringLiteral(node.text);
    case ts.SyntaxKind.NumericLiteral:
      return f.createNumericLiteral(node.text);
    case ts.SyntaxKind.TrueKeyword:
      return f.createTrue();
    case ts.SyntaxKind.FalseKeyword:
      return f.createFalse();
    case ts.SyntaxKind.NullKeyword:
      return f.createNull();
    default:
      if (
        ts.isPrefixUnaryExpression(node) &&
        node.operator === ts.SyntaxKind.MinusToken &&
        ts.isNumericLiteral(node.operand)
      ) {
        return f.createPrefixUnaryExpression(
          ts.SyntaxKind.MinusToken,
          f.createNumericLiteral(node.operand.text),
        );
      }
      throw new Unsupported();
  }
}

const question = (present: unknown): ts.QuestionToken | undefined =>
  present === undefined ? undefined : f.createToken(ts.SyntaxKind.QuestionToken);
const dots = (present: unknown): ts.DotDotDotToken | undefined =>
  present === undefined ? undefined : f.createToken(ts.SyntaxKind.DotDotDotToken);

function member(node: ts.TypeElement): ts.TypeElement {
  if (!ts.isPropertySignature(node) || node.type === undefined) throw new Unsupported();
  const modifiers = node.modifiers ?? [];
  if (modifiers.some((m) => m.kind !== ts.SyntaxKind.ReadonlyKeyword)) throw new Unsupported();
  return f.createPropertySignature(
    modifiers.length > 0 ? [f.createModifier(ts.SyntaxKind.ReadonlyKeyword)] : undefined,
    propertyName(node.name),
    question(node.questionToken),
    type(node.type),
  );
}

function tupleElement(node: ts.TypeNode | ts.NamedTupleMember): ts.TypeNode | ts.NamedTupleMember {
  if (ts.isNamedTupleMember(node)) {
    return f.createNamedTupleMember(
      dots(node.dotDotDotToken),
      f.createIdentifier(node.name.text),
      question(node.questionToken),
      type(node.type),
    );
  }
  if (ts.isRestTypeNode(node)) return f.createRestTypeNode(type(node.type));
  if (ts.isOptionalTypeNode(node)) return f.createOptionalTypeNode(type(node.type));
  return type(node);
}

function type(node: ts.TypeNode): ts.TypeNode {
  if (KEYWORDS.has(node.kind)) {
    return f.createKeywordTypeNode(node.kind as ts.KeywordTypeSyntaxKind);
  }
  if (ts.isFunctionTypeNode(node)) return functionType(node);
  if (ts.isTypeReferenceNode(node)) {
    return f.createTypeReferenceNode(
      typeName(node.typeName, node.typeArguments?.length ?? 0),
      node.typeArguments?.map(type),
    );
  }
  if (ts.isArrayTypeNode(node)) return f.createArrayTypeNode(type(node.elementType));
  if (ts.isTupleTypeNode(node)) return f.createTupleTypeNode(node.elements.map(tupleElement));
  if (ts.isUnionTypeNode(node)) return f.createUnionTypeNode(node.types.map(type));
  if (ts.isIntersectionTypeNode(node)) return f.createIntersectionTypeNode(node.types.map(type));
  if (ts.isParenthesizedTypeNode(node)) return f.createParenthesizedType(type(node.type));
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
    return f.createTypeOperatorNode(ts.SyntaxKind.ReadonlyKeyword, type(node.type));
  }
  if (ts.isLiteralTypeNode(node)) return f.createLiteralTypeNode(literal(node.literal));
  if (ts.isTypeLiteralNode(node)) return objectType(node.members.map(member));
  throw new Unsupported();
}

/** Parameters need a type: one without would be an implicit `any`. */
function parameter(node: ts.ParameterDeclaration): ts.ParameterDeclaration {
  if (
    (node.modifiers?.length ?? 0) > 0 ||
    !ts.isIdentifier(node.name) ||
    node.type === undefined ||
    node.initializer !== undefined
  ) {
    throw new Unsupported();
  }
  return f.createParameterDeclaration(
    undefined,
    dots(node.dotDotDotToken),
    node.name.text,
    question(node.questionToken),
    type(node.type),
  );
}

function functionType(node: ts.FunctionTypeNode): ts.FunctionTypeNode {
  if (node.typeParameters !== undefined) throw new Unsupported();
  return f.createFunctionTypeNode(undefined, node.parameters.map(parameter), type(node.type));
}

/**
 * The handler type a manifest `signature` describes, e.g. `(value: string) => void`.
 * Throws INVALID_EVENT_SIGNATURE (on `nodeId`) unless the text parses
 * without diagnostics as exactly one function type made of plain type forms
 * (keywords, references to GLOBAL_TYPES, literals, arrays, tuples, unions,
 * intersections, object types, nested function types) whose parameters all
 * have types.
 */
export function eventType(signature: string, nodeId: NodeId): ts.FunctionTypeNode {
  const invalid = (): CodegenError =>
    new CodegenError(
      'INVALID_EVENT_SIGNATURE',
      `node ${nodeId} uses an event whose signature ${JSON.stringify(signature)} is not a function type`,
      nodeId,
    );
  const source = `type T = ${signature};`;
  const { diagnostics = [] } = ts.transpileModule(source, {
    fileName: 'signature.ts',
    reportDiagnostics: true,
    compilerOptions: {},
  });
  if (diagnostics.length > 0) throw invalid();
  const file = ts.createSourceFile('signature.ts', source, ts.ScriptTarget.Latest, false);
  const [statement] = file.statements;
  if (
    file.statements.length !== 1 ||
    statement === undefined ||
    !ts.isTypeAliasDeclaration(statement) ||
    statement.typeParameters !== undefined
  ) {
    throw invalid();
  }
  let node = statement.type;
  while (ts.isParenthesizedTypeNode(node)) node = node.type;
  if (!ts.isFunctionTypeNode(node)) throw invalid();
  try {
    return functionType(node);
  } catch (error) {
    if (error instanceof Unsupported) throw invalid();
    throw error;
  }
}

/** `(event: SyntheticEvent<HTMLElement>) => void`, for events on HTML elements. */
export const nativeEventType = (): ts.FunctionTypeNode =>
  f.createFunctionTypeNode(
    undefined,
    [
      f.createParameterDeclaration(
        undefined,
        undefined,
        'event',
        undefined,
        f.createTypeReferenceNode('SyntheticEvent', [f.createTypeReferenceNode('HTMLElement')]),
      ),
    ],
    f.createKeywordTypeNode(ts.SyntaxKind.VoidKeyword),
  );
