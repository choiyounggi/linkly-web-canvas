import Fastify, { type FastifyInstance } from 'fastify';
import { InMemoryProjectRepository } from './projects/memory-repository';
import type { ProjectRepository } from './projects/repository';
import { registerProjectRoutes } from './projects/routes';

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
  });

  app.get('/health', async () => ({ status: 'ok' as const }));
  registerProjectRoutes(app, repository);

  return app;
}
