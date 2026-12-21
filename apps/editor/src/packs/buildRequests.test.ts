import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILD_TIMEOUT_MS,
  BUILD_TIMEOUT_TEXT,
  createRequestPool,
  POLL_INTERVAL_MS,
  pollBuild,
  REQUEST_TIMEOUT_MS,
  type PackAddFetch,
  type PackFetchResponse,
} from './buildRequests';

const REF = { version: '1.0.0', adapter: '0.1.0', sha256: 'c'.repeat(64) };
const answer = (status: number, body: unknown): PackFetchResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

describe('pollBuild', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Answers each poll with the next of `polls` (the last repeats). */
  const poll = (polls: PackFetchResponse[], stale = () => false) => {
    const urls: string[] = [];
    const fetch: PackAddFetch = async (url) => {
      urls.push(url);
      return polls[Math.min(urls.length - 1, polls.length - 1)]!;
    };
    const ended = pollBuild({
      pool: createRequestPool(fetch),
      base: '/api',
      jobId: 'project@1.0.0',
      now: () => Date.now(),
      stale,
    });
    return { ended, urls };
  };

  it('polls once a second until it succeeds, with the dependencies', async () => {
    const { ended, urls } = poll([
      answer(200, { state: 'running', log: '' }),
      answer(200, { state: 'succeeded', ref: REF, log: '', dependencies: { clsx: '2.1.1', x: 1 } }),
    ]);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(urls).toEqual(['/api/packs/builds/project%401.0.0']);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await expect(ended).resolves.toEqual({
      kind: 'succeeded',
      ref: REF,
      dependencies: { clsx: '2.1.1' },
    });
  });

  it('reports a failed build with its log, and a bad answer as a request failure', async () => {
    const failed = poll([
      answer(200, { state: 'failed', error: { code: 'BUNDLE_FAILED', message: 'm' }, log: 'L' }),
    ]);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await expect(failed.ended).resolves.toEqual({
      kind: 'failed',
      code: 'BUNDLE_FAILED',
      message: 'm',
      log: 'L',
    });
    const broken = poll([answer(500, {})]);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await expect(broken.ended).resolves.toEqual({
      kind: 'error',
      text: '팩 빌드 요청이 실패했습니다(500)',
    });
  });

  it('gives up after 10 minutes, and stops at once when stale', async () => {
    const slow = poll([answer(200, { state: 'running', log: '' })]);
    await vi.advanceTimersByTimeAsync(BUILD_TIMEOUT_MS + POLL_INTERVAL_MS);
    await expect(slow.ended).resolves.toEqual({ kind: 'error', text: BUILD_TIMEOUT_TEXT });

    const gone = poll([answer(200, { state: 'running', log: '' })], () => true);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await expect(gone.ended).resolves.toEqual({ kind: 'stale' });
    expect(gone.urls).toEqual([]);
  });
});

describe('createRequestPool', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('times out after the given time, 30 s by default, and stopAll aborts', async () => {
    const pool = createRequestPool(() => new Promise<PackFetchResponse>(() => {}));
    const first = pool.request('/a');
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await expect(first).resolves.toEqual({ status: 'timeout', ok: false, body: undefined });

    const longer = pool.request('/b', undefined, REQUEST_TIMEOUT_MS * 4);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    pool.stopAll();
    await expect(longer).resolves.toEqual({ status: null, ok: false, body: undefined });
  });

  it('reads a body that is not JSON as undefined', async () => {
    const pool = createRequestPool(async () => ({
      ok: true,
      status: 200,
      json: () => Promise.reject(new SyntaxError('no')),
    }));
    await expect(pool.request('/c')).resolves.toEqual({ status: 200, ok: true, body: undefined });
  });
});
