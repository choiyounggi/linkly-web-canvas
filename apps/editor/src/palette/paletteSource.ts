/** One component the palette can offer. */
export interface PaletteEntry {
  id: string;
  name: string;
  category: string;
  /** The id of the pack it comes from; absent for the layout presets and the built-in UI kit. */
  pack?: string;
}

/** The pack a project's own components are built into (컴포넌트 등록). */
export const PROJECT_PACK_ID = 'project';
export const PROJECT_PACK_NAME = '프로젝트';

/**
 * The name a palette item shows for its pack: 프로젝트 for `project`, else the
 * adapter's label from `GET /api/packs/adapters`, else the id itself.
 */
export function packDisplayName(
  packId: string,
  adapters: readonly { id: string; label: string }[],
): string {
  if (packId === PROJECT_PACK_ID) return PROJECT_PACK_NAME;
  const label = adapters.find((adapter) => adapter.id === packId)?.label.trim();
  return label === undefined || label === '' ? packId : label;
}

/**
 * Where the palette gets its entries. The editor uses `staticPaletteSource`
 * until the T1.3 registry exists; then only the source changes.
 */
export interface PaletteSource {
  list(): PaletteEntry[];
}

export interface PaletteGroup {
  category: string;
  entries: PaletteEntry[];
}

const STATIC_CATEGORIES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['레이아웃', ['Frame', 'Stack', 'Grid']],
  ['기본', ['Text', 'Heading', 'Image', 'Button', 'Link']],
  ['폼', ['Input', 'Textarea', 'Select', 'Checkbox']],
  ['데이터', ['Table', 'Card', 'List']],
];

const STATIC_ENTRIES: readonly PaletteEntry[] = STATIC_CATEGORIES.flatMap(([category, names]) =>
  names.map((name) => ({ id: name.toLowerCase(), name, category })),
);

export const staticPaletteSource: PaletteSource = {
  list: () => STATIC_ENTRIES.map((entry) => ({ ...entry })),
};

/**
 * Keeps the entries whose name contains the query (case-insensitive, outer
 * spaces ignored) and groups them by category in first-seen order. An empty
 * query keeps every entry; a category with no match is dropped.
 */
export function filterPalette(entries: readonly PaletteEntry[], query: string): PaletteGroup[] {
  const needle = query.trim().toLocaleLowerCase();
  const groups = new Map<string, PaletteEntry[]>();
  for (const entry of entries) {
    if (needle !== '' && !entry.name.toLocaleLowerCase().includes(needle)) continue;
    const group = groups.get(entry.category);
    if (group) group.push(entry);
    else groups.set(entry.category, [entry]);
  }
  return [...groups].map(([category, grouped]) => ({ category, entries: grouped }));
}
