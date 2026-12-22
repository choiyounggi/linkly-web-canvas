// Loads the packs a document pins (T4.1): checks each file against the hash
// the document pinned, runs the code, checks pack.json, finds every export it
// names and registers the pack. One pack failing never stops another.
import type { PackRef } from '@linkly/ir';
import {
  componentPackSchema,
  exportKey,
  PACK_EXPORTS,
  type ComponentPack,
  type ProviderSpec,
  type Registry,
  type ThemeSpec,
} from '@linkly/registry';
import { describeIssue, type PackFailure, type PackFailureCode, type PackFiles } from './protocol';
import { fillSharedModules } from './shared';

/** The largest `pack.js` (UTF-8 bytes) the runtime takes. */
export const PACK_CODE_MAX_BYTES = 10 * 1024 * 1024;
/** The largest `pack.css` (UTF-8 bytes) the runtime takes. */
export const PACK_CSS_MAX_BYTES = 2 * 1024 * 1024;

/** Why a file of `bytes` UTF-8 bytes is too large, or undefined when it fits (the limit itself fits). */
export function sizeProblem(file: 'code' | 'css', bytes: number): string | undefined {
  const max = file === 'code' ? PACK_CODE_MAX_BYTES : PACK_CSS_MAX_BYTES;
  const name = file === 'code' ? 'pack.js' : 'pack.css';
  return bytes > max ? `${name} is ${bytes} bytes, over the ${max} byte limit` : undefined;
}

/** SHA-256 of `bytes` as 64 lowercase hex characters (the form PackRef pins). */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Runs `code` as an ES module from a Blob URL and gives its namespace. The
 * runtime page has an opaque origin and fetches nothing itself: the editor
 * sends the code.
 */
export async function importBlobModule(code: string): Promise<unknown> {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    return (await import(/* @vite-ignore */ url)) as unknown;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A provider of a loaded pack, with the component its code exports. */
export interface LoadedProvider {
  component: unknown;
  spec: ProviderSpec;
}

/** A pack the runtime has registered, with what its Providers need. */
export interface LoadedPack {
  id: string;
  ref: PackRef;
  providers: readonly LoadedProvider[];
  theme?: ThemeSpec;
  cssVars?: NonNullable<ComponentPack['cssVars']>;
  /** `theme.factory`'s export; absent when the pack has none. */
  factory?: (theme: Record<string, unknown>) => unknown;
}

export interface PackLoadResult {
  /** Ids now loaded, in the order `load` listed them. */
  loaded: string[];
  failed: PackFailure[];
}

export interface PackLoaderOptions {
  registry: Registry;
  /** Where each pack's `<style data-lc-pack>` goes (into its head). */
  document: Document;
  /** Default `importBlobModule`. Tests pass a fake: jsdom cannot import a Blob URL. */
  importCode?: (code: string) => Promise<unknown>;
  /** Default `sha256Hex`. */
  digest?: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>;
  /** Called before the first import. Default `fillSharedModules()`. */
  shareModules?: () => void;
}

export interface PackLoader {
  /**
   * Makes `packs` the loaded set: removes a loaded pack left out or listed
   * with another ref, keeps one listed with the ref it has, loads the rest.
   * Calls run one after another, in call order. Never rejects.
   */
  load(packs: readonly PackFiles[]): Promise<PackLoadResult>;
  /** The loaded packs, in the order the last `load` listed them. */
  loaded(): readonly LoadedPack[];
}

class PackLoadError extends Error {
  constructor(
    readonly code: PackFailureCode,
    message: string,
  ) {
    super(message);
  }
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const sameRef = (a: PackRef, b: PackRef): boolean =>
  a.version === b.version &&
  a.adapter === b.adapter &&
  a.sha256 === b.sha256 &&
  a.cssSha256 === b.cssSha256;

interface Entry {
  pack: LoadedPack;
  style: HTMLStyleElement | null;
}

export function createPackLoader({
  registry,
  document,
  importCode = importBlobModule,
  digest = sha256Hex,
  shareModules = () => fillSharedModules(),
}: PackLoaderOptions): PackLoader {
  const encoder = new TextEncoder();
  const current = new Map<string, Entry>();
  let order: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  const unload = (id: string): void => {
    const entry = current.get(id);
    if (entry === undefined) return;
    current.delete(id);
    registry.unregisterPack(id);
    entry.style?.remove();
  };

  /** Checks, runs and registers one pack; throws PackLoadError. */
  const loadOne = async ({ id, ref, code, css, data }: PackFiles): Promise<Entry> => {
    const codeBytes = encoder.encode(code);
    const cssBytes = css === undefined ? undefined : encoder.encode(css);
    const tooLarge =
      sizeProblem('code', codeBytes.length) ??
      (cssBytes === undefined ? undefined : sizeProblem('css', cssBytes.length));
    if (tooLarge !== undefined) throw new PackLoadError('INVALID_PACK', tooLarge);

    const codeHash = await digest(codeBytes);
    if (codeHash !== ref.sha256) {
      throw new PackLoadError(
        'HASH_MISMATCH',
        `pack.js has sha256 ${codeHash}, but the document pins ${ref.sha256}`,
      );
    }
    if (ref.cssSha256 === undefined) {
      if (cssBytes !== undefined) {
        throw new PackLoadError('HASH_MISMATCH', 'pack.css came, but the document pins no CSS');
      }
    } else {
      if (cssBytes === undefined) {
        throw new PackLoadError('HASH_MISMATCH', `pack.css (sha256 ${ref.cssSha256}) is missing`);
      }
      const cssHash = await digest(cssBytes);
      if (cssHash !== ref.cssSha256) {
        throw new PackLoadError(
          'HASH_MISMATCH',
          `pack.css has sha256 ${cssHash}, but the document pins ${ref.cssSha256}`,
        );
      }
    }

    shareModules();
    let namespace: unknown;
    try {
      namespace = await importCode(code);
    } catch (error) {
      throw new PackLoadError('IMPORT_FAILED', `pack.js did not run: ${errorText(error)}`);
    }

    const parsed = componentPackSchema.safeParse(data);
    if (!parsed.success) {
      throw new PackLoadError('INVALID_PACK', `pack.json: ${describeIssue(parsed.error)}`);
    }
    const pack = parsed.data;
    if (pack.id !== id) {
      throw new PackLoadError('INVALID_PACK', `pack.json is pack ${pack.id}, not ${id}`);
    }
    if (pack.version !== ref.version) {
      throw new PackLoadError(
        'INVALID_PACK',
        `pack.json is version ${pack.version}, but the document pins ${ref.version}`,
      );
    }

    const table =
      typeof namespace === 'object' && namespace !== null
        ? (namespace as Record<string, unknown>)[PACK_EXPORTS]
        : undefined;
    if (typeof table !== 'object' || table === null) {
      throw new PackLoadError('MISSING_EXPORT', `pack.js does not export ${PACK_EXPORTS}`);
    }
    const exports = table as Record<string, unknown>;
    const missing: string[] = [];
    const need = (key: string): unknown => {
      const value = Object.hasOwn(exports, key) ? exports[key] : undefined;
      if (value === undefined || value === null) missing.push(key);
      return value;
    };
    const components = pack.components.map(({ manifest }) => ({
      manifest,
      component: need(exportKey(manifest.importPath, manifest.exportName ?? manifest.name)),
    }));
    const providers = (pack.providers ?? []).map((spec) => ({
      spec,
      component: need(exportKey(spec.importPath, spec.exportName)),
    }));
    let factory: LoadedPack['factory'];
    const factorySpec = pack.theme?.factory;
    if (factorySpec !== undefined) {
      const key = exportKey(factorySpec.importPath, factorySpec.exportName);
      const value = need(key);
      if (typeof value === 'function') factory = value as LoadedPack['factory'];
      else if (value !== undefined && value !== null) missing.push(`${key} (not a function)`);
    }
    if (missing.length > 0) {
      throw new PackLoadError('MISSING_EXPORT', `pack.js does not export ${missing.join(', ')}`);
    }

    const withComponents: ComponentPack = { ...pack, components };
    try {
      registry.registerPack(withComponents);
    } catch (error) {
      throw new PackLoadError('INVALID_PACK', errorText(error));
    }
    let style: HTMLStyleElement | null = null;
    if (css !== undefined) {
      style = document.createElement('style');
      style.setAttribute('data-lc-pack', id);
      style.textContent = css;
      document.head.append(style);
    }
    return {
      pack: {
        id,
        ref,
        providers,
        ...(pack.theme !== undefined && { theme: pack.theme }),
        ...(pack.cssVars !== undefined && { cssVars: pack.cssVars }),
        ...(factory !== undefined && { factory }),
      },
      style,
    };
  };

  const run = async (packs: readonly PackFiles[]): Promise<PackLoadResult> => {
    const wanted = new Map(packs.map((files) => [files.id, files]));
    for (const [id, entry] of [...current]) {
      const next = wanted.get(id);
      if (next === undefined || !sameRef(entry.pack.ref, next.ref)) unload(id);
    }
    order = packs.map(({ id }) => id);
    const loaded: string[] = [];
    const failed: PackFailure[] = [];
    // One at a time, so packs register in the order the document lists them.
    for (const files of packs) {
      if (current.has(files.id)) {
        loaded.push(files.id);
        continue;
      }
      try {
        current.set(files.id, await loadOne(files));
        loaded.push(files.id);
      } catch (error) {
        failed.push(
          error instanceof PackLoadError
            ? { id: files.id, code: error.code, message: error.message }
            : { id: files.id, code: 'IMPORT_FAILED', message: errorText(error) },
        );
      }
    }
    return { loaded, failed };
  };

  return {
    load(packs) {
      const result = queue.then(() => run(packs));
      queue = result.catch(() => undefined);
      return result;
    },
    loaded() {
      return order.flatMap((id) => {
        const entry = current.get(id);
        return entry === undefined ? [] : [entry.pack];
      });
    },
  };
}
