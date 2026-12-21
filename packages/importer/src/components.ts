// Finds the exported React components of one source file (by syntax: React
// itself is not loaded) and turns each one's props type into a manifest.

import type { ComponentManifest, PropSpec } from '@linkly/registry';
import {
  type ArrowFunction,
  type BindingElement,
  type Expression,
  type FunctionDeclaration,
  type FunctionExpression,
  type IntersectionTypeNode,
  Node,
  type SourceFile,
  SyntaxKind,
  type Symbol as MorphSymbol,
  type Type,
  type TypeNode,
} from 'ts-morph';
import { classifyProp, propertyTypeNode, REASONS, requiredDefault } from './props';

type ComponentFunction = FunctionDeclaration | FunctionExpression | ArrowFunction;

/** One exported component found in a file, before its props are read. */
export interface FoundComponent {
  /** The exported name; undefined for a default export. */
  exportName: string | undefined;
  name: string;
  fn: ComponentFunction;
  /** `forwardRef<Ref, Props>`'s props type argument. */
  propsTypeNode: TypeNode | undefined;
}

export interface FindResult {
  components: FoundComponent[];
  problems: string[];
}

const COMPONENT_START = /^[A-Z]/;
const FORWARD_REF = new Set(['forwardRef', 'React.forwardRef']);
const MEMO = new Set(['memo', 'React.memo']);
const SKIPPED_PROPS = new Set(['key', 'ref']);

const unwrap = (expression: Expression): Expression => {
  let current = expression;
  while (
    Node.isParenthesizedExpression(current) ||
    Node.isAsExpression(current) ||
    Node.isSatisfiesExpression(current)
  ) {
    current = current.getExpression();
  }
  return current;
};

interface Resolved {
  fn: ComponentFunction;
  propsTypeNode: TypeNode | undefined;
  forwardRef: boolean;
  /** The nearest name: the local function or const it came through, else a named function expression's name. */
  name: string | undefined;
}

/** The component function an expression stands for: a function, `forwardRef(...)`, `memo(...)` or a local name. */
function resolveExpression(
  expression: Expression,
  file: SourceFile,
  seen: Set<string>,
): Resolved | undefined {
  const node = unwrap(expression);
  if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
    const name = Node.isFunctionExpression(node) ? node.getName() : undefined;
    return { fn: node, propsTypeNode: undefined, forwardRef: false, name };
  }
  if (Node.isIdentifier(node)) return resolveLocal(node.getText(), file, seen);
  if (!Node.isCallExpression(node)) return undefined;
  const callee = node.getExpression().getText();
  const [first] = node.getArguments();
  if (first === undefined || !Node.isExpression(first)) return undefined;
  if (MEMO.has(callee)) return resolveExpression(first, file, seen);
  if (!FORWARD_REF.has(callee)) return undefined;
  const inner = resolveExpression(first, file, seen);
  if (inner === undefined) return undefined;
  return { ...inner, propsTypeNode: node.getTypeArguments()[1], forwardRef: true };
}

function resolveLocal(name: string, file: SourceFile, seen: Set<string>): Resolved | undefined {
  if (seen.has(name)) return undefined;
  seen.add(name);
  const fn = file.getFunction(name);
  if (fn !== undefined && fn.hasBody()) {
    return { fn, propsTypeNode: undefined, forwardRef: false, name };
  }
  const initializer = file.getVariableDeclaration(name)?.getInitializer();
  const resolved =
    initializer === undefined ? undefined : resolveExpression(initializer, file, seen);
  return resolved === undefined ? undefined : { ...resolved, name };
}

const takesProps = (resolved: Resolved): boolean =>
  resolved.fn.getParameters().length <= (resolved.forwardRef ? 2 : 1);

/** Exported components of `file`, and problems such as a default export with no name. */
export function findComponents(file: SourceFile): FindResult {
  const components: FoundComponent[] = [];
  const problems: string[] = [];
  const namedLocals = new Set<string>();

  const add = (exportName: string | undefined, name: string, resolved: Resolved | undefined) => {
    if (resolved === undefined || !COMPONENT_START.test(name) || !takesProps(resolved)) return;
    components.push({ exportName, name, fn: resolved.fn, propsTypeNode: resolved.propsTypeNode });
  };

  for (const statement of file.getStatements()) {
    // The export keyword itself: isExported() is also true for `export { X }` and `export default X`,
    // which the loops below handle.
    if (
      Node.isFunctionDeclaration(statement) &&
      statement.hasExportKeyword() &&
      statement.hasBody()
    ) {
      const name = statement.getName();
      const resolved = { fn: statement, propsTypeNode: undefined, forwardRef: false, name };
      if (statement.hasDefaultKeyword()) {
        if (name === undefined) problems.push('이름 없는 default export');
        else add(undefined, name, resolved);
      } else if (name !== undefined) {
        namedLocals.add(name);
        add(name, name, resolved);
      }
    } else if (Node.isVariableStatement(statement) && statement.hasExportKeyword()) {
      for (const declaration of statement.getDeclarations()) {
        const nameNode = declaration.getNameNode();
        const initializer = declaration.getInitializer();
        if (!Node.isIdentifier(nameNode) || initializer === undefined) continue;
        namedLocals.add(nameNode.getText());
        add(
          nameNode.getText(),
          nameNode.getText(),
          resolveExpression(initializer, file, new Set()),
        );
      }
    }
  }

  for (const declaration of file.getExportDeclarations()) {
    if (declaration.getModuleSpecifier() !== undefined || declaration.isTypeOnly()) continue;
    for (const specifier of declaration.getNamedExports()) {
      if (specifier.isTypeOnly()) continue;
      const local = specifier.getNameNode().getText();
      const exported = specifier.getAliasNode()?.getText() ?? local;
      const resolved = resolveLocal(local, file, new Set());
      if (exported === 'default') {
        if (!namedLocals.has(local)) add(undefined, local, resolved);
      } else {
        namedLocals.add(local);
        add(exported, exported, resolved);
      }
    }
  }

  for (const assignment of file.getExportAssignments()) {
    if (assignment.isExportEquals()) continue;
    const expression = unwrap(assignment.getExpression());
    if (Node.isIdentifier(expression)) {
      const name = expression.getText();
      if (!namedLocals.has(name)) add(undefined, name, resolveLocal(name, file, new Set()));
      continue;
    }
    // `memo(Foo)`, `forwardRef(Foo)`, `memo(function Foo() {})`: named by Foo.
    const resolved = resolveExpression(expression, file, new Set());
    if (resolved === undefined) continue;
    if (resolved.name === undefined) problems.push('이름 없는 default export');
    else if (!namedLocals.has(resolved.name)) add(undefined, resolved.name, resolved);
  }

  return { components, problems };
}

/** A literal default (`size = 'md'`, `count = -1`, `open = false`), or undefined. */
function literalDefault(element: BindingElement): string | number | boolean | undefined {
  const initializer = element.getInitializer();
  if (initializer === undefined) return undefined;
  const node = unwrap(initializer);
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    return node.getLiteralValue();
  }
  if (Node.isNumericLiteral(node)) return node.getLiteralValue();
  if (Node.isTrueLiteral(node) || Node.isFalseLiteral(node)) return node.getLiteralValue();
  if (Node.isPrefixUnaryExpression(node) && node.getOperatorToken() === SyntaxKind.MinusToken) {
    const operand = node.getOperand();
    if (Node.isNumericLiteral(operand)) return -operand.getLiteralValue();
  }
  return undefined;
}

function withDefault(spec: PropSpec, value: string | number | boolean | undefined): PropSpec {
  if (value === undefined) return spec;
  if (spec.type === 'text' && typeof value === 'string') return { ...spec, default: value };
  if (spec.type === 'enum' && typeof value === 'string' && spec.options.includes(value)) {
    return { ...spec, default: value };
  }
  if (spec.type === 'boolean' && typeof value === 'boolean') return { ...spec, default: value };
  if (spec.type === 'number' && typeof value === 'number') return { ...spec, default: value };
  return spec;
}

/**
 * The keys of every `X.defaultProps = { ... }` in the file of `found`, where X
 * is one of the component's names (export, function or const). A spread or a
 * computed key is skipped: its names are not known without running the code.
 */
function defaultPropsKeys(found: FoundComponent): Set<string> {
  const owners = new Set<string>([found.name]);
  if (found.exportName !== undefined) owners.add(found.exportName);
  if (!Node.isArrowFunction(found.fn)) {
    const own = found.fn.getName();
    if (own !== undefined) owners.add(own);
  }
  const variable = found.fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  if (variable !== undefined) owners.add(variable.getName());

  const keys = new Set<string>();
  for (const statement of found.fn.getSourceFile().getStatements()) {
    if (!Node.isExpressionStatement(statement)) continue;
    const expression = statement.getExpression();
    if (
      !Node.isBinaryExpression(expression) ||
      expression.getOperatorToken().getKind() !== SyntaxKind.EqualsToken
    ) {
      continue;
    }
    const left = expression.getLeft();
    const right = unwrap(expression.getRight());
    if (
      !Node.isPropertyAccessExpression(left) ||
      left.getName() !== 'defaultProps' ||
      !owners.has(left.getExpression().getText()) ||
      !Node.isObjectLiteralExpression(right)
    ) {
      continue;
    }
    for (const property of right.getProperties()) {
      if (Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property)) {
        const nameNode = property.getNameNode();
        if (!Node.isComputedPropertyName(nameNode)) {
          keys.add(
            Node.isStringLiteral(nameNode) ? nameNode.getLiteralValue() : nameNode.getText(),
          );
        }
      }
    }
  }
  return keys;
}

/** The `A & B` a props type is written as, directly or through local type aliases. */
function writtenIntersection(
  node: TypeNode | undefined,
  seen: Set<Node>,
): IntersectionTypeNode | undefined {
  if (node === undefined || seen.has(node)) return undefined;
  seen.add(node);
  if (Node.isIntersectionTypeNode(node)) return node;
  if (Node.isParenthesizedTypeNode(node)) return writtenIntersection(node.getTypeNode(), seen);
  if (!Node.isTypeReference(node)) return undefined;
  const symbol = node.getTypeName().getSymbol();
  const declaration = (symbol?.getAliasedSymbol() ?? symbol)
    ?.getDeclarations()
    .find((each) => Node.isTypeAliasDeclaration(each));
  return declaration === undefined
    ? undefined
    : writtenIntersection(declaration.getTypeNode(), seen);
}

/** Properties of the props type. An intersection with an unresolved part keeps the resolved parts. */
function propsProperties(type: Type, node: TypeNode | undefined): MorphSymbol[] {
  const intersection = type.isAny() ? writtenIntersection(node, new Set()) : undefined;
  if (intersection === undefined) return type.getProperties();
  const byName = new Map<string, MorphSymbol>();
  for (const member of intersection.getTypeNodes()) {
    const memberType = member.getType();
    if (memberType.isAny()) continue;
    for (const property of memberType.getProperties()) {
      if (!byName.has(property.getName())) byName.set(property.getName(), property);
    }
  }
  return [...byName.values()];
}

export interface BuiltComponent {
  manifest: ComponentManifest;
  hidden: { prop: string; reason: string }[];
}

/** The manifest of `found`, with every prop that could not be mapped listed in `hidden`. */
export function buildManifest(
  found: FoundComponent,
  importPath: string,
  category: string,
): BuiltComponent {
  const props: Record<string, PropSpec> = {};
  const hidden: { prop: string; reason: string }[] = [];
  let canHaveChildren = false;
  let hasClassName = false;

  const [parameter] = found.fn.getParameters();
  const typeNode = found.propsTypeNode ?? parameter?.getTypeNode();
  const location: Node | undefined = found.propsTypeNode ?? parameter;
  const defaults = new Map<string, string | number | boolean | undefined>();
  // Props the component gives a value itself (`size = 'md'`, defaultProps): optional.
  const initialized = defaultPropsKeys(found);
  const nameNode = parameter?.getNameNode();
  if (nameNode !== undefined && Node.isObjectBindingPattern(nameNode)) {
    for (const element of nameNode.getElements()) {
      const key = element.getPropertyNameNode()?.getText() ?? element.getName();
      defaults.set(key, literalDefault(element));
      if (element.hasInitializer()) initialized.add(key);
    }
  }

  if (location !== undefined) {
    const type = location.getType();
    const typeParameters = new Set<unknown>(
      found.fn.getTypeParameters().map((typeParameter) => typeParameter.getType().compilerType),
    );
    const properties = propsProperties(type, typeNode);
    if (type.isAny() && properties.length === 0) {
      const names =
        nameNode !== undefined && Node.isObjectBindingPattern(nameNode)
          ? [...defaults.keys()]
          : [parameter?.getName() ?? 'props'];
      for (const name of names) hidden.push({ prop: name, reason: REASONS.propsUnresolved });
    }
    for (const property of properties) {
      const name = property.getName();
      if (SKIPPED_PROPS.has(name)) continue;
      if (name === 'className') {
        hasClassName = true;
        continue;
      }
      const result = classifyProp(
        name,
        property.getTypeAtLocation(location),
        propertyTypeNode(property),
        { typeParameters },
      );
      if ('hidden' in result) {
        hidden.push({ prop: name, reason: result.hidden });
      } else if (name === 'children' && result.spec.type === 'slot') {
        canHaveChildren = true;
      } else {
        const spec = withDefault(result.spec, defaults.get(name));
        const required = !property.isOptional() && !initialized.has(name);
        props[name] = required ? requiredDefault(spec, name) : spec;
      }
    }
  }

  const manifest: ComponentManifest = {
    name: found.name,
    category,
    importPath,
    ...(found.exportName === undefined ? {} : { exportName: found.exportName }),
    props,
    style: { target: hasClassName ? 'className' : 'wrapper' },
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren,
  };
  return { manifest, hidden };
}
