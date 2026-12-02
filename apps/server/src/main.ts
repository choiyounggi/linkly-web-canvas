import { buildApp } from './app';
import { parsePort } from './config';

const port = parsePort(process.env['PORT']);
const app = buildApp({ logger: true });

try {
  await app.listen({ port, host: 'localhost' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
