import type { PackRef } from '@linkly/ir';
import {
  buildPack,
  OUTPUT_LIMIT_BYTES,
  PackBuildError,
  type BuiltPackRef,
  type ContainerRunner,
  type PackStorage,
} from '@linkly/pack-builder';
import type { PackAdapter } from '@linkly/registry';
import { Queue, UnrecoverableError, Worker, type JobState } from 'bullmq';

export const PACK_BUILD_QUEUE = 'pack-builds';

export type PackBuildState = 'queued' | 'running' | 'succeeded' | 'failed';

export interface PackBuildStatus {
  state: PackBuildState;
  ref?: PackRef;
  error?: { code: string; message: string };
  /** The build's log, last `OUTPUT_LIMIT_BYTES` only. */
  log: string;
}

/** Where pack builds wait and run. The job id is the build's cache key. */
export interface PackBuildQueue {
  /**
   * Queues a build of adapter `adapterId` as job `jobId`. A queued or running
   * job with that id is reused; a finished one is replaced.
   */
  enqueue(jobId: string, adapterId: string): Promise<void>;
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

interface JobData {
  adapter: string;
}
interface JobResult {
  ref: BuiltPackRef;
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
  private readonly queue: Queue<JobData, JobResult>;

  constructor(redis: RedisConnection) {
    this.queue = new Queue<JobData, JobResult>(PACK_BUILD_QUEUE, {
      connection: connectionOptions(redis),
    });
  }

  async enqueue(jobId: string, adapterId: string): Promise<void> {
    const existing = await this.queue.getJob(jobId);
    if (existing !== undefined) {
      const state = await existing.getState();
      if (state !== 'completed' && state !== 'failed' && state !== 'unknown') return;
      await this.queue.remove(jobId);
    }
    // Two requests racing here add one job: BullMQ ignores a second add with the same id.
    await this.queue.add(
      'build',
      { adapter: adapterId },
      { jobId, attempts: 1, removeOnComplete: false, removeOnFail: false },
    );
  }

  async status(jobId: string): Promise<PackBuildStatus | undefined> {
    const job = await this.queue.getJob(jobId);
    if (job === undefined) return undefined;
    const state = buildState(await job.getState());
    if (state === undefined) return undefined;
    const { logs } = await this.queue.getJobLogs(jobId);
    const status: PackBuildStatus = { state, log: tailText(logs.join('\n')) };
    if (state === 'succeeded' && job.returnvalue !== null && job.returnvalue !== undefined) {
      status.ref = toPackRef(job.returnvalue.ref);
    }
    if (state === 'failed') status.error = parseFailure(job.failedReason);
    return status;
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

/** Runs queued builds one at a time in this process. */
export function startPackBuildWorker(options: PackBuildWorkerOptions): Worker<JobData, JobResult> {
  return new Worker<JobData, JobResult>(
    PACK_BUILD_QUEUE,
    async (job) => {
      const adapter = options.adapters.get(job.data.adapter);
      if (adapter === undefined) {
        throw new UnrecoverableError(`UNKNOWN_ADAPTER: ${job.data.adapter}`);
      }
      let logged: Promise<unknown> = Promise.resolve();
      const log = (line: string) => {
        logged = logged.then(() => job.log(tailText(line)));
      };
      try {
        const { ref } = await buildPack(adapter, {
          runner: options.runner,
          storage: options.storage,
          workRoot: options.workRoot,
          log,
        });
        return { ref };
      } catch (error) {
        const reason =
          error instanceof PackBuildError
            ? `${error.code}: ${error.message}`
            : `INTERNAL_ERROR: ${error instanceof Error ? error.message : String(error)}`;
        throw new UnrecoverableError(reason);
      } finally {
        await logged;
      }
    },
    { connection: connectionOptions(options.redis), concurrency: 1 },
  );
}
