// The editor's side of the code generator: a Promise API over a port to the
// Worker (or, in tests, to handleRequest called directly).
import type { CanvasDocument } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';
import type {
  CodegenFailureResponse,
  CodegenRequest,
  CodegenRequestKind,
  CodegenResponse,
  GenerateSuccess,
  ZipSuccess,
} from './protocol';

/** Where requests go. `listen` is called once, right after the port is made. */
export interface CodegenPort {
  postMessage(request: CodegenRequest): void;
  /** `onError`: the port broke (the worker failed to load or crashed); it is not used again. */
  listen(onResponse: (response: CodegenResponse) => void, onError: (message: string) => void): void;
  close(): void;
}

export type GenerateOutcome = GenerateSuccess | CodegenFailureResponse;
export type ZipOutcome = ZipSuccess | CodegenFailureResponse;

export interface CodegenClient {
  /**
   * Generates the project's files. Only one generate request runs at a time;
   * a call made meanwhile waits, and a later call replaces the waiting one.
   * Resolves null for a request a newer one made out of date (it was replaced
   * while waiting, or a newer one was made while it ran).
   */
  generate(doc: CanvasDocument, packs?: PackData): Promise<GenerateOutcome | null>;
  /** The project as `linkly-app.zip` bytes. */
  zip(doc: CanvasDocument, packs?: PackData): Promise<ZipOutcome>;
}

/** pack.json of the packs the canvas loaded; the generator registers them after ui-kit. */
type PackData = readonly ComponentPack<null>[];
const NO_PACKS: PackData = [];

const internal = (id: number, message: string): CodegenFailureResponse => ({
  id,
  ok: false,
  error: { code: 'INTERNAL', message },
});

/** `connect` is called on the first request, and again after the port broke. */
export function createCodegenClient(connect: () => CodegenPort): CodegenClient {
  let port: CodegenPort | null = null;
  let nextId = 1;
  const waiting = new Map<number, (response: CodegenResponse) => void>();
  let running = false;
  let queued: {
    doc: CanvasDocument;
    packs: PackData;
    resolve: (outcome: GenerateOutcome | null) => void;
  } | null = null;

  const fail = (message: string) => {
    port?.close();
    port = null;
    const pending = [...waiting];
    waiting.clear();
    for (const [id, reply] of pending) reply(internal(id, message));
  };

  const open = (): CodegenPort => {
    if (port !== null) return port;
    const opened = connect();
    port = opened;
    opened.listen(
      (response) => {
        const reply = waiting.get(response.id);
        if (reply === undefined) return;
        waiting.delete(response.id);
        reply(response);
      },
      (message) => {
        if (port === opened) fail(message);
      },
    );
    return opened;
  };

  const send = (
    kind: CodegenRequestKind,
    doc: CanvasDocument,
    packs: PackData,
    reply: (response: CodegenResponse) => void,
  ) => {
    const id = nextId++;
    waiting.set(id, reply);
    try {
      open().postMessage({ id, kind, doc, ...(packs.length > 0 && { packs }) });
    } catch (error) {
      // No Worker (an old browser, a test environment) or a document that cannot be cloned.
      waiting.delete(id);
      reply(internal(id, error instanceof Error ? error.message : String(error)));
    }
  };

  const run = (
    doc: CanvasDocument,
    packs: PackData,
    resolve: (outcome: GenerateOutcome | null) => void,
  ) => {
    running = true;
    send('generate', doc, packs, (response) => {
      running = false;
      const next = queued;
      queued = null;
      // A newer request is waiting: this answer is already out of date.
      if (next !== null) {
        resolve(null);
        run(next.doc, next.packs, next.resolve);
        return;
      }
      resolve('zip' in response ? internal(response.id, 'expected files, got a zip') : response);
    });
  };

  return {
    generate(doc, packs = NO_PACKS) {
      return new Promise((resolve) => {
        if (!running) {
          run(doc, packs, resolve);
          return;
        }
        queued?.resolve(null);
        queued = { doc, packs, resolve };
      });
    },
    zip(doc, packs = NO_PACKS) {
      return new Promise((resolve) => {
        send('zip', doc, packs, (response) => {
          resolve(
            response.ok && !('zip' in response)
              ? internal(response.id, 'expected a zip, got files')
              : response,
          );
        });
      });
    },
  };
}

/** The real thing: a module Worker running codegen.worker.ts. */
export function workerPort(): CodegenPort {
  const worker = new Worker(new URL('./codegen.worker.ts', import.meta.url), { type: 'module' });
  return {
    postMessage: (request) => worker.postMessage(request),
    listen(onResponse, onError) {
      worker.onmessage = (event: MessageEvent<CodegenResponse>) => onResponse(event.data);
      worker.onerror = (event) => {
        event.preventDefault();
        onError(event.message || '코드 생성기를 불러오지 못했습니다.');
      };
      worker.onmessageerror = () => onError('코드 생성기의 응답을 읽지 못했습니다.');
    },
    close: () => worker.terminate(),
  };
}

/**
 * A port that calls `handle` on this thread, in a later task like a Worker
 * would. For tests: pass handleRequest, or a function that controls when each
 * request answers.
 */
export function inlinePort(handle: (request: CodegenRequest) => Promise<CodegenResponse>) {
  return (): CodegenPort => {
    let listener: ((response: CodegenResponse) => void) | null = null;
    let closed = false;
    return {
      postMessage(request) {
        const copy = structuredClone(request);
        setTimeout(() => {
          void handle(copy).then((response) => {
            if (!closed) listener?.(response);
          });
        }, 0);
      },
      listen(onResponse) {
        listener = onResponse;
      },
      close() {
        closed = true;
      },
    };
  };
}

/** The editor's one generator Worker, started on the first request. */
export const defaultCodegenClient: CodegenClient = createCodegenClient(workerPort);

/**
 * The 기록 tab's own Worker, started when a change set is first opened: on the
 * code tab's client, each one's requests would drop the other's.
 */
export const historyCodegenClient: CodegenClient = createCodegenClient(workerPort);
