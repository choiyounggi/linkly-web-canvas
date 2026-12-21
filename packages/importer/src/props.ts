// Props type → PropSpec, following the "props 타입이 속성 패널이 되는 규칙" table
// (docs/architecture.html). React's own types are never loaded (node_modules
// is not read), so ReactNode, JSX.Element and the ref types are recognised by
// the name written in the type, not by their resolved type.

import { isValidEventName } from '@linkly/ir';
import type { DataFieldType, PropSpec } from '@linkly/registry';
import {
  Node,
  type Signature,
  type Symbol as MorphSymbol,
  type Type,
  type TypeNode,
} from 'ts-morph';

export const REASONS = {
  generic: '제네릭 타입은 지원하지 않습니다',
  ref: 'ref는 지원하지 않습니다',
  renderProp: 'render prop(ReactNode를 돌려주는 함수)은 지원하지 않습니다',
  numberLiterals: '숫자 리터럴 유니온은 지원하지 않습니다',
  mixedUnion: '여러 종류가 섞인 유니온은 지원하지 않습니다',
  unresolved: '타입을 해석하지 못했습니다',
  enumCount: '문자열 리터럴은 2~50개일 때만 선택지로 바꿉니다',
  returnsValue: '값을 돌려주는 함수는 지원하지 않습니다',
  overload: '오버로드된 함수는 지원하지 않습니다',
  eventName: '이벤트 prop 이름은 on 다음에 대문자로 시작해야 합니다(onClick)',
  propName: 'prop 이름이 JS 식별자가 아닙니다',
  tuple: '튜플은 지원하지 않습니다',
  other: '지원하지 않는 타입입니다',
  foreignObject: '지원하지 않는 객체 타입입니다',
  propsUnresolved: 'props 타입을 해석하지 못했습니다',
} as const;

const SLOT_NAMES = new Set(['ReactNode', 'ReactElement', 'ReactChild', 'JSX.Element']);
const REF_NAMES = new Set([
  'Ref',
  'RefObject',
  'MutableRefObject',
  'RefCallback',
  'ForwardedRef',
  'LegacyRef',
]);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
// Enum options: 2 to 50 string literals. One literal is hidden (REASONS.enumCount).
const MAX_OPTIONS = 50;

export const isPropName = (name: string): boolean =>
  IDENTIFIER.test(name) && !FORBIDDEN_NAMES.has(name);

export type Classified = { spec: PropSpec } | { hidden: string };

/** What a prop's type is checked against: the component's own type parameters. */
export interface ClassifyContext {
  typeParameters: ReadonlySet<unknown>;
}

/** The React type a written type names (`React.ReactNode` → `ReactNode`), ignoring `| undefined | null`. */
function reactName(node: TypeNode | undefined): string | undefined {
  let current = node;
  while (current !== undefined) {
    if (Node.isParenthesizedTypeNode(current)) {
      current = current.getTypeNode();
    } else if (Node.isUnionTypeNode(current)) {
      const rest = current.getTypeNodes().filter((member) => !isNullish(member));
      if (rest.length !== 1) return undefined;
      current = rest[0];
    } else if (Node.isTypeReference(current)) {
      return current
        .getTypeName()
        .getText()
        .replace(/^React\./, '');
    } else {
      return undefined;
    }
  }
  return undefined;
}

function isNullish(node: TypeNode): boolean {
  if (Node.isLiteralTypeNode(node)) return Node.isNullLiteral(node.getLiteral());
  return node.getText() === 'undefined' || node.getText() === 'null';
}

const withoutNullish = (type: Type): Type[] =>
  (type.isUnion() ? type.getUnionTypes() : [type]).filter(
    (member) => !member.isUndefined() && !member.isNull(),
  );

const isBooleanSet = (types: readonly Type[]): boolean =>
  types.length === 2 && types.every((member) => member.isBooleanLiteral());

/**
 * True when `type` mentions one of the component's own type parameters. Each
 * type is visited once (a self-referencing type would otherwise be walked
 * once per path), and no deeper than 4 levels.
 */
function usesTypeParameter(type: Type, context: ClassifyContext): boolean {
  if (context.typeParameters.size === 0) return false;
  const visited = new Set<unknown>();
  const visit = (current: Type, depth: number): boolean => {
    if (depth > 4 || visited.has(current.compilerType)) return false;
    visited.add(current.compilerType);
    if (current.isTypeParameter()) return context.typeParameters.has(current.compilerType);
    const next = depth + 1;
    const parts: Type[] = [
      ...(current.isUnion() ? current.getUnionTypes() : []),
      ...(current.isIntersection() ? current.getIntersectionTypes() : []),
      ...current.getTypeArguments(),
      ...(current.getAliasTypeArguments() ?? []),
    ];
    if (parts.some((part) => visit(part, next))) return true;
    for (const signature of current.getCallSignatures()) {
      if (visit(signature.getReturnType(), next)) return true;
      for (const parameter of signature.getParameters()) {
        const declaration = parameter.getValueDeclaration();
        if (declaration !== undefined && visit(parameter.getTypeAtLocation(declaration), next)) {
          return true;
        }
      }
    }
    if (current.isAnonymous() && current.getCallSignatures().length === 0) {
      for (const property of current.getProperties()) {
        const declaration = property.getValueDeclaration();
        if (declaration !== undefined && visit(property.getTypeAtLocation(declaration), next)) {
          return true;
        }
      }
    }
    return false;
  };
  return visit(type, 0);
}

/** String literal values in the order they are written, following type aliases. */
function writtenLiterals(node: TypeNode | undefined, seen = new Set<Node>()): string[] {
  if (node === undefined || seen.has(node)) return [];
  seen.add(node);
  if (Node.isParenthesizedTypeNode(node)) return writtenLiterals(node.getTypeNode(), seen);
  if (Node.isUnionTypeNode(node)) {
    return node.getTypeNodes().flatMap((member) => writtenLiterals(member, seen));
  }
  if (Node.isLiteralTypeNode(node)) {
    const literal = node.getLiteral();
    return Node.isStringLiteral(literal) ? [literal.getLiteralValue()] : [];
  }
  if (Node.isTypeReference(node)) {
    const symbol = node.getTypeName().getSymbol();
    const target = symbol?.getAliasedSymbol() ?? symbol;
    for (const declaration of target?.getDeclarations() ?? []) {
      if (Node.isTypeAliasDeclaration(declaration)) {
        return writtenLiterals(declaration.getTypeNode(), seen);
      }
    }
  }
  return [];
}

/** The literals of `types` (all string literals), in written order when the written type has exactly them. */
function literalOptions(types: readonly Type[], node: TypeNode | undefined): string[] {
  const values = types.map((member) => String(member.getLiteralValue()));
  const written = [...new Set(writtenLiterals(node))];
  const same = written.length === values.length && written.every((value) => values.includes(value));
  return same ? written : values;
}

const quote = (value: string): string =>
  `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

/** `string`, `number`, `boolean` or `'a' | 'b'` when `type` is one of those (nullish removed), else undefined. */
function plainTypeText(type: Type, node: TypeNode | undefined): string | undefined {
  const types = withoutNullish(type);
  if (types.length === 0) return undefined;
  if (types.length === 1) {
    const [only] = types as [Type];
    if (only.isString()) return 'string';
    if (only.isNumber()) return 'number';
    if (only.isBoolean()) return 'boolean';
  }
  if (isBooleanSet(types)) return 'boolean';
  if (types.length <= MAX_OPTIONS && types.every((member) => member.isStringLiteral())) {
    return literalOptions(types, node).map(quote).join(' | ');
  }
  return undefined;
}

function isVoidLike(type: Type): boolean {
  if (type.isVoid() || type.isUndefined()) return true;
  if (type.isUnion()) return type.getUnionTypes().every(isVoidLike);
  const [argument] = type.getTypeArguments();
  return type.getSymbol()?.getName() === 'Promise' && argument !== undefined && argument.isVoid();
}

/** `(row: unknown, index: number) => void`: plain parameter types kept, every other `unknown`. */
function eventSignature(signature: Signature): string {
  const parameters = signature.getParameters().map((parameter, index) => {
    const declaration = parameter.getValueDeclaration();
    if (declaration === undefined || !Node.isParameterDeclaration(declaration)) {
      return `${parameter.getName()}: unknown`;
    }
    const nameNode = declaration.getNameNode();
    const name = Node.isIdentifier(nameNode) ? nameNode.getText() : `arg${index + 1}`;
    const type = parameter.getTypeAtLocation(declaration);
    if (declaration.isRestParameter()) {
      const element = type.getArrayElementType() ?? type.getTypeArguments()[0];
      const text = element === undefined ? undefined : plainTypeText(element, undefined);
      return `...${name}: ${text === undefined ? 'unknown' : text.includes('|') ? `(${text})` : text}[]`;
    }
    const optional = declaration.hasQuestionToken() || declaration.hasInitializer() ? '?' : '';
    return `${name}${optional}: ${plainTypeText(type, declaration.getTypeNode()) ?? 'unknown'}`;
  });
  return `(${parameters.join(', ')}) => void`;
}

function fieldType(type: Type): DataFieldType | undefined {
  const types = withoutNullish(type);
  if (isBooleanSet(types)) return 'boolean';
  if (types.length !== 1) return undefined;
  const [only] = types as [Type];
  if (only.isString()) return 'string';
  if (only.isNumber()) return 'number';
  if (only.isBoolean()) return 'boolean';
  return undefined;
}

/** One field per property when every property is a string, number or boolean. */
function dataFields(type: Type): Record<string, DataFieldType> | undefined {
  if (
    !type.isObject() ||
    type.isArray() ||
    type.isReadonlyArray() ||
    type.isTuple() ||
    type.getCallSignatures().length > 0 ||
    type.getStringIndexType() !== undefined ||
    type.getNumberIndexType() !== undefined
  ) {
    return undefined;
  }
  const properties = type.getProperties();
  if (properties.length === 0) return undefined;
  const fields: Record<string, DataFieldType> = {};
  for (const property of properties) {
    const declaration = property.getValueDeclaration();
    const name = property.getName();
    if (declaration === undefined || !isPropName(name)) return undefined;
    const kind = fieldType(property.getTypeAtLocation(declaration));
    if (kind === undefined) return undefined;
    fields[name] = kind;
  }
  return fields;
}

function classifyFunction(name: string, type: Type): Classified {
  const signatures = type.getCallSignatures();
  if (signatures.length > 1) return { hidden: REASONS.overload };
  const [signature] = signatures as [Signature];
  const declaration = signature.getDeclaration();
  const returnNode = Node.isSignaturedDeclaration(declaration)
    ? declaration.getReturnTypeNode()
    : undefined;
  const returned = reactName(returnNode);
  if (returned !== undefined && SLOT_NAMES.has(returned)) return { hidden: REASONS.renderProp };
  if (!isVoidLike(signature.getReturnType())) return { hidden: REASONS.returnsValue };
  if (!isValidEventName(name)) return { hidden: REASONS.eventName };
  return { spec: { type: 'event', signature: eventSignature(signature) } };
}

/** The PropSpec for one prop, or why it is hidden. */
export function classifyProp(
  name: string,
  type: Type,
  node: TypeNode | undefined,
  context: ClassifyContext,
): Classified {
  if (!isPropName(name)) return { hidden: REASONS.propName };
  const written = reactName(node);
  if (written !== undefined && SLOT_NAMES.has(written)) return { spec: { type: 'slot' } };
  if (written !== undefined && REF_NAMES.has(written)) return { hidden: REASONS.ref };
  if (usesTypeParameter(type, context)) return { hidden: REASONS.generic };

  const types = withoutNullish(type);
  if (types.length === 0) return { hidden: REASONS.unresolved };
  if (types.length > 1) {
    if (isBooleanSet(types)) return { spec: { type: 'boolean' } };
    if (types.every((member) => member.isStringLiteral())) {
      return types.length <= MAX_OPTIONS
        ? { spec: { type: 'enum', options: literalOptions(types, node) } }
        : { hidden: REASONS.enumCount };
    }
    if (types.every((member) => member.isNumberLiteral()))
      return { hidden: REASONS.numberLiterals };
    return { hidden: REASONS.mixedUnion };
  }

  const [only] = types as [Type];
  if (only.isAny() || only.isUnknown()) return { hidden: REASONS.unresolved };
  if (only.isString()) return { spec: { type: 'text' } };
  if (only.isNumber()) return { spec: { type: 'number' } };
  if (only.isBoolean()) return { spec: { type: 'boolean' } };
  if (only.isStringLiteral()) return { hidden: REASONS.enumCount };
  if (only.isNumberLiteral()) return { hidden: REASONS.numberLiterals };
  if (only.getCallSignatures().length > 0) return classifyFunction(name, only);
  if (only.isTuple()) return { hidden: REASONS.tuple };
  if (only.isArray() || only.isReadonlyArray()) {
    const element = only.getArrayElementType() ?? only.getTypeArguments()[0];
    const fields = element === undefined ? undefined : dataFields(element);
    return { spec: { type: 'data', shape: 'array', ...(fields === undefined ? {} : { fields }) } };
  }
  if (only.isObject()) {
    if (!isRepoObjectType(only)) return { hidden: REASONS.foreignObject };
    const fields = dataFields(only);
    return { spec: { type: 'data', shape: 'object', ...(fields === undefined ? {} : { fields }) } };
  }
  return { hidden: REASONS.other };
}

/**
 * `spec` with a visible starting value for a required prop, so a component
 * placed from the palette renders something and its generated JSX passes
 * every required prop: text → the prop name, enum → the first option,
 * boolean → false, number → min (else 0), capped at max. A spec that already
 * has a default, and slot, event and data specs, are returned unchanged.
 */
export function requiredDefault(spec: PropSpec, name: string): PropSpec {
  if ('default' in spec && spec.default !== undefined) return spec;
  switch (spec.type) {
    case 'text':
      return { ...spec, default: name };
    case 'enum': {
      const [first] = spec.options;
      return first === undefined ? spec : { ...spec, default: first };
    }
    case 'boolean':
      return { ...spec, default: false };
    case 'number': {
      const start = spec.min ?? 0;
      return { ...spec, default: spec.max !== undefined && start > spec.max ? spec.max : start };
    }
    default:
      return spec;
  }
}

/**
 * An object literal type or an interface declared in the repo. Not a class
 * instance, and not a type from the TypeScript lib (Date, Map, HTMLElement),
 * which lives under /node_modules in the in-memory project.
 */
function isRepoObjectType(type: Type): boolean {
  const declarations = type.getSymbol()?.getDeclarations() ?? [];
  return (
    declarations.length > 0 &&
    declarations.every(
      (declaration) =>
        (Node.isTypeLiteral(declaration) || Node.isInterfaceDeclaration(declaration)) &&
        !declaration.getSourceFile().getFilePath().startsWith('/node_modules/'),
    )
  );
}

/** The type written for `property`, when it is a plain property signature. */
export function propertyTypeNode(property: MorphSymbol): TypeNode | undefined {
  const declaration = property.getValueDeclaration();
  if (Node.isPropertySignature(declaration) || Node.isPropertyDeclaration(declaration)) {
    return declaration.getTypeNode();
  }
  return undefined;
}
