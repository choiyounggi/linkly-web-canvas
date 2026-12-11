import {
  isVariantValue,
  resolveInstance,
  variantStyleOf,
  type CanvasDocument,
  type CanvasNode,
  type ComponentDef,
  type Layout,
  type NodeId,
  type Style,
} from '@linkly/ir';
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

/** The parent's layouts a child's CSS depends on. */
interface ParentLayouts {
  parentLayout: Layout | undefined;
  parentResponsiveLayout: CanvasNode['responsiveLayout'];
}

interface Entry extends ParentLayouts {
  node: CanvasNode;
  tokens: CanvasDocument['tokens'];
  css: string;
  error: NodeError | undefined;
}

const isNameCollision = (entry: NodeError | undefined): boolean =>
  entry?.error instanceof StyleError && entry.error.code === 'TOKEN_NAME_COLLISION';

export const nodeClassName = (id: NodeId): string => `lc-${id}`;

/** What @linkly/style accepts as a class name. */
const CLASS_NAME = /^-?[_a-zA-Z][_a-zA-Z0-9-]*$/;

/** Rules for a local instance's overridden styles; recompiled when any of `deps` changes. */
interface OverrideEntry {
  deps: readonly unknown[];
  css: string;
  error: NodeError | undefined;
}

const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((dep, i) => dep === b[i]);

/**
 * Ids of the component nodes whose style `instance` may change, once each:
 * those it overrides a style of, in `def.props` order, then those with
 * variant styles (`styled`, every instance gets them: a default can apply).
 */
function styleTargets(
  def: ComponentDef,
  instance: CanvasNode,
  styled: readonly NodeId[],
): NodeId[] {
  const out: NodeId[] = [];
  for (const { name, target } of def.props) {
    if (!target.field.startsWith('style.') || !Object.hasOwn(instance.props, name)) continue;
    if (!out.includes(target.node)) out.push(target.node);
  }
  for (const id of styled) if (!out.includes(id)) out.push(id);
  return out;
}

/** Ids of the nodes in `def`'s tree that have variant styles, in tree order; none without axes. */
function variantStyled(doc: CanvasDocument, def: ComponentDef): NodeId[] {
  if (def.variants === undefined || def.variants.length === 0) return [];
  const out: NodeId[] = [];
  const seen = new Set<NodeId>();
  const stack = [def.root];
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = lookup(doc.nodes, id);
    if (node === undefined || seen.has(id)) continue;
    seen.add(id);
    if (node.variantStyles !== undefined) out.push(id);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as NodeId);
  }
  return out;
}

/**
 * Puts `scope` (`.lc-<instance>`) in front of every `.cls` in the selector
 * lines of `css`. Declaration values cannot hold `{` (@linkly/style refuses
 * them), so a line ending in `{` is a selector or an at-rule.
 */
function scoped(css: string, cls: string, scope: string): string {
  return css
    .split('\n')
    .map((line) =>
      line.endsWith('{') && !line.trimStart().startsWith('@')
        ? line.split(`.${cls}`).join(`${scope} .${cls}`)
        : line,
    )
    .join('\n');
}

/**
 * `own`'s rules (base, states, breakpoints) compiled with `style` in place of
 * its base style, under its own class: placed after its own rules (or scoped
 * by an instance) they win over them one for one.
 */
const compileWithStyle = (doc: CanvasDocument, own: CanvasNode, style: Style): string =>
  compileNodeCss({ ...doc, nodes: { ...doc.nodes, [own.id]: { ...own, style } } }, own.id, {
    className: nodeClassName(own.id),
    forceStateAttribute: true,
  });

/**
 * `.lc-<instance> .lc-<node>` rules for each component node whose style the
 * instance changes (overrides, or the variant styles of its chosen options):
 * the node's rules compiled with the resolved style (compileWithStyle), so
 * within the instance they win over the node's own rules one for one. A
 * target whose resolved style is its own style gets no rule.
 */
function compileOverrides(doc: CanvasDocument, instance: CanvasNode, targets: NodeId[]): string {
  const scope = nodeClassName(instance.id);
  if (!CLASS_NAME.test(scope)) {
    throw new StyleError(
      'INVALID_CLASS_NAME',
      `${JSON.stringify(scope)} is not a valid CSS class name`,
    );
  }
  const resolved = resolveInstance(doc, instance.id);
  const out: string[] = [];
  for (const id of targets) {
    const own = lookup(doc.nodes, id);
    const style = lookup(resolved.nodes, id)?.style;
    if (own === undefined || style === undefined || style === own.style) continue;
    const css = compileWithStyle(doc, own, style);
    if (css !== '') out.push(scoped(css, nodeClassName(id), `.${scope}`));
  }
  return out.join('\n');
}

/** Axis name → option: the variant a component original is previewed in. */
export type VariantChoice = Readonly<Record<string, string>>;

/** Rules for one node of a previewed original; recompiled when any of `deps` changes. */
type PreviewEntry = OverrideEntry;

/**
 * The option `choice` gives each of `def`'s axes, in axis order: its value
 * when it is one of the axis's options, else the default, as resolveInstance
 * does for an instance's values.
 */
const choiceOf = (def: ComponentDef, choice: VariantChoice): Map<string, string> =>
  new Map(
    (def.variants ?? []).map((axis) => {
      const value = Object.hasOwn(choice, axis.name) ? choice[axis.name] : undefined;
      return [axis.name, isVariantValue(axis, value) ? value : axis.default];
    }),
  );

/** The component whose original `rootId` is, if any. */
const componentAt = (doc: CanvasDocument, rootId: NodeId): ComponentDef | undefined =>
  Object.values(doc.components).find((def) => def.root === rootId);

/**
 * Builds the canvas stylesheet: BASE_CSS, extra CSS, token variables, then
 * each node reachable from the root in tree order (a local instance's
 * component subtree right after the instance), then the override rules of
 * each local instance reached (an error there is the instance's), then, when
 * `preview` is given and `rootId` is a component's root, the rules of that
 * original's variant-styled nodes in the previewed options (an error there is
 * the node's; reused while the node, its parent's layout, the component, the
 * tokens and the options are the same). A node's
 * CSS is reused while its node object, its parent's layout and
 * responsiveLayout objects and the tokens object are the same; an instance's overrides while it (its values),
 * its component (its axes) and the targets' entries (their variant styles)
 * are; entries for nodes no longer
 * reached are dropped. When two token
 * names collide, no node CSS is compiled at all and only that token error is
 * returned, since every node would fail with it.
 */
export function createCssCache() {
  let entries = new Map<NodeId, Entry>();
  let overrides = new Map<NodeId, OverrideEntry>();
  let previews = new Map<NodeId, PreviewEntry>();
  let tokenEntry: { tokens: CanvasDocument['tokens']; css: string; error: NodeError | undefined };

  const compileTokens = (tokens: CanvasDocument['tokens']) => {
    try {
      return { tokens, css: tokensToCss(tokens), error: undefined };
    } catch (error) {
      return { tokens, css: '', error: { nodeId: null, error } };
    }
  };

  const compileNode = (doc: CanvasDocument, node: CanvasNode, parent: ParentLayouts): Entry => {
    const base = { node, ...parent, tokens: doc.tokens };
    try {
      const css = compileNodeCss(doc, node.id, {
        className: nodeClassName(node.id),
        forceStateAttribute: true,
      });
      return { ...base, css, error: undefined };
    } catch (error) {
      return { ...base, css: '', error: { nodeId: node.id, error } };
    }
  };

  return {
    build(
      doc: CanvasDocument,
      rootId: NodeId,
      extraCss: string,
      preview: VariantChoice | null = null,
    ): CssBuild {
      if (tokenEntry === undefined || tokenEntry.tokens !== doc.tokens) {
        tokenEntry = compileTokens(doc.tokens);
      }
      const errors: NodeError[] = tokenEntry.error ? [tokenEntry.error] : [];
      const parts = [BASE_CSS, extraCss, tokenEntry.css];
      // compileNodeCss would throw the same collision for every node.
      if (isNameCollision(tokenEntry.error)) {
        entries = new Map();
        overrides = new Map();
        previews = new Map();
        return { css: parts.filter((part) => part !== '').join('\n'), errors };
      }

      const next = new Map<NodeId, Entry>();
      const instances: { node: CanvasNode; def: ComponentDef }[] = [];
      const noParent: ParentLayouts = {
        parentLayout: undefined,
        parentResponsiveLayout: undefined,
      };
      const stack: { id: NodeId; parent: ParentLayouts }[] = [{ id: rootId, parent: noParent }];
      while (stack.length > 0) {
        const { id, parent } = stack.pop() as (typeof stack)[number];
        // Seen once already: a shared component subtree or a broken document.
        if (next.has(id)) continue;
        const node = lookup(doc.nodes, id);
        if (node === undefined) continue;
        let entry = entries.get(id);
        if (
          entry === undefined ||
          entry.node !== node ||
          entry.parentLayout !== parent.parentLayout ||
          entry.parentResponsiveLayout !== parent.parentResponsiveLayout ||
          entry.tokens !== doc.tokens
        ) {
          entry = compileNode(doc, node, parent);
        }
        next.set(id, entry);
        if (entry.error) errors.push(entry.error);
        else parts.push(entry.css);

        const childParent: ParentLayouts = {
          parentLayout: node.layout,
          parentResponsiveLayout: node.responsiveLayout,
        };
        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push({ id: node.children[i] as NodeId, parent: childParent });
        }
        const ref = node.kind === 'instance' ? node.component : undefined;
        if (ref?.source === 'local') {
          const def = lookup(doc.components, ref.id);
          // A component root has no parent in the document, whatever renders it.
          if (def !== undefined) {
            stack.push({ id: def.root, parent: noParent });
            instances.push({ node, def });
          }
        }
      }
      entries = next;

      // After every node rule, so an override wins over its node's rules of equal specificity.
      const nextOverrides = new Map<NodeId, OverrideEntry>();
      const styledByComponent = new Map<string, NodeId[]>();
      for (const { node, def } of instances) {
        let styled = styledByComponent.get(def.id);
        if (styled === undefined) {
          styled = variantStyled(doc, def);
          styledByComponent.set(def.id, styled);
        }
        const targets = styleTargets(def, node, styled);
        if (targets.length === 0) continue;
        const deps = [
          node,
          def,
          doc.tokens,
          ...targets.flatMap((id) => [
            next.get(id)?.node,
            next.get(id)?.parentLayout,
            next.get(id)?.parentResponsiveLayout,
          ]),
        ];
        let entry = overrides.get(node.id);
        if (entry === undefined || !sameDeps(entry.deps, deps)) {
          try {
            entry = { deps, css: compileOverrides(doc, node, targets), error: undefined };
          } catch (error) {
            entry = { deps, css: '', error: { nodeId: node.id, error } };
          }
        }
        nextOverrides.set(node.id, entry);
        if (entry.error) errors.push(entry.error);
        else parts.push(entry.css);
      }
      overrides = nextOverrides;

      // Last, so a previewed node's rules win over its own of equal specificity.
      const nextPreviews = new Map<NodeId, PreviewEntry>();
      const def = preview === null ? undefined : componentAt(doc, rootId);
      if (preview !== null && def !== undefined) {
        const chosen = choiceOf(def, preview);
        for (const id of variantStyled(doc, def)) {
          const own = next.get(id)?.node;
          if (own === undefined) continue;
          const deps = [
            own,
            next.get(id)?.parentLayout,
            next.get(id)?.parentResponsiveLayout,
            def,
            doc.tokens,
            ...chosen.values(),
          ];
          let entry = previews.get(id);
          if (entry === undefined || !sameDeps(entry.deps, deps)) {
            try {
              const style = variantStyleOf(
                own,
                def.variants ?? [],
                (axis) => chosen.get(axis.name) ?? axis.default,
              );
              entry = {
                deps,
                css: style === own.style ? '' : compileWithStyle(doc, own, style),
                error: undefined,
              };
            } catch (error) {
              entry = { deps, css: '', error: { nodeId: id, error } };
            }
          }
          nextPreviews.set(id, entry);
          if (entry.error) errors.push(entry.error);
          else parts.push(entry.css);
        }
      }
      previews = nextPreviews;
      return { css: parts.filter((part) => part !== '').join('\n'), errors };
    },
  };
}

export type CssCache = ReturnType<typeof createCssCache>;
