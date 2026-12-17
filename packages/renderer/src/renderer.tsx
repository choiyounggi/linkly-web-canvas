import type { NodeId } from '@linkly/ir';
import type { Registry } from '@linkly/registry';
import {
  Component,
  createElement,
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ElementType,
  type ReactNode,
} from 'react';
import {
  BindingContext,
  createForcedStateStore,
  ForcedStateContext,
  RendererContext,
  useRenderer,
  type ForcedState,
} from './context';
import { createCssCache, type NodeError, type VariantChoice } from './css';
import { NodeView } from './node-view';
import type { DocumentSource } from './source';
import type { ResolveBinding } from './values';

/** A pack Provider drawn around the canvas, with the props it gets (theme included). */
export interface CanvasProvider {
  component: ElementType;
  props: Record<string, unknown>;
}

export interface CanvasRendererProps {
  source: DocumentSource;
  registry: Registry;
  /** The node to draw, usually a page root. */
  rootId: NodeId;
  /** Pack base CSS, placed after BASE_CSS and before the token variables. */
  extraCss?: string;
  /** Value of a `{ bind }` prop. Default: always undefined. */
  resolveBinding?: ResolveBinding;
  /** A node that threw, failed to compile its CSS, or does not exist (nodeId null: tokens). */
  onNodeError?: (error: NodeError) => void;
  /**
   * Draws this node as if in this state (`data-lc-force` on its element).
   * Ignored while the node is not drawn or sits inside a local instance.
   */
  forcedState?: ForcedState | null;
  /**
   * When `rootId` is a local component's root: draws that original with these
   * options (an axis left out, or given an option it lacks, uses its default),
   * as an instance choosing them looks. null: its base style.
   */
  variantPreview?: VariantChoice | null;
  /** Wrapped around everything drawn, the first outermost. Default: none. */
  providers?: readonly CanvasProvider[];
}

const noBinding: ResolveBinding = () => undefined;
const noProviders: readonly CanvasProvider[] = [];

/** `content` inside every provider, `providers[0]` outermost. */
const wrapInProviders = (providers: readonly CanvasProvider[], content: ReactNode): ReactNode =>
  providers.reduceRight<ReactNode>(
    (inner, { component, props }) => createElement(component, props, inner),
    content,
  );

interface ProvidersBoundaryProps {
  providers: readonly CanvasProvider[];
  content: ReactNode;
  report: (nodeId: null, error: unknown) => void;
}

/**
 * A pack Provider that throws would take the whole canvas down: draws the
 * content without providers instead (and reports it) until the providers change.
 */
class ProvidersBoundary extends Component<
  ProvidersBoundaryProps,
  { providers: readonly CanvasProvider[]; failed: boolean }
> {
  constructor(props: ProvidersBoundaryProps) {
    super(props);
    this.state = { providers: props.providers, failed: false };
  }

  static getDerivedStateFromProps(
    props: ProvidersBoundaryProps,
    state: { providers: readonly CanvasProvider[] },
  ) {
    return props.providers === state.providers
      ? null
      : { providers: props.providers, failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.report(null, error);
  }

  override render(): ReactNode {
    const { providers, content } = this.props;
    return this.state.failed ? content : wrapInProviders(providers, content);
  }
}

/** The single `<style>` for the canvas. Re-renders on every document change, not NodeViews. */
function StyleSheet({
  rootId,
  extraCss,
  preview,
}: {
  rootId: NodeId;
  extraCss: string;
  preview: VariantChoice | null;
}) {
  const { subscribe, getDocument, report } = useRenderer();
  const doc = useSyncExternalStore(subscribe, getDocument, getDocument);
  const [cache] = useState(createCssCache);
  const [reported] = useState(() => new WeakSet<NodeError>());
  const { css, errors } = useMemo(
    () => cache.build(doc, rootId, extraCss, preview),
    [cache, doc, rootId, extraCss, preview],
  );
  useEffect(() => {
    // A cached error keeps its object, so each failure is reported once.
    for (const entry of errors) {
      if (reported.has(entry)) continue;
      reported.add(entry);
      report(entry.nodeId, entry.error);
    }
  }, [errors, reported, report]);
  return <style data-lc-styles="">{css}</style>;
}

export function CanvasRenderer({
  source,
  registry,
  rootId,
  extraCss = '',
  resolveBinding = noBinding,
  onNodeError,
  forcedState = null,
  variantPreview = null,
  providers = noProviders,
}: CanvasRendererProps) {
  const [forced] = useState(() => createForcedStateStore(forcedState));
  // Re-renders only the nodes that gain or lose the attribute.
  useLayoutEffect(() => {
    forced.set(forcedState);
  }, [forced, forcedState]);
  const onNodeErrorRef = useRef(onNodeError);
  // Before any child's componentDidCatch or effect in the same commit reads it.
  useInsertionEffect(() => {
    onNodeErrorRef.current = onNodeError;
  });
  const report = useCallback((nodeId: NodeId | null, error: unknown) => {
    onNodeErrorRef.current?.({ nodeId, error });
  }, []);
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source]);
  const getDocument = useCallback(() => source.getSnapshot(), [source]);
  const subscribeRegistry = useCallback(
    (listener: () => void) => registry.subscribe(listener),
    [registry],
  );
  const context = useMemo(
    () => ({ subscribe, getDocument, registry, subscribeRegistry, report }),
    [subscribe, getDocument, registry, subscribeRegistry, report],
  );
  return (
    <RendererContext.Provider value={context}>
      <BindingContext.Provider value={resolveBinding}>
        <ForcedStateContext.Provider value={forced}>
          <StyleSheet rootId={rootId} extraCss={extraCss} preview={variantPreview} />
          {providers.length === 0 ? (
            <NodeView id={rootId} />
          ) : (
            <ProvidersBoundary
              providers={providers}
              content={<NodeView id={rootId} />}
              report={report}
            />
          )}
        </ForcedStateContext.Provider>
      </BindingContext.Provider>
    </RendererContext.Provider>
  );
}
