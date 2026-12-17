import type { PackRef } from '@linkly/ir';
import { OUTPUT_LIMIT_BYTES } from '@linkly/pack-builder';
import { describe, expect, it } from 'vitest';
import { buildState, parseFailure, tailText, toPackRef } from './queue';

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
