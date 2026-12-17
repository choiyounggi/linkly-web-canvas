// Rules for `doc.packs`, the component packs a project pins. Shared by the
// setPack op and validateDocument; the registry reuses isExactVersion.

import type { CanvasDocument, NodeId, PackRef } from './types';

/**
 * `1.2.3` or `1.0.0-beta.1` by semver 2.0 (no leading zero in a number or a
 * numeric prerelease part): no range (`^`, `~`, `*`, `x`), no tag, no build metadata.
 */
const NUMBER = '(0|[1-9]\\d*)';
const PRERELEASE_PART = '(0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const EXACT_VERSION = new RegExp(
  `^${NUMBER}\\.${NUMBER}\\.${NUMBER}(-${PRERELEASE_PART}(\\.${PRERELEASE_PART})*)?$`,
);
const SHA256 = /^[0-9a-f]{64}$/;
/** npm's limit on a package name. */
export const PACK_ID_MAX = 214;
/** Always available to every project, so never pinned in `doc.packs`. */
export const BUILTIN_PACK_ID = '@linkly/ui-kit';
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** An exact version a project can pin: `1.2.3`, `1.0.0-beta.1`. */
export function isExactVersion(version: string): boolean {
  return EXACT_VERSION.test(version);
}

/** Why `id` cannot be a key of `doc.packs`, or undefined when it can. */
export function packIdProblem(id: string): string | undefined {
  if (id.length === 0 || id.length > PACK_ID_MAX || /\s/.test(id)) {
    return `pack id ${JSON.stringify(id)} must be 1 to ${PACK_ID_MAX} characters without spaces`;
  }
  if (id === BUILTIN_PACK_ID) return `${BUILTIN_PACK_ID} is built in and is not pinned`;
  if (RESERVED_NAMES.has(id)) return `pack id ${JSON.stringify(id)} is a reserved name`;
  return undefined;
}

/** Each field of `ref` that breaks its rule, with the reason. */
export function packRefProblems(ref: PackRef): { field: keyof PackRef; message: string }[] {
  const out: { field: keyof PackRef; message: string }[] = [];
  for (const field of ['version', 'adapter'] as const) {
    if (!isExactVersion(ref[field])) {
      out.push({
        field,
        message: `${field} ${JSON.stringify(ref[field])} is not an exact version such as 1.2.3`,
      });
    }
  }
  for (const field of ['sha256', 'cssSha256'] as const) {
    const value = ref[field];
    if (value !== undefined && !SHA256.test(value)) {
      out.push({
        field,
        message: `${field} ${JSON.stringify(value)} is not 64 lowercase hex characters`,
      });
    }
  }
  return out;
}

/** Instance nodes whose component comes from pack `id`. */
export function packUsages(doc: CanvasDocument, id: string): NodeId[] {
  return Object.values(doc.nodes)
    .filter((node) => node.component?.source === 'pack' && node.component.pack === id)
    .map((node) => node.id);
}
