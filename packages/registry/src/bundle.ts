// What a built pack bundle looks like, shared by the pack builder (writes it),
// the canvas runtime (loads it) and the adapters (describe it). Values only;
// none of the three copies them.

import { isExactVersion } from '@linkly/ir';
import { z } from 'zod';
import { componentPackSchema, formatIssues } from './schema';
import type { ComponentPack } from './types';

/**
 * The global the canvas runtime fills before it imports a pack bundle:
 * `globalThis[SHARED_GLOBAL][specifier]` is the runtime's own module.
 */
export const SHARED_GLOBAL = '__LINKLY_SHARED__';

/**
 * Modules a pack bundle never contains. The builder turns each import of them
 * into a read of `globalThis[SHARED_GLOBAL][specifier]`, so the canvas has one
 * React.
 */
export const SHARED_MODULES = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
] as const;

/** The export of `pack.js` that holds every component, provider and theme factory by `exportKey`. */
export const PACK_EXPORTS = 'linklyExports';

/** The key of one import in `linklyExports`: `@mui/material#Button`. */
export const exportKey = (importPath: string, exportName: string): string =>
  `${importPath}#${exportName}`;

/** The files one build stores. `pack.css` is absent when the pack has no CSS. */
export const PACK_FILES = { code: 'pack.js', css: 'pack.css', data: 'pack.json' } as const;

export type PackFile = (typeof PACK_FILES)[keyof typeof PACK_FILES];

/** The server path of a stored pack file; the editor puts `/api` in front. */
export const packFilePath = (
  id: string,
  version: string,
  adapter: string,
  file: PackFile,
): string => `/packs/${encodeURIComponent(id)}/${version}/${adapter}/${file}`;

/**
 * How to build one npm library into a pack: what to install (exact versions,
 * shared modules left out) and the pack data (`component: null`) the build
 * stores as `pack.json`. `pack.id` is `id`; `pack.version` is the library's.
 */
export interface PackAdapter {
  id: string;
  /** Exact version of this adapter; `PackRef.adapter`. */
  adapterVersion: string;
  /** npm package → exact version. */
  install: Record<string, string>;
  /**
   * Compiles `entry`, a `.css` key of `pack.source.files`, with Tailwind into
   * `pack.css`. `install` must name `tailwindcss` and `@tailwindcss/cli` at one version.
   */
  tailwind?: { entry: string };
  pack: ComponentPack<null>;
}

// npm's package name rule, scoped or not.
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

const exactVersion = z.string().refine(isExactVersion, 'must be an exact version');

export const packAdapterSchema: z.ZodType<PackAdapter> = z
  .strictObject({
    id: z.string().regex(/^\S+$/, 'must be non-empty without spaces'),
    adapterVersion: exactVersion,
    install: z.record(z.string().regex(NPM_NAME, 'must be an npm package name'), exactVersion),
    tailwind: z.strictObject({ entry: z.string() }).exactOptional(),
    pack: componentPackSchema as z.ZodType<ComponentPack<null>>,
  })
  .superRefine((adapter, ctx) => {
    if (adapter.pack.id !== adapter.id) {
      ctx.addIssue({ code: 'custom', path: ['pack', 'id'], message: `must be ${adapter.id}` });
    }
    // A pack with its own sources (the project pack) may need no npm package.
    if (Object.keys(adapter.install).length === 0 && adapter.pack.source === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['install'],
        message: 'must name at least one package',
      });
    }
    for (const name of Object.keys(adapter.install)) {
      if ((SHARED_MODULES as readonly string[]).includes(name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['install', name],
          message: 'is shared with the canvas and must not be installed',
        });
      }
    }
    if (adapter.tailwind !== undefined) {
      const { entry } = adapter.tailwind;
      if (!entry.endsWith('.css') || !Object.hasOwn(adapter.pack.source?.files ?? {}, entry)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tailwind', 'entry'],
          message: `${JSON.stringify(entry)} is not a .css file in pack.source.files`,
        });
      }
      const version = adapter.install['tailwindcss'];
      if (version === undefined || adapter.install['@tailwindcss/cli'] !== version) {
        ctx.addIssue({
          code: 'custom',
          path: ['install'],
          message: 'must name tailwindcss and @tailwindcss/cli at the same version',
        });
      }
    }
    adapter.pack.components.forEach(({ component }, i) => {
      if (component !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['pack', 'components', i, 'component'],
          message: 'must be null (pack data only)',
        });
      }
    });
  });

/** `formatIssues` text for an adapter that fails `packAdapterSchema`, or undefined. */
export function packAdapterProblem(adapter: unknown): string | undefined {
  const parsed = packAdapterSchema.safeParse(adapter);
  return parsed.success ? undefined : formatIssues(parsed.error);
}
