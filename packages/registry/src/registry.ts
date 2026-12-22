import { RegistryError } from './errors';
import { freezeData } from './freeze';
import { componentPackSchema, formatIssues } from './schema';
import type { ComponentPack, PackComponentRef, RegistryEntry } from './types';

/** Categories that always come first, in this order, when present. */
export const PRIORITY_CATEGORIES: readonly string[] = Object.freeze([
  '레이아웃',
  '기본',
  '폼',
  '데이터',
]);

export interface ListOptions {
  /** Only this category. An unknown category gives an empty list. */
  category?: string;
  /**
   * Case-insensitive substring of the name or label, compared after Unicode NFC
   * normalization; outer spaces ignored; blank keeps everything.
   */
  search?: string;
}

export interface Registry<C = unknown> {
  /** Checks, freezes and adds a pack, then notifies subscribers. */
  registerPack(pack: ComponentPack<C>): void;
  /** Removes a pack and notifies subscribers. Returns false (no notification) for an unknown id. */
  unregisterPack(id: string): boolean;
  get(ref: PackComponentRef): RegistryEntry<C> | undefined;
  /** Like `get`, but throws `RegistryError('COMPONENT_NOT_FOUND')` instead of returning undefined. */
  require(ref: PackComponentRef): RegistryEntry<C>;
  /** Sorted by category (see `categories`), then by name, then by pack registration order. */
  list(options?: ListOptions): RegistryEntry<C>[];
  /** Categories in use: PRIORITY_CATEGORIES first, then the rest in first-registered order. */
  categories(): string[];
  /** Registered packs in registration order. Each pack is deeply frozen. */
  packs(): ComponentPack<C>[];
  /**
   * `listener` runs after every change; the returned function stops it. A
   * listener that throws goes to `onListenerError`; the others still run.
   * Each call is its own subscription: subscribing one function twice runs it
   * twice, and each returned function stops only its own subscription. A
   * subscription stopped during a notification is skipped for the rest of it.
   */
  subscribe(listener: () => void): () => void;
}

export type Listener = () => void;

export interface RegistryOptions {
  /**
   * Receives what a subscriber threw. registerPack and unregisterPack still
   * return normally. Default: rethrow in a microtask, outside the caller's flow.
   * If this handler throws, both the listener's error and the handler's error
   * are rethrown that way, and the remaining listeners still run.
   */
  onListenerError?: (error: unknown, listener: Listener) => void;
}

// A global in browsers and Node; not part of the ES lib this package compiles against.
declare const queueMicrotask: (callback: () => void) => void;

const throwInMicrotask = (error: unknown): void => {
  queueMicrotask(() => {
    throw error;
  });
};

interface StoredPack<C> {
  pack: ComponentPack<C>;
  byName: Map<string, RegistryEntry<C>>;
}

const freezePack = <C>(pack: ComponentPack<C>): ComponentPack<C> => {
  try {
    return Object.freeze({
      id: pack.id,
      version: pack.version,
      components: Object.freeze(
        pack.components.map(({ component, manifest }) =>
          Object.freeze({ component, manifest: freezeData(manifest) }),
        ),
      ) as ComponentPack<C>['components'],
      ...(pack.providers && { providers: freezeData(pack.providers, 'providers') }),
      dependencies: freezeData(pack.dependencies),
      ...(pack.theme && { theme: freezeData(pack.theme, 'theme') }),
      ...(pack.cssVars && { cssVars: freezeData(pack.cssVars, 'cssVars') }),
      ...(pack.source && { source: freezeData(pack.source, 'source') }),
    });
  } catch (error) {
    if (error instanceof TypeError) throw new RegistryError('INVALID_PACK', error.message);
    throw error;
  }
};

export function createRegistry<C = unknown>(options: RegistryOptions = {}): Registry<C> {
  const onListenerError = options.onListenerError ?? throwInMicrotask;
  const stored = new Map<string, StoredPack<C>>();
  // One token per subscribe call, so the same function can be subscribed twice.
  const listeners = new Map<object, Listener>();

  const notify = (): void => {
    for (const [token, listener] of [...listeners]) {
      if (!listeners.has(token)) continue;
      try {
        listener();
      } catch (error) {
        try {
          onListenerError(error, listener);
        } catch (handlerError) {
          throwInMicrotask(error);
          throwInMicrotask(handlerError);
        }
      }
    }
  };

  const fold = (value: string): string => value.normalize('NFC').toLowerCase();

  const get = (ref: PackComponentRef): RegistryEntry<C> | undefined =>
    stored.get(ref.pack)?.byName.get(ref.name);

  const categories = (): string[] => {
    const seen = new Set<string>();
    for (const { pack } of stored.values()) {
      for (const { manifest } of pack.components) seen.add(manifest.category);
    }
    const first = PRIORITY_CATEGORIES.filter((category) => seen.has(category));
    return [...first, ...[...seen].filter((category) => !PRIORITY_CATEGORIES.includes(category))];
  };

  return {
    registerPack(pack) {
      const parsed = componentPackSchema.safeParse(pack);
      if (!parsed.success) throw new RegistryError('INVALID_PACK', formatIssues(parsed.error));
      const valid = parsed.data as ComponentPack<C>;
      if (stored.has(valid.id)) {
        throw new RegistryError('DUPLICATE_PACK', `pack ${JSON.stringify(valid.id)} is registered`);
      }
      const frozen = freezePack(valid);
      const byName = new Map<string, RegistryEntry<C>>();
      for (const [index, { component, manifest }] of frozen.components.entries()) {
        if (byName.has(manifest.name)) {
          throw new RegistryError(
            'DUPLICATE_COMPONENT',
            `components.${index}.manifest.name: ${JSON.stringify(manifest.name)} appears twice in pack ${JSON.stringify(valid.id)}`,
          );
        }
        byName.set(manifest.name, Object.freeze({ pack: frozen.id, component, manifest }));
      }
      stored.set(frozen.id, { pack: frozen, byName });
      notify();
    },

    unregisterPack(id) {
      if (!stored.delete(id)) return false;
      notify();
      return true;
    },

    get,

    require(ref) {
      const entry = get(ref);
      if (!entry) {
        throw new RegistryError(
          'COMPONENT_NOT_FOUND',
          `${JSON.stringify(ref.name)} is not in pack ${JSON.stringify(ref.pack)}`,
        );
      }
      return entry;
    },

    list(options = {}) {
      const order = categories();
      const needle = fold(options.search?.trim() ?? '');
      const entries = [...stored.values()].flatMap(({ byName }) => [...byName.values()]);
      return entries
        .filter(({ manifest }) => {
          if (options.category !== undefined && manifest.category !== options.category) {
            return false;
          }
          return (
            needle === '' ||
            fold(manifest.name).includes(needle) ||
            (manifest.label !== undefined && fold(manifest.label).includes(needle))
          );
        })
        .sort(
          (a, b) =>
            order.indexOf(a.manifest.category) - order.indexOf(b.manifest.category) ||
            (a.manifest.name < b.manifest.name ? -1 : a.manifest.name > b.manifest.name ? 1 : 0),
        );
    },

    categories,

    packs: () => [...stored.values()].map(({ pack }) => pack),

    subscribe(listener) {
      const token = {};
      listeners.set(token, listener);
      return () => {
        listeners.delete(token);
      };
    },
  };
}
