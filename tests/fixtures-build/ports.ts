// Whether a local TCP port is free. A server left on a port (an earlier run,
// another worktree) would answer the readiness check while the new
// `--strictPort` process dies, and the run would compare against an old build.
import { createServer } from 'node:net';

/** Loopback addresses a dev server on `localhost` may listen on. */
const HOSTS = ['127.0.0.1', '::1'] as const;

/** Resolves true when something listens on `port` at `host` (EADDRINUSE), false otherwise. */
function busyAt(port: number, host: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(true);
      // No IPv6 loopback on this machine: nothing can listen there either.
      else if (error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT') resolve(false);
      else reject(error);
    });
    probe.listen({ port, host, exclusive: true }, () => {
      probe.close(() => resolve(false));
    });
  });
}

/** True when anything listens on `port` on an IPv4 or IPv6 loopback address. */
export async function portInUse(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`port ${port} is not a TCP port`);
  }
  for (const host of HOSTS) if (await busyAt(port, host)) return true;
  return false;
}

/** Throws, naming the port and what it was for, when `port` is already taken. */
export async function ensurePortFree(port: number, purpose: string): Promise<void> {
  if (await portInUse(port)) {
    throw new Error(
      `port ${port} (${purpose}) is already in use: stop the process listening there and run again`,
    );
  }
}
