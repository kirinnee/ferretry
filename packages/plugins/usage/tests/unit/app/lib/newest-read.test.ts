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

describe('newestReads · only the newest read counts', () => {
  it('F5) a read the newest overtook applies nothing and answers what the NEWEST says, never itself', async () => {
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
    // The older read answers first (and says "ok"); the newest then fails: the old one must not call itself current.
    first.release({ ok: true, name: 'first' });
    second.release({ ok: false, name: 'second' });
    expect(await newest).toBe(false);
    expect(await overtaken, 'the overtaken read answers what the newest one says').toBe(false);
    expect(applied, 'only the newest read applies').toEqual(['second']);
  });

  it('an overtaken FIRST read of a new machine is the same: a later reload still answers, it never waits for itself', async () => {
    const reads = newestReads<Result>(result => result.ok);
    const reload = gate();
    const firstLoad = gate();
    const answers: boolean[] = [];
    // A reload is in flight when the machine changes and the first read of the new one starts over it.
    const overtaken = reads
      .run(
        () => reload.promise,
        () => undefined,
      )
      .then(answer => answers.push(answer));
    const first = reads.run(
      () => firstLoad.promise,
      () => undefined,
    );
    reload.release({ ok: true, name: 'reload' });
    firstLoad.release({ ok: true, name: 'first load' });
    await Promise.all([first, overtaken]);
    expect(answers).toEqual([true]);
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
