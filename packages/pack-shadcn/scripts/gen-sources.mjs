// Writes src/sources.generated.ts: every file a pack build and an exported
// project get, by its path in that project. Joins snapshot/ (the CLI's files,
// untouched), wrappers/ (added to the end of their component file) and
// project/ (ours). With --check it writes nothing and exits 1 when the
// generated file no longer matches; src/sources.test.ts runs that.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const OUT = `${PACKAGE}src/sources.generated.ts`;
const CSS_PATH = 'src/styles/shadcn.css';

const NAMES = [
  'badge',
  'button',
  'card',
  'checkbox',
  'dialog',
  'input',
  'select',
  'switch',
  'table',
  'tabs',
];
const WRAPPED = ['card', 'dialog', 'select', 'table', 'tabs'];

const read = (path) => readFileSync(PACKAGE + path, 'utf8');

/** The matches of `pattern` in `path`; throws when a new snapshot no longer has `count` of them. */
function take(path, pattern, count) {
  const found = read(path).match(pattern) ?? [];
  if (found.length !== count) {
    throw new Error(`${path}: expected ${count} matches of ${pattern}, found ${found.length}`);
  }
  return found;
}

/** The component file, then its wrapper under a line that marks it as ours. */
function component(name) {
  const source = read(`snapshot/components/ui/${name}.tsx`);
  if (!WRAPPED.includes(name)) return source;
  return `${source.trimEnd()}\n\n// --- Linkly wrapper ---\n${read(`wrappers/${name}.tsx`)}`;
}

/** project/shadcn.css, then the variants, theme mapping and :root defaults of the snapshot. */
function css() {
  const [dark] = take('snapshot/index.css', /^@custom-variant dark .*;$/gm, 1);
  const variants = take(
    'snapshot/shadcn-tailwind.css',
    /^@custom-variant data-[a-z]+ \{$[\s\S]*?^\}$/gm,
    9,
  );
  const [theme] = take('snapshot/index.css', /^@theme inline \{$[\s\S]*?^\}$/gm, 1);
  const [root] = take('snapshot/index.css', /^:root \{$[\s\S]*?^\}$/gm, 1);
  // No web font: the pack does not ship Geist, so Tailwind's own --font-sans stays.
  const font = /^ *--font-sans: .*\n/m;
  if (!font.test(theme)) throw new Error('snapshot/index.css: no --font-sans in @theme inline');
  return [
    read('project/shadcn.css').trimEnd(),
    '/* From the shadcn CLI: variants, theme mapping and default variables. */',
    [dark, ...variants].join('\n'),
    theme.replace(font, ''),
    `@layer base {\n${root}\n}`,
    '',
  ].join('\n\n');
}

/** components.json with the CSS file where the exported project has it. */
function componentsJson() {
  const [line] = take('snapshot/components.json', /"css": "src\/index\.css"/g, 1);
  return read('snapshot/components.json').replace(line, `"css": "${CSS_PATH}"`);
}

const files = {
  'components.json': componentsJson(),
  'postcss.config.mjs': read('project/postcss.config.mjs'),
  ...Object.fromEntries(NAMES.map((name) => [`src/components/ui/${name}.tsx`, component(name)])),
  'src/lib/utils.ts': read('snapshot/lib/utils.ts'),
  [CSS_PATH]: css(),
};

const source = [
  '// 자동 생성: pnpm --filter @linkly/pack-shadcn gen:sources',
  '',
  '/** Path in the exported project → file text. */',
  'export const SHADCN_SOURCES: Record<string, string> = {',
  ...Object.entries(files).map(
    ([path, text]) => `  ${JSON.stringify(path)}: ${JSON.stringify(text)},`,
  ),
  '};',
  '',
].join('\n');
const options = (await resolveConfig(OUT)) ?? {};
const text = await format(source, { ...options, filepath: OUT });

if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error('sources.generated.ts is stale: pnpm --filter @linkly/pack-shadcn gen:sources');
    process.exit(1);
  }
  console.log(`${Object.keys(files).length} sources match`);
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT} (${Object.keys(files).length} files)`);
}
