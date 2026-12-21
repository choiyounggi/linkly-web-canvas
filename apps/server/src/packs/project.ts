// The project pack: components the user picked from their uploaded sources,
// built like any other pack. Its id and adapter version are fixed; its
// version is a hash of what it holds, so the same content is the same
// version and reuses the stored build.

import { createHash } from 'node:crypto';
import type { PackAdapter, RegisteredComponent } from '@linkly/registry';

export const PROJECT_PACK_ID = 'project';
export const PROJECT_ADAPTER_VERSION = '0.1.0';

/** What a project pack build starts from: everything but the exact versions. */
export interface ProjectPackDraft {
  /** Sorted by name. */
  components: RegisteredComponent<null>[];
  /** `src/vendor/<name>/…` → content, keys sorted. */
  files: Record<string, string>;
  /** npm package → range from the sources' package.json, keys sorted. */
  ranges: Record<string, string>;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** JSON with every object's keys sorted, so equal values give equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : item,
  );
}

/** `project-<project id>-<16 hex>`: the same request for the same project is the same job. */
export const projectJobId = (projectId: string, draft: ProjectPackDraft): string =>
  `project-${projectId.toLowerCase()}-${sha256(canonicalJson(draft)).slice(0, 16)}`;

/** `1.0.0-r<12 hex>` of the manifests (by name), the source files and the exact dependencies. */
export function projectPackVersion(
  components: readonly RegisteredComponent<null>[],
  files: Readonly<Record<string, string>>,
  dependencies: Readonly<Record<string, string>>,
): string {
  const manifests = components
    .map(({ manifest }) => manifest)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return `1.0.0-r${sha256(canonicalJson({ manifests, files, dependencies })).slice(0, 12)}`;
}

/** The adapter that builds `draft` with `dependencies` (exact versions); every file is `always` copied. */
export function projectAdapter(
  draft: ProjectPackDraft,
  dependencies: Readonly<Record<string, string>>,
): PackAdapter {
  return {
    id: PROJECT_PACK_ID,
    adapterVersion: PROJECT_ADAPTER_VERSION,
    install: { ...dependencies },
    pack: {
      id: PROJECT_PACK_ID,
      version: projectPackVersion(draft.components, draft.files, dependencies),
      components: draft.components,
      dependencies: { ...dependencies },
      source: { files: draft.files, always: Object.keys(draft.files).sort() },
    },
  };
}
