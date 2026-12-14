// Ported from Tele-Photo (web/src/engine/uploadLanes.ts, branch faster-uploads), unchanged apart from this line.
/**
 * Spreads upload parts over several connections to Telegram, the way its own apps do.
 *
 * One connection carries only so much: each part waits for its reply before the next can go, and
 * Telegram paces each connection. Telegram's Android app uses 4 upload connections sharing 8 MB of
 * parts in flight, and Telegram Desktop grows to as many as 8. This does the same with 4 and 8 MB.
 *
 * Turns go to the oldest upload first, as Telegram Desktop does, so files finish in the order they
 * were sent rather than all crawling along together.
 *
 * The first connection is GramJS's own upload connection, which is always there. The others are
 * opened in the background once there is enough to send, are used as soon as they are ready, and
 * close after a quiet spell. If one cannot open, the upload carries on over the rest.
 *
 * When Telegram asks for a pause, every connection pauses. It refuses the whole account's parts
 * until then, so any part sent meanwhile would only be sent in full and refused.
 */

export interface LaneSender {
  send(request: unknown): Promise<unknown>;
  isConnected(): boolean;
  disconnect(): Promise<unknown>;
}

export interface LaneOptions {
  /** Connections in all, counting the main one. */
  lanes: number;
  /** Parts in flight at once, over all connections. */
  slots: number;
  /** How long the extra connections stay open with nothing to send. */
  idleMs: number;
  /** How long to wait before trying again to open a connection that failed. */
  retryMs: number;
}

interface ExtraLane {
  sender: LaneSender | null;
  opening: boolean;
  retryAt: number;
  inFlight: number;
}

interface Waiter {
  priority: number;
  order: number;
  resolve: () => void;
}

export class UploadLanes {
  private readonly extras: ExtraLane[];
  private mainInFlight = 0;
  private active = 0;
  private waiting: Waiter[] = [];
  private arrivals = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** No turns are given out before this time. */
  private pausedUntil = 0;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly main: () => Promise<LaneSender>,
    private readonly open: () => Promise<LaneSender>,
    private readonly options: LaneOptions,
  ) {
    this.extras = Array.from({ length: Math.max(0, options.lanes - 1) }, () => ({ sender: null, opening: false, retryAt: 0, inFlight: 0 }));
  }

  /** Connections ready to carry a part right now, counting the main one. For tests and tooling. */
  get openLanes(): number {
    return 1 + this.extras.filter((l) => l.sender?.isConnected()).length;
  }

  /**
   * Waits for a turn, then runs `work` with the least busy connection. A lower `priority` goes
   * first, and equal ones go in order of arrival. If the work fails because its connection
   * dropped, that connection is put aside, so a retry lands on one that works.
   */
  async run<T>(priority: number, work: (sender: LaneSender) => Promise<T>): Promise<T> {
    await this.acquire(priority);
    try {
      if (this.active > 1) this.widen();
      const extra = this.leastBusyExtra();
      if (extra && extra.inFlight < this.mainInFlight) {
        const sender = extra.sender!;
        extra.inFlight++;
        try {
          return await work(sender);
        } catch (err) {
          if (!sender.isConnected() && extra.sender === sender) this.retire(extra);
          throw err;
        } finally {
          extra.inFlight--;
        }
      }
      this.mainInFlight++;
      try {
        return await work(await this.main());
      } finally {
        this.mainInFlight--;
      }
    } finally {
      this.releaseTurn();
    }
  }

  /**
   * Gives out no turns for this long, or longer if a pause is already running. Parts already sent
   * finish as they will, and anything waiting goes once the pause is over, in its usual order.
   */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.scheduleResume();
  }

  /** Whether turns are being held back. For tests and tooling. */
  get paused(): boolean {
    return Date.now() < this.pausedUntil;
  }

  /** Closes the extra connections. The main one belongs to GramJS. */
  close(): void {
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const lane of this.extras) this.retire(lane);
  }

  private acquire(priority: number): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.active < this.options.slots && this.waiting.length === 0 && !this.paused) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push({ priority, order: this.arrivals++, resolve }));
  }

  private releaseTurn(): void {
    this.active--;
    this.grantTurns();
    if (this.active === 0 && !this.closed) {
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (this.active === 0) for (const lane of this.extras) this.retire(lane, 0);
      }, this.options.idleMs);
    }
  }

  private scheduleResume(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      // Pushed further back while this timer ran.
      if (this.paused) this.scheduleResume();
      else this.grantTurns();
    }, Math.max(0, this.pausedUntil - Date.now()));
  }

  private grantTurns(): void {
    if (this.paused) return;
    while (this.active < this.options.slots && this.waiting.length > 0) {
      let best = 0;
      for (let i = 1; i < this.waiting.length; i++) {
        const w = this.waiting[i]!;
        const b = this.waiting[best]!;
        if (w.priority < b.priority || (w.priority === b.priority && w.order < b.order)) best = i;
      }
      const [next] = this.waiting.splice(best, 1);
      this.active++;
      next!.resolve();
    }
  }

  private leastBusyExtra(): ExtraLane | null {
    let best: ExtraLane | null = null;
    for (const lane of this.extras) {
      if (!lane.sender) continue;
      // Dropped since it was last used. GramJS may be reconnecting it, but it is not worth waiting for.
      if (!lane.sender.isConnected()) {
        if (lane.inFlight === 0) this.retire(lane);
        continue;
      }
      if (!best || lane.inFlight < best.inFlight) best = lane;
    }
    return best;
  }

  /** Starts opening the extra connections in the background. Parts never wait for them. */
  private widen(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const lane of this.extras) {
      if (lane.sender || lane.opening || now < lane.retryAt) continue;
      lane.opening = true;
      this.open().then(
        (sender) => {
          lane.opening = false;
          if (this.closed) {
            void sender.disconnect().catch(() => undefined);
            return;
          }
          lane.sender = sender;
        },
        () => {
          lane.opening = false;
          lane.retryAt = Date.now() + this.options.retryMs;
        },
      );
    }
  }

  private retire(lane: ExtraLane, wait = this.options.retryMs): void {
    const sender = lane.sender;
    lane.sender = null;
    lane.retryAt = Date.now() + wait;
    if (sender) void sender.disconnect().catch(() => undefined);
  }
}
