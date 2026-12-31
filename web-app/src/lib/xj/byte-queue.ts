type Waiter = {
  resolve: (value: number | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** Bytes already received, plus readers waiting for the next one. */
export class ByteQueue {
  private queued: number[] = [];
  private waiters: Waiter[] = [];

  push(byte: number) {
    const waiter = this.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(byte & 0xff);
      return;
    }
    this.queued.push(byte & 0xff);
  }

  pushBytes(data: Uint8Array) {
    for (const byte of data) this.push(byte);
  }

  read(timeoutMs: number): Promise<number | null> {
    const next = this.queued.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (timeoutMs <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== waiter);
          resolve(null);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** Drop bytes nobody has read yet. A reader already waiting still gets the next byte. */
  reset() {
    this.queued = [];
  }

  cancel() {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.waiters = [];
    this.queued = [];
  }
}
