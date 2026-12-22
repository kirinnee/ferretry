/**
 * EXPERIMENT ONLY: `page.waitForTimeout(ms)` that moves the PAGE's clock forward instead of sleeping.
 *
 * An init script keeps every setTimeout / setInterval of the page in a table and lets `__fyTime.settle(ms)` run the ones due within
 * the next `ms` at once, in order, with Date.now() and performance.now() moved to match; CSS transitions and animations are moved by
 * the same `ms`. Real frames run before and after, so layout, ResizeObserver and React effects happen for real.
 */
export const pageClock = (): void => {
  const w = window as unknown as Record<string, unknown> & Window & typeof globalThis;
  if (w.__fyTime !== undefined) return;
  const real = {
    set: w.setTimeout.bind(w),
    clear: w.clearTimeout.bind(w),
    raf: w.requestAnimationFrame.bind(w),
    now: w.performance.now.bind(w.performance),
    date: Date.now.bind(Date),
  };
  let offset = 0;
  type Timer = { due: number; every: number | null; run: () => void; native: number };
  const timers = new Map<number, Timer>();
  let next = 1_000_000;
  const now = (): number => real.now() + offset;
  const arm = (id: number, timer: Timer): void => {
    timer.native = real.set(() => fire(id), Math.max(0, timer.due - now()));
  };
  const fire = (id: number): void => {
    const timer = timers.get(id);
    if (timer === undefined) return;
    real.clear(timer.native);
    if (timer.every === null) timers.delete(id);
    else {
      timer.due = Math.max(now(), timer.due) + Math.max(timer.every, 1);
      arm(id, timer);
    }
    timer.run();
  };
  const add = (every: boolean) =>
    ((handler: TimerHandler, ms = 0, ...args: unknown[]): number => {
      const id = next++;
      const wait = Math.max(0, Number(ms) || 0);
      const run = typeof handler === 'function' ? () => (handler as (...a: unknown[]) => void)(...args) : () => {};
      const timer: Timer = { due: now() + wait, every: every ? wait : null, run, native: 0 };
      timers.set(id, timer);
      arm(id, timer);
      return id;
    }) as typeof setTimeout;
  const clear = (id?: number): void => {
    const timer = timers.get(Number(id));
    if (timer === undefined) return real.clear(id);
    real.clear(timer.native);
    timers.delete(Number(id));
  };
  w.setTimeout = add(false) as never;
  w.setInterval = add(true) as never;
  w.clearTimeout = clear as never;
  w.clearInterval = clear as never;
  w.performance.now = now;
  Date.now = () => real.date() + offset;
  const RealDate = Date;
  w.Date = new Proxy(RealDate, {
    construct: (target, args: unknown[]) =>
      args.length === 0 ? new target(real.date() + offset) : Reflect.construct(target, args),
    apply: target => new target(real.date() + offset).toString(),
  }) as DateConstructor;
  w.requestAnimationFrame = callback => real.raf(at => callback(at + offset));
  const frame = (): Promise<void> => new Promise(done => real.raf(() => done()));
  const hop = (): Promise<void> =>
    new Promise(done => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        done();
      };
      port2.postMessage(0);
    });
  const animate = (ms: number): void => {
    for (const animation of document.getAnimations()) {
      if (animation.playState !== 'running') continue;
      const end = Number(animation.effect?.getComputedTiming().endTime ?? Number.POSITIVE_INFINITY);
      const at = Number(animation.currentTime ?? 0) + ms * animation.playbackRate;
      if (Number.isFinite(end) && at >= end) animation.finish();
      else animation.currentTime = at;
    }
  };
  w.__fyTime = {
    settle: async (ms: number): Promise<void> => {
      await frame();
      await frame();
      const target = now() + ms;
      for (let steps = 0; steps < 2_000; steps += 1) {
        let soonest: [number, Timer] | undefined;
        for (const entry of timers) if (soonest === undefined || entry[1].due < soonest[1].due) soonest = entry;
        if (soonest === undefined || soonest[1].due > target) break;
        const jump = soonest[1].due - now();
        if (jump > 0) {
          offset += jump;
          animate(jump);
        }
        fire(soonest[0]);
        await hop();
        if (jump > 8) await frame();
      }
      const rest = target - now();
      if (rest > 0) {
        offset += rest;
        animate(rest);
      }
      for (const [id, timer] of timers) {
        real.clear(timer.native);
        arm(id, timer);
      }
      await frame();
      await frame();
    },
  };
};
