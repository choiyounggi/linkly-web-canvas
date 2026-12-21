// Turns npm version ranges (`^2.1.0`) into the exact versions npm would
// install today, so a project pack pins what it was built with. Only plain
// registry ranges are resolved; any spec that would fetch from somewhere else
// (a path, git, a URL, an alias) is refused before a container starts.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isExactVersion } from '@linkly/registry';
import { BUILDER_IMAGE, RESOLVE_COMMAND, RESOLVE_TIMEOUT_MS } from './constants';
import { PackBuildError } from './errors';
import type { ContainerRunner } from './runner';
import { NPMRC_SOURCE } from './workdir';

export interface ResolveVersionsDeps {
  runner: ContainerRunner;
  /** Folder that holds one temporary work folder per resolution. */
  workRoot: string;
  log: (line: string) => void;
}

// npm's package name rule, scoped or not.
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
// A registry range or tag: no `:` (file:, git+, npm:, http:), no `/` (a path or a GitHub shorthand), no `#` or `@`.
const REGISTRY_RANGE = /^[0-9A-Za-z.*^~<>=|+\s-]+$/;

const sortedRecord = (entries: [string, string][]): Record<string, string> =>
  Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * The exact version of every package in `ranges`, keys sorted. An exact
 * version is kept as it is; when any range is left, npm resolves them all in
 * one `BUILDER_IMAGE` container. Throws `PackBuildError('RESOLVE_FAILED')`,
 * naming the packages; the work folder is removed either way.
 */
export async function resolveVersions(
  ranges: Readonly<Record<string, string>>,
  deps: ResolveVersionsDeps,
): Promise<Record<string, string>> {
  const exact: [string, string][] = [];
  const open: [string, string][] = [];
  for (const [name, range] of Object.entries(ranges)) {
    if (!NPM_NAME.test(name)) {
      throw new PackBuildError(
        'RESOLVE_FAILED',
        `${JSON.stringify(name)} is not an npm package name`,
      );
    }
    if (typeof range !== 'string' || !REGISTRY_RANGE.test(range) || range.trim() === '') {
      throw new PackBuildError(
        'RESOLVE_FAILED',
        `${name}: ${JSON.stringify(range)} is not a registry version range (file:, link:, workspace:, git, URLs and npm: aliases are not allowed)`,
      );
    }
    (isExactVersion(range) ? exact : open).push([name, range]);
  }
  if (open.length === 0) return sortedRecord(exact);

  const names = open.map(([name]) => name).join(', ');
  await mkdir(deps.workRoot, { recursive: true });
  const dir = await mkdtemp(path.join(deps.workRoot, 'resolve-'));
  try {
    const pkg = { name: 'linkly-pack-resolve', private: true, dependencies: sortedRecord(open) };
    await writeFile(path.join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    await writeFile(path.join(dir, '.npmrc'), NPMRC_SOURCE);
    deps.log(`resolving ${names} in ${BUILDER_IMAGE}`);
    let result: { exitCode: number; output: string };
    try {
      result = await deps.runner.run({
        image: BUILDER_IMAGE,
        workdir: dir,
        command: RESOLVE_COMMAND,
        timeoutMs: RESOLVE_TIMEOUT_MS,
      });
    } catch (error) {
      const log = error instanceof PackBuildError ? error.log : '';
      const reason = error instanceof Error ? error.message : String(error);
      deps.log(log);
      throw new PackBuildError('RESOLVE_FAILED', `could not resolve ${names}: ${reason}`, log);
    }
    deps.log(result.output);
    if (result.exitCode !== 0) {
      throw new PackBuildError(
        'RESOLVE_FAILED',
        `npm could not resolve ${names} (exit code ${result.exitCode})`,
        result.output,
      );
    }
    let lock: { packages?: Record<string, { version?: unknown }> };
    try {
      lock = JSON.parse(await readFile(path.join(dir, 'package-lock.json'), 'utf8')) as typeof lock;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new PackBuildError(
        'RESOLVE_FAILED',
        `no readable package-lock.json for ${names}: ${reason}`,
        result.output,
      );
    }
    const resolved: [string, string][] = [];
    for (const [name] of open) {
      const entry = lock.packages?.[`node_modules/${name}`];
      const version = entry?.version;
      if (typeof version !== 'string' || !isExactVersion(version)) {
        throw new PackBuildError(
          'RESOLVE_FAILED',
          `package-lock.json has no exact version for ${name}`,
          result.output,
        );
      }
      resolved.push([name, version]);
    }
    const out = sortedRecord([...exact, ...resolved]);
    deps.log(
      `resolved ${Object.entries(out)
        .map(([n, v]) => `${n}@${v}`)
        .join(', ')}`,
    );
    return out;
  } finally {
    try {
      await rm(dir, { recursive: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      deps.log(`could not remove work folder ${dir}: ${reason}`);
    }
  }
}
