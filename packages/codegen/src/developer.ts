// The developer file `<Name>.tsx`: written once, then owned by the developer.
// It renders the view with an example value for each binding (the prop's
// default when it has one, as the canvas shows it; else an empty value) and an
// empty function for each handler, each marked TODO.
import type { NodeId } from '@linkly/ir';
import ts from 'typescript';
import { bindExample, type BindTree } from './bindings';
import { CodegenError } from './errors';
import { byCodeUnit } from './names';
import { printStatements } from './print';

const f = ts.factory;

const todo = <T extends ts.Node>(node: T, text: string): T =>
  ts.addSyntheticLeadingComment(
    node,
    ts.SyntaxKind.SingleLineCommentTrivia,
    ` TODO: ${text}`,
    true,
  );

const constStatement = (
  name: string,
  type: ts.TypeNode | undefined,
  value: ts.Expression,
): ts.VariableStatement =>
  f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [f.createVariableDeclaration(name, undefined, type, value)],
      ts.NodeFlags.Const,
    ),
  );

/** `() => { // TODO: <handler> 처리 }` */
const emptyHandler = (handler: string): ts.ArrowFunction =>
  f.createArrowFunction(
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    f.createBlock(
      [todo(f.createNotEmittedStatement(f.createEmptyStatement()), `${handler} 처리`)],
      true,
    ),
  );

/**
 * The developer file's source, before formatting. Bindings get a `const`
 * typed `<Name>ViewProps['<name>']`; a binding or handler named like the
 * imported view or its props type would shadow it, so that throws
 * INVALID_BINDING on the node that first used the name.
 */
export function developerSource(
  name: string,
  binds: ReadonlyMap<string, BindTree>,
  handlers: ReadonlyMap<string, { nodeId: NodeId }>,
): string {
  const viewName = `${name}View`;
  const propsName = `${name}ViewProps`;
  const used = [
    ...[...binds].map(([prop, tree]) => [prop, tree.nodeId] as const),
    ...[...handlers].map(([prop, handler]) => [prop, handler.nodeId] as const),
  ];
  for (const [prop, nodeId] of used) {
    if (prop === viewName || prop === propsName) {
      throw new CodegenError(
        'INVALID_BINDING',
        `node ${nodeId} uses ${prop}, the name of the page's view, as a binding or handler`,
        nodeId,
      );
    }
  }
  const bindNames = [...binds.keys()].sort(byCodeUnit);
  const handlerNames = [...handlers.keys()].sort(byCodeUnit);

  const specifiers = [f.createImportSpecifier(false, undefined, f.createIdentifier(viewName))];
  if (bindNames.length > 0) {
    specifiers.push(f.createImportSpecifier(true, undefined, f.createIdentifier(propsName)));
  }
  const importView = f.createImportDeclaration(
    undefined,
    f.createImportClause(undefined, undefined, f.createNamedImports(specifiers)),
    f.createStringLiteral(`./${name}.view`),
  );

  const locals = [
    ...bindNames.map((bind) =>
      todo(
        constStatement(
          bind,
          f.createIndexedAccessTypeNode(
            f.createTypeReferenceNode(propsName),
            f.createLiteralTypeNode(f.createStringLiteral(bind)),
          ),
          bindExample(binds.get(bind) as BindTree),
        ),
        'API 연결',
      ),
    ),
    ...handlerNames.map((handler) => constStatement(handler, undefined, emptyHandler(handler))),
  ];
  const attributes = [...bindNames, ...handlerNames]
    .sort(byCodeUnit)
    .map((prop) =>
      f.createJsxAttribute(
        f.createIdentifier(prop),
        f.createJsxExpression(undefined, f.createIdentifier(prop)),
      ),
    );
  const component = f.createFunctionDeclaration(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    undefined,
    name,
    undefined,
    [],
    undefined,
    f.createBlock(
      [
        ...locals,
        f.createReturnStatement(
          f.createParenthesizedExpression(
            f.createJsxSelfClosingElement(
              f.createIdentifier(viewName),
              undefined,
              f.createJsxAttributes(attributes),
            ),
          ),
        ),
      ],
      true,
    ),
  );
  return printStatements([[importView], [component]]);
}
