import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 3000;

/** Parses a TCP port from an environment value. Missing or blank → DEFAULT_PORT. */
export function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_PORT;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`PORT must be an integer between 1 and 65535, got "${value}".`);
  }
  const port = Number(trimmed);
  if (port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535, got "${value}".`);
  }
  return port;
}

/** All interfaces, so the server is reachable from outside a container. */
export const DEFAULT_HOST = '0.0.0.0';

/** Parses the bind address from an environment value. Missing or blank → DEFAULT_HOST. */
export function parseHost(value: string | undefined): string {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_HOST;
  }
  const trimmed = value.trim();
  if (/\s/.test(trimmed)) {
    throw new Error(`HOST must be a hostname or IP address without spaces, got "${value}".`);
  }
  return trimmed;
}

/**
 * Parses DATABASE_URL. Missing or blank → undefined (the server then keeps
 * projects in memory). Anything else must be a postgres:// or postgresql:// URL.
 */
export function parseDatabaseUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('DATABASE_URL must be a postgres:// or postgresql:// URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(
      `DATABASE_URL must be a postgres:// or postgresql:// URL, got protocol "${url.protocol}".`,
    );
  }
  return trimmed;
}

/**
 * Parses REDIS_URL. Missing or blank → undefined (pack builds are then
 * disabled). Anything else must be a redis:// or rediss:// URL.
 */
export function parseRedisUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('REDIS_URL must be a redis:// or rediss:// URL.');
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error(
      `REDIS_URL must be a redis:// or rediss:// URL, got protocol "${url.protocol}".`,
    );
  }
  return trimmed;
}

/** `apps/server/.data`, absolute: built packs and build work folders live under it by default. */
export const SERVER_DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../.data',
);

/**
 * Parses a folder setting (LINKLY_PACK_STORAGE_DIR, LINKLY_PACK_WORK_DIR,
 * LINKLY_PROJECT_FILES_DIR).
 * Missing or blank → `fallback`; anything else must be an absolute path.
 */
export function parseDirectory(name: string, value: string | undefined, fallback: string): string {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const trimmed = value.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`${name} must be an absolute path, got "${value}".`);
  }
  return path.normalize(trimmed);
}
