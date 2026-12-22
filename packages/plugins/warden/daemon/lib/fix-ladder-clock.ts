/** Persist wall instants, but age the current daemon's recovery timers only by its monotonic clock. */
import type { WardenRuntimeState } from './state.ts';
interface Age {
  readonly stamp: number;
  readonly ms: number;
  readonly mono: number;
}
export class LadderClock {
  private marks = new Map<string, Age>();
  private loaded = false;
  now = 0;
  constructor(
    private readonly wall: () => number,
    private readonly monotonic: () => number,
  ) {}
  private reading(key: string, stamp: number, wall: number, mono: number): Age {
    const old = this.marks.get(key);
    const elapsed = old === undefined ? 0 : mono - old.mono;
    const ms =
      old?.stamp === stamp
        ? old.ms + (Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 0)
        : this.loaded
          ? 0
          : Math.max(0, wall - stamp);
    return { stamp, ms, mono };
  }
  /** A restart's age begins before its conditional stop can await anything. */
  rememberRestart(id: string, stamp: string): void {
    this.marks.set(`restart:${id}`, { stamp: Date.parse(stamp), ms: 0, mono: this.monotonic() });
  }
  rememberCount(id: string, index: number, stamp: string): void {
    this.marks.set(`count:${id}:${index}:${stamp}`, { stamp: Date.parse(stamp), ms: 0, mono: this.monotonic() });
  }
  /** Own writes establish new timer origins before persistence or an effect can await. */
  rememberNew(state: WardenRuntimeState): void {
    const remember = (key: string, stamp: number) => {
      if (this.marks.get(key)?.stamp !== stamp) this.marks.set(key, { stamp, ms: 0, mono: this.monotonic() });
    };
    for (const [id, stamps] of Object.entries(state.recoveryRestarts ?? {}))
      stamps.forEach((stamp, index) => {
        remember(`count:${id}:${index}:${stamp}`, Date.parse(stamp));
      });
    for (const [id, row] of Object.entries(state.recoveryDelays ?? {}))
      remember(`retry:${id}:${row.count}`, row.lastAtMs);
    for (const [id, row] of Object.entries(state.recoveryEpisodes ?? {}))
      if (row.restartAt !== undefined) remember(`restart:${id}`, Date.parse(row.restartAt));
  }
  restartAge(id: string, stamp: string): number {
    const key = `restart:${id}`;
    const age = this.reading(key, Date.parse(stamp), this.wall(), this.monotonic());
    this.marks.set(key, age);
    return age.ms;
  }
  project(state: WardenRuntimeState): WardenRuntimeState {
    const wall = this.wall(),
      mono = this.monotonic(),
      next = new Map<string, Age>();
    this.now = wall;
    const shifted = (key: string, stamp: number, newKey?: (stamp: number) => string): number => {
      const age = this.reading(key, stamp, wall, mono);
      // Round toward a later deadline, never an earlier one.
      const moved = Math.ceil(wall - age.ms);
      next.set(newKey?.(moved) ?? key, { ...age, stamp: moved });
      return moved;
    };
    const result = {
      ...state,
      recoveryRestarts: Object.fromEntries(
        Object.entries(state.recoveryRestarts ?? {}).map(([id, stamps]) => [
          id,
          stamps.map((stamp, index) => {
            const key = (ms: number) => `count:${id}:${index}:${new Date(ms).toISOString()}`;
            const moved = shifted(key(Date.parse(stamp)), Date.parse(stamp), key);
            return new Date(moved).toISOString();
          }),
        ]),
      ),
      recoveryDelays: Object.fromEntries(
        Object.entries(state.recoveryDelays ?? {}).map(([id, row]) => [
          id,
          { ...row, lastAtMs: shifted(`retry:${id}:${row.count}`, row.lastAtMs) },
        ]),
      ),
      ...(state.recoveryEpisodes === undefined
        ? {}
        : {
            recoveryEpisodes: Object.fromEntries(
              Object.entries(state.recoveryEpisodes).map(([id, row]) => [
                id,
                row.restartAt === undefined
                  ? row
                  : { ...row, restartAt: new Date(shifted(`restart:${id}`, Date.parse(row.restartAt))).toISOString() },
              ]),
            ),
          }),
    };
    this.marks = next;
    this.loaded = true;
    return result;
  }
}
