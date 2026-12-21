import { realClock } from '../support/clock.ts';
import { describe, expect, test } from 'bun:test';
import type { Redaction, StatePort } from '@ferretry/kernel/contract';
import type { AcpRecord } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';

const AT = '2026-12-01T00:00:00.000Z';
const said = (text: string, seq?: number): AcpRecord => ({
  v: 1,
  at: AT,
  kind: 'assistant',
  text,
  ...(seq === undefined ? {} : { seq }),
});
const plain: Redaction = { read: async fn => await fn({ text: (value: string) => value } as never) };

/** A state that refuses `refuse` writes (by count or by switch) and keeps what it was given. */
function disk() {
  const written: AcpRecord[] = [];
  const control = { refusing: false, code: undefined as string | undefined };
  const state = {
    append: async (_file: unknown, entry: AcpRecord) => {
      if (control.refusing) throw Object.assign(new Error('/secret/path/x: no space'), { code: control.code });
      written.push(entry);
    },
    update: async () => ({ ok: true, value: undefined }),
    read: async () => ({ ok: true, value: undefined }),
    tail: async () => ({ records: written, unreadable: 0 }),
  } as unknown as StatePort;
  return { written, control, state };
}
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 300 && !done(); turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  expect(done()).toBe(true);
};

describe('a record the runner cannot write is held and tried again, never lost without a word', () => {
  test('held in order while the disk refuses, and in the file, in order, once it takes writes: no gap when nothing was given up', async () => {
    const { written, control, state } = disk();
    const files = new TranscriptFiles(realClock, state, plain, { delaysMs: [5] });
    control.refusing = true;
    control.code = 'ENOSPC';
    await files.append('f', [said('one')]);
    await files.append('f', [said('two')]);
    expect(written).toEqual([]);
    // Said in fixed words and the code, never the error's own words (they carry a path).
    expect(files.failing('f')).toBe('ENOSPC');
    control.refusing = false;
    await until(() => written.length === 2);
    expect(written.map(record => (record as { text: string }).text)).toEqual(['one', 'two']);
    await files.settled('f');
    expect(files.failing('f')).toBeUndefined();
  });

  test('what cannot be held is counted, and ONE gap record says how much once writes work again, in its place', async () => {
    const { written, control, state } = disk();
    const files = new TranscriptFiles(realClock, state, plain, { delaysMs: [5], maxHeldBytes: 200 });
    control.refusing = true;
    await files.append('f', [said('first')]);
    for (const word of ['x'.repeat(150), 'y'.repeat(150), 'z'.repeat(150)]) await files.append('f', [said(word)]);
    control.refusing = false;
    await until(() => written.length >= 2);
    await files.settled('f');
    // What fitted is written first; the three that did not are one gap behind it, with their count and weight.
    expect(written.map(record => record.kind)).toEqual(['assistant', 'gap']);
    const gap = written[1] as Extract<AcpRecord, { kind: 'gap' }>;
    expect(gap.missing).toBe(3);
    expect(gap.bytes).toBeGreaterThan(400);
  });

  test('a record the file will never take is given up after its tries, said as a gap, and the rest is written', async () => {
    const { written, state } = disk();
    let calls = 0;
    const poisoned = {
      ...state,
      append: async (file: unknown, entry: AcpRecord) => {
        calls += 1;
        if ((entry as { text?: string }).text === 'poison') throw new Error('schema');
        return await (state.append as unknown as (...args: unknown[]) => Promise<void>)(file, entry);
      },
    } as unknown as StatePort;
    const files = new TranscriptFiles(realClock, poisoned, plain, { delaysMs: [1], maxTries: 3 });
    await files.append('f', [said('poison'), said('after')]);
    await until(() => written.length === 2);
    expect(written.map(record => record.kind)).toEqual(['gap', 'assistant']);
    expect(calls).toBeGreaterThanOrEqual(4);
  });

  test('a masker that fails writes nothing, says so, and writes once it works', async () => {
    const { written, state } = disk();
    let down = true;
    const flaky: Redaction = {
      read: async fn => {
        if (down) throw new Error('the vault is closed');
        return await fn({ text: (value: string) => value } as never);
      },
    };
    const files = new TranscriptFiles(realClock, state, flaky, { delaysMs: [5] });
    await files.append('f', [said('one')]);
    expect(written).toEqual([]);
    expect(files.failing('f')).toBe('masks unavailable');
    down = false;
    await until(() => written.length === 1);
  });

  test('an append that works leaves the file not failing', async () => {
    const { written, state } = disk();
    const files = new TranscriptFiles(realClock, state, plain);
    await files.append('f', [said('one', 3)]);
    expect(written).toHaveLength(1);
    expect(files.failing('f')).toBeUndefined();
  });
});

/** A clock the test turns by hand: every pause asked for is kept, and `fire` runs the oldest one still live. */
function timers() {
  const asked: { run: () => void; live: boolean }[] = [];
  return {
    asked,
    after: (_ms: number, run: () => void) => {
      const timer = { run, live: true };
      asked.push(timer);
      return () => {
        timer.live = false;
      };
    },
    live: () => asked.filter(timer => timer.live).length,
    fire: () => {
      const next = asked.find(timer => timer.live);
      if (next === undefined) throw new Error('no timer is waiting');
      next.live = false;
      next.run();
    },
  };
}
const idle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setTimeout(resolve, 1));
};

describe('one retry timer per file, and a gap that cannot be written is not forgotten', () => {
  test('an append made as a retry settles cannot be stranded behind the finishing drain', async () => {
    const { written, control, state } = disk();
    const clock = timers();
    const files = new TranscriptFiles(realClock, state, plain, { after: clock.after });
    control.refusing = true;
    await files.append('f', [said('one')]);
    const waiter = files.settled('f').then(() => files.append('f', [said('two')]));
    await idle();
    control.refusing = false;
    clock.fire();
    await waiter;
    await idle();
    expect(written.map(row => (row as { text: string }).text)).toEqual(['one', 'two']);
    expect(clock.live()).toBe(0);
  });

  test('a pairing-reset gap does not absorb later write-loss counts or their separate explanation', async () => {
    const { written, control, state } = disk();
    const clock = timers();
    const files = new TranscriptFiles(realClock, state, plain, { after: clock.after, maxHeldBytes: 1 });
    control.refusing = true;
    await files.append('f', [{ v: 1, at: AT, kind: 'gap', missing: 0, bytes: 0, reason: 'tool-ids-reset' }]);
    await files.append('f', [said('lost')]);
    control.refusing = false;
    clock.fire();
    await files.settled('f');
    expect(written.filter(row => row.kind === 'gap').map(row => [row.reason, row.missing])).toEqual([
      ['tool-ids-reset', 0],
      [undefined, 1],
    ]);
  });

  for (const fail of [false, true]) {
    test(`loss arriving during a held gap write survives its ${fail ? 'failure' : 'success'}`, async () => {
      const { state, written } = disk();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let gaps = 0;
      const held = {
        ...state,
        append: async (_file: unknown, entry: AcpRecord) => {
          if (entry.kind !== 'gap') throw new Error('poison');
          if (gaps++ === 0) {
            entered.resolve();
            await release.promise;
            if (fail) throw new Error('still full');
          }
          written.push(entry);
        },
      } as unknown as StatePort;
      const clock = timers();
      const files = new TranscriptFiles(realClock, held, plain, { after: clock.after, maxTries: 1, maxHeldBytes: 1 });
      const pending = files.append('f', [said('first')]);
      await entered.promise;
      const added = files.append('f', [said('second')]);
      release.resolve();
      await Promise.all([pending, added]);
      if (clock.live() > 0) clock.fire();
      await idle();
      const missing = written.reduce((sum, row) => sum + (row.kind === 'gap' ? row.missing : 0), 0);
      expect(missing).toBe(2);
      expect(clock.live()).toBe(0);
      files.stop();
    });
  }

  test('an append queued during a held failing write joins that drain and waits for its retry', async () => {
    const { state } = disk();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let tries = 0;
    const held = {
      ...state,
      append: async () => {
        tries += 1;
        entered.resolve();
        await release.promise;
        throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      },
    } as unknown as StatePort;
    const clock = timers();
    const files = new TranscriptFiles(realClock, held, plain, { after: clock.after });
    const first = files.append('f', [said('one')]);
    await entered.promise;
    const second = files.append('f', [said('two')]);
    release.resolve();
    await Promise.all([first, second]);
    expect(tries).toBe(1);
    expect(clock.asked).toHaveLength(1);
    expect(clock.live()).toBe(1);
    files.stop();
  });

  test('ordinary appends while a retry waits start no second timer and make no extra try', async () => {
    const { written, control, state } = disk();
    let tries = 0;
    const counting = {
      ...state,
      append: async (file: unknown, entry: AcpRecord) => {
        tries += 1;
        return await (state.append as unknown as (...args: unknown[]) => Promise<void>)(file, entry);
      },
    } as unknown as StatePort;
    const clock = timers();
    const files = new TranscriptFiles(realClock, counting, plain, { after: clock.after, delaysMs: [5] });
    control.refusing = true;
    await files.append('f', [said('one')]);
    expect(clock.live()).toBe(1);
    const before = tries;
    await files.append('f', [said('two')]);
    await files.append('f', [said('three')]);
    await idle();
    // The records wait behind the timer: no write was tried for them and there is still exactly ONE timer.
    expect(tries).toBe(before);
    expect(clock.live()).toBe(1);
    control.refusing = false;
    clock.fire();
    await until(() => written.length === 3);
    expect(written.map(record => (record as { text: string }).text)).toEqual(['one', 'two', 'three']);
    expect(clock.live()).toBe(0);
  });

  test('a gap that exhausts its tries keeps its counts and the failure status until a gap write succeeds', async () => {
    const { written, control, state } = disk();
    const clock = timers();
    const files = new TranscriptFiles(realClock, state, plain, {
      after: clock.after,
      delaysMs: [5],
      maxTries: 2,
      maxHeldBytes: 50,
    });
    control.refusing = true;
    control.code = 'ENOSPC';
    await files.append('f', [said('first')]);
    // Over the hold: counted in the one gap that waits behind it.
    await files.append('f', [said('x'.repeat(100))]);
    // The first record, then the gap, each run through their tries while the disk refuses.
    for (let turn = 0; turn < 8; turn += 1) {
      if (clock.live() === 0) break;
      clock.fire();
      await idle();
    }
    expect(files.failing('f')).toBe('ENOSPC');
    control.refusing = false;
    for (let turn = 0; turn < 4 && written.length < 2; turn += 1) {
      if (clock.live() > 0) clock.fire();
      await idle();
    }
    const gap = written.find(record => record.kind === 'gap') as Extract<AcpRecord, { kind: 'gap' }> | undefined;
    expect(gap?.missing).toBeGreaterThanOrEqual(1);
    await files.settled('f');
    expect(files.failing('f')).toBeUndefined();
  });
});
