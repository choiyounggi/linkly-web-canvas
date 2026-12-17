import path from 'node:path';
import { DiskPackStorage, DockerRunner } from '@linkly/pack-builder';
import pg from 'pg';
import { buildApp } from './app';
import {
  parseDatabaseUrl,
  parseDirectory,
  parseHost,
  parsePort,
  parseRedisUrl,
  SERVER_DATA_DIR,
} from './config';
import { runMigrations } from './db/migrate';
import { PACK_ADAPTERS } from './packs/adapters';
import { BullPackBuildQueue, startPackBuildWorker } from './packs/queue';
import { InMemoryProjectRepository } from './projects/memory-repository';
import { PostgresProjectRepository } from './projects/postgres-repository';
import type { ProjectRepository } from './projects/repository';
import { DiskProjectFiles } from './sources/project-files';

const port = parsePort(process.env['PORT']);
const host = parseHost(process.env['HOST']);
const databaseUrl = parseDatabaseUrl(process.env['DATABASE_URL']);
const redisUrl = parseRedisUrl(process.env['REDIS_URL']);
const packStorageDir = parseDirectory(
  'LINKLY_PACK_STORAGE_DIR',
  process.env['LINKLY_PACK_STORAGE_DIR'],
  path.join(SERVER_DATA_DIR, 'packs'),
);
const packWorkDir = parseDirectory(
  'LINKLY_PACK_WORK_DIR',
  process.env['LINKLY_PACK_WORK_DIR'],
  path.join(SERVER_DATA_DIR, 'pack-work'),
);

const projectFilesDir = parseDirectory(
  'LINKLY_PROJECT_FILES_DIR',
  process.env['LINKLY_PROJECT_FILES_DIR'],
  path.join(SERVER_DATA_DIR, 'projects'),
);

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

const packStorage = new DiskPackStorage(packStorageDir);
const packQueue = redisUrl === undefined ? undefined : new BullPackBuildQueue({ url: redisUrl });

const app = buildApp({
  logger: true,
  repository,
  packStorage,
  projectFiles: new DiskProjectFiles(projectFilesDir),
  ...(packQueue === undefined ? {} : { packQueue }),
});
if (databaseUrl === undefined) {
  app.log.warn('DATABASE_URL is not set: projects are kept in memory and lost on restart.');
}
if (redisUrl === undefined) {
  app.log.warn('REDIS_URL is not set: pack builds are disabled; stored packs are still served.');
} else {
  const worker = startPackBuildWorker({
    redis: { url: redisUrl },
    adapters: PACK_ADAPTERS,
    storage: packStorage,
    runner: new DockerRunner(),
    workRoot: packWorkDir,
  });
  // An unhandled 'error' event would crash the process; a lost Redis connection is logged.
  worker.on('error', (error) => app.log.error(error));
  app.addHook('onClose', async () => {
    await worker.close();
  });
}

try {
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
