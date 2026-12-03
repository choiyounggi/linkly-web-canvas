import { opSchema, type Op } from '@linkly/ir';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ProjectRepository } from './repository';

export const MAX_BATCH_OPS = 500;

const projectIdSchema = z.strictObject({ id: z.uuid() });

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
  })
  .refine((body) => body.ops.length === body.inverses.length, {
    message: 'ops and inverses must have the same length',
    path: ['inverses'],
  });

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

export function registerProjectRoutes(app: FastifyInstance, repository: ProjectRepository): void {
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
}
