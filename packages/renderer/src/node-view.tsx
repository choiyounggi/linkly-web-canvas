import {
  resolveInstance,
  type CanvasDocument,
  type CanvasNode,
  type ComponentDef,
  type InteractionState,
  type NodeId,
} from '@linkly/ir';
import {
  Component,
  createElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ElementType,
  type ReactNode,
} from 'react';
import {
  BindingContext,
  ForcedStateContext,
  InstanceScopeContext,
  LocalStackContext,
  useRenderer,
  type InstanceScope,
} from './context';
import { nodeClassName } from './css';
import { isVoidTag, safeTag } from './tags';
import { lookup, resolveValue } from './values';

/** Test hook: called on every NodeView render. Not part of the public API. */
export const renderProbe: { onNodeRender: ((id: NodeId) => void) | null } = {
  onNodeRender: null,
};

const ERROR_TEXT_LIMIT = 120;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface RootAttrs {
  className: string;
  'data-lc-id'?: NodeId;
  'data-lc-force'?: InteractionState;
}

/**
 * `data-lc-id` and `lc-<id>` on the outermost element of every node, plus
 * `data-lc-force` on the node whose state the canvas previews; inside a local
 * instance only `lc-<id>`, so hit tests and rects see the instance.
 */
const rootAttrs = (
  id: NodeId,
  insideInstance: boolean,
  force: InteractionState | null,
): RootAttrs => {
  if (insideInstance) return { className: nodeClassName(id) };
  const attrs: RootAttrs = { 'data-lc-id': id, className: nodeClassName(id) };
  if (force !== null) attrs['data-lc-force'] = force;
  return attrs;
};

function useRootAttrs(id: NodeId): RootAttrs {
  const insideInstance = useContext(InstanceScopeContext) !== null;
  const forced = useContext(ForcedStateContext);
  const getForce = (): InteractionState | null => {
    const value = forced.get();
    return value !== null && value.id === id ? value.state : null;
  };
  const force = useSyncExternalStore(forced.subscribe, getForce, getForce);
  return rootAttrs(id, insideInstance, force);
}

const childViews = (node: CanvasNode): ReactNode[] =>
  node.children.map((id) => <NodeView key={id} id={id} />);

interface BoundaryProps {
  node: CanvasNode;
  report(nodeId: NodeId, error: unknown): void;
  children: ReactNode;
}

interface BoundaryState {
  node: CanvasNode;
  failed: boolean;
  error: unknown;
}

/**
 * The error box. Its node tries again when the registry changes or the
 * document's tokens object is replaced, since either can fix what threw.
 */
function ErrorBox({ id, error, retry }: { id: NodeId; error: unknown; retry(): void }) {
  const { subscribe, getDocument, subscribeRegistry } = useRenderer();
  const attrs = useRootAttrs(id);
  // The tokens the node failed with.
  const [tokens] = useState(() => getDocument().tokens);
  useEffect(() => {
    const retryIfTokensChanged = () => {
      if (getDocument().tokens !== tokens) retry();
    };
    const stopDocument = subscribe(retryIfTokensChanged);
    const stopRegistry = subscribeRegistry(retry);
    // A change between this box's render and this effect.
    retryIfTokensChanged();
    return () => {
      stopDocument();
      stopRegistry();
    };
  }, [subscribe, getDocument, subscribeRegistry, tokens, retry]);
  return (
    <div data-lc-error="" {...attrs}>
      렌더 오류: {errorMessage(error).slice(0, ERROR_TEXT_LIMIT)}
    </div>
  );
}

/**
 * Swaps a node that throws for an error box. A new node object, a registry
 * change or a new tokens object tries again.
 */
class NodeBoundary extends Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { node: props.node, failed: false, error: undefined };
  }

  private readonly retry = (): void => {
    this.setState({ failed: false, error: undefined });
  };

  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.node === state.node ? null : { node: props.node, failed: false, error: undefined };
  }

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown): void {
    this.props.report(this.props.node.id, error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <ErrorBox id={this.props.node.id} error={this.state.error} retry={this.retry} />;
  }
}

function Missing({ id, label }: { id: NodeId; label: string }) {
  return (
    <div data-lc-missing="" {...useRootAttrs(id)}>
      없는 컴포넌트: {label}
    </div>
  );
}

/** A value that changes whenever defaultValue or defaultChecked does. */
function remountKey(props: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(props, 'defaultValue') && !Object.hasOwn(props, 'defaultChecked')) {
    return undefined;
  }
  const values = [props['defaultValue'], props['defaultChecked']];
  try {
    return JSON.stringify(values);
  } catch {
    // BigInt or a cycle: still distinct for distinct primitive values.
    return values.map(String).join('\u0000');
  }
}

function PackInstance({ node, pack, name }: { node: CanvasNode; pack: string; name: string }) {
  const { registry, subscribeRegistry, subscribe, getDocument } = useRenderer();
  const resolveBinding = useContext(BindingContext);
  const attrs = useRootAttrs(node.id);
  const getEntry = () => registry.get({ pack, name });
  const entry = useSyncExternalStore(subscribeRegistry, getEntry, getEntry);
  const getTokens = () => getDocument().tokens;
  const tokens = useSyncExternalStore(subscribe, getTokens, getTokens);

  if (entry === undefined) return <Missing id={node.id} label={`${pack}/${name}`} />;
  const { manifest } = entry;
  const props: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(manifest.props)) {
    // Event props and node.events are not wired up on the canvas.
    if (spec.type === 'event' || !Object.hasOwn(node.props, key)) continue;
    props[key] = resolveValue(node.props[key], tokens, resolveBinding, spec.type === 'data');
  }
  const key = remountKey(props);
  const wrapped = manifest.style.target !== 'className';
  if (!wrapped) Object.assign(props, attrs);
  if (manifest.canHaveChildren && node.children.length > 0) props['children'] = childViews(node);
  const element = createElement(entry.component as ElementType, { ...props, key });
  return wrapped ? <div {...attrs}>{element}</div> : element;
}

/** `src` and `alt` resolved like pack props; anything but a string becomes ''. */
function ImageNode({ node }: { node: CanvasNode }) {
  const { subscribe, getDocument } = useRenderer();
  const resolveBinding = useContext(BindingContext);
  const attrs = useRootAttrs(node.id);
  const getTokens = () => getDocument().tokens;
  const tokens = useSyncExternalStore(subscribe, getTokens, getTokens);
  const text = (key: string): string => {
    if (!Object.hasOwn(node.props, key)) return '';
    const value = resolveValue(node.props[key], tokens, resolveBinding, false);
    return typeof value === 'string' ? value : '';
  };
  const src = text('src');
  // React drops an empty src (with a warning), so leave it out instead.
  return <img {...attrs} src={src === '' ? undefined : src} alt={text('alt')} />;
}

/** The component nodes that carry a value an instance with `props` overrides. */
function overriddenNodes(def: ComponentDef, props: CanvasNode['props']): Set<NodeId> {
  const out = new Set<NodeId>();
  for (const { name, target } of def.props) {
    if (Object.hasOwn(props, name)) out.add(target.node);
  }
  return out;
}

/**
 * The component tree in place, inside a div carrying the instance's id and
 * style. Inner nodes take the instance's overrides (resolveInstance) and have
 * no `data-lc-id`; a new component object or new instance props redraw them.
 */
function LocalInstance({ node, componentId }: { node: CanvasNode; componentId: string }) {
  const { subscribe, getDocument } = useRenderer();
  const stack = useContext(LocalStackContext);
  const attrs = useRootAttrs(node.id);
  const getDef = () => lookup(getDocument().components, componentId);
  const def = useSyncExternalStore(subscribe, getDef, getDef);
  const inner = useMemo(() => [...stack, componentId], [stack, componentId]);
  const { id, props } = node;
  const scope = useMemo<InstanceScope | null>(
    () => (def === undefined ? null : { instanceId: id, overridden: overriddenNodes(def, props) }),
    [def, id, props],
  );
  if (stack.includes(componentId)) {
    throw new Error(`local component ${componentId} contains itself`);
  }
  if (def === undefined) return <Missing id={node.id} label={`local/${componentId}`} />;
  return (
    <div {...attrs}>
      <LocalStackContext.Provider value={inner}>
        <InstanceScopeContext.Provider value={scope}>
          <NodeView id={def.root} />
        </InstanceScopeContext.Provider>
      </LocalStackContext.Provider>
    </div>
  );
}

/**
 * `node` with the overrides of the instance around it, or `node` itself when
 * it carries none. A document that no longer has the instance (a render
 * racing its removal) also gives `node`: the instance unmounts right after.
 */
function withOverrides(
  node: CanvasNode | undefined,
  scope: InstanceScope | null,
  getDocument: () => CanvasDocument,
): CanvasNode | undefined {
  if (node === undefined || scope === null || !scope.overridden.has(node.id)) return node;
  try {
    return lookup(resolveInstance(getDocument(), scope.instanceId).nodes, node.id) ?? node;
  } catch {
    return node;
  }
}

function NodeBody({ node }: { node: CanvasNode }): ReactNode {
  const attrs = useRootAttrs(node.id);
  switch (node.kind) {
    case 'frame':
    case 'element': {
      const tag = safeTag(node.tag ?? 'div');
      return isVoidTag(tag)
        ? createElement(tag, attrs)
        : createElement(tag, attrs, childViews(node));
    }
    case 'text': {
      const tag = safeTag(node.tag ?? 'p');
      return isVoidTag(tag)
        ? createElement(tag, attrs)
        : createElement(tag, attrs, node.text ?? '');
    }
    case 'image':
      return <ImageNode node={node} />;
    case 'code-island':
      return (
        <div {...attrs} data-lc-placeholder="code-island">
          코드 영역
        </div>
      );
    case 'instance': {
      const ref = node.component;
      if (ref === undefined) throw new Error(`instance ${node.id} has no component`);
      return ref.source === 'pack' ? (
        <PackInstance node={node} pack={ref.pack} name={ref.name} />
      ) : (
        <LocalInstance node={node} componentId={ref.id} />
      );
    }
    default:
      throw new Error(`unknown node kind ${JSON.stringify((node as { kind: unknown }).kind)}`);
  }
}

/**
 * One node. Subscribes to `nodes[id]` only and is memoised on `id`, so it
 * re-renders only when its own node object changes.
 */
export const NodeView = memo(function NodeView({ id }: { id: NodeId }) {
  const { subscribe, getDocument, report } = useRenderer();
  const scope = useContext(InstanceScopeContext);
  const getNode = () => lookup(getDocument().nodes, id);
  const own = useSyncExternalStore(subscribe, getNode, getNode);
  const node = useMemo(() => withOverrides(own, scope, getDocument), [own, scope, getDocument]);
  renderProbe.onNodeRender?.(id);
  const missing = node === undefined;
  // The id last reported missing, so StrictMode's second effect run stays quiet.
  const reportedMissing = useRef<NodeId | null>(null);
  useEffect(() => {
    if (!missing) {
      reportedMissing.current = null;
      return;
    }
    if (reportedMissing.current === id) return;
    reportedMissing.current = id;
    report(id, new Error(`node ${id} does not exist`));
  }, [missing, id, report]);

  if (node === undefined || node.meta?.hidden === true) return null;
  return (
    <NodeBoundary node={node} report={report}>
      <NodeBody node={node} />
    </NodeBoundary>
  );
});
