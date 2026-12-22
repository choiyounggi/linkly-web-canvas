// The files of one pinned pack, fetched by the editor from its own origin
// (the runtime iframe has an opaque origin and fetches nothing), and the
// sentences that say why a pack did not load.
import type { PackFailureCode, PackFiles } from '@linkly/canvas-runtime/protocol';
import type { PackRef } from '@linkly/ir';
import {
  componentPackSchema,
  PACK_FILES,
  packFilePath,
  type ComponentPack,
  type PackFile,
} from '@linkly/registry';

/** Prefix of the server's pack paths (`packFilePath`), as every other API request. */
export const PACK_API_BASE = '/api';

/** Why the runtime refused a pack, as the user reads it. */
export const PACK_FAILURE_REASON: Readonly<Record<PackFailureCode, string>> = {
  HASH_MISMATCH: '파일이 고정된 해시와 다릅니다',
  IMPORT_FAILED: '코드를 실행하지 못했습니다',
  INVALID_PACK: '팩 설명이 올바르지 않습니다',
  MISSING_EXPORT: '필요한 내보내기가 없습니다',
};

/** A pack still loading when the canvas stopped (refused load, navigated frame): it never will. */
export const STOPPED_PACK_REASON = '캔버스가 멈춰 팩을 불러오지 못했습니다';

/** A pack file request failed: its HTTP status, or null when no answer came (network). */
export const fetchFailureReason = (status: number | null): string =>
  `팩 파일을 가져오지 못했습니다(${status ?? '네트워크 오류'})`;

/** The alert line above the palette for a pack that did not load. */
export const packFailureText = (id: string, reason: string): string =>
  `팩 ${id}을(를) 불러오지 못했습니다: ${reason}`;

export interface PackFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}
export type PackFetch = (url: string) => Promise<PackFetchResponse>;

export type FetchedPack = { ok: true; files: PackFiles } | { ok: false; reason: string };

/** The URL of one stored pack file: `/api/packs/<encoded id>/<version>/<adapter>/<file>`. */
export const packFileUrl = (id: string, ref: PackRef, file: PackFile, base = PACK_API_BASE) =>
  `${base}${packFilePath(id, ref.version, ref.adapter, file)}`;

class FetchFailure extends Error {
  constructor(readonly status: number | null) {
    super(`pack file request failed (${status ?? 'network'})`);
  }
}

export type FetchedPackData =
  { ok: true; data: ComponentPack<null> } | { ok: false; reason: string };

/**
 * pack.json alone of pack `id` at `ref`, checked like the runtime checks it
 * (and its id must be `id`): what an upgrade compares with the pinned version.
 */
export async function fetchPackData(
  id: string,
  ref: PackRef,
  fetch: PackFetch,
  base = PACK_API_BASE,
): Promise<FetchedPackData> {
  let text: string;
  try {
    const response = await fetch(packFileUrl(id, ref, PACK_FILES.data, base));
    if (!response.ok) return { ok: false, reason: fetchFailureReason(response.status) };
    text = await response.text();
  } catch {
    return { ok: false, reason: fetchFailureReason(null) };
  }
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, reason: PACK_FAILURE_REASON.INVALID_PACK };
  }
  const parsed = componentPackSchema.safeParse(data);
  if (!parsed.success || parsed.data.id !== id) {
    return { ok: false, reason: PACK_FAILURE_REASON.INVALID_PACK };
  }
  return { ok: true, data: parsed.data as ComponentPack<null> };
}

/**
 * pack.js, pack.json and (when the ref pins one) pack.css of pack `id` at
 * `ref`. Any request that fails or answers non-2xx fails the pack. A pack.json
 * that is not JSON is sent as null: the runtime refuses it as INVALID_PACK.
 */
export async function fetchPackFiles(
  id: string,
  ref: PackRef,
  fetch: PackFetch,
  base = PACK_API_BASE,
): Promise<FetchedPack> {
  const get = async (file: PackFile): Promise<string> => {
    let response: PackFetchResponse;
    try {
      response = await fetch(packFileUrl(id, ref, file, base));
    } catch {
      throw new FetchFailure(null);
    }
    if (!response.ok) throw new FetchFailure(response.status);
    try {
      return await response.text();
    } catch {
      throw new FetchFailure(null);
    }
  };
  try {
    const [code, dataText, css] = await Promise.all([
      get(PACK_FILES.code),
      get(PACK_FILES.data),
      ref.cssSha256 === undefined ? Promise.resolve(undefined) : get(PACK_FILES.css),
    ]);
    let data: unknown = null;
    try {
      data = JSON.parse(dataText) as unknown;
    } catch {
      // Left null: the runtime reports it as an invalid pack description.
    }
    return { ok: true, files: { id, ref, code, data, ...(css !== undefined && { css }) } };
  } catch (error) {
    return {
      ok: false,
      reason: fetchFailureReason(error instanceof FetchFailure ? error.status : null),
    };
  }
}
