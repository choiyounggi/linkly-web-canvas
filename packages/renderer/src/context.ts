import type { CanvasDocument, InteractionState, NodeId } from '@linkly/ir';
import type { Registry } from '@linkly/registry';
import { createContext, useContext } from 'react';
import type { ResolveBinding } from './values';

export interface RendererContextValue {
  subscribe(listener: () => void): () => void;
  getDocument(): CanvasDocument;
  registry: Registry;
  subscribeRegistry(listener: () => void): () => void;
  report(nodeId: NodeId | null, error: unknown): void;
}

/** Stable while the source and registry are the same, so it never re-renders NodeViews. */
export const RendererContext = createContext<RendererContextValue | null>(null);

/** Read only by pack instances, so a new resolveBinding re-renders them and not NodeViews. */
export const BindingContext = createContext<ResolveBinding>(() => undefined);

/** Ids of the local components being drawn around this point, outermost first. */
export const LocalStackContext = createContext<readonly string[]>([]);

/** The innermost local instance drawn around this point, and the nodes it overrides. */
export interface InstanceScope {
  instanceId: NodeId;
  /** Component nodes that carry at least one of the instance's overridden values. */
  overridden: ReadonlySet<NodeId>;
}

/**
 * null on a page. Inside an instance, nodes are drawn without `data-lc-id`
 * (their ids are the component's, shared by every instance), so a click or a
 * rect inside lands on the instance itself.
 */
export const InstanceScopeContext = createContext<InstanceScope | null>(null);

/** A state the canvas shows on one node although the pointer cannot trigger it there. */
export interface ForcedState {
  id: NodeId;
  state: InteractionState;
}

/** The current forced state; a change re-renders only the nodes it leaves or reaches. */
export interface ForcedStateStore {
  subscribe(listener: () => void): () => void;
  get(): ForcedState | null;
  set(next: ForcedState | null): void;
}

export function createForcedStateStore(initial: ForcedState | null = null): ForcedStateStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => value,
    set(next) {
      if (next?.id === value?.id && next?.state === value?.state) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export const ForcedStateContext = createContext<ForcedStateStore>(createForcedStateStore());

export function useRenderer(): RendererContextValue {
  const value = useContext(RendererContext);
  if (value === null) throw new Error('NodeView must be rendered inside CanvasRenderer');
  return value;
}
