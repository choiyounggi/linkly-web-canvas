import type { PackRef } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchFailureReason,
  fetchPackData,
  fetchPackFiles,
  PACK_FAILURE_REASON,
  packFailureText,
  packFileUrl,
  type PackFetch,
} from './packFiles';

const REF: PackRef = { version: '1.2.0', adapter: '0.3.1', sha256: 'a'.repeat(64) };

const ok = (body: string) => ({ ok: true, status: 200, text: async () => body });

describe('packFileUrl', () => {
  it('puts /api in front of the server path, the id encoded', () => {
    expect(packFileUrl('@mui/material', REF, 'pack.js')).toBe(
      '/api/packs/%40mui%2Fmaterial/1.2.0/0.3.1/pack.js',
    );
    expect(packFileUrl('alpha', REF, 'pack.json', '')).toBe('/packs/alpha/1.2.0/0.3.1/pack.json');
  });
});

describe('fetchPackFiles', () => {
  it('fetches code and data (no CSS when none is pinned) with the encoded id', async () => {
    const fetch = vi.fn<PackFetch>(async (url) =>
      ok(url.endsWith('.json') ? '{"id":"@a/b"}' : 'code'),
    );
    const result = await fetchPackFiles('@a/b', REF, fetch);
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([
      '/api/packs/%40a%2Fb/1.2.0/0.3.1/pack.js',
      '/api/packs/%40a%2Fb/1.2.0/0.3.1/pack.json',
    ]);
    expect(result).toEqual({
      ok: true,
      files: { id: '@a/b', ref: REF, code: 'code', data: { id: '@a/b' } },
    });
  });

  it('fetches the CSS when the ref pins one', async () => {
    const ref = { ...REF, cssSha256: 'c'.repeat(64) };
    const fetch = vi.fn<PackFetch>(async (url) => ok(url.endsWith('.json') ? '{}' : url));
    const result = await fetchPackFiles('alpha', ref, fetch);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.ok && result.files.css).toBe('/api/packs/alpha/1.2.0/0.3.1/pack.css');
  });

  it('fails with the HTTP status of a file that does not come', async () => {
    const fetch: PackFetch = async (url) =>
      url.endsWith('.json') ? { ok: false, status: 404, text: async () => '' } : ok('code');
    expect(await fetchPackFiles('alpha', REF, fetch)).toEqual({
      ok: false,
      reason: '팩 파일을 가져오지 못했습니다(404)',
    });
  });

  it('fails without a status when the request itself fails (network)', async () => {
    const fetch: PackFetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await fetchPackFiles('alpha', REF, fetch)).toEqual({
      ok: false,
      reason: '팩 파일을 가져오지 못했습니다(네트워크 오류)',
    });
  });

  it('sends data null for a pack.json that is not JSON, or empty', async () => {
    for (const body of ['not json', '']) {
      const fetch: PackFetch = async (url) => ok(url.endsWith('.json') ? body : 'code');
      const result = await fetchPackFiles('alpha', REF, fetch);
      expect(result).toEqual({
        ok: true,
        files: { id: 'alpha', ref: REF, code: 'code', data: null },
      });
    }
  });
});

describe('fetchPackData', () => {
  const PACK_JSON = JSON.stringify({
    id: 'alpha',
    version: '1.2.0',
    components: [],
    dependencies: {},
  });

  it('fetches pack.json alone and gives the checked pack', async () => {
    const fetch = vi.fn<PackFetch>(async () => ok(PACK_JSON));
    const result = await fetchPackData('alpha', REF, fetch);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/packs/alpha/1.2.0/0.3.1/pack.json',
    ]);
    expect(result).toEqual({ ok: true, data: JSON.parse(PACK_JSON) as unknown });
  });

  it('fails with the HTTP status, or 네트워크 오류 when no answer comes', async () => {
    const missing: PackFetch = async () => ({ ok: false, status: 404, text: async () => '' });
    expect(await fetchPackData('alpha', REF, missing)).toEqual({
      ok: false,
      reason: '팩 파일을 가져오지 못했습니다(404)',
    });
    const offline: PackFetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await fetchPackData('alpha', REF, offline)).toEqual({
      ok: false,
      reason: '팩 파일을 가져오지 못했습니다(네트워크 오류)',
    });
  });

  it('fails as an invalid pack for empty text, not JSON, a bad pack, or another id', async () => {
    const invalid = { ok: false, reason: '팩 설명이 올바르지 않습니다' };
    for (const body of ['', 'not json', '{"id":"alpha"}', PACK_JSON.replace('alpha', 'beta')]) {
      expect(await fetchPackData('alpha', REF, async () => ok(body))).toEqual(invalid);
    }
  });
});

describe('failure sentences', () => {
  it('has one sentence per runtime failure code and one for a fetch', () => {
    expect(PACK_FAILURE_REASON).toEqual({
      HASH_MISMATCH: '파일이 고정된 해시와 다릅니다',
      IMPORT_FAILED: '코드를 실행하지 못했습니다',
      INVALID_PACK: '팩 설명이 올바르지 않습니다',
      MISSING_EXPORT: '필요한 내보내기가 없습니다',
    });
    expect(fetchFailureReason(500)).toBe('팩 파일을 가져오지 못했습니다(500)');
  });

  it('names the pack in the alert line', () => {
    expect(packFailureText('beta', PACK_FAILURE_REASON.HASH_MISMATCH)).toBe(
      '팩 beta을(를) 불러오지 못했습니다: 파일이 고정된 해시와 다릅니다',
    );
  });
});
