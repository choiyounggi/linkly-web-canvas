import { applyOps, OpError, type CanvasDocument, type NodeId } from '@linkly/ir';
import type { Registry } from '@linkly/registry';
import {
  CanvasRenderer,
  createDocumentSource,
  type WritableDocumentSource,
} from '@linkly/renderer';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { buildPalette } from './palette';
import {
  describeIssue,
  editorMessageSchema,
  message,
  type EditorMessage,
  type RuntimeMessageBody,
} from './protocol';
import { createRectReporter } from './rects';

export interface RuntimeOptions {
  /** The iframe's window: receives the editor's messages. */
  win: Window & typeof globalThis;
  /** Who sends and receives messages: `window.parent`. */
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  /** Only messages from this origin are read; every message goes only to it. */
  editorOrigin: string;
  /** The canvas is rendered into this element. */
  container: HTMLElement;
  /** Every pack the canvas can draw, already registered. */
  registry: Registry;
  /** Pack base CSS for the renderer (UI_KIT_CSS). */
  extraCss?: string;
}

export interface Runtime {
  dispose(): void;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Node ids under the point, innermost first; each id once. */
export function hitTest(doc: Document, x: number, y: number): NodeId[] {
  if (typeof doc.elementsFromPoint !== 'function') return [];
  const ids: NodeId[] = [];
  for (const element of doc.elementsFromPoint(x, y)) {
    const id = element.closest('[data-lc-id]')?.getAttribute('data-lc-id');
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Runs the canvas inside the iframe: announces itself with `ready`, draws
 * what `load` and `applyOps` describe, and reports node positions.
 */
export function startRuntime({
  win,
  parent,
  editorOrigin,
  container,
  registry,
  extraCss = '',
}: RuntimeOptions): Runtime {
  let source: WritableDocumentSource | null = null;
  let rootId: NodeId | null = null;
  let docVersion = 0;
  // After asking for a load, applyOps in flight are dropped until it arrives.
  let awaitingLoad = false;
  const root = createRoot(container);

  const post = (body: RuntimeMessageBody): void => {
    parent.postMessage(message(body), editorOrigin);
  };

  const reporter = createRectReporter({
    win,
    container,
    send: (report) => post({ type: 'rects', docVersion, ...report }),
  });

  const render = (): void => {
    const current = source;
    flushSync(() => {
      root.render(
        current === null || rootId === null ? null : (
          <CanvasRenderer
            source={current}
            registry={registry}
            rootId={rootId}
            extraCss={extraCss}
            onNodeError={({ nodeId, error }) => {
              post({
                type: 'error',
                scope: 'render',
                ...(nodeId !== null && { nodeId }),
                message: errorText(error),
              });
            }}
          />
        ),
      );
    });
  };

  const needLoad = (): void => {
    awaitingLoad = true;
    post({ type: 'needLoad' });
  };

  const load = (doc: CanvasDocument, nextRoot: NodeId | null, version: number): void => {
    if (source === null) source = createDocumentSource(doc);
    else source.setDocument(doc);
    docVersion = version;
    awaitingLoad = false;
    rootId = nextRoot;
    render();
    reporter.requestFull();
  };

  const handle = (msg: EditorMessage): void => {
    switch (msg.type) {
      case 'load':
        load(msg.doc, msg.rootId, msg.docVersion);
        return;
      case 'applyOps': {
        if (awaitingLoad) return;
        if (source === null || msg.docVersion !== docVersion + 1) {
          needLoad();
          return;
        }
        let next: CanvasDocument;
        try {
          next = applyOps(source.getSnapshot(), msg.ops).doc;
        } catch (error) {
          post({
            type: 'error',
            scope: 'op',
            ...(error instanceof OpError && { code: error.code }),
            message: errorText(error),
          });
          needLoad();
          return;
        }
        docVersion = msg.docVersion;
        source.setDocument(next);
        return;
      }
      case 'setRoot':
        rootId = msg.rootId;
        render();
        reporter.requestFull();
        return;
      case 'hitTest':
        post({
          type: 'hit',
          requestId: msg.requestId,
          nodeIds: hitTest(container.ownerDocument, msg.x, msg.y),
        });
        return;
    }
  };

  const onMessage = (event: MessageEvent): void => {
    // Anything not from the editor that embeds us is someone else's message.
    if (event.source !== parent || event.origin !== editorOrigin) return;
    const parsed = editorMessageSchema.safeParse(event.data);
    if (!parsed.success) {
      const reason = describeIssue(parsed.error);
      console.warn(`[canvas-runtime] ignored a message that is not in the protocol: ${reason}`);
      post({ type: 'error', scope: 'message', message: reason });
      return;
    }
    handle(parsed.data);
  };

  win.addEventListener('message', onMessage);
  post({ type: 'ready', palette: buildPalette(registry) });

  return {
    dispose() {
      win.removeEventListener('message', onMessage);
      reporter.dispose();
      root.unmount();
    },
  };
}
