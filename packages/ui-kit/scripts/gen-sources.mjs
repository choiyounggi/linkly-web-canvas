// Writes src/sources.generated.ts: the text of every src/components/*.tsx, so
// the pack can hand codegen the files an exported project copies (codegen may
// not read the disk: it runs in a browser Worker). src/sources.test.ts fails
// when the generated file no longer matches the components.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const OUT = `${SRC}sources.generated.ts`;

const names = readdirSync(`${SRC}components`)
  .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
if (names.length === 0) throw new Error(`no components in ${SRC}components`);

const entries = names.map(
  (file) =>
    `  ${JSON.stringify(`components/${file}`)}: ${JSON.stringify(readFileSync(`${SRC}components/${file}`, 'utf8'))},`,
);
const source = [
  '// 자동 생성: pnpm --filter @linkly/ui-kit gen:sources',
  '',
  '/** `components/<Name>.tsx` → the file text, by name. Copied into exported projects. */',
  'export const UI_KIT_SOURCES: Record<string, string> = {',
  ...entries,
  '};',
  '',
].join('\n');

const options = (await resolveConfig(OUT)) ?? {};
writeFileSync(OUT, await format(source, { ...options, filepath: OUT }));
console.log(`wrote ${OUT} (${names.length} components)`);
