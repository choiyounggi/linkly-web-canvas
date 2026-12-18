import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  parseDatabaseUrl,
  parseDirectory,
  parseHost,
  parsePort,
  parseRedisUrl,
  SERVER_DATA_DIR,
} from './config';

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

describe('parseRedisUrl', () => {
  it('returns undefined when REDIS_URL is missing or blank', () => {
    expect(parseRedisUrl(undefined)).toBeUndefined();
    expect(parseRedisUrl('  ')).toBeUndefined();
  });

  it('accepts redis:// and rediss:// URLs, trimmed', () => {
    expect(parseRedisUrl(' redis://localhost:6379 ')).toBe('redis://localhost:6379');
    expect(parseRedisUrl('rediss://cache.example:6380/1')).toBe('rediss://cache.example:6380/1');
  });

  it('rejects a value that is not a redis URL', () => {
    expect(() => parseRedisUrl('localhost:6379')).toThrow('got protocol "localhost:"');
    expect(() => parseRedisUrl('http://localhost')).toThrow('got protocol "http:"');
    expect(() => parseRedisUrl('not a url')).toThrow('REDIS_URL must be');
  });
});

describe('parseDirectory', () => {
  it('defaults to apps/server/.data, an absolute path inside the repo', () => {
    const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    expect(SERVER_DATA_DIR).toBe(path.join(serverDir, '.data'));
    expect(parseDirectory('X', undefined, '/fallback')).toBe('/fallback');
    expect(parseDirectory('X', ' ', '/fallback')).toBe('/fallback');
  });

  it('uses an absolute value, normalized', () => {
    expect(parseDirectory('X', '/srv/packs/../packs/', '/fallback')).toBe('/srv/packs/');
  });

  it('rejects a relative path, naming the setting', () => {
    expect(() => parseDirectory('LINKLY_PACK_WORK_DIR', 'work', '/f')).toThrow(
      'LINKLY_PACK_WORK_DIR must be an absolute path',
    );
    expect(() => parseDirectory('LINKLY_PROJECT_FILES_DIR', './projects', '/f')).toThrow(
      'LINKLY_PROJECT_FILES_DIR must be an absolute path, got "./projects"',
    );
  });
});
