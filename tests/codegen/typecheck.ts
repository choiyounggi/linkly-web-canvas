// Type-checks generated files the way an exported project would see them:
// generated files and ui-kit component sources live in an in-memory project,
// `@/*` maps to its src/, and react, react-dom, react-router, vite and
// @vitejs/plugin-react resolve to the real packages' types.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const UI_KIT_COMPONENTS = `${REPO}packages/ui-kit/src/components`;
const REACT_TYPES = `${REPO}packages/ui-kit/node_modules/@types/react`;
const REACT_DOM_TYPES = `${REPO}packages/ui-kit/node_modules/@types/react-dom`;
const ROOT_MODULES = `${REPO}node_modules`;
/** What the generated tsconfig's `types: ["vite/client"]` loads (CSS imports, import.meta.env). */
const VITE_CLIENT = `${ROOT_MODULES}/vite/client.d.ts`;
const PROJECT = '/virtual-project';

const SHADCN_MODULES = `${REPO}packages/pack-shadcn/node_modules`;
/** The types of what shadcn/ui's sources import, from pack-shadcn's devDependencies. */
export const SHADCN_PATHS: ts.MapLike<string[]> = {
  'class-variance-authority': [`${SHADCN_MODULES}/class-variance-authority/dist/index.d.ts`],
  cn: [`${SHADCN_MODULES}/cn/dist/index.d.ts`],
  'lucide-react': [`${SHADCN_MODULES}/lucide-react/dist/lucide-react.d.ts`],
  'radix-ui': [`${SHADCN_MODULES}/radix-ui/dist/index.d.ts`],
};

export const formatDiagnostics = (diagnostics: readonly ts.Diagnostic[]): string =>
  ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => PROJECT,
    getNewLine: () => '\n',
  });

/** A CSS Module default-exports its class names, as Vite's client types declare. */
const CSS_MODULES_DTS = [
  "declare module '*.module.css' {",
  '  const classes: { readonly [key: string]: string };',
  '  export default classes;',
  '}',
  '',
].join('\n');

/** `src/design/components/<Name>.tsx` for every ui-kit component, as the export copies them. */
export function uiKitSources(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of readdirSync(UI_KIT_COMPONENTS).sort()) {
    if (!file.endsWith('.tsx') || file.includes('.test.')) continue;
    out[`src/design/components/${file}`] = readFileSync(`${UI_KIT_COMPONENTS}/${file}`, 'utf8');
  }
  return out;
}

/** The repository's `tsconfig.base.json` compilerOptions, as tsc would read them. */
function baseOptions(): ts.CompilerOptions {
  const path = `${REPO}tsconfig.base.json`;
  const { config, error } = ts.readConfigFile(path, (file) => ts.sys.readFile(file));
  if (error !== undefined) throw new Error(formatDiagnostics([error]));
  const { options, errors } = ts.convertCompilerOptionsFromJson(
    (config as { compilerOptions?: unknown }).compilerOptions,
    REPO,
    path,
  );
  if (errors.length > 0) throw new Error(formatDiagnostics(errors));
  return options;
}

/**
 * The base options plus what the exported project adds: the DOM lib (as
 * ui-kit's tsconfig does) and paths into the in-memory project.
 */
export const OPTIONS: ts.CompilerOptions = {
  ...baseOptions(),
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  paths: {
    '@/*': [`${PROJECT}/src/*`],
    react: [`${REACT_TYPES}/index.d.ts`],
    'react/*': [`${REACT_TYPES}/*`],
    'react-dom/*': [`${REACT_DOM_TYPES}/*`],
    'react-router': [`${ROOT_MODULES}/react-router/dist/production/index.d.ts`],
    'react-router/dom': [`${ROOT_MODULES}/react-router/dist/production/dom-export.d.ts`],
    vite: [`${ROOT_MODULES}/vite/dist/node/index.d.ts`],
    '@vitejs/plugin-react': [`${ROOT_MODULES}/@vitejs/plugin-react/dist/index.d.ts`],
  },
};

/**
 * Diagnostics for `files` (project-relative path → content) plus the CSS
 * Modules declaration. Every .ts/.tsx file is a root. With `viteClient`,
 * vite/client's types stand in for that declaration, as in a generated
 * project (its tsconfig has `types: ["vite/client"]`). `paths` adds module
 * paths to OPTIONS.paths (a pack library's types, e.g. `@mui/material`).
 */
export function typecheck(
  files: Record<string, string>,
  { viteClient = false, paths = {} }: { viteClient?: boolean; paths?: ts.MapLike<string[]> } = {},
): readonly ts.Diagnostic[] {
  const options: ts.CompilerOptions = { ...OPTIONS, paths: { ...OPTIONS.paths, ...paths } };
  const memory = new Map<string, string>(
    Object.entries(viteClient ? files : { ...files, 'src/css-modules.d.ts': CSS_MODULES_DTS }).map(
      ([path, text]) => [`${PROJECT}/${path}`, text],
    ),
  );
  const inMemoryDir = (dir: string): boolean =>
    [...memory.keys()].some((path) => path.startsWith(`${dir}/`));
  const host = ts.createCompilerHost(options, true);
  const real = { ...host };
  host.getCurrentDirectory = () => PROJECT;
  host.fileExists = (path) => memory.has(path) || real.fileExists(path);
  host.readFile = (path) => memory.get(path) ?? real.readFile(path);
  host.directoryExists = (dir) => inMemoryDir(dir) || (real.directoryExists?.(dir) ?? false);
  host.realpath = (path) =>
    memory.has(path) || inMemoryDir(path) ? path : (real.realpath?.(path) ?? path);
  host.getSourceFile = (path, language, onError, create) => {
    const text = memory.get(path);
    return text === undefined
      ? real.getSourceFile(path, language, onError, create)
      : ts.createSourceFile(path, text, language, true);
  };
  const roots = [
    ...[...memory.keys()].filter((path) => /\.tsx?$/.test(path)),
    ...(viteClient ? [VITE_CLIENT] : []),
  ];
  return ts.getPreEmitDiagnostics(ts.createProgram(roots, options, host));
}
