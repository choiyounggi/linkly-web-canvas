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
