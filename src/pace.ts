// One leading and one trailing update per control. Keep only the latest value.
export class Pace {
  private slots = new Map<string, { next: number; timer?: ReturnType<typeof setTimeout>; send?: () => void }>();

  run(key: string, interval: number, send: () => void) {
    const slot = this.slots.get(key) ?? { next: 0 };
    this.slots.set(key, slot);
    slot.send = send;
    const flush = () => {
      slot.timer = undefined;
      slot.next = Date.now() + interval;
      const next = slot.send;
      slot.send = undefined;
      next?.();
    };
    if (slot.timer !== undefined) return;
    const wait = slot.next - Date.now();
    if (wait > 0 && wait <= interval) slot.timer = setTimeout(flush, wait);
    else flush();
  }

  // Do not lose a final drag when the user closes the popover immediately.
  flush() {
    for (const slot of this.slots.values()) {
      clearTimeout(slot.timer);
      slot.timer = undefined;
      const send = slot.send;
      slot.send = undefined;
      send?.();
    }
  }

  clear() {
    for (const slot of this.slots.values()) clearTimeout(slot.timer);
    this.slots.clear();
  }
}

// Housekeeping traffic is disposable. Never retry transport commands or sound effects.
export class Requests {
  private next = new Map<string, number>();
  private failures = 0;
  private retryAt = 0;

  async send(key: string, interval: number, task: () => Promise<boolean>) {
    const now = Date.now();
    if (now < this.retryAt || now < (this.next.get(key) ?? 0)) return;
    this.next.set(key, now + interval);
    if (await task()) {
      if (now >= this.retryAt) this.failures = 0;
    } else {
      this.failures = Math.min(5, this.failures + 1);
      this.retryAt = Date.now() + 1000 * 2 ** this.failures;
    }
  }
}
