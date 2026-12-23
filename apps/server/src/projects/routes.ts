import { EVENT_LABEL_MAX, groupChangeSets, opSchema, type ChangeSet, type Op } from '@linkly/ir';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ProjectRepository } from './repository';

export const MAX_BATCH_OPS = 500;

/** Most op rows one GET /projects/:id/oplog answers with; more is a 413. */
export const MAX_OPLOG_ROWS = 5000;

/** Longest version name, after trimming. */
export const VERSION_NAME_MAX = 60;

const projectIdSchema = z.strictObject({ id: z.uuid() });

const versionIdSchema = z.strictObject({ id: z.uuid(), versionId: z.uuid() });

const createVersionBodySchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(VERSION_NAME_MAX)
    // Postgres text cannot hold it.
    .refine((name) => !name.includes('\0'), 'must not contain a NUL character'),
});

const opLogQuerySchema = z.strictObject({
  from: z
    .string()
    .regex(/^[1-9]\d*$/, 'must be an integer of 1 or more')
    .transform(Number)
    .pipe(z.number().max(Number.MAX_SAFE_INTEGER)),
});

const createProjectBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
});

/**
 * Body of POST /projects/:id/ops. Contract: `inverses[i]` is the inverse of
 * `ops[i]`, in the same order as `ops` (not the reversed list applyOps
 * returns); both arrays have the same length.
 */
const appendOpsBodySchema = z
  .strictObject({
    baseVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    clientId: z.string().min(1).max(200),
    batchId: z.uuid(),
    ops: z.array(opSchema).min(1).max(MAX_BATCH_OPS),
    inverses: z.array(opSchema).max(MAX_BATCH_OPS),
    /** The edits the ops belong to, in op order; absent: the whole batch is one edit. */
    events: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
          count: z.number().int().min(1).max(MAX_BATCH_OPS),
          label: z.string().min(1).max(EVENT_LABEL_MAX),
        }),
      )
      .min(1)
      .max(MAX_BATCH_OPS)
      .optional(),
  })
  .refine((body) => body.ops.length === body.inverses.length, {
    message: 'ops and inverses must have the same length',
    path: ['inverses'],
  })
  .refine(
    (body) =>
      body.events === undefined ||
      body.events.reduce((sum, event) => sum + event.count, 0) === body.ops.length,
    { message: 'event counts must add up to the number of ops', path: ['events'] },
  )
  .refine(
    (body) =>
      body.events === undefined ||
      new Set(body.events.map((event) => event.id)).size === body.events.length,
    { message: 'event ids must differ within a batch', path: ['events'] },
  );

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({
    error: 'INVALID_REQUEST',
    issues: error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  });
}

const projectNotFound = (reply: FastifyReply) =>
  reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });

export interface ProjectRouteOptions {
  /** The clock change sets are judged idle by, in ms. */
  now: () => number;
}

export function registerProjectRoutes(
  app: FastifyInstance,
  repository: ProjectRepository,
  options: ProjectRouteOptions,
): void {
  /** The project's change sets, oldest first; null for an unknown project. */
  const changeSetsOf = async (id: string): Promise<ChangeSet[] | null> => {
    const log = await repository.listOpLog(id);
    if (log === null) return null;
    const closes = (await repository.listCloses(id)) ?? [];
    return groupChangeSets(log, closes, options.now());
  };

  app.post('/projects', async (request, reply) => {
    const body = createProjectBodySchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    return reply.code(201).send(await repository.createProject(body.data.name));
  });

  app.get('/projects/:id', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const project = await repository.getProject(params.data.id);
    if (project === null) return projectNotFound(reply);
    return project;
  });

  app.post('/projects/:id/ops', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = appendOpsBodySchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    // Store the ops exactly as sent: zod's output rebuilds objects in schema key order.
    const raw = request.body as { ops: Op[]; inverses: Op[] };
    const result = await repository.appendOps(params.data.id, {
      baseVersion: body.data.baseVersion,
      clientId: body.data.clientId,
      batchId: body.data.batchId,
      ops: raw.ops,
      inverses: raw.inverses,
      ...(body.data.events === undefined ? {} : { events: body.data.events }),
    });
    if (result.ok) return { version: result.version };
    switch (result.error) {
      case 'PROJECT_NOT_FOUND':
        return projectNotFound(reply);
      case 'INVALID_BATCH':
        return reply.code(400).send({ error: 'INVALID_REQUEST', message: result.message });
      case 'VERSION_CONFLICT':
        return reply
          .code(409)
          .send({ error: 'VERSION_CONFLICT', currentVersion: result.currentVersion });
      case 'BATCH_ID_REUSED':
        return reply.code(409).send({ error: 'BATCH_ID_REUSED' });
      case 'INVALID_OP':
        return reply.code(422).send({ error: 'INVALID_OP', code: result.code });
    }
  });

  app.get('/projects/:id/changesets', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const changeSets = await changeSetsOf(params.data.id);
    if (changeSets === null) return projectNotFound(reply);
    return { changeSets: changeSets.reverse() };
  });

  // The ops from `from` on with their inverses: what the editor rebuilds past documents from.
  app.get('/projects/:id/oplog', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const query = opLogQuerySchema.safeParse(request.query);
    if (!query.success) return badRequest(reply, query.error);
    const found = await repository.listOpsFrom(params.data.id, query.data.from);
    if (found === null) return projectNotFound(reply);
    const count = found.entries.length;
    if (count > MAX_OPLOG_ROWS) return reply.code(413).send({ error: 'OPLOG_TOO_LONG', count });
    return found;
  });

  // Closes the newest change set if it is still open; otherwise writes nothing.
  app.post('/projects/:id/changesets/close', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const changeSets = await changeSetsOf(params.data.id);
    if (changeSets === null) return projectNotFound(reply);
    const last = changeSets.at(-1);
    if (last === undefined || last.closed) return { closedAfter: null };
    // false: a close at this seq was written meanwhile (another request), so this one closed nothing.
    const added = await repository.addClose(params.data.id, last.lastSeq);
    return { closedAfter: added ? last.lastSeq : null };
  });

  // Names the document as the server has it now.
  app.post('/projects/:id/versions', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = createVersionBodySchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const result = await repository.createVersion(params.data.id, body.data.name);
    if (result.ok) return reply.code(201).send(result.version);
    if (result.error === 'PROJECT_NOT_FOUND') return projectNotFound(reply);
    return reply.code(409).send({ error: result.error });
  });

  app.get('/projects/:id/versions', async (request, reply) => {
    const params = projectIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const versions = await repository.listVersions(params.data.id);
    if (versions === null) return projectNotFound(reply);
    return { versions };
  });

  app.get('/projects/:id/versions/:versionId', async (request, reply) => {
    const params = versionIdSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const result = await repository.getVersion(params.data.id, params.data.versionId);
    if (!result.ok) return reply.code(404).send({ error: result.error });
    return result.version;
  });
}
