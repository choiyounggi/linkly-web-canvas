// A PackBuildQueue kept in memory, for the route tests.
import type { PackBuildJob, PackBuildQueue, PackBuildStatus } from './queue';

/** Records enqueues and answers status from a map; a new job starts as queued. */
export class FakeQueue implements PackBuildQueue {
  readonly enqueued: { jobId: string; job: PackBuildJob }[] = [];
  readonly statuses = new Map<string, PackBuildStatus>();
  closed = false;

  async enqueue(jobId: string, job: PackBuildJob) {
    this.enqueued.push({ jobId, job });
    if (!this.statuses.has(jobId)) this.statuses.set(jobId, { state: 'queued', log: '' });
  }

  async status(jobId: string) {
    return this.statuses.get(jobId);
  }

  async close() {
    this.closed = true;
  }
}
