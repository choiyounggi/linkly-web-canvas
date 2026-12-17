import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { OUTPUT_LIMIT_BYTES } from './constants';
import { PackBuildError } from './errors';

export interface ContainerRunOptions {
  image: string;
  /** Absolute host folder mounted at `/work`; the only host path the container sees. */
  workdir: string;
  /** Run in `/work`, as an argument list. */
  command: readonly string[];
  timeoutMs: number;
}

export interface ContainerRunner {
  /**
   * Runs `command` in a fresh container and resolves with its exit code and
   * the last `OUTPUT_LIMIT_BYTES` of stdout+stderr. Rejects with
   * `PackBuildError` `BUILD_TIMEOUT` (container killed) or `RUNNER_FAILED`.
   */
  run(options: ContainerRunOptions): Promise<{ exitCode: number; output: string }>;
}

/** Keeps the last `limit` bytes written to it. */
export class OutputTail {
  private chunks: Buffer[] = [];
  private size = 0;

  constructor(private readonly limit = OUTPUT_LIMIT_BYTES) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.limit) {
      const first = this.chunks[0]!;
      const excess = this.size - this.limit;
      if (first.length <= excess) {
        this.chunks.shift();
        this.size -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
      }
    }
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

/** The part of `child_process.spawn` DockerRunner uses; tests pass a fake. */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { stdio: ['ignore', 'pipe', 'pipe'] },
) => {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  kill(signal: NodeJS.Signals): boolean;
};

/** Longest wait for a cleanup `docker kill`/`docker rm` before the build fails anyway. */
const CLEANUP_WAIT_MS = 30_000;

/** Container name prefix; DockerRunner only ever kills names it made. */
export const CONTAINER_PREFIX = 'linkly-pack-';

/** The `docker run` arguments for one build (exported for tests). */
export function dockerRunArgs(name: string, options: ContainerRunOptions): string[] {
  return [
    'run',
    '--rm',
    '--name',
    name,
    '--user',
    'node',
    '--memory',
    '1g',
    '--cpus',
    '1',
    '--pids-limit',
    '256',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '-v',
    `${options.workdir}:/work`,
    '-w',
    '/work',
    options.image,
    ...options.command,
  ];
}

/** Runs builds with the local `docker` CLI, one fresh container each. */
export class DockerRunner implements ContainerRunner {
  private readonly spawn: SpawnFn;

  constructor(options: { spawn?: SpawnFn } = {}) {
    this.spawn = options.spawn ?? (nodeSpawn as unknown as SpawnFn);
  }

  run(options: ContainerRunOptions): Promise<{ exitCode: number; output: string }> {
    // `-v a:b` splits on ':'; a ',' or ':' in the host path would change the mount.
    if (!path.isAbsolute(options.workdir) || /[:,]/.test(options.workdir)) {
      return Promise.reject(
        new PackBuildError(
          'RUNNER_FAILED',
          `work folder must be an absolute path without ':' or ',': ${options.workdir}`,
        ),
      );
    }
    const name = `${CONTAINER_PREFIX}${randomUUID()}`;
    const tail = new OutputTail();
    const note = (line: string) => tail.push(Buffer.from(`\n[linkly-pack-builder] ${line}\n`));
    return new Promise((resolve, reject) => {
      let timedOut = false;
      let settled = false;
      const child = this.spawn('docker', dockerRunArgs(name, options), {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk: Buffer) => tail.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => tail.push(chunk));
      const timer = setTimeout(() => {
        timedOut = true;
        note(`build ran over ${options.timeoutMs} ms: killing ${name}`);
        // The container may not exist yet (image pull, create): `docker rm -f` after close covers that.
        void this.docker(['kill', name]).then((result) => {
          if (result !== 0) note(`docker kill ${name} failed: ${result}`);
        });
        // Ends the `docker run` client even when `docker kill` found nothing to kill.
        child.kill('SIGKILL');
      }, options.timeoutMs);
      child.on('error', (error) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        reject(new PackBuildError('RUNNER_FAILED', `docker: ${error.message}`, tail.text()));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        if (!timedOut) {
          resolve({ exitCode: code ?? 1, output: tail.text() });
          return;
        }
        // Removes a container created after the kill; its result is only logged.
        void this.docker(['rm', '-f', name]).then((result) => {
          if (result !== 0) note(`docker rm -f ${name} failed: ${result}`);
          reject(
            new PackBuildError(
              'BUILD_TIMEOUT',
              `build ran over ${options.timeoutMs} ms and was killed`,
              tail.text(),
            ),
          );
        });
      });
    });
  }

  /**
   * Runs one `docker` command and resolves with its exit code, or a message when
   * it could not run or did not finish within CLEANUP_WAIT_MS. Never rejects.
   */
  private docker(args: string[]): Promise<number | string> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => resolve(`no answer in ${CLEANUP_WAIT_MS} ms`),
        CLEANUP_WAIT_MS,
      );
      const done = (result: number | string) => {
        clearTimeout(timer);
        resolve(result);
      };
      const child = this.spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout?.resume();
      child.stderr?.resume();
      child.on('error', (error) => done(error.message));
      child.on('close', (code) => done(code ?? 'killed by a signal'));
    });
  }
}
