import path from 'node:path';
import { DiskPackStorage, type PackStorage } from '@linkly/pack-builder';
import type { PackAdapter } from '@linkly/registry';
import Fastify, { type FastifyInstance } from 'fastify';
import { SERVER_DATA_DIR } from './config';
import { PACK_ADAPTERS } from './packs/adapters';
import { registerProjectPackRoutes } from './packs/project-routes';
import type { PackBuildQueue } from './packs/queue';
import { registerPackRoutes } from './packs/routes';
import { InMemoryProjectRepository } from './projects/memory-repository';
import type { ProjectRepository } from './projects/repository';
import { registerProjectRoutes } from './projects/routes';
import type { SourceLimits } from './sources/extract';
import { DiskProjectFiles, type ProjectFiles } from './sources/project-files';
import { KeyedQueue, registerSourceRoutes } from './sources/routes';

/** Largest accepted request body; bigger ones get 413. */
export const BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** Fixed bodies for 4xx errors Fastify raises itself; any other 4xx is BAD_REQUEST. */
const CLIENT_ERRORS: Record<number, string> = {
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

export interface BuildAppOptions {
  logger?: boolean;
  /** Defaults to a fresh in-memory store. Closed when the app closes. */
  repository?: ProjectRepository;
  /** Adapters POST /packs/builds may name. Defaults to PACK_ADAPTERS. */
  packAdapters?: ReadonlyMap<string, PackAdapter>;
  /** Defaults to disk storage in apps/server/.data/packs. */
  packStorage?: PackStorage;
  /** Absent: pack builds are disabled (503). Closed when the app closes. */
  packQueue?: PackBuildQueue;
  /** Defaults to disk storage in apps/server/.data/projects. */
  projectFiles?: ProjectFiles;
  /** Source upload limits. Defaults to DEFAULT_SOURCE_LIMITS. */
  sourceLimits?: SourceLimits;
  /** The clock change sets are judged idle by, in ms. Defaults to Date.now. */
  now?: () => number;
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: BODY_LIMIT_BYTES });
  const repository = options.repository ?? new InMemoryProjectRepository();

  app.setErrorHandler((error: { statusCode?: number; message: string }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      // Fastify's message can echo request details; it goes to the log only.
      request.log.info({ err: error }, 'client error');
      return reply.code(status).send({ error: CLIENT_ERRORS[status] ?? 'BAD_REQUEST' });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'INTERNAL_ERROR' });
  });
  app.addHook('onClose', async () => {
    await repository.close();
    await options.packQueue?.close();
  });

  app.get('/health', async () => ({ status: 'ok' as const }));
  registerProjectRoutes(app, repository, { now: options.now ?? Date.now });
  registerPackRoutes(app, {
    adapters: options.packAdapters ?? PACK_ADAPTERS,
    storage: options.packStorage ?? new DiskPackStorage(path.join(SERVER_DATA_DIR, 'packs')),
    queue: options.packQueue,
  });
  const projectFiles =
    options.projectFiles ?? new DiskProjectFiles(path.join(SERVER_DATA_DIR, 'projects'));
  // One lock per project for uploads and project pack builds alike.
  const sourceLocks = new KeyedQueue();
  registerSourceRoutes(app, {
    repository,
    files: projectFiles,
    locks: sourceLocks,
    ...(options.sourceLimits === undefined ? {} : { limits: options.sourceLimits }),
  });
  registerProjectPackRoutes(app, {
    repository,
    files: projectFiles,
    queue: options.packQueue,
    locks: sourceLocks,
  });

  return app;
}
