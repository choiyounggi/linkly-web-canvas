import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';

describe('server app', () => {
  const app = buildApp();

  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns 200 with { status: "ok" }', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('returns 404 for an unknown path', async () => {
    const res = await app.inject({ method: 'GET', url: '/does-not-exist' });
    expect(res.statusCode).toBe(404);
  });

  it('returns 404 for a method that /health does not handle', async () => {
    const res = await app.inject({ method: 'POST', url: '/health' });
    expect(res.statusCode).toBe(404);
  });

  it('HEAD /health returns 200 with an empty body', async () => {
    const res = await app.inject({ method: 'HEAD', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
  });
});
