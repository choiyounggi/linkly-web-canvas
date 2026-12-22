import { applyOps, OpError, type CanvasDocument, type NodeId } from '@linkly/ir';
import type { Registry } from '@linkly/registry';
import {
  CanvasRenderer,
  createDocumentSource,
  type ForcedState,
  type VariantChoice,
  type WritableDocumentSource,
} from '@linkly/renderer';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createPackLoader, type PackLoaderOptions } from './packLoader';
import { syncPackVars } from './packVars';
import { buildPalette } from './palette';
import { hasThemedProvider, packProviders, type PackProviders } from './providers';
import {
  describeIssue,
  editorMessageSchema,
  INVALID_LOAD_CODE,
  message,
  textEditProp,
  type EditorMessage,
  type RuntimeMessageBody,
} from './protocol';
import { createRectReporter } from './rects';
import { createTextEditor } from './textEdit';

export interface RuntimeOptions {
  /** The iframe's window: receives the editor's messages. */
  win: Window & typeof globalThis;
  /** Who sends and receives messages: `window.parent`. */
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  /** Only messages from this origin are read; every message goes only to it. */
  editorOrigin: string;
  /** The one-time value from the iframe URL, sent back in every message. */
  nonce: string;
  /** The canvas is rendered into this element. */
  container: HTMLElement;
  /** Every pack the canvas can draw, already registered. */
  registry: Registry;
  /** Pack base CSS for the renderer (UI_KIT_CSS). */
  extraCss?: string;
  /**
   * How `loadPacks` runs pack code and hashes files. Default: a Blob URL
   * import() and crypto.subtle. Tests pass fakes (jsdom cannot import a Blob URL).
   */
  packs?: Pick<PackLoaderOptions, 'importCode' | 'digest' | 'shareModules'>;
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

/** True for a message that says it is a `load`, whatever else is wrong with it. */
const looksLikeLoad = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'load';

/**
 * The canvas is for editing, not browsing: a click on a link or a form submit
 * would navigate this frame away from the runtime (the editor treats that as
 * a broken canvas). Cancel both before any component sees them.
 */
function blockNavigation(doc: Document): () => void {
  const onClick = (event: Event): void => {
    const target = event.target as Partial<Element> | null;
    if (typeof target?.closest === 'function' && target.closest('a[href]') !== null) {
      event.preventDefault();
    }
  };
  const onSubmit = (event: Event): void => {
    event.preventDefault();
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('submit', onSubmit, true);
  return () => {
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('submit', onSubmit, true);
  };
}

/**
 * Runs the canvas inside the iframe: announces itself with `ready`, draws
 * what `load` and `applyOps` describe, and reports node positions.
 */
export function startRuntime({
  win,
  parent,
  editorOrigin,
  nonce,
  container,
  registry,
  extraCss = '',
  packs: packOptions = {},
}: RuntimeOptions): Runtime {
  let source: WritableDocumentSource | null = null;
  let rootId: NodeId | null = null;
  /** The state preview the editor asked for; the renderer marks that node while it draws it. */
  let forcedState: ForcedState | null = null;
  /** The variant preview the editor asked for; the renderer applies it to a component original. */
  let variantPreview: VariantChoice | null = null;
  let docVersion = 0;
  /** The loadId of the last load (0 before any). */
  let loadId = 0;
  // After asking for a load, applyOps in flight are dropped until it arrives.
  let awaitingLoad = false;
  let disposed = false;
  const root = createRoot(container);
  const packLoader = createPackLoader({
    registry,
    document: container.ownerDocument,
    ...packOptions,
  });
  /** Bumped when the loaded packs change; with the tokens, keys `providerCache`. */
  let packGeneration = 0;
  let providerCache: { generation: number; tokens: unknown; value: PackProviders } | null = null;
  /** Pack id → the theme error last reported for it, so each is reported once. */
  const reportedThemeErrors = new Map<string, string>();

  const post = (body: RuntimeMessageBody): void => {
    parent.postMessage({ ...message(body), nonce }, editorOrigin);
  };

  const reporter = createRectReporter({
    win,
    container,
    send: (report) => post({ type: 'rects', loadId, docVersion, ...report }),
  });

  const textEditor = createTextEditor({
    win,
    container,
    onEnd: (end) => post({ type: 'textEditEnd', ...end }),
  });

  /** What editing `id` starts from, or null when it has no editable text. */
  const textEditStart = (id: NodeId): { text: string; multiline: boolean } | null => {
    const node = source?.getSnapshot().nodes[id];
    if (node === undefined) return null;
    if (node.kind === 'text') return { text: node.text ?? '', multiline: true };
    if (node.kind === 'instance' && node.component?.source === 'local') {
      // Its text lives in the component; an instance only overrides exposed props.
      console.warn(`[canvas-runtime] ignored startTextEdit on local instance ${id}`);
      return null;
    }
    if (node.kind !== 'instance' || node.component?.source !== 'pack') return null;
    const manifest = registry.get({
      pack: node.component.pack,
      name: node.component.name,
    })?.manifest;
    const prop = manifest === undefined ? null : textEditProp(manifest.props);
    const spec = prop === null ? undefined : manifest?.props[prop];
    if (prop === null || spec?.type !== 'text') return null;
    const value = node.props[prop];
    if (value !== undefined && typeof value !== 'string') return null;
    return { text: value ?? spec.default ?? '', multiline: spec.multiline === true };
  };

  /** The loaded packs' providers for the current tokens; reports each new theme error once. */
  const currentProviders = (): PackProviders['providers'] => {
    const tokens = source?.getSnapshot().tokens ?? {};
    if (providerCache?.generation === packGeneration && providerCache.tokens === tokens) {
      return providerCache.value.providers;
    }
    const value = packProviders(packLoader.loaded(), tokens);
    providerCache = { generation: packGeneration, tokens, value };
    for (const id of [...reportedThemeErrors.keys()]) {
      if (!value.themeErrors.has(id)) reportedThemeErrors.delete(id);
    }
    for (const [id, reason] of value.themeErrors) {
      if (reportedThemeErrors.get(id) === reason) continue;
      reportedThemeErrors.set(id, reason);
      post({
        type: 'error',
        scope: 'pack',
        message: `pack ${id}: theme not built, drawn without it: ${reason}`,
      });
    }
    return value.providers;
  };

  const syncVars = (): void =>
    syncPackVars(container.ownerDocument, packLoader.loaded(), source?.getSnapshot().tokens ?? {});

  const render = (): void => {
    const current = source;
    const providers = current === null || rootId === null ? [] : currentProviders();
    flushSync(() => {
      root.render(
        current === null || rootId === null ? null : (
          <CanvasRenderer
            source={current}
            registry={registry}
            rootId={rootId}
            extraCss={extraCss}
            forcedState={forcedState}
            variantPreview={variantPreview}
            providers={providers}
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

  const load = (
    doc: CanvasDocument,
    nextRoot: NodeId | null,
    version: number,
    nextLoadId: number,
  ): void => {
    if (source === null) source = createDocumentSource(doc);
    else source.setDocument(doc);
    docVersion = version;
    loadId = nextLoadId;
    awaitingLoad = false;
    rootId = nextRoot;
    syncVars();
    render();
    reporter.requestFull();
    textEditor.syncDocument(doc.nodes);
  };

  const handle = (msg: EditorMessage): void => {
    switch (msg.type) {
      case 'load':
        load(msg.doc, msg.rootId, msg.docVersion, msg.loadId);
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
        const previousTokens = source.getSnapshot().tokens;
        docVersion = msg.docVersion;
        source.setDocument(next);
        textEditor.syncDocument(next.nodes);
        if (next.tokens !== previousTokens) {
          syncVars();
          // Pack themes are built from the tokens: the providers need new props.
          if (hasThemedProvider(packLoader.loaded())) render();
        }
        return;
      }
      case 'loadPacks':
        void packLoader.load(msg.packs).then(({ loaded, failed }) => {
          if (disposed) return;
          packGeneration += 1;
          syncVars();
          render();
          reporter.requestFull();
          post({ type: 'packsLoaded', loaded, failed, palette: buildPalette(registry) });
        });
        return;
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
      case 'startTextEdit': {
        const init = textEditStart(msg.id);
        if (init === null) post({ type: 'textEditEnd', id: msg.id, text: '', committed: false });
        else textEditor.start(msg.id, init);
        return;
      }
      case 'cancelTextEdit':
        textEditor.cancel();
        return;
      case 'forceState':
        forcedState =
          msg.id === null || msg.state === null ? null : { id: msg.id, state: msg.state };
        render();
        return;
      case 'previewVariant':
        variantPreview = msg.choice;
        render();
        // Another option can change sizes (padding, width): the overlay needs the new boxes.
        reporter.requestFull();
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
      post({
        type: 'error',
        scope: 'message',
        // A refused load leaves the canvas without the document the editor has.
        ...(looksLikeLoad(event.data) && { code: INVALID_LOAD_CODE }),
        message: reason,
      });
      return;
    }
    handle(parsed.data);
  };

  win.addEventListener('message', onMessage);
  const stopBlocking = blockNavigation(container.ownerDocument);
  post({ type: 'ready', palette: buildPalette(registry) });

  return {
    dispose() {
      disposed = true;
      win.removeEventListener('message', onMessage);
      stopBlocking();
      textEditor.dispose();
      reporter.dispose();
      root.unmount();
    },
  };
}
