// Connects the editor store to the server: loads the project when the editor
// opens, then sends every saved edit as an op batch, 1 s after the last edit.
// One request at a time, so the server sees batches in the order they were made.
import {
  clipEventLabel,
  opTypesLabel,
  parseDocument,
  type CanvasDocument,
  type ChangeSet,
  type Op,
} from '@linkly/ir';
import type { EditorStore, OpEvent } from '../store';

/** Quiet time after the last edit before the queued ops are sent. */
export const DEBOUNCE_MS = 1000;
/** The server's limit per request; longer queues go out as several batches. */
export const MAX_BATCH_OPS = 500;
/**
 * Most bytes of JSON one request may carry. The server refuses bodies over 2 MiB,
 * so a batch is cut before it reaches this; a single larger op still goes alone.
 */
export const MAX_BATCH_BYTES = 1.5 * 1024 * 1024;
/** A request with no answer by then counts as a network failure. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** Wait before retry n (1-based); the last value repeats. */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 16000, 30000];
export const NEW_PROJECT_NAME = '제목 없음';
export const NOT_FOUND_NOTICE = '요청한 프로젝트를 찾지 못해 새 프로젝트를 만들었습니다.';
export const RELOAD_FAILED_NOTICE = '다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.';

/**
 * saved: nothing waiting. saving: ops queued or on the way. offline: a send
 * failed (network, timeout, 408, 429 or 5xx) and is being retried. error: the
 * server refused a batch; nothing more is sent until retry(). conflict: the
 * project changed elsewhere; nothing more is sent until reload().
 */
export type SaveStatus = 'saved' | 'saving' | 'offline' | 'error' | 'conflict';
export type LoadPhase = 'loading' | 'ready' | 'failed';

export interface PersistenceState {
  phase: LoadPhase;
  status: SaveStatus;
  projectId: string | null;
  /** One line for the user, e.g. why a new project was made. */
  notice: string | null;
  /** The server's version as last loaded or saved; changes with every accepted batch. */
  serverVersion: number;
}

export interface FetchResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}
export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

export interface Timers {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/** Where the project id lives: the page URL by default. */
export interface UrlAccess {
  get: () => string;
  replace: (url: string) => void;
}

export interface CreatePersistenceOptions {
  store: EditorStore;
  fetch: FetchLike;
  /** Prefix of every request path, e.g. '/api'. */
  baseUrl: string;
  timers?: Timers;
  url?: UrlAccess;
  /** One per tab; defaults to crypto.randomUUID(). */
  clientId?: string;
  newBatchId?: () => string;
  /** Id of each edit sent to the server; defaults to crypto.randomUUID(). */
  newEventId?: () => string;
}

/** One edit in a batch: the next `count` ops. An edit cut across batches keeps its id. */
export interface BatchEvent {
  id: string;
  count: number;
  label: string;
}

/** One stored op; `inverse` undoes it alone. */
export interface OpLogRow {
  seq: number;
  op: Op;
  inverse: Op;
}

/** Part of the project's op log and the server's version when it was read. */
export interface OpLog {
  headSeq: number;
  entries: OpLogRow[];
}

/**
 * Reading or closing change sets failed. `reason` is shown to the user: the
 * HTTP status, '네트워크 오류' for no answer, '잘못된 응답' for an answer of the wrong shape.
 */
export class ChangeSetRequestError extends Error {
  constructor(readonly reason: string) {
    super(`Change set request failed: ${reason}`);
  }
}

/** createVersion: the project already has a version with this name. */
export class DuplicateVersionNameError extends ChangeSetRequestError {
  constructor() {
    super('같은 이름의 버전이 있습니다');
  }
}

/** A named copy of the document on the server. */
export interface Version {
  id: string;
  name: string;
  /** Seq of the last op it includes. */
  seq: number;
  /** In ms. */
  createdAt: number;
}

/** Save states in which flush() gives up: nothing more goes out until a retry or reload. */
const FLUSH_FAILED: ReadonlySet<SaveStatus> = new Set(['error', 'conflict', 'offline']);
const NO_ANSWER = '네트워크 오류';
const BAD_ANSWER = '잘못된 응답';

export interface Persistence {
  getState: () => PersistenceState;
  /** Returns the unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** Loads (or creates) the project. Safe to call again after a failed load. */
  start: () => Promise<void>;
  /** Only in a conflict: replaces the document with the server's and drops unsent ops. */
  reload: () => Promise<void>;
  /** Only after a save error: sends the kept ops again, as new batches. */
  retry: () => void;
  /** True while some edit has not been confirmed by the server. */
  hasUnsavedChanges: () => boolean;
  /**
   * Sends every queued edit now (no debounce) and waits for the server: true
   * once nothing is left unsaved, false when the project is not loaded or a
   * save fails (error, conflict or offline) or persistence is disposed.
   */
  flush: () => Promise<boolean>;
  /** The project's change sets, newest first. Throws ChangeSetRequestError. */
  listChangeSets: () => Promise<ChangeSet[]>;
  /** Closes the newest change set if open: the seq it was closed after, or null. Throws ChangeSetRequestError. */
  closeChangeSet: () => Promise<number | null>;
  /** The stored ops with seq ≥ fromSeq (1 or more), in seq order. Throws ChangeSetRequestError. */
  listOps: (fromSeq: number) => Promise<OpLog>;
  /**
   * Names the document as the server has it (flush() first). Throws
   * DuplicateVersionNameError for a name in use, else ChangeSetRequestError.
   */
  createVersion: (name: string) => Promise<Version>;
  /** The project's versions, newest first. Throws ChangeSetRequestError. */
  listVersions: () => Promise<Version[]>;
  /** The document of version `id`. Throws ChangeSetRequestError. */
  getVersionDoc: (id: string) => Promise<CanvasDocument>;
  dispose: () => void;
}

interface Batch {
  batchId: string;
  baseVersion: number;
  ops: Op[];
  inverses: Op[];
  events: BatchEvent[];
}

/**
 * The first `size` ops' worth of `events`, and the rest. An edit cut at `size`
 * goes to both sides with the same id, its count split.
 */
export function splitEvents(
  events: readonly BatchEvent[],
  size: number,
): [BatchEvent[], BatchEvent[]] {
  const taken: BatchEvent[] = [];
  let left = size;
  let index = 0;
  while (left > 0 && index < events.length) {
    const event = events[index]!;
    if (event.count > left) {
      taken.push({ ...event, count: left });
      return [taken, [{ ...event, count: event.count - left }, ...events.slice(index + 1)]];
    }
    taken.push(event);
    left -= event.count;
    index += 1;
  }
  return [taken, events.slice(index)];
}

/** `front` then `back`, joining an edit that was cut between them back into one. */
export function joinEvents(
  front: readonly BatchEvent[],
  back: readonly BatchEvent[],
): BatchEvent[] {
  const last = front.at(-1);
  const first = back[0];
  if (last === undefined || first === undefined || last.id !== first.id) return [...front, ...back];
  return [...front.slice(0, -1), { ...last, count: last.count + first.count }, ...back.slice(1)];
}

const isNumber = (value: unknown): value is number => typeof value === 'number';
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** The change sets of a GET /changesets answer, or null when it is not that shape. */
export function parseChangeSets(body: unknown): ChangeSet[] | null {
  if (!isRecord(body) || !Array.isArray(body['changeSets'])) return null;
  const out: ChangeSet[] = [];
  for (const item of body['changeSets'] as unknown[]) {
    if (!isRecord(item)) return null;
    const impact = item['impact'];
    const ok =
      typeof item['id'] === 'string' &&
      typeof item['name'] === 'string' &&
      (item['kind'] === 'structural' || item['kind'] === 'edit') &&
      ['firstSeq', 'lastSeq', 'opCount', 'startedAt', 'endedAt'].every((key) =>
        isNumber(item[key]),
      ) &&
      typeof item['closed'] === 'boolean' &&
      isRecord(impact) &&
      ['nodes', 'components', 'tokens', 'packs'].every((key) => isStringList(impact[key]));
    if (!ok) return null;
    out.push(item as unknown as ChangeSet);
  }
  return out;
}

const isOp = (value: unknown): value is Op => isRecord(value) && typeof value['t'] === 'string';

/** The op log of a GET /oplog answer, or null when it is not that shape (applyOps checks the ops). */
export function parseOpLog(body: unknown): OpLog | null {
  if (!isRecord(body) || !isVersion(body['headSeq']) || !Array.isArray(body['entries'])) {
    return null;
  }
  const entries: OpLogRow[] = [];
  for (const item of body['entries'] as unknown[]) {
    if (!isRecord(item)) return null;
    const { seq, op, inverse } = item;
    if (!isVersion(seq) || !isOp(op) || !isOp(inverse)) return null;
    entries.push({ seq, op, inverse });
  }
  return { headSeq: body['headSeq'], entries };
}

/** A version (without its document) as the server answers it, or null when it is not that shape. */
export function parseVersion(body: unknown): Version | null {
  if (!isRecord(body)) return null;
  const { id, name, seq, createdAt } = body;
  if (typeof id !== 'string' || typeof name !== 'string') return null;
  if (!isVersion(seq) || !isNumber(createdAt)) return null;
  return { id, name, seq, createdAt };
}

interface LoadedProject {
  id: string;
  version: number;
  document: CanvasDocument;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The `?project=` id of `href` when it is a UUID the server accepts, else null. */
export function readProjectId(href: string): string | null {
  const value = new URL(href, 'http://localhost').searchParams.get('project');
  return value !== null && UUID.test(value) ? value : null;
}

/** `href` (path, query and hash only) with `?project=` set to `id`. */
export function withProjectId(href: string, id: string): string {
  const url = new URL(href, 'http://localhost');
  url.searchParams.set('project', id);
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * The store's inverses are in undo order (last op's inverse first); the
 * server wants inverses[i] to undo ops[i]. Pairs each op with its inverse.
 */
export function pairOps(event: Pick<OpEvent, 'ops' | 'inverses'>): {
  ops: Op[];
  inverses: Op[];
} {
  if (event.ops.length !== event.inverses.length) {
    throw new Error(
      `An op event has ${event.ops.length} ops but ${event.inverses.length} inverses.`,
    );
  }
  return { ops: [...event.ops], inverses: [...event.inverses].reverse() };
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`The server answered ${status}.`);
  }
}

/** Answers worth sending the same batch again for: the server may take it later. */
const isRetryable = (status: number): boolean => status === 408 || status === 429 || status >= 500;

const utf8 = new TextEncoder();
/** Bytes `value` adds to a request body as JSON. */
const jsonBytes = (value: unknown): number => utf8.encode(JSON.stringify(value)).length;
/** Room for everything in an ops request besides the two arrays: ids, keys, version. */
const ENVELOPE_BYTES = 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const defaultTimers: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const defaultUrl: UrlAccess = {
  get: () => window.location.href,
  replace: (url) => window.history.replaceState(window.history.state, '', url),
};

export function createPersistence(options: CreatePersistenceOptions): Persistence {
  const { store, baseUrl } = options;
  const timers = options.timers ?? defaultTimers;
  const url = options.url ?? defaultUrl;
  const clientId = options.clientId ?? crypto.randomUUID();
  const newBatchId = options.newBatchId ?? (() => crypto.randomUUID());
  const newEventId = options.newEventId ?? (() => crypto.randomUUID());

  let state: PersistenceState = {
    phase: 'loading',
    status: 'saved',
    projectId: null,
    notice: null,
    serverVersion: 0,
  };
  const listeners = new Set<() => void>();
  /** flush() calls still waiting: each settles when the queue empties or a save fails. */
  const flushWaiters = new Set<(saved: boolean) => void>();
  const settleFlushes = (): void => {
    if (flushWaiters.size === 0) return;
    let saved: boolean;
    if (disposed || state.phase !== 'ready' || FLUSH_FAILED.has(state.status)) saved = false;
    else if (pendingOps.length === 0 && inflight === null) saved = true;
    else return;
    for (const settle of [...flushWaiters]) settle(saved);
    flushWaiters.clear();
  };

  const setState = (patch: Partial<PersistenceState>): void => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
    settleFlushes();
  };

  /** The server's version: the seq of the last op it has from us. */
  let version = 0;
  /** Ops not yet in a batch, inverses already in op order. */
  let pendingOps: Op[] = [];
  let pendingInverses: Op[] = [];
  /** The edits pendingOps belong to; their counts add up to pendingOps.length. */
  let pendingEvents: BatchEvent[] = [];
  /** The batch being sent or retried; kept until the server accepts it. */
  let inflight: Batch | null = null;
  let sending = false;
  /** The debounce ran out: queued ops may go out. */
  let due = false;
  let debounceTimer: unknown = null;
  let retryTimer: unknown = null;
  let retryAttempt = 0;
  /** Bumped by reload and dispose so late answers from before are ignored. */
  let generation = 0;
  let disposed = false;
  let loading: Promise<void> | null = null;

  const clearTimer = (handle: unknown): null => {
    if (handle !== null) timers.clearTimeout(handle);
    return null;
  };

  const resetQueue = (): void => {
    pendingOps = [];
    pendingInverses = [];
    pendingEvents = [];
    inflight = null;
    sending = false;
    due = false;
    retryAttempt = 0;
    debounceTimer = clearTimer(debounceTimer);
    retryTimer = clearTimer(retryTimer);
  };

  const fetchJson = async (
    path: string,
    signal: AbortSignal,
    init?: { method: string; body: unknown },
  ): Promise<{ status: number; ok: boolean; body: unknown }> => {
    const response = await options.fetch(
      `${baseUrl}${path}`,
      init === undefined
        ? { signal }
        : {
            method: init.method,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(init.body),
            signal,
          },
    );
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // A body that is not JSON is treated like an empty one.
    }
    return { status: response.status, ok: response.ok, body };
  };

  /** fetchJson that gives up (and aborts) after REQUEST_TIMEOUT_MS. */
  const requestJson = (
    path: string,
    init?: { method: string; body: unknown },
  ): Promise<{ status: number; ok: boolean; body: unknown }> =>
    new Promise((resolve, reject) => {
      const controller = new AbortController();
      const timer = timers.setTimeout(() => {
        controller.abort();
        reject(new Error(`No answer from ${path} in ${REQUEST_TIMEOUT_MS} ms.`));
      }, REQUEST_TIMEOUT_MS);
      fetchJson(path, controller.signal, init).then(
        (result) => {
          timers.clearTimeout(timer);
          resolve(result);
        },
        (error: unknown) => {
          timers.clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });

  const fetchProject = async (id: string): Promise<LoadedProject | 'not-found'> => {
    const { status, ok, body } = await requestJson(`/projects/${id}`);
    if (status === 404) return 'not-found';
    if (!ok) throw new HttpError(status);
    if (!isRecord(body) || !isVersion(body['version'])) {
      throw new Error('The project response has no valid version.');
    }
    const parsed = parseDocument(body['document']);
    if (!parsed.ok) throw new Error('The project document is not valid.');
    return { id, version: body['version'], document: parsed.doc };
  };

  const createProject = async (): Promise<string> => {
    const { ok, status, body } = await requestJson('/projects', {
      method: 'POST',
      body: { name: NEW_PROJECT_NAME },
    });
    if (!ok) throw new HttpError(status);
    if (!isRecord(body) || typeof body['id'] !== 'string' || !UUID.test(body['id'])) {
      throw new Error('The new project response has no valid id.');
    }
    return body['id'];
  };

  const applyLoaded = (project: LoadedProject, notice: string | null): void => {
    resetQueue();
    version = project.version;
    store.getState().loadDocument(project.document);
    setState({
      phase: 'ready',
      status: 'saved',
      projectId: project.id,
      notice,
      serverVersion: project.version,
    });
  };

  const load = async (): Promise<void> => {
    const myGeneration = generation;
    setState({ phase: 'loading', notice: null });
    try {
      const href = url.get();
      const requested = readProjectId(href);
      let notice: string | null = null;
      if (requested !== null) {
        const project = await fetchProject(requested);
        if (myGeneration !== generation) return;
        if (project !== 'not-found') {
          applyLoaded(project, null);
          return;
        }
        notice = NOT_FOUND_NOTICE;
      }
      const id = await createProject();
      if (myGeneration !== generation) return;
      url.replace(withProjectId(href, id));
      // The server makes the starting document (its node ids are random), so read it back.
      const project = await fetchProject(id);
      if (myGeneration !== generation) return;
      if (project === 'not-found') throw new HttpError(404);
      applyLoaded(project, notice);
    } catch (error) {
      if (myGeneration !== generation) return;
      console.error('Could not load the project:', error);
      setState({ phase: 'failed', status: 'error' });
    }
  };

  const scheduleRetry = (): void => {
    const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)] ?? 30000;
    retryAttempt += 1;
    setState({ status: 'offline' });
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      pump();
    }, delay);
  };

  const send = async (batch: Batch): Promise<void> => {
    const myGeneration = generation;
    sending = true;
    let result: { status: number; ok: boolean; body: unknown };
    try {
      result = await requestJson(`/projects/${state.projectId}/ops`, {
        method: 'POST',
        body: {
          baseVersion: batch.baseVersion,
          clientId,
          batchId: batch.batchId,
          ops: batch.ops,
          inverses: batch.inverses,
          events: batch.events,
        },
      });
    } catch {
      if (myGeneration !== generation) return;
      sending = false;
      scheduleRetry();
      return;
    }
    if (myGeneration !== generation) return;
    sending = false;
    const { status, ok, body } = result;
    if (ok && isRecord(body) && isVersion(body['version'])) {
      version = body['version'];
      inflight = null;
      retryAttempt = 0;
      setState({ status: pendingOps.length === 0 ? 'saved' : 'saving', serverVersion: version });
      pump();
      return;
    }
    if (isRetryable(status)) {
      scheduleRetry();
      return;
    }
    const conflict = status === 409 && isRecord(body) && body['error'] === 'VERSION_CONFLICT';
    console.error(`Saving was refused (${status}):`, body);
    setState({ status: conflict ? 'conflict' : 'error' });
  };

  /** How many queued ops fit in one batch: at least one, then up to the op and byte limits. */
  const batchSize = (): number => {
    let bytes = ENVELOPE_BYTES;
    let count = 0;
    /** The next event to count, and the op index where it starts. */
    let eventIndex = 0;
    let eventStart = 0;
    while (count < pendingOps.length && count < MAX_BATCH_OPS) {
      // Each array element also costs a comma.
      bytes += jsonBytes(pendingOps[count]) + jsonBytes(pendingInverses[count]) + 2;
      const event = pendingEvents[eventIndex];
      if (event !== undefined && count === eventStart) {
        bytes += jsonBytes(event) + 1;
        eventIndex += 1;
        eventStart += event.count;
      }
      if (count > 0 && bytes > MAX_BATCH_BYTES) break;
      count += 1;
    }
    return count;
  };

  /** Sends the next batch if nothing blocks it. */
  function pump(): void {
    if (disposed || state.phase !== 'ready' || sending || retryTimer !== null) return;
    if (state.status === 'error' || state.status === 'conflict') return;
    if (inflight === null) {
      if (!due || pendingOps.length === 0) return;
      const size = batchSize();
      const [events, restEvents] = splitEvents(pendingEvents, size);
      inflight = {
        batchId: newBatchId(),
        baseVersion: version,
        ops: pendingOps.slice(0, size),
        inverses: pendingInverses.slice(0, size),
        events,
      };
      pendingOps = pendingOps.slice(size);
      pendingInverses = pendingInverses.slice(size);
      pendingEvents = restEvents;
    }
    void send(inflight);
  }

  const onOps = (event: OpEvent): void => {
    if (state.phase !== 'ready' || event.ops.length === 0) return;
    // A transaction's ops go out once, as its 'commit' event; a cancel undoes
    // ops that were never sent.
    if (event.source === 'cancel') return;
    if (event.source === 'dispatch' && store.getState().transaction !== null) return;
    const paired = pairOps(event);
    pendingOps = [...pendingOps, ...paired.ops];
    pendingInverses = [...pendingInverses, ...paired.inverses];
    // The server takes 1 to EVENT_LABEL_MAX characters.
    const label = clipEventLabel(event.label) || opTypesLabel(paired.ops);
    pendingEvents = [...pendingEvents, { id: newEventId(), count: paired.ops.length, label }];
    if (state.status === 'saved') setState({ status: 'saving' });
    due = false;
    debounceTimer = clearTimer(debounceTimer);
    debounceTimer = timers.setTimeout(() => {
      debounceTimer = null;
      due = true;
      pump();
    }, DEBOUNCE_MS);
  };

  const unsubscribe = store.getState().subscribeOps(onOps);

  /** The body of a history request (`path` under the loaded project); ChangeSetRequestError otherwise. */
  const historyRequest = async (
    path: string,
    init?: { method: string; body: unknown },
  ): Promise<unknown> => {
    if (state.projectId === null) throw new ChangeSetRequestError('프로젝트 없음');
    let result: { status: number; ok: boolean; body: unknown };
    try {
      result = await requestJson(`/projects/${state.projectId}${path}`, init);
    } catch {
      throw new ChangeSetRequestError(NO_ANSWER);
    }
    const { ok, status, body } = result;
    if (status === 413 && isRecord(body) && body['error'] === 'OPLOG_TOO_LONG') {
      throw new ChangeSetRequestError(`이 묶음 뒤의 기록이 너무 깁니다: op ${body['count']}개`);
    }
    if (status === 409 && isRecord(body) && body['error'] === 'DUPLICATE_VERSION_NAME') {
      throw new DuplicateVersionNameError();
    }
    if (!ok) throw new ChangeSetRequestError(String(status));
    return body;
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: () => {
      if (disposed) return Promise.resolve();
      if (loading === null || state.phase === 'failed') {
        loading = load();
      }
      return loading;
    },
    reload: async () => {
      // Only a conflict stops sending for good; anything else could have a request in flight.
      if (disposed || state.projectId === null || state.status !== 'conflict') return;
      generation += 1;
      const myGeneration = generation;
      // The kept ops are dropped only once the server's document is in hand.
      try {
        const project = await fetchProject(state.projectId);
        if (myGeneration !== generation) return;
        if (project === 'not-found') throw new HttpError(404);
        applyLoaded(project, null);
      } catch (error) {
        if (myGeneration !== generation) return;
        console.error('Could not reload the project:', error);
        setState({ notice: RELOAD_FAILED_NOTICE });
      }
    },
    retry: () => {
      if (disposed || state.phase !== 'ready' || state.status !== 'error') return;
      // The refused batch goes back to the front of the queue, to be cut again
      // under today's limits and sent with a new batchId.
      if (inflight !== null) {
        pendingOps = [...inflight.ops, ...pendingOps];
        pendingInverses = [...inflight.inverses, ...pendingInverses];
        pendingEvents = joinEvents(inflight.events, pendingEvents);
        inflight = null;
      }
      retryAttempt = 0;
      due = true;
      setState({ status: pendingOps.length === 0 ? 'saved' : 'saving' });
      pump();
    },
    hasUnsavedChanges: () => pendingOps.length > 0 || inflight !== null,
    flush: () =>
      new Promise<boolean>((resolve) => {
        flushWaiters.add(resolve);
        // Queued ops go out without the debounce: now, or as soon as the batch on the way returns.
        if (!disposed && state.phase === 'ready' && pendingOps.length > 0) {
          debounceTimer = clearTimer(debounceTimer);
          due = true;
          pump();
        }
        settleFlushes();
      }),
    listChangeSets: async () => {
      const result = await historyRequest('/changesets');
      const changeSets = parseChangeSets(result);
      if (changeSets === null) throw new ChangeSetRequestError(BAD_ANSWER);
      return changeSets;
    },
    closeChangeSet: async () => {
      const result = await historyRequest('/changesets/close', { method: 'POST', body: {} });
      const closedAfter = isRecord(result) ? result['closedAfter'] : undefined;
      if (closedAfter === null) return null;
      if (!isVersion(closedAfter)) throw new ChangeSetRequestError(BAD_ANSWER);
      return closedAfter;
    },
    listOps: async (fromSeq) => {
      const log = parseOpLog(await historyRequest(`/oplog?from=${fromSeq}`));
      if (log === null) throw new ChangeSetRequestError(BAD_ANSWER);
      return log;
    },
    createVersion: async (name) => {
      const created = parseVersion(
        await historyRequest('/versions', { method: 'POST', body: { name } }),
      );
      if (created === null) throw new ChangeSetRequestError(BAD_ANSWER);
      return created;
    },
    listVersions: async () => {
      const result = await historyRequest('/versions');
      const items = isRecord(result) ? result['versions'] : undefined;
      if (!Array.isArray(items)) throw new ChangeSetRequestError(BAD_ANSWER);
      return items.map((item) => {
        const version = parseVersion(item);
        if (version === null) throw new ChangeSetRequestError(BAD_ANSWER);
        return version;
      });
    },
    getVersionDoc: async (id) => {
      const result = await historyRequest(`/versions/${encodeURIComponent(id)}`);
      const parsed = parseDocument(isRecord(result) ? result['doc'] : undefined);
      if (!parsed.ok) throw new ChangeSetRequestError(BAD_ANSWER);
      return parsed.doc;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      generation += 1;
      unsubscribe();
      debounceTimer = clearTimer(debounceTimer);
      retryTimer = clearTimer(retryTimer);
      listeners.clear();
      settleFlushes();
    },
  };
}
