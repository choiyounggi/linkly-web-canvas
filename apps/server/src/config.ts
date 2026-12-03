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
