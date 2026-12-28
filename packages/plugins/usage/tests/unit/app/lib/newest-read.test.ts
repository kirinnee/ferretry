import { describe, expect, it } from 'bun:test';
import { newestReads } from '../../../../app/lib/newest-read.ts';

type Result = { readonly ok: boolean; readonly name: string };
const gate = () => {
  let release: (result: Result) => void = () => undefined;
  const promise = new Promise<Result>(resolve => {
    release = resolve;
  });
  return { promise, release };
};

describe('newestReads · a read counts when it lands well', () => {
  it('F5) an older read that lands AFTER a newer one applied applies nothing and answers what the newer one says', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const first = gate();
    const second = gate();
    const applied: string[] = [];
    const overtaken = reads.run(
      () => first.promise,
      result => applied.push(result.name),
    );
    const newest = reads.run(
      () => second.promise,
      result => applied.push(result.name),
    );
    // The newest answers first (and fails); the older one then says "ok": it must not call itself current, nor draw over it.
    second.release({ ok: false, name: 'second' });
    expect(await newest).toBe(false);
    first.release({ ok: true, name: 'first' });
    expect(await overtaken, 'the overtaken read answers what the newest one says').toBe(false);
    expect(applied, 'only the newest read applies').toEqual(['second']);
  });

  it('a first read that lands BEFORE a newer one applied is applied: the newer one starting first throws nothing away', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const first = gate();
    const second = gate();
    const applied: string[] = [];
    const one = reads.run(
      () => first.promise,
      result => applied.push(result.name),
    );
    const two = reads.run(
      () => second.promise,
      result => applied.push(result.name),
    );
    first.release({ ok: true, name: 'first' });
    expect(await one).toBe(true);
    second.release({ ok: true, name: 'second' });
    expect(await two).toBe(true);
    expect(applied).toEqual(['first', 'second']);
  });

  it('a BACKGROUND read that fails changes nothing: the first read still on its way is not thrown away for it', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const first = gate();
    const applied: string[] = [];
    const firstRead = reads.run(
      () => first.promise,
      result => applied.push(result.name),
      { restart: true },
    );
    const event = await reads.run(
      async () => ({ ok: false, name: 'event failed' }),
      result => applied.push(result.name),
      { background: true },
    );
    expect(event).toBe(false);
    expect(applied, 'a failed background read applied nothing').toEqual([]);
    first.release({ ok: true, name: 'first' });
    expect(await firstRead).toBe(true);
    expect(applied).toEqual(['first']);
  });

  it('a background read of a machine that was left (signal aborted) applies nothing', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const stop = new AbortController();
    const applied: string[] = [];
    const held = gate();
    const running = reads.run(
      () => held.promise,
      result => applied.push(result.name),
      { background: true, signal: stop.signal },
    );
    stop.abort();
    held.release({ ok: true, name: 'old machine' });
    await running;
    expect(applied).toEqual([]);
  });

  it('an overtaken FIRST read of a new machine is the same: a read of the old machine never applies over it, and it never waits for itself', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const reload = gate();
    const firstLoad = gate();
    const applied: string[] = [];
    const answers: boolean[] = [];
    // A reload is in flight when the machine changes and the first read of the new one starts over it.
    const overtaken = reads
      .run(
        () => reload.promise,
        result => applied.push(result.name),
      )
      .then(answer => answers.push(answer));
    const first = reads.run(
      () => firstLoad.promise,
      result => applied.push(result.name),
      { restart: true },
    );
    reload.release({ ok: true, name: 'reload' });
    firstLoad.release({ ok: true, name: 'first load' });
    await Promise.all([first, overtaken]);
    expect(answers).toEqual([true]);
    expect(applied).toEqual(['first load']);
  });

  it('a read that is the newest applies and answers its own result', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const seen: string[] = [];
    expect(
      await reads.run(
        async () => ({ ok: false, name: 'one' }),
        result => seen.push(result.name),
      ),
    ).toBe(false);
    expect(
      await reads.run(
        async () => ({ ok: true, name: 'two' }),
        result => seen.push(result.name),
      ),
    ).toBe(true);
    expect(seen).toEqual(['one', 'two']);
  });
});
