import type { PackAdapter } from '@linkly/registry';

/**
 * The adapters this server can build, by adapter id (= pack id). Empty for
 * now: library adapters (MUI, T4.5) are added here when they land.
 */
export const PACK_ADAPTERS: ReadonlyMap<string, PackAdapter> = new Map();
