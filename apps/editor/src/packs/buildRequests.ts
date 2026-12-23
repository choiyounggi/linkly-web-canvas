// What "팩 추가" and "컴포넌트 등록" share when they talk to the pack API:
// requests that give up after 30 s (or when stopped), and polling one build
// once a second for up to 10 minutes.
import type { PackRef } from '@linkly/ir';
import type { EditorStore } from '../store';

export const POLL_INTERVAL_MS = 1000;
export const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
/** One request (POST, one poll, the list) with no answer by then is given up. */
export const REQUEST_TIMEOUT_MS = 30_000;
export const PACK_API_BASE = '/api';

/** An HTTP status; null: the request failed (network); 'timeout': no answer in time. */
export type RequestStatus = number | null | 'timeout';

export const statusText = (status: RequestStatus): string =>
  status === null ? '네트워크 오류' : status === 'timeout' ? '응답 없음' : String(status);

export const BUILDS_DISABLED_TEXT = '이 서버는 팩 빌드가 꺼져 있습니다(REDIS_URL 없음)';
export const BUILD_TIMEOUT_TEXT = '빌드가 10분 안에 끝나지 않았습니다';
export const requestFailedText = (status: RequestStatus): string =>
  `팩 빌드 요청이 실패했습니다(${statusText(status)})`;
export const buildFailedText = (code: string, message: string): string =>
  `팩을 만들지 못했습니다: ${code} — ${message}`;

export interface PackFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type PackAddFetch = (url: string, init?: RequestInit) => Promise<PackFetchResponse>;

export interface PackAdderTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultTimers: PackAdderTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One answer: `body` is the parsed JSON, or undefined when it is not JSON or none came. */
export interface Answer {
  status: RequestStatus;
  ok: boolean;
  body: unknown;
}

export interface RequestPool {
  /** Never rejects: a failure is status null, no answer within `timeoutMs` is 'timeout'. */
  request(url: string, init?: RequestInit, timeoutMs?: number): Promise<Answer>;
  /** Resolves after `ms`, or at once when stopAll runs. */
  sleep(ms: number): Promise<void>;
  /** Ends every wait and aborts every request in flight. */
  stopAll(): void;
}

/** The answer's JSON, or undefined when it is not JSON. */
async function readJson(response: PackFetchResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

export function createRequestPool(
  fetch: PackAddFetch,
  timers: PackAdderTimers = defaultTimers,
): RequestPool {
  const sleeps = new Set<{ handle: unknown; resolve: () => void }>();
  const requests = new Set<AbortController>();
  return {
    async request(url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
      // Our own timer rather than AbortSignal.timeout: it follows the timers the
      // pool is given (tests run them as fake timers).
      const controller = new AbortController();
      let timedOut = false;
      const timer = timers.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      requests.add(controller);
      // Settles the request even when a fetch ignores its signal.
      const aborted = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      });
      try {
        const response = await Promise.race([
          fetch(url, { ...init, signal: controller.signal }),
          aborted,
        ]);
        const body = await Promise.race([readJson(response), aborted]);
        return { status: response.status, ok: response.ok, body };
      } catch {
        return { status: timedOut ? 'timeout' : null, ok: false, body: undefined };
      } finally {
        timers.clearTimeout(timer);
        requests.delete(controller);
      }
    },
    sleep(ms) {
      return new Promise((resolve) => {
        const entry = { handle: undefined as unknown, resolve: () => resolve() };
        entry.handle = timers.setTimeout(() => {
          sleeps.delete(entry);
          resolve();
        }, ms);
        sleeps.add(entry);
      });
    },
    stopAll() {
      for (const sleep of sleeps) {
        timers.clearTimeout(sleep.handle);
        sleep.resolve();
      }
      sleeps.clear();
      for (const controller of [...requests]) controller.abort();
    },
  };
}

/**
 * Calls `listener` whenever the editor shows another document (another project,
 * a reload after a conflict, a past version or the way back from it): only
 * those replace the doc and leave docVersion at 0 (every op adds 1). Returns
 * the unsubscribe.
 */
export const onDocumentReplaced = (editor: EditorStore, listener: () => void): (() => void) =>
  editor.subscribe((state, previous) => {
    if (state.doc === previous.doc || state.docVersion !== 0) return;
    listener();
  });

/** Waits until no drag or other transaction is open, so the next op becomes its own undo step. */
export const noTransaction = (editor: EditorStore): Promise<void> =>
  new Promise((resolve) => {
    if (editor.getState().transaction === null) {
      resolve();
      return;
    }
    const stop = editor.subscribe((state) => {
      if (state.transaction !== null) return;
      stop();
      resolve();
    });
  });

/** 503 PACK_BUILDS_DISABLED: the server has no REDIS_URL. */
export const disabledAnswer = (answer: Answer): boolean =>
  answer.status === 503 && isRecord(answer.body) && answer.body['error'] === 'PACK_BUILDS_DISABLED';

/** Not a full PackRef check: the setPack op checks the ref and refuses a bad one. */
export const refOf = (body: unknown): PackRef | undefined =>
  isRecord(body) && isRecord(body['ref']) ? (body['ref'] as unknown as PackRef) : undefined;

/** `dependencies` of a succeeded build (name → exact version); {} when it has none. */
const dependenciesOf = (body: Record<string, unknown>): Record<string, string> => {
  const raw = body['dependencies'];
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
};

/** How polling one build ended. stale: the caller's `stale()` said to stop. */
export type PollEnd =
  | { kind: 'succeeded'; ref: PackRef; dependencies: Record<string, string> }
  | { kind: 'failed'; code: string; message: string; log: string }
  | { kind: 'error'; text: string }
  | { kind: 'disabled' }
  | { kind: 'stale' };

/**
 * Polls `GET <base>/packs/builds/<jobId>` once a second until it succeeds or
 * fails, for up to 10 minutes. Checks `stale()` after every wait and answer.
 */
export async function pollBuild({
  pool,
  base,
  jobId,
  now,
  stale,
}: {
  pool: RequestPool;
  base: string;
  jobId: string;
  now: () => number;
  stale: () => boolean;
}): Promise<PollEnd> {
  const statusUrl = `${base}/packs/builds/${encodeURIComponent(jobId)}`;
  const deadline = now() + BUILD_TIMEOUT_MS;
  for (;;) {
    await pool.sleep(POLL_INTERVAL_MS);
    if (stale()) return { kind: 'stale' };
    if (now() >= deadline) return { kind: 'error', text: BUILD_TIMEOUT_TEXT };
    const polled = await pool.request(statusUrl);
    if (stale()) return { kind: 'stale' };
    if (disabledAnswer(polled)) return { kind: 'disabled' };
    if (!polled.ok || !isRecord(polled.body)) {
      return { kind: 'error', text: requestFailedText(polled.status) };
    }
    const status = polled.body;
    if (status['state'] === 'succeeded') {
      const ref = refOf(status);
      if (ref !== undefined)
        return { kind: 'succeeded', ref, dependencies: dependenciesOf(status) };
      return { kind: 'error', text: requestFailedText(polled.status) };
    }
    if (status['state'] === 'failed') {
      const error = isRecord(status['error']) ? status['error'] : {};
      return {
        kind: 'failed',
        code: typeof error['code'] === 'string' ? error['code'] : 'INTERNAL_ERROR',
        message: typeof error['message'] === 'string' ? error['message'] : '',
        log: typeof status['log'] === 'string' ? status['log'] : '',
      };
    }
  }
}
