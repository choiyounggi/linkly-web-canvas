import pg from 'pg';
import { buildApp } from './app';
import { parseDatabaseUrl, parseHost, parsePort } from './config';
import { runMigrations } from './db/migrate';
import { InMemoryProjectRepository } from './projects/memory-repository';
import { PostgresProjectRepository } from './projects/postgres-repository';
import type { ProjectRepository } from './projects/repository';

const port = parsePort(process.env['PORT']);
const host = parseHost(process.env['HOST']);
const databaseUrl = parseDatabaseUrl(process.env['DATABASE_URL']);

let repository: ProjectRepository;
if (databaseUrl === undefined) {
  repository = new InMemoryProjectRepository();
} else {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  // An idle connection dropping (e.g. Postgres restarting) must not crash the process.
  pool.on('error', (error) => {
    console.error(`Postgres pool error: ${error.message}`);
  });
  await runMigrations(pool);
  repository = new PostgresProjectRepository(pool, true);
}

const app = buildApp({ logger: true, repository });
if (databaseUrl === undefined) {
  app.log.warn('DATABASE_URL is not set: projects are kept in memory and lost on restart.');
}

try {
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
