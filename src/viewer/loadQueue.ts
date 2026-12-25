/**
 * Runs queued jobs with a fixed concurrency limit.
 *
 * `clear()` drops jobs that haven't started. Jobs already running still count toward the limit
 * until they finish, and then make room for whatever has been queued since.
 */
export class LoadQueue<T> {
  private pending: T[] = [];
  private running = 0;

  constructor(
    private readonly maxConcurrent: number,
    private readonly run: (item: T) => Promise<void>
  ) {}

  add(item: T, prioritize = false): void {
    if (prioritize) {
      this.pending.unshift(item);
    } else {
      this.pending.push(item);
    }
    this.drain();
  }

  clear(): void {
    this.pending = [];
  }

  private drain(): void {
    while (this.running < this.maxConcurrent && this.pending.length > 0) {
      const next = this.pending.shift()!;
      this.running++;
      void this.run(next).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }
}
