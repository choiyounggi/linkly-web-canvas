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
      body: { baseVersion: number; ops: Op[]; inverses: Op[]; batchId?: string },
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
