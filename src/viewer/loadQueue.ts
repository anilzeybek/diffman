/**
 * Runs queued jobs with a fixed concurrency limit and O(1) enqueue/dequeue.
 *
 * `clear()` drops jobs that haven't started. Jobs already running still count toward the limit
 * until they finish, and then make room for whatever has been queued since.
 */
export class LoadQueue<T> {
  private priority: T[] = [];
  private normal: T[] = [];
  private normalHead = 0;
  private running = 0;

  constructor(
    private readonly maxConcurrent: number,
    private readonly run: (item: T) => Promise<void>
  ) {}

  add(item: T, prioritize = false): void {
    if (prioritize) {
      this.priority.push(item);
    } else {
      this.normal.push(item);
    }
    this.drain();
  }

  clear(): void {
    this.priority = [];
    this.normal = [];
    this.normalHead = 0;
  }

  private dequeue(): T | undefined {
    if (this.priority.length > 0) {
      return this.priority.pop();
    }
    if (this.normalHead < this.normal.length) {
      const item = this.normal[this.normalHead++];
      if (this.normalHead === this.normal.length) {
        this.normal.length = 0;
        this.normalHead = 0;
      } else if (this.normalHead > 64 && this.normalHead * 2 >= this.normal.length) {
        this.normal = this.normal.slice(this.normalHead);
        this.normalHead = 0;
      }
      return item;
    }
    return undefined;
  }

  private drain(): void {
    while (this.running < this.maxConcurrent) {
      const next = this.dequeue();
      if (next === undefined) break;
      this.running++;
      void this.run(next).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }
}
