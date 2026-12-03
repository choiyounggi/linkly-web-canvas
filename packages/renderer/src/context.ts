import type { CanvasDocument, NodeId } from '@linkly/ir';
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

export function useRenderer(): RendererContextValue {
  const value = useContext(RendererContext);
  if (value === null) throw new Error('NodeView must be rendered inside CanvasRenderer');
  return value;
}
