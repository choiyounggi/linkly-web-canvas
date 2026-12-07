// The generated project's package.json: written whole when missing, and
// otherwise only its missing dependencies are added to the one on disk.
import { stripBom } from './header';
import { byCodeUnit } from './names';

/** What every generated project needs, at exact versions. */
export const BASE_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  react: '19.3.1',
  'react-dom': '19.3.1',
  'react-router': '8.5.2',
});

export const BASE_DEV_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  '@types/react': '19.3.3',
  '@types/react-dom': '19.3.0',
  '@vitejs/plugin-react': '6.3.0',
  typescript: '6.0.3',
  vite: '8.4.1',
});

const SECTIONS = ['dependencies', 'devDependencies'] as const;

const sortedRecord = (record: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => byCodeUnit(a, b)));

/** A new package.json: 2-space indent, keys of each dependency section sorted, final newline. */
export function packageJsonSource(dependencies: Record<string, string>): string {
  const json = {
    name: 'linkly-app',
    private: true,
    type: 'module',
    scripts: { dev: 'vite', build: 'tsc --noEmit && vite build' },
    dependencies: sortedRecord(dependencies),
    devDependencies: sortedRecord({ ...BASE_DEV_DEPENDENCIES }),
  };
  return `${JSON.stringify(json, null, 2)}\n`;
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `entries` with `[key, value]` before the first key that sorts after it (at the end if none). */
function insertSorted(entries: [string, unknown][], key: string, value: unknown): void {
  const at = entries.findIndex(([other]) => byCodeUnit(other, key) > 0);
  entries.splice(at === -1 ? entries.length : at, 0, [key, value]);
}

export type MergeResult =
  | { kind: 'invalid'; message: string }
  | { kind: 'unchanged'; notes: string[] }
  | { kind: 'changed'; content: string; notes: string[] };

/**
 * `existing` with each dependency of `generated` that neither its
 * dependencies nor its devDependencies has, added to the same section at its
 * name's sorted place. Every other field, and the order of keys, stays.
 * A dependency it has at another version keeps that version and gets a note.
 * `invalid` when `existing` is not a JSON object whose dependency sections are
 * objects of strings. The result keeps `existing`'s indentation, its CRLF
 * line breaks and its byte order mark; a one-line file comes back indented by 2.
 */
export function mergePackageJson(existing: string, generated: string): MergeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(existing));
  } catch (error) {
    return { kind: 'invalid', message: (error as Error).message };
  }
  if (!isObject(parsed)) return { kind: 'invalid', message: 'package.json is not a JSON object' };
  for (const section of SECTIONS) {
    const value = parsed[section];
    if (value === undefined) continue;
    if (!isObject(value) || Object.values(value).some((v) => typeof v !== 'string')) {
      return { kind: 'invalid', message: `${section} is not an object of version strings` };
    }
  }
  const has = (name: string): string | undefined => {
    for (const section of SECTIONS) {
      const value = parsed[section] as Record<string, string> | undefined;
      if (value !== undefined && Object.hasOwn(value, name)) return value[name];
    }
    return undefined;
  };

  const wanted = JSON.parse(generated) as Record<(typeof SECTIONS)[number], Record<string, string>>;
  const notes: string[] = [];
  const top = Object.entries(parsed);
  let changed = false;
  for (const section of SECTIONS) {
    const index = top.findIndex(([key]) => key === section);
    const entries: [string, unknown][] =
      index === -1 ? [] : Object.entries(top[index]![1] as JsonObject);
    let added = false;
    for (const [name, version] of Object.entries(wanted[section])) {
      const current = has(name);
      if (current === undefined) {
        insertSorted(entries, name, version);
        added = true;
      } else if (current !== version) {
        notes.push(`${name}: 기존 ${current} 유지(생성기는 ${version})`);
      }
    }
    if (!added) continue;
    changed = true;
    const object = Object.fromEntries(entries);
    if (index === -1) top.push([section, object]);
    else top[index] = [section, object];
  }
  if (!changed) return { kind: 'unchanged', notes };
  const indent = /^\{\r?\n([ \t]+)"/.exec(stripBom(existing))?.[1] ?? '  ';
  const json = `${JSON.stringify(Object.fromEntries(top), null, indent)}\n`;
  const bom = existing.startsWith('\uFEFF') ? '\uFEFF' : '';
  // JSON.stringify escapes line breaks inside strings, so every \n here is a line break.
  const content = existing.includes('\r\n') ? json.replace(/\n/g, '\r\n') : json;
  return { kind: 'changed', content: `${bom}${content}`, notes };
}
