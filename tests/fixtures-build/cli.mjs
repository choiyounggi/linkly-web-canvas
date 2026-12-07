// Entry of `pnpm verify:fixtures [-- name ...]`. run.ts imports the
// workspace's TypeScript sources, so Vite's module runner (the one Vite loads
// its own config with) runs it; there is no other TS runner at the root.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const entry = fileURLToPath(new URL('./run.ts', import.meta.url));
const { module } = await runnerImport(entry, { configFile: false, logLevel: 'error' });
process.exitCode = await module.main(process.argv.slice(2));
