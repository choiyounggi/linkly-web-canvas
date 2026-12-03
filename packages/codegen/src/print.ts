import * as estree from 'prettier/plugins/estree';
import * as typescript from 'prettier/plugins/typescript';
import { format } from 'prettier/standalone';
import ts from 'typescript';

// `neverAsciiEscape` is a printer option TypeScript does not list in its
// public types; without it Hangul in string literals comes out as \uXXXX.
// A unit test fails if a TypeScript upgrade stops honouring it.
const PRINTER_OPTIONS = { newLine: ts.NewLineKind.LineFeed, neverAsciiEscape: true };
const printer = ts.createPrinter(PRINTER_OPTIONS);
const EMPTY_TSX = ts.createSourceFile(
  'view.tsx',
  '',
  ts.ScriptTarget.Latest,
  false,
  ts.ScriptKind.TSX,
);

/** One node as code, e.g. a type node to compare two types by text. */
export const printNode = (node: ts.Node): string =>
  printer.printNode(ts.EmitHint.Unspecified, node, EMPTY_TSX);

/** Each group's statements on consecutive lines, a blank line between groups. */
export function printStatements(groups: readonly (readonly ts.Statement[])[]): string {
  return groups
    .map((group) =>
      group
        .map((statement) => printer.printNode(ts.EmitHint.Unspecified, statement, EMPTY_TSX))
        .join('\n'),
    )
    .join('\n\n');
}

/** Prettier with the repository's settings. Browser-safe: standalone build and plugins only. */
export function formatTsx(source: string, filepath: string): Promise<string> {
  return format(source, {
    parser: 'typescript',
    filepath,
    plugins: [estree, typescript],
    printWidth: 100,
    singleQuote: true,
  });
}
