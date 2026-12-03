import { buildApp } from './app';
import { parseHost, parsePort } from './config';

const port = parsePort(process.env['PORT']);
const host = parseHost(process.env['HOST']);
const app = buildApp({ logger: true });

try {
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
