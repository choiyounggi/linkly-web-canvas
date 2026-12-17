// Reads `linkly.components.ts` without running it: the default export must be
// an array literal of `defineComponent(<identifier>, <object literal>)` calls
// or object literals, made only of string, number, boolean, null, array and
// object literals.

import { type Expression, Node, type SourceFile, SyntaxKind } from 'ts-morph';

export interface ConfigEntry {
  /** 1-based position in the array, for messages. */
  index: number;
  /** `defineComponent`'s first argument, for messages only. */
  identifier: string | undefined;
  value: unknown;
}

export interface ConfigRead {
  entries: ConfigEntry[];
  problems: string[];
}

class NotLiteral extends Error {}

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

/** Own property, even for `__proto__`, so the manifest schema sees and refuses it. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

const notLiteral = (path: string): NotLiteral =>
  new NotLiteral(`${path}의 값이 리터럴이 아닙니다(문자열·숫자·불리언·null·배열·객체만 읽습니다)`);

// Arrays and objects nested deeper than this are refused (the entry itself is depth 0).
const MAX_DEPTH = 64;

function literalValue(expression: Expression, path: string, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    throw new NotLiteral(`${path || '(값)'}: ${MAX_DEPTH}단계보다 깊게 중첩되어 있습니다`);
  }
  const node = unwrap(expression);
  if (Node.isStringLiteral(node)) return node.getLiteralValue();
  if (Node.isNumericLiteral(node)) return node.getLiteralValue();
  if (Node.isTrueLiteral(node) || Node.isFalseLiteral(node)) return node.getLiteralValue();
  if (Node.isNullLiteral(node)) return null;
  if (
    Node.isPrefixUnaryExpression(node) &&
    node.getOperatorToken() === SyntaxKind.MinusToken &&
    Node.isNumericLiteral(node.getOperand())
  ) {
    return -Number(node.getOperand().getText());
  }
  if (Node.isArrayLiteralExpression(node)) {
    return node.getElements().map((element, index) => {
      if (Node.isSpreadElement(element) || Node.isOmittedExpression(element)) {
        throw notLiteral(`${path}[${index}]`);
      }
      return literalValue(element, `${path}[${index}]`, depth + 1);
    });
  }
  if (Node.isObjectLiteralExpression(node)) {
    const out: Record<string, unknown> = {};
    for (const property of node.getProperties()) {
      if (!Node.isPropertyAssignment(property)) throw notLiteral(path || '(객체)');
      const nameNode = property.getNameNode();
      let key: string;
      if (Node.isIdentifier(nameNode)) key = nameNode.getText();
      else if (Node.isStringLiteral(nameNode) || Node.isNumericLiteral(nameNode)) {
        key = String(nameNode.getLiteralValue());
      } else throw notLiteral(path || '(객체)');
      const childPath = path === '' ? key : `${path}.${key}`;
      const initializer = property.getInitializer();
      if (initializer === undefined) throw notLiteral(childPath);
      setOwn(out, key, literalValue(initializer, childPath, depth + 1));
    }
    return out;
  }
  throw notLiteral(path || '(값)');
}

/** The entries of a syntactically valid `linkly.components.ts`. */
export function readConfig(file: SourceFile): ConfigRead {
  const assignment = file.getExportAssignments().find((each) => !each.isExportEquals());
  const array = assignment === undefined ? undefined : unwrap(assignment.getExpression());
  if (array === undefined || !Node.isArrayLiteralExpression(array)) {
    return { entries: [], problems: ['default export가 배열 리터럴이 아닙니다'] };
  }
  const entries: ConfigEntry[] = [];
  const problems: string[] = [];
  array.getElements().forEach((element, position) => {
    const index = position + 1;
    let identifier: string | undefined;
    let object: Expression | undefined;
    const node = Node.isExpression(element) ? unwrap(element) : undefined;
    if (node !== undefined && Node.isObjectLiteralExpression(node)) {
      object = node;
    } else if (
      node !== undefined &&
      Node.isCallExpression(node) &&
      node.getExpression().getText() === 'defineComponent'
    ) {
      const [first, second, ...rest] = node.getArguments();
      if (
        first !== undefined &&
        Node.isIdentifier(first) &&
        second !== undefined &&
        Node.isObjectLiteralExpression(second) &&
        rest.length === 0
      ) {
        identifier = first.getText();
        object = second;
      }
    }
    if (object === undefined) {
      problems.push(
        `${index}번째 항목: defineComponent(식별자, 객체 리터럴) 또는 객체 리터럴이 아닙니다`,
      );
      return;
    }
    try {
      entries.push({ index, identifier, value: literalValue(object, '') });
    } catch (error) {
      const label =
        identifier === undefined ? `${index}번째 항목` : `${index}번째 항목(${identifier})`;
      const message =
        error instanceof NotLiteral ? error.message : `읽는 중 오류가 났습니다: ${String(error)}`;
      problems.push(`${label}: ${message}`);
    }
  });
  return { entries, problems };
}
