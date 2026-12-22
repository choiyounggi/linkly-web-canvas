import { muiAdapter } from '@linkly/pack-mui';
import { shadcnAdapter } from '@linkly/pack-shadcn';
import { packAdapterProblem, type PackAdapter } from '@linkly/registry';

/** The adapters this server can build, by adapter id (= pack id). */
export const PACK_ADAPTERS: ReadonlyMap<string, PackAdapter> = new Map([
  [muiAdapter.id, muiAdapter],
  [shadcnAdapter.id, shadcnAdapter],
]);

/** The name users see for an adapter, by id. An adapter not listed here shows its id. */
export const ADAPTER_LABELS: Readonly<Record<string, string>> = {
  mui: 'MUI',
  shadcn: 'shadcn/ui',
};

export const adapterLabel = (id: string): string =>
  Object.hasOwn(ADAPTER_LABELS, id) ? ADAPTER_LABELS[id]! : id;

/**
 * Throws, naming the adapter, when one fails `packAdapterSchema` or is kept
 * under a key that is not its id. The server does not start with such an adapter.
 */
export function assertPackAdapters(adapters: ReadonlyMap<string, PackAdapter>): void {
  for (const [key, adapter] of adapters) {
    const problem = packAdapterProblem(adapter);
    if (problem !== undefined) throw new Error(`pack adapter ${key} is invalid: ${problem}`);
    if (adapter.id !== key) {
      throw new Error(`pack adapter ${key} is kept under another id: its id is ${adapter.id}`);
    }
  }
}
