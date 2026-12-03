/** Runs of ASCII letters and digits; everything else (Hangul, spaces, symbols) separates words. */
const words = (text: string): string[] => text.split(/[^A-Za-z0-9]+/).filter((w) => w !== '');

const upperFirst = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
const lowerFirst = (word: string): string => word.charAt(0).toLowerCase() + word.slice(1);
const startsWithDigit = (text: string): boolean => /^[0-9]/.test(text);

/** `'user list'` → `'UserList'`; `''` when no ASCII letter or digit is left. */
export const pascalCase = (text: string): string => words(text).map(upperFirst).join('');

/** `'Login Button'` → `'loginButton'`; `''` when no ASCII letter or digit is left. */
export const camelCase = (text: string): string => lowerFirst(pascalCase(text));

/**
 * The component name of a page: its name in PascalCase, `Page` in front when
 * that starts with a digit, `Page<n>` when nothing is left (n: 1-based
 * position of the page id among the document's sorted page ids).
 */
export function pageComponentName(name: string, position: number): string {
  const pascal = pascalCase(name);
  if (pascal === '') return `Page${position}`;
  return startsWithDigit(pascal) ? `Page${pascal}` : pascal;
}

/** A class name from `meta.name`, or undefined when it has no usable letters or starts with a digit. */
export function classNameFromMeta(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const camel = camelCase(name);
  return camel === '' || startsWithDigit(camel) ? undefined : camel;
}

/**
 * Hands out CSS Modules class names in call order: a preferred name as is,
 * a kind base as `<base><n>` (n counts per base from 1), and `_2`, `_3`, …
 * after a name that is already taken.
 */
export function createClassNamer() {
  const used = new Set<string>();
  const counters = new Map<string, number>();
  const claim = (candidate: string): string => {
    let name = candidate;
    for (let suffix = 2; used.has(name); suffix++) name = `${candidate}_${suffix}`;
    used.add(name);
    return name;
  };
  return {
    /** `name` itself, unless taken. */
    exact: (name: string): string => claim(name),
    /** `<base><n>`, unless taken; `component<n>` when `base` is empty or starts with a digit. */
    numbered(kindBase: string): string {
      const base = kindBase === '' || startsWithDigit(kindBase) ? 'component' : kindBase;
      const n = (counters.get(base) ?? 0) + 1;
      counters.set(base, n);
      return claim(`${base}${n}`);
    },
  };
}

/** Code-unit order, independent of the runtime's locale. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
