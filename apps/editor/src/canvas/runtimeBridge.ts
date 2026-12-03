// The editor's side of the canvas runtime iframe: sends it the document and
// every change, and keeps what it reports in the canvas store.
import {
  describeIssue,
  message,
  runtimeMessageSchema,
  type EditorMessageBody,
  type RuntimeMessage,
} from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument, NodeId } from '@linkly/ir';
import type { EditorStore } from '../store';
import { initialCanvasState, type CanvasStore } from './canvasStore';

export const READY_TIMEOUT_MS = 5000;
export const HIT_TEST_TIMEOUT_MS = 500;

export interface RuntimeBridgeOptions {
  iframe: HTMLIFrameElement;
  store: EditorStore;
  canvasStore: CanvasStore;
  /** After this long without `ready`, the status becomes 'failed'. */
  readyTimeoutMs?: number;
  /** After this long without `hit`, hitTest resolves to []. */
  hitTestTimeoutMs?: number;
}

export interface RuntimeBridge {
  /** Node ids under (x, y) in iframe coordinates, innermost first; [] if no answer comes. */
  hitTest(x: number, y: number): Promise<NodeId[]>;
  dispose(): void;
}

/** The page the canvas shows: the first one. Null when the document has no page. */
export const firstRootId = (doc: CanvasDocument): NodeId | null =>
  Object.values(doc.pages)[0]?.root ?? null;

/**
 * A sandboxed iframe without allow-same-origin has an opaque origin, which
 * postMessage reports as the string 'null'.
 */
const RUNTIME_ORIGIN = 'null';

export function createRuntimeBridge({
  iframe,
  store,
  canvasStore,
  readyTimeoutMs = READY_TIMEOUT_MS,
  hitTestTimeoutMs = HIT_TEST_TIMEOUT_MS,
}: RuntimeBridgeOptions): RuntimeBridge {
  const win = iframe.ownerDocument.defaultView ?? window;
  let ready = false;
  /** The document the runtime has, as far as the editor knows. */
  let sentDoc: CanvasDocument | null = null;
  let sentRoot: NodeId | null = null;
  let nextRequestId = 0;
  const pendingHits = new Map<number, (nodeIds: NodeId[]) => void>();

  canvasStore.setState(initialCanvasState());

  const post = (body: EditorMessageBody): void => {
    // The runtime's origin is opaque ('null'), and no targetOrigin can name an
    // opaque origin: '*' is the only value that reaches it. What goes out is the
    // document the iframe exists to draw, and only this iframe's window gets it.
    iframe.contentWindow?.postMessage(message(body), '*');
  };

  const load = (): void => {
    const { doc, docVersion } = store.getState();
    sentDoc = doc;
    sentRoot = firstRootId(doc);
    post({ type: 'load', doc, rootId: sentRoot, docVersion });
  };

  const readyTimer = win.setTimeout(() => {
    if (!ready) canvasStore.setState({ status: 'failed' });
  }, readyTimeoutMs);

  const handle = (msg: RuntimeMessage): void => {
    switch (msg.type) {
      case 'ready':
        ready = true;
        win.clearTimeout(readyTimer);
        canvasStore.setState({ status: 'ready', palette: msg.palette });
        load();
        return;
      case 'needLoad':
        if (ready) load();
        return;
      case 'rects':
        canvasStore.setState((state) => {
          let rects = msg.rects;
          if (!msg.full) {
            const merged = { ...state.rects, ...msg.rects };
            for (const id of msg.removed) delete merged[id];
            rects = merged;
          }
          return { rects, rectsVersion: msg.docVersion, contentHeight: msg.contentHeight };
        });
        return;
      case 'hit':
        pendingHits.get(msg.requestId)?.(msg.nodeIds);
        return;
      case 'error': {
        const { scope, message: text } = msg;
        console.warn(`[canvas] runtime reported a ${scope} error: ${text}`);
        canvasStore.setState({
          lastError: {
            scope,
            message: text,
            ...(msg.nodeId !== undefined && { nodeId: msg.nodeId }),
            ...(msg.code !== undefined && { code: msg.code }),
          },
        });
        return;
      }
    }
  };

  const onMessage = (event: MessageEvent): void => {
    // Only our iframe, and only while it has no origin of its own: a page that
    // navigated it elsewhere, or any other window, is not the runtime.
    if (event.source !== iframe.contentWindow || event.origin !== RUNTIME_ORIGIN) return;
    const parsed = runtimeMessageSchema.safeParse(event.data);
    if (!parsed.success) {
      console.warn(
        `[canvas] ignored a runtime message that is not in the protocol: ${describeIssue(parsed.error)}`,
      );
      return;
    }
    handle(parsed.data);
  };
  win.addEventListener('message', onMessage);

  const stopOps = store.getState().subscribeOps((event) => {
    // 'commit' repeats ops that already went out one by one as 'dispatch'.
    if (!ready || event.source === 'commit') return;
    post({ type: 'applyOps', ops: event.ops, docVersion: event.docVersion });
    sentDoc = store.getState().doc;
    const root = firstRootId(sentDoc);
    if (root !== sentRoot) {
      sentRoot = root;
      post({ type: 'setRoot', rootId: root });
    }
  });

  // loadDocument (open, reload after a conflict) replaces the doc without an op
  // event and resets docVersion to 0: send the new one whole.
  const stopStore = store.subscribe((state) => {
    if (ready && state.docVersion === 0 && state.doc !== sentDoc) load();
  });

  return {
    hitTest(x, y) {
      if (!ready) return Promise.resolve([]);
      const requestId = nextRequestId++;
      return new Promise((resolve) => {
        const timer = win.setTimeout(() => finish([]), hitTestTimeoutMs);
        function finish(nodeIds: NodeId[]) {
          win.clearTimeout(timer);
          pendingHits.delete(requestId);
          resolve(nodeIds);
        }
        pendingHits.set(requestId, finish);
        post({ type: 'hitTest', requestId, x, y });
      });
    },
    dispose() {
      win.clearTimeout(readyTimer);
      win.removeEventListener('message', onMessage);
      stopOps();
      stopStore();
      for (const finish of [...pendingHits.values()]) finish([]);
    },
  };
}
