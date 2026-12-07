// portInUse / ensurePortFree against a real listener on a port the OS picks.
import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ensurePortFree, portInUse } from './ports';

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** Listens on `host` at a free port and returns the port. */
async function listen(host: string): Promise<number> {
  server = createServer();
  await new Promise<void>((resolve) => server?.listen(0, host, () => resolve()));
  return (server.address() as AddressInfo).port;
}

describe('portInUse and ensurePortFree', () => {
  it('sees a port taken on IPv4 loopback', async () => {
    const port = await listen('127.0.0.1');
    expect(await portInUse(port)).toBe(true);
  });

  it('throws, naming the port and its purpose, when the port is taken', async () => {
    const port = await listen('127.0.0.1');
    await expect(ensurePortFree(port, 'preview of login')).rejects.toThrow(
      `port ${port} (preview of login) is already in use`,
    );
  });

  it('finds a port free once its listener closed, and rejects a number that is not a port', async () => {
    const port = await listen('127.0.0.1');
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    expect(await portInUse(port)).toBe(false);
    await expect(ensurePortFree(port, 'canvas runtime')).resolves.toBeUndefined();
    await expect(portInUse(0)).rejects.toThrow(/not a TCP port/);
    await expect(portInUse(65536)).rejects.toThrow(/not a TCP port/);
  });
});
