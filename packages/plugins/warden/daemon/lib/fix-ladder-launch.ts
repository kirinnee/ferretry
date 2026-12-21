/** Per-daemon launch identity. Runner pane names alone can be reused after a relaunch. */
export class LadderLaunches {
  private readonly run = crypto.randomUUID();
  private serial = 0;
  private announced = 0;
  /** A scan spanning an announcement waits for its queued durable generation write before judging again. */
  get announcements(): number {
    return this.announced;
  }
  private readonly live = new Map<string, { count: number; pane?: string }>();
  private current(id: string) {
    let current = this.live.get(id);
    if (current === undefined) {
      current = { count: ++this.serial };
      this.live.set(id, current);
    }
    return current;
  }
  launched(id: string): void {
    this.announced++;
    this.live.set(id, { count: ++this.serial });
  }
  retain(ids: readonly string[]): void {
    const present = new Set(ids);
    for (const id of this.live.keys()) if (!present.has(id)) this.live.delete(id);
  }
  async capture(id: string, read: () => Promise<string | undefined>): Promise<string | undefined> {
    const current = this.current(id),
      pane = await read();
    if (pane === undefined || this.live.get(id) !== current) return undefined;
    current.pane = pane;
    return JSON.stringify([this.run, current.count, pane]);
  }
  private parts(key: string): readonly [string, number, string] | undefined {
    try {
      const value: unknown = JSON.parse(key);
      return Array.isArray(value) &&
        value.length === 3 &&
        typeof value[0] === 'string' &&
        Number.isSafeInteger(value[1]) &&
        value[1] > 0 &&
        typeof value[2] === 'string' &&
        value[2].length > 0
        ? (value as [string, number, string])
        : undefined;
    } catch {
      return undefined;
    }
  }
  pane(key: string): string | undefined {
    return this.parts(key)?.[2];
  }
  same(id: string, key: string): boolean {
    const proof = this.parts(key),
      current = this.live.get(id);
    return (
      proof !== undefined &&
      current !== undefined &&
      proof[0] === this.run &&
      proof[1] === current.count &&
      proof[2] === current.pane
    );
  }
}
