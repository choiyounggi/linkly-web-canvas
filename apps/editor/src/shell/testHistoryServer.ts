// A project server for the history tests: keeps ops, inverses and closes like
// apps/server's in-memory store, behind the fetch createPersistence takes.
// Test-only.
import { applyOps, groupChangeSets, type CanvasDocument, type Op } from '@linkly/ir';
import {
  createPersistence,
  MAX_BATCH_OPS,
  type FetchLike,
  type OpLogRow,
  type Persistence,
  type Version,
} from '../persistence';
import { createEditorStore, type EditorStore } from '../store';
import { smallDocument } from '../store/testDocument';

export const TEST_PROJECT = '3f1c2a4e-8b7d-4c1e-9a2b-1234567890ab';

interface OpsBody {
  baseVersion: number;
  ops: Op[];
  inverses: Op[];
  events: { id: string; count: number; label: string }[];
}

export interface HistoryServer {
  /** `METHOD path` of every request after the project loaded, without the project prefix. */
  requests: string[];
  rows: (OpLogRow & { eventId: string; label: string; at: number })[];
  closes: number[];
  /** In the order they were made. */
  versions: (Version & { doc: CanvasDocument })[];
  /** Answers the next request whose `METHOD path` starts with the key, once, with that status. */
  failNext: Map<string, number>;
  /** Time stamped on stored ops. */
  clock: { now: number };
  /** Adds an op as another tab would. */
  addElsewhere(op: Op): void;
}

/** A loaded project on a fresh server, starting from `doc`. */
export async function historyProject(doc: CanvasDocument = smallDocument()): Promise<{
  server: HistoryServer;
  store: EditorStore;
  persistence: Persistence;
  /** Dispatches `ops` as one edit named `label` and saves it. */
  edit: (label: string, ...ops: Op[]) => Promise<void>;
  /** The names of the change sets, newest first. */
  setNames: () => Promise<string[]>;
}> {
  let current = doc;
  const server: HistoryServer = {
    requests: [],
    rows: [],
    closes: [],
    versions: [],
    failNext: new Map(),
    clock: { now: 1_000_000 },
    addElsewhere(op) {
      add(op, applyOps(current, [op]).inverses[0]!, 'elsewhere', '다른 탭');
    },
  };
  const add = (op: Op, inverse: Op, eventId: string, label: string) => {
    current = applyOps(current, [op]).doc;
    server.rows.push({
      seq: server.rows.length + 1,
      op,
      inverse,
      eventId,
      label,
      at: server.clock.now,
    });
  };
  const sets = () => groupChangeSets(server.rows, server.closes, server.clock.now);

  const answer = (method: string, path: string, body: unknown): [number, unknown] => {
    for (const [prefix, status] of server.failNext) {
      if (`${method} ${path}`.startsWith(prefix)) {
        server.failNext.delete(prefix);
        return [status, { error: 'TEST' }];
      }
    }
    if (path === '') {
      return [200, { id: TEST_PROJECT, name: 'p', version: server.rows.length, document: current }];
    }
    if (path === '/ops') {
      const batch = body as OpsBody;
      if (batch.ops.length > MAX_BATCH_OPS) return [400, { error: 'INVALID_REQUEST' }];
      if (batch.baseVersion !== server.rows.length) {
        return [409, { error: 'VERSION_CONFLICT', currentVersion: server.rows.length }];
      }
      const owners = batch.events.flatMap((event) =>
        Array.from({ length: event.count }, () => event),
      );
      batch.ops.forEach((op, i) => add(op, batch.inverses[i]!, owners[i]!.id, owners[i]!.label));
      return [200, { version: server.rows.length }];
    }
    if (path === '/changesets') return [200, { changeSets: sets().reverse() }];
    if (path === '/changesets/close') {
      const last = sets().at(-1);
      if (last === undefined || last.closed) return [200, { closedAfter: null }];
      server.closes.push(last.lastSeq);
      return [200, { closedAfter: last.lastSeq }];
    }
    if (path === '/versions' && method === 'POST') {
      const { name } = body as { name: string };
      if (server.versions.some((version) => version.name === name)) {
        return [409, { error: 'DUPLICATE_VERSION_NAME' }];
      }
      const summary = {
        id: `version-${server.versions.length + 1}`,
        name,
        seq: server.rows.length,
        createdAt: server.clock.now,
      };
      server.versions.push({ ...summary, doc: current });
      return [201, summary];
    }
    if (path === '/versions') {
      const versions = server.versions.map(({ id, name, seq, createdAt }) => ({
        id,
        name,
        seq,
        createdAt,
      }));
      return [200, { versions: versions.reverse() }];
    }
    if (path.startsWith('/versions/')) {
      const found = server.versions.find(({ id }) => path === `/versions/${id}`);
      return found === undefined ? [404, { error: 'VERSION_NOT_FOUND' }] : [200, found];
    }
    const from = Number(new URL(path, 'http://localhost').searchParams.get('from'));
    return [
      200,
      {
        headSeq: server.rows.length,
        entries: server.rows
          .filter((row) => row.seq >= from)
          .map(({ seq, op, inverse }) => ({ seq, op, inverse })),
      },
    ];
  };

  const fetch: FetchLike = async (url, init) => {
    const method = init?.method ?? 'GET';
    const path = url.slice(`/api/projects/${TEST_PROJECT}`.length);
    server.requests.push(`${method} ${path}`);
    const body: unknown = init?.body === undefined ? null : JSON.parse(String(init.body));
    const [status, reply] = structuredClone(answer(method, path, body));
    return { ok: status < 300, status, json: async () => reply };
  };

  const store = createEditorStore();
  const persistence = createPersistence({
    store,
    fetch,
    baseUrl: '/api',
    url: { get: () => `http://localhost/?project=${TEST_PROJECT}`, replace: () => {} },
  });
  await persistence.start();
  server.requests.length = 0;
  return {
    server,
    store,
    persistence,
    edit: async (label, ...ops) => {
      const result = store.getState().dispatch(ops, { label });
      if (!result.ok) throw new Error(`The test edit failed: ${String(result.error)}`);
      if (!(await persistence.flush())) throw new Error('The test edit was not saved.');
    },
    setNames: async () => (await persistence.listChangeSets()).map((set) => set.name),
  };
}
