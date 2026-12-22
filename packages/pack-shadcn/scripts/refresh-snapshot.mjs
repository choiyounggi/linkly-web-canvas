// Fetches the ten shadcn/ui components again: runs the pinned shadcn CLI in a
// throwaway Vite project under .snapshot-work/ (git-ignored), copies what it
// wrote into snapshot/ byte for byte and records versions and hashes in
// snapshot/SNAPSHOT.json. Needs network (npm, ui.shadcn.com); the pack build
// never does. Afterwards run gen:sources, and raise the pack version in
// src/adapter.ts when a snapshot file changed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Published 2026-12-04. */
const SHADCN_CLI = '4.24.1';
/** Published 2026-11-06; only tells the CLI that the project is on Tailwind 4. */
const TAILWIND = '4.3.5';
const BASE = 'radix';
const PRESET = 'nova';
const COMPONENTS = [
  'button',
  'input',
  'select',
  'checkbox',
  'switch',
  'card',
  'table',
  'dialog',
  'tabs',
  'badge',
];

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const WORK = path.join(PACKAGE, '.snapshot-work');
const PROJECT = path.join(WORK, 'project');
const SNAPSHOT = path.join(PACKAGE, 'snapshot');

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** The least the CLI accepts as an existing Vite + Tailwind 4 + TypeScript project. */
const PROJECT_FILES = {
  'package.json': json({
    name: 'shadcn-snapshot',
    private: true,
    type: 'module',
    devDependencies: { tailwindcss: TAILWIND },
  }),
  // The nearest lockfile decides the CLI's package manager: npm, not this repo's pnpm.
  'package-lock.json': json({
    name: 'shadcn-snapshot',
    lockfileVersion: 3,
    requires: true,
    packages: {},
  }),
  'vite.config.ts': "import { defineConfig } from 'vite';\nexport default defineConfig({});\n",
  'tsconfig.json': json({
    compilerOptions: {
      jsx: 'react-jsx',
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      paths: { '@/*': ['./src/*'] },
    },
    include: ['src'],
  }),
  'index.html': '<div id="root"></div>\n',
  'src/main.tsx': "import './index.css';\n",
  'src/index.css': '@import "tailwindcss";\n',
};

/** Path in the throwaway project → path in snapshot/. */
const COPIES = {
  ...Object.fromEntries(
    COMPONENTS.map((name) => [`src/components/ui/${name}.tsx`, `components/ui/${name}.tsx`]),
  ),
  'src/lib/utils.ts': 'lib/utils.ts',
  'components.json': 'components.json',
  // The :root defaults, the @theme mapping and the dark variant `init` wrote.
  'src/index.css': 'index.css',
  // The data-open, data-checked, … variants the components use.
  'node_modules/shadcn/dist/tailwind.css': 'shadcn-tailwind.css',
};

function shadcn(...args) {
  console.log(`$ npx shadcn@${SHADCN_CLI} ${args.join(' ')}`);
  execFileSync('npx', ['--yes', `shadcn@${SHADCN_CLI}`, ...args], {
    cwd: PROJECT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      TMPDIR: path.join(WORK, 'tmp'),
      // An empty user config: npx hands a personal `allow-scripts` on to the CLI's
      // own `npm install`, which refuses it (EALLOWSCRIPTS).
      npm_config_userconfig: path.join(WORK, 'npmrc'),
    },
  });
}

await rm(WORK, { recursive: true, force: true });
try {
  await mkdir(path.join(WORK, 'tmp'), { recursive: true });
  await writeFile(path.join(WORK, 'npmrc'), '');
  for (const [file, text] of Object.entries(PROJECT_FILES)) {
    const target = path.join(PROJECT, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  shadcn('init', '--base', BASE, '--preset', PRESET, '--yes');
  shadcn('add', ...COMPONENTS, '--yes', '--overwrite');

  const files = {};
  for (const [from, to] of Object.entries(COPIES)) {
    const target = path.join(SNAPSHOT, to);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(PROJECT, from), target);
    files[to] = createHash('sha256')
      .update(await readFile(target))
      .digest('hex');
  }
  const { style, tailwind } = JSON.parse(
    await readFile(path.join(SNAPSHOT, 'components.json'), 'utf8'),
  );
  await writeFile(
    path.join(SNAPSHOT, 'SNAPSHOT.json'),
    json({
      cli: `shadcn@${SHADCN_CLI}`,
      style,
      baseColor: tailwind.baseColor,
      fetched: new Date().toISOString().slice(0, 10),
      files,
    }),
  );
  const installed = JSON.parse(await readFile(path.join(PROJECT, 'package.json'), 'utf8'));
  console.log('packages the CLI added:', installed.dependencies);
  console.log(`wrote ${Object.keys(files).length} files and SNAPSHOT.json to ${SNAPSHOT}`);
} finally {
  await rm(WORK, { recursive: true, force: true });
}
