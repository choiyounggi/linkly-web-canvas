// What the code generator Worker does with one request. Kept apart from
// codegen.worker.ts so tests (and a fake client) can call it directly.
import {
  CodegenError,
  generateProject,
  planProjectWrite,
  viteReactAdapter,
  type FrameworkAdapter,
  type PageEntry,
} from '@linkly/codegen';
import type { CanvasDocument } from '@linkly/ir';
import { createRegistry, type ComponentPack, type Registry } from '@linkly/registry';
import { uiKitPackData } from '@linkly/ui-kit/data';
import { strToU8, zipSync, type Zippable } from 'fflate';
import type { CodegenFailure, CodegenRequest, CodegenResponse } from './protocol';

/** The folder every zip entry sits in. */
export const ZIP_ROOT = 'linkly-app';

/**
 * 1980-01-01 00:00, the earliest zip date, for every entry so the same
 * document gives the same bytes. Built from local fields, and at each zip:
 * fflate writes the Date's local time, so this is 1980-01-01 00:00 in the
 * archive in every time zone (the UTC instant would be 1979 west of
 * Greenwich, which fflate refuses).
 */
const zipMtime = (): Date => new Date(1980, 0, 1);

type PackData = readonly ComponentPack<null>[];

/** The last registry made, and the packs it was made for (as JSON). */
let cached: { key: string; registry: Registry<null> } | null = null;

/**
 * The ui-kit pack, then `packs` (data only: the worker never renders a
 * component). Made again only when the set of packs changes.
 */
function registryFor(packs: PackData): Registry<null> {
  const key = JSON.stringify(packs);
  if (cached?.key === key) return cached.registry;
  const registry = createRegistry<null>();
  registry.registerPack(uiKitPackData);
  for (const pack of packs) registry.registerPack(pack);
  cached = { key, registry };
  return registry;
}

/** generateProject, plus which view file each page got (read from the routes the adapter is given). */
async function generate(doc: CanvasDocument, packs: PackData) {
  let pages: PageEntry[] = [];
  const adapter: FrameworkAdapter = {
    id: viteReactAdapter.id,
    emitRoutes(entries) {
      pages = entries;
      return viteReactAdapter.emitRoutes(entries);
    },
  };
  const { files } = await generateProject(doc, { registry: registryFor(packs), adapter });
  const paths = new Set(files.map((file) => file.path));
  const views: Record<string, string> = {};
  for (const { pageId, name } of pages) {
    const view = `src/pages/${name}/${name}.view.tsx`;
    if (paths.has(view)) views[pageId] = view;
  }
  return { files, views };
}

/** The project as it would be written to an empty folder, under `linkly-app/`. */
async function zip(doc: CanvasDocument, packs: PackData): Promise<Uint8Array> {
  const project = await generateProject(doc, { registry: registryFor(packs) });
  const plan = await planProjectWrite(project, () => undefined);
  const entries: Zippable = {};
  const mtime = zipMtime();
  for (const file of plan.writes) {
    entries[`${ZIP_ROOT}/${file.path}`] = [strToU8(file.content), { mtime }];
  }
  return zipSync(entries);
}

export function toFailure(error: unknown): CodegenFailure {
  if (error instanceof CodegenError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.nodeId !== undefined && { nodeId: error.nodeId }),
    };
  }
  return { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error) };
}

/** Never rejects: whatever goes wrong comes back as `ok: false`. */
export async function handleRequest(request: CodegenRequest): Promise<CodegenResponse> {
  const { id } = request;
  const packs = request.packs ?? [];
  try {
    if (request.kind === 'zip') return { id, ok: true, zip: await zip(request.doc, packs) };
    if (request.kind === 'generate') {
      return { id, ok: true, ...(await generate(request.doc, packs)) };
    }
    return {
      id,
      ok: false,
      error: { code: 'INTERNAL', message: `unknown request kind ${String(request.kind)}` },
    };
  } catch (error) {
    return { id, ok: false, error: toFailure(error) };
  }
}
