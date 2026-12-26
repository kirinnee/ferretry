import { SessionCommandError } from '../lib/session/errors.ts';
import { count, on, text } from '../lib/verb-io.ts';
import { WaitController } from '../lib/wait/controller.ts';
import { waitFailureOf } from '../lib/wait/failure.ts';
import { BINARY, defineVerbs } from './context.ts';

export default defineVerbs(({ api, clock, sleep, exists, verb, first }) => ({
  'wait <id>': verb(async (invocation, _presenter, io) => {
    const timeout = count(invocation, 'timeout');
    const interval = count(invocation, 'interval');
    const marker = text(invocation, 'until-marker');
    // A wait needs a clock and a way to sleep, and a deliverable gate an existence check: the shell fills them in.
    if (clock === undefined || sleep === undefined)
      throw new SessionCommandError('wait needs the shell’s clock, which this fy does not give a verb yet', 1);
    if (marker !== undefined && exists === undefined)
      throw new SessionCommandError(
        '--until-marker needs the shell’s existence check, which this fy does not give a verb yet',
        1,
      );
    const controller = new WaitController(
      {
        get: async (reference, signal) => await api.get(reference, signal),
        // Read once, when the wait settles; a daemon without the read, or an older fy API, is one line on stderr (the controller).
        result: async (reference, signal) => {
          if (api.result === undefined) throw new Error('this fy has no result read');
          return await api.result(reference, signal);
        },
        // Renews this wait's lease and reads "over without done".
        waited: async (reference, seconds, signal) => await api.waited(reference, seconds, signal),
        events: async (reference, after, signal) => await api.eventsAfter(reference, after, signal),
        // The deadline is the shell's cancellable sleep: its signal aborts when the time is up, and a finished wait drops it.
        startDeadline: milliseconds => {
          const timer = new AbortController();
          const passed = new AbortController();
          void sleep(milliseconds as never, timer.signal).then(
            () => passed.abort(),
            () => undefined,
          );
          return { signal: passed.signal, cancel: () => timer.abort() };
        },
        markerExists: async path => await (exists?.(path) ?? Promise.resolve(false)).catch(() => false),
        nowMs: () => clock.nowMs(),
        sleep: async milliseconds => await sleep(milliseconds as never),
        transport: waitFailureOf,
      },
      io,
      BINARY,
    );
    await controller.wait(first(invocation, 'ferret id'), {
      ...(on(invocation, 'json') ? { json: true } : {}),
      ...(timeout === undefined ? {} : { timeout }),
      ...(interval === undefined ? {} : { interval }),
      ...(marker === undefined ? {} : { untilMarker: marker }),
    });
  }),
}));
