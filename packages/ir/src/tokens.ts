// Design token names and where tokens are used. The style package builds its
// CSS variable names from the same rules, so a name the ops accept always
// becomes a CSS variable.
import { walk } from './components';
import { lookup, nodeTokenRefs } from './document';
import type { CanvasDocument, CanvasNode, NodeId } from './types';

export const TOKEN_NAME_MAX = 64;

/** Lowercase letters and digits in parts joined by single dots or dashes: `color.primary-hover`. */
const TOKEN_NAME = /^[a-z0-9]+([.-][a-z0-9]+)*$/;

/** A name a token may have: TOKEN_NAME's shape and at most TOKEN_NAME_MAX characters. */
export const isValidTokenName = (name: string): boolean =>
  name.length <= TOKEN_NAME_MAX && TOKEN_NAME.test(name);

/** The CSS variable a token becomes: 'color.primary' → '--color-primary'. No check; see isValidTokenName. */
export const tokenVarName = (name: string): string => `--${name.replaceAll('.', '-')}`;

/**
 * The token other than `except` whose CSS variable is the same as `name`'s
 * ('a.b' and 'a-b' are both --a-b), or undefined when there is none.
 */
export function tokenNameClash(
  tokens: CanvasDocument['tokens'],
  name: string,
  except?: string,
): string | undefined {
  const varName = tokenVarName(name);
  return Object.keys(tokens).find(
    (other) => other !== except && other !== name && tokenVarName(other) === varName,
  );
}

/** The page or component original a node belongs to. */
export interface TokenUsageOwner {
  kind: 'page' | 'component';
  id: string;
  name: string;
}

export interface DescribedTokenUsage {
  nodeId: NodeId;
  /** Path inside the node, e.g. ['states', 'hover', 'background']. */
  path: string[];
  owner: TokenUsageOwner;
}

/**
 * Where token `name` is referenced, with the page or component original
 * each node belongs to: pages first, then components (each in document key
 * order), each tree in pre-order. Nodes no page or component reaches are left
 * out (a document that passes validateDocument has none).
 */
export function describeTokenUsages(doc: CanvasDocument, name: string): DescribedTokenUsage[] {
  const out: DescribedTokenUsage[] = [];
  for (const { node, owner } of ownedNodes(doc)) {
    for (const ref of nodeTokenRefs(node)) {
      if (ref.name === name) out.push({ nodeId: node.id, path: ref.path, owner });
    }
  }
  return out;
}

/**
 * How many places reference each token, in one pass over the document: the
 * same places describeTokenUsages lists, so a count always equals the length
 * of that list. A token nobody uses is not in the map; a name the document has
 * no token for (a dangling reference) is.
 */
export function tokenUsageCounts(doc: CanvasDocument): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { node } of ownedNodes(doc)) {
    for (const ref of nodeTokenRefs(node)) counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1);
  }
  return counts;
}

/** Every node a page or component original reaches, with its owner: pages first, each tree in pre-order. */
function* ownedNodes(doc: CanvasDocument): Generator<{ node: CanvasNode; owner: TokenUsageOwner }> {
  const trees: { root: NodeId; owner: TokenUsageOwner }[] = [
    ...Object.values(doc.pages).map((page) => ({
      root: page.root,
      owner: { kind: 'page' as const, id: page.id, name: page.name },
    })),
    ...Object.values(doc.components).map((component) => ({
      root: component.root,
      owner: { kind: 'component' as const, id: component.id, name: component.name },
    })),
  ];
  for (const { root, owner } of trees) {
    if (lookup(doc.nodes, root) === undefined) continue;
    for (const node of walk(doc.nodes, root)) yield { node, owner };
  }
}
