import type { CanvasDocument, CanvasNode, Layout, NodeId } from '@linkly/ir';
import { BASE_CSS, compileNodeCss, StyleError, tokensToCss } from '@linkly/style';
import { lookup } from './values';

/** A node that could not be drawn or styled; `nodeId` is null for the document tokens. */
export interface NodeError {
  nodeId: NodeId | null;
  error: unknown;
}

export interface CssBuild {
  css: string;
  /** Every current error. An error object is the same across builds until it is recomputed. */
  errors: NodeError[];
}

interface Entry {
  node: CanvasNode;
  parentLayout: Layout | undefined;
  tokens: CanvasDocument['tokens'];
  css: string;
  error: NodeError | undefined;
}

const isNameCollision = (entry: NodeError | undefined): boolean =>
  entry?.error instanceof StyleError && entry.error.code === 'TOKEN_NAME_COLLISION';

export const nodeClassName = (id: NodeId): string => `lc-${id}`;

/**
 * Builds the canvas stylesheet: BASE_CSS, extra CSS, token variables, then
 * each node reachable from the root in tree order (a local instance's
 * component subtree right after the instance). A node's CSS is reused while
 * its node object, its parent's layout object and the tokens object are the
 * same; entries for nodes no longer reached are dropped. When two token
 * names collide, no node CSS is compiled at all and only that token error is
 * returned, since every node would fail with it.
 */
export function createCssCache() {
  let entries = new Map<NodeId, Entry>();
  let tokenEntry: { tokens: CanvasDocument['tokens']; css: string; error: NodeError | undefined };

  const compileTokens = (tokens: CanvasDocument['tokens']) => {
    try {
      return { tokens, css: tokensToCss(tokens), error: undefined };
    } catch (error) {
      return { tokens, css: '', error: { nodeId: null, error } };
    }
  };

  const compileNode = (
    doc: CanvasDocument,
    node: CanvasNode,
    parentLayout: Layout | undefined,
  ): Entry => {
    const base = { node, parentLayout, tokens: doc.tokens };
    try {
      const css = compileNodeCss(doc, node.id, { className: nodeClassName(node.id) });
      return { ...base, css, error: undefined };
    } catch (error) {
      return { ...base, css: '', error: { nodeId: node.id, error } };
    }
  };

  return {
    build(doc: CanvasDocument, rootId: NodeId, extraCss: string): CssBuild {
      if (tokenEntry === undefined || tokenEntry.tokens !== doc.tokens) {
        tokenEntry = compileTokens(doc.tokens);
      }
      const errors: NodeError[] = tokenEntry.error ? [tokenEntry.error] : [];
      const parts = [BASE_CSS, extraCss, tokenEntry.css];
      // compileNodeCss would throw the same collision for every node.
      if (isNameCollision(tokenEntry.error)) {
        entries = new Map();
        return { css: parts.filter((part) => part !== '').join('\n'), errors };
      }

      const next = new Map<NodeId, Entry>();
      const stack: { id: NodeId; parentLayout: Layout | undefined }[] = [
        { id: rootId, parentLayout: undefined },
      ];
      while (stack.length > 0) {
        const { id, parentLayout } = stack.pop() as (typeof stack)[number];
        // Seen once already: a shared component subtree or a broken document.
        if (next.has(id)) continue;
        const node = lookup(doc.nodes, id);
        if (node === undefined) continue;
        let entry = entries.get(id);
        if (
          entry === undefined ||
          entry.node !== node ||
          entry.parentLayout !== parentLayout ||
          entry.tokens !== doc.tokens
        ) {
          entry = compileNode(doc, node, parentLayout);
        }
        next.set(id, entry);
        if (entry.error) errors.push(entry.error);
        else parts.push(entry.css);

        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push({ id: node.children[i] as NodeId, parentLayout: node.layout });
        }
        const ref = node.kind === 'instance' ? node.component : undefined;
        if (ref?.source === 'local') {
          const def = lookup(doc.components, ref.id);
          // A component root has no parent in the document, whatever renders it.
          if (def !== undefined) stack.push({ id: def.root, parentLayout: undefined });
        }
      }
      entries = next;
      return { css: parts.filter((part) => part !== '').join('\n'), errors };
    },
  };
}

export type CssCache = ReturnType<typeof createCssCache>;
