import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { runTool, type ToolHost } from '../../daemon/adapters/rebuild/tidy.ts';

const text = (words: string, fails = false): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start: controller => {
      if (fails) return controller.error(new Error('broken pipe'));
      if (words !== '') controller.enqueue(new TextEncoder().encode(words));
      controller.close();
    },
  });

/** A tool that ends by itself with `code`, or only when a signal reaches it (`code: 'waits'`). */
const fixture = (input: {
  code: number | 'waits';
  out?: string;
  errs?: string;
  brokenPipe?: boolean;
  killThrows?: boolean;
  placement?: 'none' | 'refused' | 'empty' | 'ok';
}) => {
  const kills: string[] = [];
  const timers: Array<() => void> = [];
  const exited = Promise.withResolvers<number | null>();
  if (input.code !== 'waits') exited.resolve(input.code);
  const host = {
    spawn: {
      start: () => ({
        stdout: text(input.out ?? '', input.brokenPipe),
        stderr: text(input.errs ?? ''),
        exited: exited.promise,
        kill: (signal: string) => {
          kills.push(signal);
          exited.resolve(null);
          if (input.killThrows) throw new Error('already gone');
        },
      }),
    },
    clock: {
      after: (_wait: unknown, fire: () => void) => {
        timers.push(fire);
        return () => undefined;
      },
    },
    placement: () =>
      input.placement === 'none'
        ? undefined
        : {
            place: async () =>
              input.placement === 'refused'
                ? err('no slice')
                : ok(input.placement === 'empty' ? [] : ['sh', '-c', 'x']),
          },
  } as unknown as ToolHost;
  return { host, kills, timers };
};

describe('one named tool as the lead', () => {
  test('a tool that ends with 0 is fine, also when ending its group finds nothing left', async () => {
    const f = fixture({ code: 0, killThrows: true });
    expect(await runTool(f.host, 'fy-lead', '/w', 'true', 1000)).toEqual(ok(undefined));
    expect(f.kills).toEqual(['SIGKILL']);
  });

  test('a tool that ends with a code gives its last words back, also when a pipe breaks', async () => {
    const f = fixture({ code: 3, out: 'one\n', errs: 'two', brokenPipe: true });
    const done = await runTool(f.host, 'fy-lead', '/w', 'fmt', 1000);
    expect(done.ok).toBe(false);
    expect(!done.ok && done.error).toContain('ended with 3');
    expect(!done.ok && done.error).toContain('two');
  });

  test('a tool that outlives its time is asked to end, then ended', async () => {
    const f = fixture({ code: 'waits' });
    const running = runTool(f.host, 'fy-lead', '/w', 'sleep 99', 1000);
    // the tool is started after the limits answer: wait for the one event that says it runs, bounded by what the answer needs
    for (let turns = 0; turns < 50 && f.timers.length === 0; turns += 1) await Promise.resolve();
    f.timers[0]?.();
    const done = await running;
    expect(!done.ok && done.error).toContain('ran out of time');
    expect(f.kills[0]).toBe('SIGTERM');
    f.timers[1]?.();
    expect(f.kills).toContain('SIGKILL');
  });

  test.each([
    ['none', 'limits are not available'],
    ['refused', 'no slice'],
    ['empty', 'could not be placed'],
  ] as const)('nothing is run when the limits say %s', async (placement, words) => {
    const f = fixture({ code: 0, placement });
    const done = await runTool(f.host, 'fy-lead', '/w', 'true', 1000);
    expect(!done.ok && done.error).toContain(words);
    expect(f.kills).toEqual([]);
  });
});
