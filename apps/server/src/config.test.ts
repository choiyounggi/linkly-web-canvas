import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_PORT, parseDatabaseUrl, parseHost, parsePort } from './config';

describe('parsePort', () => {
  it('parses a valid port', () => {
    expect(parsePort('8080')).toBe(8080);
    expect(parsePort(' 4000 ')).toBe(4000);
  });

  it('falls back to 3000 when PORT is missing or blank', () => {
    expect(DEFAULT_PORT).toBe(3000);
    expect(parsePort(undefined)).toBe(3000);
    expect(parsePort('')).toBe(3000);
    expect(parsePort('   ')).toBe(3000);
  });

  it('rejects non-integer values', () => {
    expect(() => parsePort('abc')).toThrow('PORT must be an integer');
    expect(() => parsePort('30.5')).toThrow('PORT must be an integer');
    expect(() => parsePort('-1')).toThrow('PORT must be an integer');
  });

  it('accepts the range edges 1 and 65535 and rejects 0 and 65536', () => {
    expect(parsePort('1')).toBe(1);
    expect(parsePort('65535')).toBe(65535);
    expect(() => parsePort('0')).toThrow('between 1 and 65535');
    expect(() => parsePort('65536')).toThrow('between 1 and 65535');
  });
});

describe('parseHost', () => {
  it('binds to 0.0.0.0 when HOST is missing or blank', () => {
    expect(DEFAULT_HOST).toBe('0.0.0.0');
    expect(parseHost(undefined)).toBe('0.0.0.0');
    expect(parseHost('')).toBe('0.0.0.0');
    expect(parseHost('   ')).toBe('0.0.0.0');
  });

  it('uses the given HOST, trimmed', () => {
    expect(parseHost('127.0.0.1')).toBe('127.0.0.1');
    expect(parseHost(' localhost ')).toBe('localhost');
    expect(parseHost('::')).toBe('::');
  });

  it('rejects a HOST with spaces inside', () => {
    expect(() => parseHost('local host')).toThrow('HOST must be a hostname or IP address');
  });
});

describe('parseDatabaseUrl', () => {
  it('returns undefined when DATABASE_URL is missing or blank (in-memory store)', () => {
    expect(parseDatabaseUrl(undefined)).toBeUndefined();
    expect(parseDatabaseUrl('')).toBeUndefined();
    expect(parseDatabaseUrl('   ')).toBeUndefined();
  });

  it('uses the given postgres URL, trimmed', () => {
    expect(parseDatabaseUrl(' postgres://u:p@localhost:5432/db ')).toBe(
      'postgres://u:p@localhost:5432/db',
    );
    expect(parseDatabaseUrl('postgresql://localhost/db')).toBe('postgresql://localhost/db');
  });

  it('rejects a value that is not a postgres URL', () => {
    expect(() => parseDatabaseUrl('localhost:5432')).toThrow('postgres:// or postgresql://');
    expect(() => parseDatabaseUrl('mysql://localhost/db')).toThrow('got protocol "mysql:"');
    expect(() => parseDatabaseUrl('not a url')).toThrow('DATABASE_URL must be');
  });
});
