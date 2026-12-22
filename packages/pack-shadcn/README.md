# @linkly/pack-shadcn

The shadcn/ui pack: ten components, fixed as a snapshot of what the shadcn CLI
gives. A pack build never contacts ui.shadcn.com.

- `snapshot/`: the CLI's files, byte for byte (no prettier, no eslint).
  `SNAPSHOT.json` records the CLI version, style and hashes.
- `wrappers/`: single-component wrappers, added to the end of their component file.
- `project/`: our Tailwind entry CSS and PostCSS config.
- `src/sources.generated.ts`: all of it by path in the exported project.

To take a newer shadcn/ui: set the CLI version in `scripts/refresh-snapshot.mjs`,
run `pnpm --filter @linkly/pack-shadcn refresh`, then `gen:sources`.

**When a snapshot file changes, raise `SHADCN_PACK_VERSION` in `src/adapter.ts`**
(`src/snapshot.test.ts` pins the version to the hash of the files).
