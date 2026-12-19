import { milliseconds } from '@ferretry/std';
import type { Clock, Log } from '../contract/ports.ts';

/** Today's best-effort boot sweep: bounded, awaited before the local listener and every carrier. */
export async function beforeListen(run: () => Promise<void>, plugin: string, clock: Clock, log: Log): Promise<void> {
  let cancel = (): void => {};
  const timeout = new Promise<'timeout'>(resolve => {
    cancel = clock.after(milliseconds(5_000), () => resolve('timeout'));
  });
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(run)
        .then(() => 'done' as const),
      timeout,
    ]);
    if (result === 'timeout') log.warn('beforeListen timed out; boot continues', { plugin });
  } catch {
    log.warn('beforeListen failed; boot continues', { plugin });
  } finally {
    cancel();
  }
}

/** A hook that took this long is named in the log: the hooks overlap, so the phase line cannot say which one it was (CORE-70b). */
const SLOW_BEFORE_LISTEN_MS = 250;

/** What the hooks need from the host's two boot maps: a plugin's record (its status and half) and its boot context. */
export interface BeforeListenPlugin<Context> {
  readonly status: string;
  readonly half?: { readonly beforeListen?: (ctx: Context) => Promise<void> } | undefined;
}

/**
 * EVERY `beforeListen` HOOK, AT ONCE (CORE-70b). The boot waits for the slowest instead of the sum: a hook is own-state work
 * (a sweep, a scrub, a reload), never a wait for another hook, so they overlap instead of adding up; each stays bounded 5 s by
 * `beforeListen`. Another plugin's PORT a hook calls answers by its own readiness, not by that plugin's hook having run.
 * One hook keeps its name in the boot step and the phase line; several share the one phase, so a slow one is named in its own line.
 */
export async function runBeforeListenHooks<Context>(
  contexts: ReadonlyMap<string, Context>,
  records: ReadonlyMap<string, BeforeListenPlugin<Context>>,
  mark: (phase: string) => void,
  clock: Clock,
  log: Log,
): Promise<void> {
  const hooks = [...contexts].flatMap(([id, ctx]) => {
    const record = records.get(id);
    const run = record?.half?.beforeListen;
    return record?.status === 'serving' && run !== undefined ? [{ id, run: () => run(ctx) }] : [];
  });
  const [only] = hooks;
  if (only === undefined) return;
  mark(hooks.length === 1 ? `beforeListen:${only.id}` : 'beforeListen');
  await Promise.all(
    hooks.map(async hook => {
      const began = clock.nowMs();
      await beforeListen(hook.run, hook.id, clock, log);
      const tookMs = Math.round(clock.nowMs() - began);
      if (tookMs >= SLOW_BEFORE_LISTEN_MS) log.info('a beforeListen hook was slow', { plugin: hook.id, tookMs });
    }),
  );
}
