import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { InMemoryProjectRepository } from './memory-repository';
import { describeRepositoryContract } from './repository.contract';

describeRepositoryContract('in-memory', async () => {
  const repository = new InMemoryProjectRepository();
  return { repository, snapshotVersionOf: (id) => repository.snapshotVersionOf(id) };
});

describe('InMemoryProjectRepository', () => {
  it('returns a copy of the document, so callers cannot change the stored one', async () => {
    const repo = new InMemoryProjectRepository();
    const { id } = await repo.createProject('Copy');
    const first = await repo.getProject(id);
    if (first === null) throw new Error('project missing');
    first.document.tokens['injected'] = { type: 'string', value: 'x' };
    const second = await repo.getProject(id);
    expect(second?.document.tokens).toEqual({});
  });

  it('stores ops as copies, so mutating the request afterwards changes nothing', async () => {
    const repo = new InMemoryProjectRepository();
    const { id } = await repo.createProject('Copy');
    const op = {
      t: 'setToken' as const,
      name: 'a',
      value: { type: 'string' as const, value: 'x' },
    };
    await repo.appendOps(id, {
      baseVersion: 0,
      clientId: 'c',
      batchId: randomUUID(),
      ops: [op],
      inverses: [{ t: 'setToken', name: 'a', value: null }],
    });
    op.value.value = 'changed';
    expect((await repo.getProject(id))?.document.tokens['a']).toEqual({
      type: 'string',
      value: 'x',
    });
  });

  it('has no snapshot version for an unknown id', () => {
    expect(new InMemoryProjectRepository().snapshotVersionOf(randomUUID())).toBeUndefined();
  });
});
