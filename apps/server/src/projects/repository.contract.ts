// One contract suite for every ProjectRepository. Each store's test file calls
// describeRepositoryContract; the checks go through the HTTP routes (inject)
// plus the repository directly, so both stores must answer identically.
import { randomUUID } from 'node:crypto';
import { applyOp, applyOps, type CanvasDocument, type Op } from '@linkly/ir';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { SNAPSHOT_INTERVAL, type ProjectRepository } from './repository';

export interface ContractStore {
  repository: ProjectRepository;
  snapshotVersionOf(id: string): Promise<number | undefined> | number | undefined;
}

/** `name` is set to a number token; its inverse deletes it again. */
const setToken = (name: string, value: number): { op: Op; inverse: Op } => ({
  op: { t: 'setToken', name, value: { type: 'number', value, unit: 'px' } },
  inverse: { t: 'setToken', name, value: null },
});

/**
 * `count` setToken ops whose names run backwards (tok.0200 … tok.0001-style
 * and different lengths), so a store that sorted object keys would be caught.
 */
function tokenOps(count: number, offset = 0): { ops: Op[]; inverses: Op[] } {
  const pairs = Array.from({ length: count }, (_, i) => {
    const n = offset + count - i;
    return setToken(`z${'x'.repeat(n % 3)}.${n}`, n);
  });
  return { ops: pairs.map((p) => p.op), inverses: pairs.map((p) => p.inverse) };
}

export function describeRepositoryContract(
  label: string,
  open: () => Promise<ContractStore>,
): void {
  describe(`ProjectRepository contract: ${label}`, () => {
    let store: ContractStore;
    let app: FastifyInstance;

    beforeEach(async () => {
      store = await open();
      app = buildApp({ repository: store.repository });
    });

    afterEach(async () => {
      await app.close();
    });

    async function createProject(name = 'Demo'): Promise<{ id: string; doc: CanvasDocument }> {
      const created = await app.inject({ method: 'POST', url: '/projects', payload: { name } });
      expect(created.statusCode).toBe(201);
      const { id } = created.json<{ id: string }>();
      const fetched = await app.inject({ method: 'GET', url: `/projects/${id}` });
      return { id, doc: fetched.json<{ document: CanvasDocument }>().document };
    }

    function append(
      id: string,
      body: {
        baseVersion: number;
        ops: Op[];
        inverses: Op[];
        batchId?: string;
        events?: { id: string; count: number; label: string }[];
      },
    ) {
      return app.inject({
        method: 'POST',
        url: `/projects/${id}/ops`,
        payload: { clientId: 'client-a', batchId: randomUUID(), ...body },
      });
    }

    async function getProject(id: string) {
      const res = await app.inject({ method: 'GET', url: `/projects/${id}` });
      expect(res.statusCode).toBe(200);
      return res.json<{ id: string; name: string; version: number; document: CanvasDocument }>();
    }

    it('creates a project at version 0 with an empty document', async () => {
      const res = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Demo' } });
      expect(res.statusCode).toBe(201);
      const body = res.json<{ id: string; name: string; version: number }>();
      expect(body).toEqual({ id: expect.any(String), name: 'Demo', version: 0 });
      const project = await getProject(body.id);
      expect(project.version).toBe(0);
      expect(Object.keys(project.document.pages)).toHaveLength(1);
      expect(Object.keys(project.document.nodes)).toHaveLength(1);
    });

    it('raises the version by the op count and returns the same document as applying the ops in memory', async () => {
      const { id, doc } = await createProject();
      const root = Object.values(doc.pages)[0]?.root as string;
      const first: Op[] = [
        {
          t: 'insert',
          parent: root,
          index: 0,
          nodes: [
            {
              id: 'title',
              kind: 'text',
              text: 'Hi',
              props: {},
              layout: { mode: 'none' },
              style: {},
              children: [],
            },
          ],
        },
        // Prop keys out of alphabetical order: the stored order must survive.
        { t: 'setProps', id: 'title', patch: { zeta: 1, alpha: 2, mid: { b: 1, a: 2 } } },
      ];
      const firstInverses: Op[] = [
        { t: 'remove', id: 'title' },
        { t: 'setProps', id: 'title', patch: { zeta: null, alpha: null, mid: null } },
      ];
      const res1 = await append(id, { baseVersion: 0, ops: first, inverses: firstInverses });
      expect(res1.statusCode).toBe(200);
      expect(res1.json()).toEqual({ version: 2 });

      const second = tokenOps(3);
      const res2 = await append(id, { baseVersion: 2, ...second });
      expect(res2.json()).toEqual({ version: 5 });

      const expected = applyOps(doc, [...first, ...second.ops]).doc;
      const project = await getProject(id);
      expect(project.version).toBe(5);
      expect(project.document).toEqual(expected);
      expect(JSON.stringify(project.document)).toBe(JSON.stringify(expected));
    });

    it('stores the component ops (addComponent, setComponent, removeComponent) and reads back the same document', async () => {
      const { id, doc } = await createProject();
      const root = Object.values(doc.pages)[0]?.root as string;
      /** Each op paired with its inverse, applied in order from `start`. */
      const withInverses = (start: CanvasDocument, ops: Op[]) => {
        let current = start;
        const inverses = ops.map((op) => {
          const result = applyOp(current, op);
          current = result.doc;
          return result.inverse;
        });
        return { ops, inverses, doc: current };
      };
      const text = (nodeId: string, value: string) => ({
        id: nodeId,
        kind: 'text' as const,
        text: value,
        props: {},
        layout: { mode: 'none' as const },
        style: {},
        children: [],
      });
      const first = withInverses(doc, [
        {
          t: 'addComponent',
          component: { id: 'card', name: 'Card', root: 'card_root', props: [] },
          nodes: [
            { ...text('card_root', ''), kind: 'frame', layout: { mode: 'free' }, children: ['t'] },
            text('t', 'Title'),
          ],
        },
        {
          t: 'setComponent',
          id: 'card',
          patch: { name: 'Tile', props: [{ name: 'title', target: { node: 't', field: 'text' } }] },
        },
        {
          t: 'insert',
          parent: root,
          index: 0,
          nodes: [
            {
              id: 'inst',
              kind: 'instance',
              component: { source: 'local', id: 'card' },
              props: { title: 'Hello' },
              layout: { mode: 'none' },
              style: {},
              children: [],
            },
          ],
        },
      ]);
      const res1 = await append(id, { baseVersion: 0, ops: first.ops, inverses: first.inverses });
      expect(res1.json()).toEqual({ version: 3 });
      const afterFirst = await getProject(id);
      expect(afterFirst.document).toEqual(first.doc);
      expect(afterFirst.document.components['card']?.props).toHaveLength(1);

      const second = withInverses(first.doc, [
        { t: 'remove', id: 'inst' },
        { t: 'removeComponent', id: 'card' },
      ]);
      const res2 = await append(id, { baseVersion: 3, ops: second.ops, inverses: second.inverses });
      expect(res2.json()).toEqual({ version: 5 });
      const afterSecond = await getProject(id);
      expect(afterSecond.document).toEqual(second.doc);
      expect(afterSecond.document).toEqual(doc);
    });

    it('rejects removeComponent while an instance exists with 422 COMPONENT_IN_USE', async () => {
      const { id, doc } = await createProject();
      const root = Object.values(doc.pages)[0]?.root as string;
      const addC: Op = {
        t: 'addComponent',
        component: { id: 'c', name: 'C', root: 'c_root', props: [] },
        nodes: [
          {
            id: 'c_root',
            kind: 'frame',
            props: {},
            layout: { mode: 'free' },
            style: {},
            children: [],
          },
        ],
      };
      const ops: Op[] = [
        addC,
        {
          t: 'insert',
          parent: root,
          index: 0,
          nodes: [
            {
              id: 'i',
              kind: 'instance',
              component: { source: 'local', id: 'c' },
              props: {},
              layout: { mode: 'none' },
              style: {},
              children: [],
            },
          ],
        },
        { t: 'removeComponent', id: 'c' },
      ];
      const inverses: Op[] = [{ t: 'removeComponent', id: 'c' }, { t: 'remove', id: 'i' }, addC];
      const res = await append(id, { baseVersion: 0, ops, inverses });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: 'INVALID_OP', code: 'COMPONENT_IN_USE' });
      expect((await getProject(id)).version).toBe(0);
    });

    it('answers 409 with the current version for a stale baseVersion and stores nothing', async () => {
      const { id, doc } = await createProject();
      await append(id, { baseVersion: 0, ...tokenOps(2) });
      const stale = await append(id, { baseVersion: 0, ...tokenOps(1, 10) });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({ error: 'VERSION_CONFLICT', currentVersion: 2 });
      const ahead = await append(id, { baseVersion: 3, ...tokenOps(1, 10) });
      expect(ahead.statusCode).toBe(409);
      const project = await getProject(id);
      expect(project.version).toBe(2);
      expect(project.document).toEqual(applyOps(doc, tokenOps(2).ops).doc);
    });

    it('treats a resent batchId as a retry: same version, nothing written twice', async () => {
      const { id, doc } = await createProject();
      const batchId = randomUUID();
      const batch = { baseVersion: 0, batchId, ...tokenOps(3) };
      const first = await append(id, batch);
      expect(first.json()).toEqual({ version: 3 });
      const again = await append(id, batch);
      expect(again.statusCode).toBe(200);
      expect(again.json()).toEqual({ version: 3 });

      // Still a retry after another batch moved the version on.
      await append(id, { baseVersion: 3, ...tokenOps(2, 10) });
      const late = await append(id, batch);
      expect(late.statusCode).toBe(200);
      expect(late.json()).toEqual({ version: 3 });

      const project = await getProject(id);
      expect(project.version).toBe(5);
      expect(project.document).toEqual(
        applyOps(doc, [...tokenOps(3).ops, ...tokenOps(2, 10).ops]).doc,
      );
    });

    it('answers 409 BATCH_ID_REUSED for a stored batchId with different ops or inverses, and writes nothing', async () => {
      const { id, doc } = await createProject();
      const batchId = randomUUID();
      const original = tokenOps(2);
      expect((await append(id, { baseVersion: 0, batchId, ...original })).json()).toEqual({
        version: 2,
      });
      const before = await getProject(id);

      const otherOps = await append(id, { baseVersion: 2, batchId, ...tokenOps(2, 50) });
      expect(otherOps.statusCode).toBe(409);
      expect(otherOps.json()).toEqual({ error: 'BATCH_ID_REUSED' });

      // Same ops, one inverse changed: still not a retry.
      const otherInverses = await append(id, {
        baseVersion: 0,
        batchId,
        ops: original.ops,
        inverses: [original.inverses[0] as Op, setToken('other', 1).inverse],
      });
      expect(otherInverses.statusCode).toBe(409);
      expect(otherInverses.json()).toEqual({ error: 'BATCH_ID_REUSED' });

      // A shorter batch that is a prefix of the stored one is not a retry either.
      const prefix = await append(id, {
        baseVersion: 0,
        batchId,
        ops: original.ops.slice(0, 1),
        inverses: original.inverses.slice(0, 1),
      });
      expect(prefix.statusCode).toBe(409);

      const after = await getProject(id);
      expect(after.version).toBe(2);
      expect(JSON.stringify(after.document)).toBe(JSON.stringify(before.document));
      expect(after.document).toEqual(applyOps(doc, original.ops).doc);
      // The genuine retry still answers with the stored version.
      expect((await append(id, { baseVersion: 0, batchId, ...original })).json()).toEqual({
        version: 2,
      });
    });

    it('answers 422 with the OpError code for an op that cannot apply, and keeps the version', async () => {
      const { id } = await createProject();
      await append(id, { baseVersion: 0, ...tokenOps(1) });
      const before = await getProject(id);
      // The first op is fine, the second fails: the whole batch must be dropped.
      const bad = await append(id, {
        baseVersion: 1,
        ops: [tokenOps(1, 5).ops[0] as Op, { t: 'setText', id: 'missing-node', text: 'x' }],
        inverses: [
          tokenOps(1, 5).inverses[0] as Op,
          { t: 'setText', id: 'missing-node', text: null },
        ],
      });
      expect(bad.statusCode).toBe(422);
      expect(bad.json()).toEqual({ error: 'INVALID_OP', code: 'NODE_NOT_FOUND' });
      const after = await getProject(id);
      expect(after.version).toBe(1);
      expect(after.document).toEqual(before.document);
    });

    it('rejects an empty batch with 400, through the route and the repository', async () => {
      const { id } = await createProject();
      const res = await append(id, { baseVersion: 0, ops: [], inverses: [] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST' });

      const direct = await store.repository.appendOps(id, {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ops: [],
        inverses: [],
      });
      expect(direct).toEqual({
        ok: false,
        error: 'INVALID_BATCH',
        message: 'ops must not be empty',
      });
      const mismatch = await store.repository.appendOps(id, {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ops: tokenOps(2).ops,
        inverses: tokenOps(1).inverses,
      });
      expect(mismatch).toMatchObject({ ok: false, error: 'INVALID_BATCH' });
      expect((await getProject(id)).version).toBe(0);
    });

    it('reports a missing project as null / PROJECT_NOT_FOUND', async () => {
      const missing = randomUUID();
      expect(await store.repository.getProject(missing)).toBeNull();
      const result = await store.repository.appendOps(missing, {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ...tokenOps(1),
      });
      expect(result).toEqual({ ok: false, error: 'PROJECT_NOT_FOUND' });
    });

    it.each([
      { count: SNAPSHOT_INTERVAL, snapshotAt: 0 },
      { count: SNAPSHOT_INTERVAL + 1, snapshotAt: SNAPSHOT_INTERVAL + 1 },
    ])(
      'returns the same document at the snapshot boundary ($count ops → snapshot at $snapshotAt)',
      async ({ count, snapshotAt }) => {
        const { id, doc } = await createProject();
        const batch = tokenOps(count);
        const res = await append(id, { baseVersion: 0, ...batch });
        expect(res.json()).toEqual({ version: count });
        expect(await store.snapshotVersionOf(id)).toBe(snapshotAt);

        const expected = applyOps(doc, batch.ops).doc;
        const project = await getProject(id);
        expect(JSON.stringify(project.document)).toBe(JSON.stringify(expected));

        // One more batch on top: replay from the (possibly new) snapshot still matches.
        const more = tokenOps(2, 1000);
        await append(id, { baseVersion: count, ...more });
        const after = await getProject(id);
        expect(after.version).toBe(count + 2);
        expect(JSON.stringify(after.document)).toBe(
          JSON.stringify(applyOps(expected, more.ops).doc),
        );
      },
    );

    it('stores the edit of each op, keeping one edit split across two batches', async () => {
      const { id } = await createProject();
      const ops = tokenOps(4);
      const before = Date.now();
      const first = await append(id, {
        baseVersion: 0,
        ops: ops.ops.slice(0, 3),
        inverses: ops.inverses.slice(0, 3),
        events: [
          { id: 'e-1', count: 1, label: '토큰 하나' },
          { id: 'e-2', count: 2, label: '붙여넣기' },
        ],
      });
      expect(first.json()).toEqual({ version: 3 });
      const second = await append(id, {
        baseVersion: 3,
        ops: ops.ops.slice(3),
        inverses: ops.inverses.slice(3),
        events: [{ id: 'e-2', count: 1, label: '붙여넣기' }],
      });
      expect(second.json()).toEqual({ version: 4 });

      const log = await store.repository.listOpLog(id);
      expect(log?.map((e) => [e.seq, e.eventId, e.label])).toEqual([
        [1, 'e-1', '토큰 하나'],
        [2, 'e-2', '붙여넣기'],
        [3, 'e-2', '붙여넣기'],
        [4, 'e-2', '붙여넣기'],
      ]);
      expect(log?.map((e) => e.op)).toEqual(ops.ops);
      // Stamped when stored (Postgres: the database clock, allow a little skew).
      for (const entry of log ?? []) {
        expect(entry.at).toBeGreaterThan(before - 60_000);
        expect(entry.at).toBeLessThan(Date.now() + 60_000);
      }
    });

    it('treats a batch without events (an old client) as one edit named by its op types', async () => {
      const { id } = await createProject();
      const batchId = randomUUID();
      const batch = { baseVersion: 0, batchId, ...tokenOps(2) };
      expect((await append(id, batch)).json()).toEqual({ version: 2 });
      const log = await store.repository.listOpLog(id);
      expect(log?.map((e) => [e.eventId, e.label])).toEqual([
        [batchId, 'setToken, setToken'],
        [batchId, 'setToken, setToken'],
      ]);
      // A retry without events matches; one that now names events does not.
      expect((await append(id, batch)).json()).toEqual({ version: 2 });
      const named = await append(id, {
        ...batch,
        events: [{ id: batchId, count: 2, label: 'setToken, setToken' }],
      });
      expect(named.json()).toEqual({ version: 2 });
      const renamed = await append(id, {
        ...batch,
        events: [{ id: batchId, count: 2, label: '다른 이름' }],
      });
      expect(renamed.statusCode).toBe(409);
      expect(renamed.json()).toEqual({ error: 'BATCH_ID_REUSED' });
    });

    it('compares events on a retry: same events → same version, other events → BATCH_ID_REUSED', async () => {
      const { id } = await createProject();
      const batchId = randomUUID();
      const events = [
        { id: 'a', count: 1, label: '하나' },
        { id: 'b', count: 1, label: '둘' },
      ];
      const batch = { baseVersion: 0, batchId, ...tokenOps(2), events };
      expect((await append(id, batch)).json()).toEqual({ version: 2 });
      expect((await append(id, batch)).json()).toEqual({ version: 2 });
      // Same fields in another key order still match.
      const reordered = events.map(({ label, count, id: eventId }) => ({
        label,
        count,
        id: eventId,
      }));
      expect((await append(id, { ...batch, events: reordered })).json()).toEqual({ version: 2 });

      for (const other of [
        [{ id: 'a', count: 2, label: '하나' }],
        [
          { id: 'a', count: 1, label: '하나' },
          { id: 'c', count: 1, label: '둘' },
        ],
        [
          { id: 'a', count: 1, label: '하나' },
          { id: 'b', count: 1, label: '셋' },
        ],
      ]) {
        const res = await append(id, { ...batch, events: other });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ error: 'BATCH_ID_REUSED' });
      }
      expect((await store.repository.listOpLog(id))?.length).toBe(2);
    });

    it('rejects events that do not cover the ops exactly, through the repository too', async () => {
      const { id } = await createProject();
      const result = await store.repository.appendOps(id, {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ...tokenOps(2),
        events: [{ id: 'a', count: 1, label: 'x' }],
      });
      expect(result).toMatchObject({ ok: false, error: 'INVALID_BATCH' });
      const twice = await store.repository.appendOps(id, {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ...tokenOps(2),
        events: [
          { id: 'a', count: 1, label: 'x' },
          { id: 'a', count: 1, label: 'y' },
        ],
      });
      expect(twice).toMatchObject({ ok: false, error: 'INVALID_BATCH' });
      expect(await store.repository.listOpLog(id)).toEqual([]);
    });

    it('records closes once each and lists them in order; unknown projects give null / false', async () => {
      const { id } = await createProject();
      expect(await store.repository.listCloses(id)).toEqual([]);
      expect(await store.repository.addClose(id, 5)).toBe(true);
      expect(await store.repository.addClose(id, 2)).toBe(true);
      expect(await store.repository.addClose(id, 5)).toBe(false);
      expect(await store.repository.listCloses(id)).toEqual([2, 5]);

      const missing = randomUUID();
      expect(await store.repository.listOpLog(missing)).toBeNull();
      expect(await store.repository.listCloses(missing)).toBeNull();
      expect(await store.repository.addClose(missing, 1)).toBe(false);
    });

    it('lists change sets and closes the open one once through the routes', async () => {
      const { id, doc } = await createProject();
      const root = Object.values(doc.pages)[0]?.root as string;
      const style = (opacity: number): { op: Op; inverse: Op } => ({
        op: { t: 'setStyle', id: root, patch: { opacity } },
        inverse: { t: 'setStyle', id: root, patch: { opacity: null } },
      });
      const sendStyle = (base: number, eventId: string) =>
        append(id, {
          baseVersion: base,
          ops: [style(base / 10).op],
          inverses: [style(0).inverse],
          events: [{ id: eventId, count: 1, label: '스타일' }],
        });
      const listSets = async () =>
        (await app.inject({ method: 'GET', url: `/projects/${id}/changesets` })).json<{
          changeSets: { firstSeq: number; kind: string; closed: boolean; name: string }[];
        }>().changeSets;
      const closeSet = async () =>
        (await app.inject({ method: 'POST', url: `/projects/${id}/changesets/close` })).json();

      await sendStyle(0, 's1');
      await sendStyle(1, 's2');
      await append(id, {
        baseVersion: 2,
        ...tokenOps(1),
        events: [{ id: 't1', count: 1, label: '토큰' }],
      });
      await sendStyle(3, 's3');
      expect((await listSets()).map((s) => [s.firstSeq, s.kind, s.closed, s.name])).toEqual([
        [4, 'edit', false, '스타일'],
        [3, 'structural', true, '토큰'],
        [1, 'edit', true, '스타일 외 1개'],
      ]);

      expect(await closeSet()).toEqual({ closedAfter: 4 });
      expect(await closeSet()).toEqual({ closedAfter: null });
      expect(await store.repository.listCloses(id)).toEqual([4]);
      await sendStyle(4, 's4');
      expect((await listSets()).map((s) => [s.firstSeq, s.closed])).toEqual([
        [5, false],
        [4, true],
        [3, true],
        [1, true],
      ]);
    });

    it('lists the ops from a seq with their inverses as sent; undoing them all gives the first document', async () => {
      const { id, doc } = await createProject();
      expect(await store.repository.listOpsFrom(id, 1)).toEqual({ headSeq: 0, entries: [] });
      const root = Object.values(doc.pages)[0]?.root as string;
      const tokens = tokenOps(2);
      const ops: Op[] = [
        ...tokens.ops,
        { t: 'setStyle', id: root, patch: { width: 300, opacity: 0.5 } },
      ];
      // Patch keys out of alphabetical order: the stored order must survive.
      const inverses: Op[] = [
        ...tokens.inverses,
        { t: 'setStyle', id: root, patch: { width: null, opacity: null } },
      ];
      expect((await append(id, { baseVersion: 0, ops, inverses })).json()).toEqual({ version: 3 });

      const read = (from: string) =>
        app.inject({ method: 'GET', url: `/projects/${id}/oplog?from=${from}` });
      const all = await read('1');
      expect(all.statusCode).toBe(200);
      const body = all.json<{ headSeq: number; entries: { op: Op; inverse: Op }[] }>();
      expect(JSON.stringify(body)).toBe(
        JSON.stringify({
          headSeq: 3,
          entries: ops.map((op, i) => ({ seq: i + 1, op, inverse: inverses[i] })),
        }),
      );
      const undone = applyOps(
        (await getProject(id)).document,
        body.entries.map((entry) => entry.inverse).reverse(),
      ).doc;
      expect(undone).toEqual(doc);

      expect((await read('3')).json()).toEqual({
        headSeq: 3,
        entries: [{ seq: 3, op: ops[2], inverse: inverses[2] }],
      });
      expect((await read('4')).json()).toEqual({ headSeq: 3, entries: [] });
      expect(await store.repository.listOpsFrom(randomUUID(), 1)).toBeNull();
    });

    describe('versions', () => {
      interface Summary {
        id: string;
        name: string;
        seq: number;
        createdAt: number;
      }
      const createVersion = (id: string, name: unknown) =>
        app.inject({ method: 'POST', url: `/projects/${id}/versions`, payload: { name } });
      const listVersions = (id: string) =>
        app.inject({ method: 'GET', url: `/projects/${id}/versions` });
      const getVersion = (id: string, versionId: string) =>
        app.inject({ method: 'GET', url: `/projects/${id}/versions/${versionId}` });

      it('stores the document as it is now; later ops change neither it nor its seq', async () => {
        const { id } = await createProject();
        await append(id, { baseVersion: 0, ...tokenOps(3) });
        const atFirst = (await getProject(id)).document;

        const created = await createVersion(id, 'v1');
        expect(created.statusCode).toBe(201);
        const first = created.json<Summary>();
        expect(first).toEqual({
          id: expect.any(String),
          name: 'v1',
          seq: 3,
          createdAt: expect.any(Number),
        });

        // Enough ops to rewrite documents.snapshot, which versions must not follow.
        await append(id, { baseVersion: 3, ...tokenOps(SNAPSHOT_INTERVAL + 1, 10) });
        expect(await store.snapshotVersionOf(id)).toBe(3 + SNAPSHOT_INTERVAL + 1);
        const second = (await createVersion(id, 'v2')).json<Summary>();
        expect(second.seq).toBe(3 + SNAPSHOT_INTERVAL + 1);

        const listed = await listVersions(id);
        expect(listed.statusCode).toBe(200);
        expect(listed.json()).toEqual({ versions: [second, first] });

        const read = await getVersion(id, first.id);
        expect(read.statusCode).toBe(200);
        expect(read.json()).toEqual({ ...first, doc: atFirst });
        expect((await getVersion(id, second.id)).json<{ doc: CanvasDocument }>().doc).toEqual(
          (await getProject(id)).document,
        );
      });

      it('keeps the key order of the document, pages and tokens included', async () => {
        const { id } = await createProject();
        await append(id, { baseVersion: 0, ...tokenOps(12) });
        const { document } = await getProject(id);
        // The names run backwards and differ in length: sorting them either way shows.
        expect(Object.keys(document.tokens)[0]).toBe('z.12');

        const { id: versionId } = (await createVersion(id, 'order')).json<Summary>();
        const { doc } = (await getVersion(id, versionId)).json<{ doc: CanvasDocument }>();
        expect(Object.keys(doc.tokens)).toEqual(Object.keys(document.tokens));
        expect(JSON.stringify(doc.pages)).toBe(JSON.stringify(document.pages));
        expect(JSON.stringify(doc)).toBe(JSON.stringify(document));
      });

      it('makes a version of a project without ops at seq 0', async () => {
        const { id, doc } = await createProject();
        expect((await listVersions(id)).json()).toEqual({ versions: [] });
        const created = (await createVersion(id, '처음')).json<Summary>();
        expect(created.seq).toBe(0);
        expect((await getVersion(id, created.id)).json<{ doc: CanvasDocument }>().doc).toEqual(doc);
      });

      it.each([
        ['an empty name', ''],
        ['only spaces', '   '],
        ['61 characters', 'x'.repeat(61)],
        ['a NUL character', 'a\u0000b'],
        ['no name', undefined],
      ])('refuses %s with 400 and stores nothing', async (_label, name) => {
        const { id } = await createProject();
        const res = await createVersion(id, name);
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST', issues: [{ path: 'name' }] });
        expect((await listVersions(id)).json()).toEqual({ versions: [] });
      });

      it('takes 1 and 60 characters, counted and stored without the spaces around them', async () => {
        const { id } = await createProject();
        const long = 'x'.repeat(60);
        expect((await createVersion(id, `  ${long}  `)).json<Summary>().name).toBe(long);
        expect((await createVersion(id, 'a')).statusCode).toBe(201);
      });

      it('refuses a name the project has (409); another case or project may use it', async () => {
        const { id } = await createProject();
        const other = await createProject('Other');
        expect((await createVersion(id, 'Beta')).statusCode).toBe(201);
        const again = await createVersion(id, ' Beta ');
        expect(again.statusCode).toBe(409);
        expect(again.json()).toEqual({ error: 'DUPLICATE_VERSION_NAME' });
        expect((await createVersion(id, 'beta')).statusCode).toBe(201);
        expect((await createVersion(other.id, 'Beta')).statusCode).toBe(201);
        const names = (await listVersions(id)).json<{ versions: Summary[] }>().versions;
        expect(names.map((version) => version.name)).toEqual(['beta', 'Beta']);
      });

      it('lets exactly one of two concurrent versions with the same name through', async () => {
        const { id } = await createProject();
        const results = await Promise.all([createVersion(id, 'v1'), createVersion(id, 'v1')]);
        expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409]);
        expect((await listVersions(id)).json<{ versions: unknown[] }>().versions).toHaveLength(1);
      });

      it('answers 404 for an unknown project or version, and for another project’s version', async () => {
        const { id } = await createProject();
        const other = await createProject('Other');
        const made = (await createVersion(other.id, 'v1')).json<Summary>();
        const missing = randomUUID();
        for (const res of [
          await createVersion(missing, 'v1'),
          await listVersions(missing),
          await getVersion(missing, made.id),
        ]) {
          expect(res.statusCode).toBe(404);
          expect(res.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
        }
        for (const versionId of [randomUUID(), made.id]) {
          const res = await getVersion(id, versionId);
          expect(res.statusCode).toBe(404);
          expect(res.json()).toEqual({ error: 'VERSION_NOT_FOUND' });
        }
      });

      it('answers 400 for ids that are not uuids', async () => {
        const { id } = await createProject();
        const bad = await getVersion(id, 'v1');
        expect(bad.statusCode).toBe(400);
        expect(bad.json()).toMatchObject({
          error: 'INVALID_REQUEST',
          issues: [{ path: 'versionId' }],
        });
        expect((await createVersion('nope', 'v1')).statusCode).toBe(400);
        expect((await listVersions('nope')).statusCode).toBe(400);
      });
    });

    it('lets exactly one of two concurrent batches with the same baseVersion through', async () => {
      const { id } = await createProject();
      for (let round = 0; round < 5; round++) {
        const base = round * 2;
        const results = await Promise.all([
          append(id, { baseVersion: base, ...tokenOps(2, 100 + round * 10) }),
          append(id, { baseVersion: base, ...tokenOps(2, 200 + round * 10) }),
        ]);
        const codes = results.map((r) => r.statusCode).sort();
        expect(codes).toEqual([200, 409]);
        const conflict = results.find((r) => r.statusCode === 409);
        expect(conflict?.json()).toEqual({ error: 'VERSION_CONFLICT', currentVersion: base + 2 });
      }
      expect((await getProject(id)).version).toBe(10);
    });
  });
}
