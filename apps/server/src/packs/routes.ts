import { PACK_ID_MAX } from '@linkly/ir';
import {
  cacheKey,
  packCacheKey,
  storageKey,
  storedPackRef,
  type PackStorage,
} from '@linkly/pack-builder';
import { isExactVersion, PACK_FILES, type PackAdapter, type PackFile } from '@linkly/registry';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { adapterLabel, assertPackAdapters } from './adapters';
import { toPackRef, type PackBuildQueue } from './queue';

/** One row of `GET /packs/adapters`. */
export interface PackAdapterSummary {
  id: string;
  adapterVersion: string;
  /** The library's version (`pack.version`). */
  version: string;
  /** How many components the pack has. */
  components: number;
  /** The name users see. */
  label: string;
}

export interface PackRouteOptions {
  /** Adapters a build may name, by id. Checked here: an invalid one throws. */
  adapters: ReadonlyMap<string, PackAdapter>;
  storage: PackStorage;
  /** Absent when REDIS_URL is not set: build routes answer 503, file routes still work. */
  queue?: PackBuildQueue | undefined;
}

const packId = z.string().min(1).max(PACK_ID_MAX).regex(/^\S+$/, 'must not contain spaces');
const exactVersion = z.string().refine(isExactVersion, 'must be an exact version');

const buildBodySchema = z.strictObject({ adapter: packId });
const buildParamsSchema = z.strictObject({ jobId: z.string().min(1).max(1024) });
const fileParamsSchema = z.strictObject({
  id: packId,
  version: exactVersion,
  adapter: exactVersion,
  file: z.string(),
});

const CONTENT_TYPES: Record<PackFile, string> = {
  [PACK_FILES.code]: 'text/javascript; charset=utf-8',
  [PACK_FILES.css]: 'text/css; charset=utf-8',
  [PACK_FILES.data]: 'application/json',
};
const isPackFile = (file: string): file is PackFile => Object.hasOwn(CONTENT_TYPES, file);

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({
    error: 'INVALID_REQUEST',
    issues: error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  });
}

const buildsDisabled = (reply: FastifyReply) =>
  reply.code(503).send({ error: 'PACK_BUILDS_DISABLED' });
const packNotFound = (reply: FastifyReply) => reply.code(404).send({ error: 'PACK_NOT_FOUND' });

export function registerPackRoutes(app: FastifyInstance, options: PackRouteOptions): void {
  const { adapters, storage, queue } = options;
  assertPackAdapters(adapters);
  const summaries: PackAdapterSummary[] = [...adapters.values()]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((adapter) => ({
      id: adapter.id,
      adapterVersion: adapter.adapterVersion,
      version: adapter.pack.version,
      components: adapter.pack.components.length,
      label: adapterLabel(adapter.id),
    }));

  // Answered even when builds are disabled: the editor shows what could be built.
  app.get('/packs/adapters', async () => ({ adapters: summaries }));

  app.post('/packs/builds', async (request, reply) => {
    if (queue === undefined) return buildsDisabled(reply);
    const body = buildBodySchema.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const adapter = adapters.get(body.data.adapter);
    if (adapter === undefined) return reply.code(404).send({ error: 'UNKNOWN_ADAPTER' });
    const stored = await storedPackRef(adapter, storage);
    if (stored !== undefined) {
      return { state: 'succeeded' as const, ref: toPackRef(stored), cached: true };
    }
    const jobId = cacheKey(adapter);
    await queue.enqueue(jobId, { kind: 'adapter', adapter: adapter.id });
    return reply.code(202).send({ jobId, state: 'queued' as const });
  });

  app.get('/packs/builds/:jobId', async (request, reply) => {
    if (queue === undefined) return buildsDisabled(reply);
    const params = buildParamsSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const status = await queue.status(params.data.jobId);
    if (status === undefined) return reply.code(404).send({ error: 'BUILD_NOT_FOUND' });
    return status;
  });

  app.get('/packs/:id/:version/:adapter/:file', async (request, reply) => {
    const params = fileParamsSchema.safeParse(request.params);
    if (!params.success) return badRequest(reply, params.error);
    const { id, version, adapter, file } = params.data;
    if (!isPackFile(file)) return packNotFound(reply);
    const key = storageKey(packCacheKey(id, version, adapter));
    if (!(await storage.has(key, PACK_FILES.data))) return packNotFound(reply);
    const bytes = await storage.read(key, file);
    if (bytes === undefined) return packNotFound(reply);
    return reply
      .header('content-type', CONTENT_TYPES[file])
      .header('cache-control', 'public, max-age=31536000, immutable')
      .send(bytes);
  });
}
