import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { BUILD_COMMAND, BUILDER_IMAGE } from './constants';
import { PackBuildError } from './errors';
import { CONTAINER_PREFIX, DockerRunner, OutputTail, type SpawnFn } from './runner';

/** A spawned process the test drives by hand. */
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  close(code: number | null): void {
    this.stdout.end();
    this.stderr.end();
    // Let stream data events run before close, as Node does.
    setImmediate(() => this.emit('close', code));
  }
}

function fakeSpawn(onRun: (child: FakeChild) => void) {
  const calls: { command: string; args: readonly string[] }[] = [];
  let run: FakeChild | undefined;
  const spawn: SpawnFn = (command, args) => {
    calls.push({ command, args });
    const child = new FakeChild();
    if (args[0] === 'run') {
      run = child;
      onRun(child);
    } else if (args[0] === 'kill') {
      // `docker kill` stops the container, so `docker run` exits.
      child.close(0);
      run?.close(137);
    }
    return child;
  };
  return { spawn, calls };
}

const options = (overrides: Partial<{ workdir: string; timeoutMs: number }> = {}) => ({
  image: BUILDER_IMAGE,
  workdir: '/work/root/pack-abc',
  command: BUILD_COMMAND,
  timeoutMs: 1000,
  ...overrides,
});

describe('DockerRunner', () => {
  it('runs one locked-down container with only the work folder mounted', async () => {
    const { spawn, calls } = fakeSpawn((child) => {
      child.stdout.write('installed\n');
      child.stderr.write('warn\n');
      child.close(0);
    });
    const result = await new DockerRunner({ spawn }).run(options());
    expect(result).toEqual({ exitCode: 0, output: 'installed\nwarn\n' });
    expect(calls).toHaveLength(1);
    const args = calls[0]!.args;
    expect(calls[0]!.command).toBe('docker');
    expect(args.slice(0, 4)).toEqual(['run', '--rm', '--name', args[3]]);
    expect(args[3]).toMatch(new RegExp(`^${CONTAINER_PREFIX}[0-9a-f-]{36}$`));
    expect(args.slice(4)).toEqual([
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
      '/work/root/pack-abc:/work',
      '-w',
      '/work',
      BUILDER_IMAGE,
      'sh',
      '-c',
      'npm install --ignore-scripts --no-audit --no-fund && node build.mjs',
    ]);
    expect(args.filter((a) => a === '-v')).toHaveLength(1);
  });

  it('resolves with a non-zero exit code instead of throwing', async () => {
    const { spawn } = fakeSpawn((child) => {
      child.stderr.write('npm error 404\n');
      child.close(1);
    });
    await expect(new DockerRunner({ spawn }).run(options())).resolves.toEqual({
      exitCode: 1,
      output: 'npm error 404\n',
    });
  });

  it('kills its own container by name after the time limit and fails', async () => {
    const { spawn, calls } = fakeSpawn((child) => child.stdout.write('still installing\n'));
    const error = await new DockerRunner({ spawn }).run(options({ timeoutMs: 20 })).catch((e) => e);
    expect(error).toBeInstanceOf(PackBuildError);
    expect(error.code).toBe('BUILD_TIMEOUT');
    expect(error.log).toBe('still installing\n');
    const name = calls[0]!.args[3];
    expect(calls[1]).toEqual({ command: 'docker', args: ['kill', name] });
    expect(calls).toHaveLength(2);
  });

  it('fails with RUNNER_FAILED when docker cannot start', async () => {
    const { spawn } = fakeSpawn((child) =>
      setImmediate(() => child.emit('error', new Error('spawn docker ENOENT'))),
    );
    await expect(new DockerRunner({ spawn }).run(options())).rejects.toMatchObject({
      code: 'RUNNER_FAILED',
      message: 'docker: spawn docker ENOENT',
    });
  });

  it.each(['relative/dir', '/has:colon', '/has,comma'])(
    'refuses work folder %j before spawning',
    async (workdir) => {
      const { spawn, calls } = fakeSpawn((child) => child.close(0));
      await expect(new DockerRunner({ spawn }).run(options({ workdir }))).rejects.toMatchObject({
        code: 'RUNNER_FAILED',
      });
      expect(calls).toHaveLength(0);
    },
  );
});

describe('OutputTail', () => {
  it('keeps everything up to the limit and only the last bytes past it', () => {
    const tail = new OutputTail(10);
    tail.push(Buffer.from('0123456789'));
    expect(tail.text()).toBe('0123456789');
    tail.push(Buffer.from('ab'));
    expect(tail.text()).toBe('23456789ab');
    tail.push(Buffer.from('ABCDEFGHIJKLMNOP'));
    expect(tail.text()).toBe('GHIJKLMNOP');
  });

  it('is empty before anything is written', () => {
    expect(new OutputTail(10).text()).toBe('');
  });
});
