import type { PackRef } from '@linkly/ir';
import {
  buildPack,
  OUTPUT_LIMIT_BYTES,
  PackBuildError,
  resolveVersions,
  type BuiltPackRef,
  type ContainerRunner,
  type PackStorage,
} from '@linkly/pack-builder';
import type { PackAdapter } from '@linkly/registry';
import { Queue, UnrecoverableError, Worker, type JobState } from 'bullmq';
import { projectAdapter, type ProjectPackDraft } from './project';

export const PACK_BUILD_QUEUE = 'pack-builds';

export type PackBuildState = 'queued' | 'running' | 'succeeded' | 'failed';

export interface PackBuildStatus {
  state: PackBuildState;
  ref?: PackRef;
  /** The built pack's `dependencies` (exact versions, keys sorted); succeeded builds only. */
  dependencies?: Record<string, string>;
  error?: { code: string; message: string };
  /** The build's log, last `OUTPUT_LIMIT_BYTES` only. */
  log: string;
}

/** One queued build: a known adapter by id, or a project pack draft. */
export type PackBuildJob =
  { kind: 'adapter'; adapter: string } | { kind: 'project'; draft: ProjectPackDraft };

/** Job data as stored: jobs queued before T4.4a hold `{ adapter }` only. */
export type StoredPackBuildJob = PackBuildJob | { adapter: string };

/** The job a stored job's data describes, old adapter jobs included. */
export const jobOf = (data: StoredPackBuildJob): PackBuildJob =>
  'kind' in data ? data : { kind: 'adapter', adapter: data.adapter };

/** Where pack builds wait and run. The job id is the build's cache key. */
export interface PackBuildQueue {
  /**
   * Queues `job` as job `jobId`. A queued or running job with that id is
   * reused; a finished one is replaced.
   */
  enqueue(jobId: string, job: PackBuildJob): Promise<void>;
  /** The job's state, or undefined when there is no such job. */
  status(jobId: string): Promise<PackBuildStatus | undefined>;
  close(): Promise<void>;
}

/** The compiler checks that the builder's ref is the IR's `PackRef`. */
export const toPackRef = (ref: BuiltPackRef): PackRef => ref;

/** The last `limit` bytes of `text`, cut at a character boundary. */
export function tailText(text: string, limit = OUTPUT_LIMIT_BYTES): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= limit) return text;
  return bytes
    .subarray(bytes.length - limit)
    .toString('utf8')
    .replace(/^\uFFFD+/, '');
}

/** BullMQ state → the API's four states; undefined for a job that does not exist. */
export function buildState(state: JobState | 'unknown'): PackBuildState | undefined {
  switch (state) {
    case 'active':
      return 'running';
    case 'completed':
      return 'succeeded';
    case 'failed':
      return 'failed';
    case 'unknown':
      return undefined;
    default:
      return 'queued';
  }
}

/** A failed job's reason is `CODE: message`; anything else is an internal error. */
export function parseFailure(reason: string | undefined): { code: string; message: string } {
  const match = /^([A-Z][A-Z_]*): ([\s\S]*)$/.exec(reason ?? '');
  if (match === null) return { code: 'INTERNAL_ERROR', message: reason ?? 'unknown failure' };
  return { code: match[1]!, message: match[2]! };
}

/** A finished job's result. Jobs finished before T4.4a hold `{ ref }` only. */
export interface PackBuildResult {
  ref: BuiltPackRef;
  dependencies?: Record<string, string>;
}

const sortedRecord = (record: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * What `enqueue` does with the job already under the id (`undefined`: none):
 * a waiting or running job is reused, a finished one replaced.
 */
export function enqueueAction(
  state: JobState | 'unknown' | undefined,
): 'reuse' | 'replace' | 'add' {
  if (state === undefined) return 'add';
  if (state === 'completed' || state === 'failed' || state === 'unknown') return 'replace';
  return 'reuse';
}

/** The API status of a job; undefined for a job BullMQ no longer knows. */
export function statusFromJob(job: {
  state: JobState | 'unknown';
  failedReason?: string | undefined;
  returnvalue?: PackBuildResult | null | undefined;
  log: string;
}): PackBuildStatus | undefined {
  const state = buildState(job.state);
  if (state === undefined) return undefined;
  const status: PackBuildStatus = { state, log: tailText(job.log) };
  if (state === 'succeeded' && job.returnvalue !== null && job.returnvalue !== undefined) {
    status.ref = toPackRef(job.returnvalue.ref);
    const { dependencies } = job.returnvalue;
    if (dependencies !== undefined) status.dependencies = sortedRecord(dependencies);
  }
  if (state === 'failed') status.error = parseFailure(job.failedReason);
  return status;
}

/**
 * The failed-job reason for a build error: `CODE: message` for a
 * PackBuildError, `INTERNAL_ERROR: message` for anything else (so a message
 * such as `EACCES: …` is not read as a build code).
 */
export function failureReason(error: unknown): string {
  if (error instanceof PackBuildError) return `${error.code}: ${error.message}`;
  return `INTERNAL_ERROR: ${error instanceof Error ? error.message : String(error)}`;
}

export interface RedisConnection {
  url: string;
}

const connectionOptions = (redis: RedisConnection) => ({
  url: redis.url,
  // Required by BullMQ workers; harmless for the queue.
  maxRetriesPerRequest: null,
});

export class BullPackBuildQueue implements PackBuildQueue {
  private readonly queue: Queue<StoredPackBuildJob, PackBuildResult>;

  constructor(redis: RedisConnection) {
    this.queue = new Queue<StoredPackBuildJob, PackBuildResult>(PACK_BUILD_QUEUE, {
      connection: connectionOptions(redis),
    });
  }

  async enqueue(jobId: string, job: PackBuildJob): Promise<void> {
    const existing = await this.queue.getJob(jobId);
    const action = enqueueAction(existing === undefined ? undefined : await existing.getState());
    if (action === 'reuse') return;
    if (action === 'replace') await this.queue.remove(jobId);
    // Two requests racing here add one job: BullMQ ignores a second add with the same id.
    await this.queue.add('build', job, {
      jobId,
      attempts: 1,
      removeOnComplete: false,
      removeOnFail: false,
    });
  }

  async status(jobId: string): Promise<PackBuildStatus | undefined> {
    const job = await this.queue.getJob(jobId);
    if (job === undefined) return undefined;
    const state = await job.getState();
    if (state === 'unknown') return undefined;
    const { logs } = await this.queue.getJobLogs(jobId);
    return statusFromJob({
      state,
      failedReason: job.failedReason,
      returnvalue: job.returnvalue,
      log: logs.join('\n'),
    });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export interface PackBuildWorkerOptions {
  redis: RedisConnection;
  adapters: ReadonlyMap<string, PackAdapter>;
  storage: PackStorage;
  runner: ContainerRunner;
  workRoot: string;
}

/**
 * Runs one build: an adapter's as it is; a project draft after its ranges are
 * resolved to exact versions. Resolves with the ref and the pack's
 * dependencies (keys sorted); rejects with the build's PackBuildError, or
 * UnknownAdapterError for an adapter id this server does not have.
 */
export async function runPackBuild(
  job: PackBuildJob,
  options: Omit<PackBuildWorkerOptions, 'redis'> & { log: (line: string) => void },
): Promise<PackBuildResult> {
  const deps = {
    runner: options.runner,
    storage: options.storage,
    workRoot: options.workRoot,
    log: options.log,
  };
  let adapter: PackAdapter;
  if (job.kind === 'adapter') {
    const known = options.adapters.get(job.adapter);
    if (known === undefined) throw new UnknownAdapterError(job.adapter);
    adapter = known;
  } else {
    adapter = projectAdapter(job.draft, await resolveVersions(job.draft.ranges, deps));
  }
  const { ref } = await buildPack(adapter, deps);
  return { ref, dependencies: sortedRecord(adapter.pack.dependencies) };
}

/** A queued adapter id this server does not have. */
export class UnknownAdapterError extends Error {
  constructor(readonly adapter: string) {
    super(`UNKNOWN_ADAPTER: ${adapter}`);
    this.name = 'UnknownAdapterError';
  }
}

/** Runs queued builds one at a time in this process. */
export function startPackBuildWorker(
  options: PackBuildWorkerOptions,
): Worker<StoredPackBuildJob, PackBuildResult> {
  return new Worker<StoredPackBuildJob, PackBuildResult>(
    PACK_BUILD_QUEUE,
    async (job) => {
      let logged: Promise<unknown> = Promise.resolve();
      const log = (line: string) => {
        logged = logged.then(() => job.log(tailText(line)));
      };
      try {
        return await runPackBuild(jobOf(job.data), { ...options, log });
      } catch (error) {
        throw new UnrecoverableError(
          error instanceof UnknownAdapterError ? error.message : failureReason(error),
        );
      } finally {
        await logged;
      }
    },
    { connection: connectionOptions(options.redis), concurrency: 1 },
  );
}
