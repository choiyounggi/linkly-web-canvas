// Writes src/sources.generated.ts: the text of every src/mui/*.tsx wrapper, so
// the adapter can hand the pack builder and codegen the files a bundle and an
// exported project need (neither may read this package's disk).
// src/sources.test.ts fails when the generated file no longer matches the wrappers.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const OUT = `${SRC}sources.generated.ts`;

const names = readdirSync(`${SRC}mui`)
  .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
if (names.length === 0) throw new Error(`no wrappers in ${SRC}mui`);

const entries = names.map(
  (file) =>
    `  ${JSON.stringify(`mui/${file}`)}: ${JSON.stringify(readFileSync(`${SRC}mui/${file}`, 'utf8'))},`,
);
const source = [
  '// 자동 생성: pnpm --filter @linkly/pack-mui gen:sources',
  '',
  '/** `mui/<Name>.tsx` → the file text, by name. Copied into bundles and exported projects. */',
  'export const MUI_SOURCES: Record<string, string> = {',
  ...entries,
  '};',
  '',
].join('\n');

const options = (await resolveConfig(OUT)) ?? {};
writeFileSync(OUT, await format(source, { ...options, filepath: OUT }));
console.log(`wrote ${OUT} (${names.length} wrappers)`);
