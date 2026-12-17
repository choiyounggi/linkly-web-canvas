import type { PackRef } from '@linkly/ir';
import { OUTPUT_LIMIT_BYTES, PackBuildError } from '@linkly/pack-builder';
import { describe, expect, it } from 'vitest';
import {
  buildState,
  enqueueAction,
  failureReason,
  parseFailure,
  statusFromJob,
  tailText,
  toPackRef,
} from './queue';

const REF = { version: '6.1.6', adapter: '0.1.0', sha256: 'b'.repeat(64) };

describe('enqueueAction', () => {
  it.each([
    ['waiting', 'reuse'],
    ['delayed', 'reuse'],
    ['active', 'reuse'],
    ['prioritized', 'reuse'],
    ['waiting-children', 'reuse'],
    ['completed', 'replace'],
    ['failed', 'replace'],
    ['unknown', 'replace'],
  ] as const)('an existing %s job → %s', (state, action) => {
    expect(enqueueAction(state)).toBe(action);
  });

  it('no job under the id → add', () => {
    expect(enqueueAction(undefined)).toBe('add');
  });
});

describe('statusFromJob', () => {
  it('a failed job with an `INSTALL_FAILED: …` reason → error.code INSTALL_FAILED, no ref', () => {
    expect(
      statusFromJob({
        state: 'failed',
        failedReason: 'INSTALL_FAILED: npm install exited with code 1',
        returnvalue: null,
        log: 'npm error 404',
      }),
    ).toEqual({
      state: 'failed',
      error: { code: 'INSTALL_FAILED', message: 'npm install exited with code 1' },
      log: 'npm error 404',
    });
  });

  it('a failed job whose reason has no code → INTERNAL_ERROR', () => {
    expect(statusFromJob({ state: 'failed', failedReason: 'job stalled', log: '' })?.error).toEqual(
      { code: 'INTERNAL_ERROR', message: 'job stalled' },
    );
  });

  it('a completed job → succeeded with its ref and no error', () => {
    expect(statusFromJob({ state: 'completed', returnvalue: { ref: REF }, log: 'done' })).toEqual({
      state: 'succeeded',
      ref: REF,
      log: 'done',
    });
  });

  it.each([
    ['waiting', 'queued'],
    ['active', 'running'],
  ] as const)('a %s job → %s with neither ref nor error', (state, apiState) => {
    expect(statusFromJob({ state, log: '' })).toEqual({ state: apiState, log: '' });
  });

  it('a job BullMQ no longer knows → undefined', () => {
    expect(statusFromJob({ state: 'unknown', log: '' })).toBeUndefined();
  });

  it('keeps only the last 200 KB of the log', () => {
    const status = statusFromJob({ state: 'active', log: 'x'.repeat(OUTPUT_LIMIT_BYTES + 1) });
    expect(status?.log).toHaveLength(OUTPUT_LIMIT_BYTES);
  });
});

describe('failureReason', () => {
  it('a PackBuildError → `CODE: message`, which reads back as that code', () => {
    const reason = failureReason(new PackBuildError('BUNDLE_FAILED', 'bundle exited with code 1'));
    expect(reason).toBe('BUNDLE_FAILED: bundle exited with code 1');
    expect(parseFailure(reason)).toEqual({
      code: 'BUNDLE_FAILED',
      message: 'bundle exited with code 1',
    });
  });

  it('any other error → no build code: it reads back as INTERNAL_ERROR', () => {
    const reason = failureReason(new Error('EACCES: permission denied'));
    expect(reason).not.toMatch(/^EACCES/);
    expect(parseFailure(reason)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'EACCES: permission denied',
    });
    expect(parseFailure(failureReason('thrown string')).code).toBe('INTERNAL_ERROR');
  });
});

describe('buildState', () => {
  it('maps BullMQ states to queued, running, succeeded and failed', () => {
    expect(buildState('waiting')).toBe('queued');
    expect(buildState('delayed')).toBe('queued');
    expect(buildState('prioritized')).toBe('queued');
    expect(buildState('waiting-children')).toBe('queued');
    expect(buildState('active')).toBe('running');
    expect(buildState('completed')).toBe('succeeded');
    expect(buildState('failed')).toBe('failed');
  });

  it('reports a job that does not exist as undefined', () => {
    expect(buildState('unknown')).toBeUndefined();
  });
});

describe('parseFailure', () => {
  it('splits CODE: message', () => {
    expect(parseFailure('INSTALL_FAILED: npm install exited with code 1')).toEqual({
      code: 'INSTALL_FAILED',
      message: 'npm install exited with code 1',
    });
  });

  it('keeps a multi-line message whole', () => {
    expect(parseFailure('BUNDLE_FAILED: a\nb')).toEqual({ code: 'BUNDLE_FAILED', message: 'a\nb' });
  });

  it('reports a reason without a code, or none, as INTERNAL_ERROR', () => {
    expect(parseFailure('job stalled more than allowable limit')).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'job stalled more than allowable limit',
    });
    expect(parseFailure(undefined)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'unknown failure',
    });
  });
});

describe('tailText', () => {
  it('keeps text at the limit unchanged and cuts longer text to its last bytes', () => {
    expect(tailText('abcdef', 6)).toBe('abcdef');
    expect(tailText('abcdefgh', 6)).toBe('cdefgh');
    expect(tailText('', 6)).toBe('');
  });

  it('drops a character cut in half at the start', () => {
    // '가' is 3 bytes; keeping 4 bytes of '가나' cuts '가'.
    expect(tailText('가나', 4)).toBe('나');
  });

  it('defaults to the 200 KB output limit', () => {
    const text = 'x'.repeat(OUTPUT_LIMIT_BYTES + 10);
    expect(tailText(text)).toHaveLength(OUTPUT_LIMIT_BYTES);
  });
});

describe('toPackRef', () => {
  it('passes the builder ref through as an IR PackRef', () => {
    const ref: PackRef = toPackRef({ version: '1.0.0', adapter: '0.1.0', sha256: 'a'.repeat(64) });
    expect(ref).toEqual({ version: '1.0.0', adapter: '0.1.0', sha256: 'a'.repeat(64) });
  });
});
