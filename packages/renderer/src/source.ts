import type { CanvasDocument } from '@linkly/ir';

/**
 * Where the renderer reads the document from. An editor store and the canvas
 * runtime's message receiver can both be wrapped in this shape.
 */
export interface DocumentSource {
  getSnapshot(): CanvasDocument;
  /** `listener` runs after every change; the returned function stops it. */
  subscribe(listener: () => void): () => void;
}

/** A DocumentSource whose document is replaced by hand (tests, simple hosts). */
export interface WritableDocumentSource extends DocumentSource {
  /** Replaces the document and notifies subscribers; the same object again is a no-op. */
  setDocument(doc: CanvasDocument): void;
}

export function createDocumentSource(initial: CanvasDocument): WritableDocumentSource {
  let current = initial;
  // One token per subscribe call, so the same function can be subscribed twice.
  const listeners = new Map<object, () => void>();
  return {
    getSnapshot: () => current,
    subscribe(listener) {
      const token = {};
      listeners.set(token, listener);
      return () => {
        listeners.delete(token);
      };
    },
    setDocument(doc) {
      if (doc === current) return;
      current = doc;
      // Every listener runs even if one throws; the first error is rethrown after.
      const errors: unknown[] = [];
      for (const listener of [...listeners.values()]) {
        try {
          listener();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) throw errors[0];
    },
  };
}
