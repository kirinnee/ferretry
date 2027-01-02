import { describe, expect, test } from 'bun:test';
import { type DriverChild, serveBrowserChannels } from '../../agent/drivers/browser/driver.ts';
import { REST_MAX_CHARS } from '../../agent/drivers/browser/outgoing.ts';
import { FrameLink, type HostFrame, type WorkerFrame, WorkerFrameSchema } from '../../contract/index.ts';
import { commandWorker, runFrame, yesFrame } from '../support/command-worker.ts';
import { slowSession } from '../support/slow-session.ts';

/** A BROWSER A WORKER OFFERS, seen over a slow link with a terminal beside it. Its daemon says nothing of what it took: many are older than the worker. */
const picture = (n: number): string =>
  `${JSON.stringify({ type: 'screencast-frame', pageId: 'p-pg-1', dataBase64: `${n}:${'j'.repeat(100_000)}` })}\n`;

async function watched(bytesPerSecond: number) {
  const base = commandWorker();
  const link = slowSession(base, bytesPerSecond);
  const waiting: string[] = [];
  let wake = (): void => undefined;
  const say = (text: string): void => {
    waiting.push(text);
    wake();
  };
  const signals: string[] = [];
  let over = false;
  let exit = (_code: number | null): void => undefined;
  const exited = new Promise<number | null>(done => {
    exit = code => {
      over = true;
      done(code);
      wake();
    };
  });
  const child: DriverChild = {
    output: (async function* () {
      for (;;) {
        const next = waiting.shift();
        if (next !== undefined) yield next;
        else if (over) return;
        else
          await new Promise<void>(done => {
            wake = done;
          });
      }
    })(),
    write: () => undefined,
    exited,
    kill: signal => {
      signals.push(signal);
      exit(null);
    },
  };
  const said: string[] = [];
  serveBrowserChannels(
    { command: () => ['program'], spawn: () => child, after: base.after, say: line => void said.push(line) },
    link.lanes.lane('processes'),
  );
  const daemon = new FrameLink<WorkerFrame, HostFrame>(link.there.lane('processes'), WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  const lines: string[] = [];
  let ends = 0;
  let rest = '';
  daemon.onEnd(() => {
    ends += 1;
  });
  daemon.onFrame(frame => {
    if (frame.t !== 'data') return void heard.push(frame);
    const parts = `${rest}${frame.text}`.split('\n');
    rest = parts.pop() ?? '';
    lines.push(...parts);
  });
  link.tell(yesFrame('f1', 60, ['run', 'terminal']));
  await link.wait(1_000);
  link.tell({ t: 'open', ch: 1, id: 'term000000000001', ferret: 'f1', cols: 100, rows: 30 });
  await link.wait(1_000);
  daemon.send({ t: 'open', ch: 1, kind: 'browser', launch: '{}' });
  expect(await link.until(() => heard.some(frame => frame.t === 'opened'), 10_000)).toBe(true);
  let drawn = 0;
  return {
    base,
    link,
    say,
    heard,
    lines,
    signals,
    said,
    exit,
    drawn: () => drawn,
    ends: () => ends,
    shown: (): readonly number[] =>
      lines.flatMap(line =>
        line.includes('screencast-frame') ? [Number.parseInt(JSON.parse(line).dataBase64, 10)] : [],
      ),
    typed: (): string =>
      Buffer.concat(
        link.heard.flatMap(frame => (frame.t === 'out' && frame.ch === 1 ? [Buffer.from(frame.b64, 'base64')] : [])),
      ).toString(),
    /** So much time, with ten new pictures in each second of it, until it is so. Answers how long it took. */
    drawing: async (ms: number, so: () => boolean = () => false): Promise<number> => {
      for (let at = 0; at < ms; at += 100) {
        if (so()) return at;
        say(picture(++drawn));
        await link.wait(100);
      }
      return so() ? ms : Number.POSITIVE_INFINITY;
    },
  };
}

describe('a browser a worker offers, over a line that is slower than it', () => {
  test('40 KB a second for a minute: the link stands, a typed word comes soon, and the picture is a young one', async () => {
    const it = await watched(40_000);
    await it.drawing(30_000);
    const took: number[] = [];
    for (let at = 0; at < 16; at += 1) {
      const word = `word${at};`;
      it.base.started[0]?.say(1, word);
      took.push(await it.drawing(20_000, () => it.typed().endsWith(word)));
      await it.drawing(700 + 100 * (at % 7));
    }
    expect([it.ends(), ...it.said]).toEqual([0]);
    expect(Math.max(...took)).toBeLessThanOrEqual(4_000);
    expect(it.shown().length).toBeGreaterThan(8);
    // Ten are drawn in a second: it is at most twelve seconds old, which is three pictures on this line.
    expect(it.drawn() - (it.shown().at(-1) ?? 0)).toBeLessThan(120);
    // It stands still: the last picture of all is the one that stays.
    expect(await it.link.until(() => it.shown().at(-1) === it.drawn(), 12_000)).toBe(true);
  });

  test('beside a command that prints without end: its answers come, and its picture still moves', async () => {
    const it = await watched(40_000);
    it.link.tell(runFrame({ ch: 2, id: 'run0000000000000' }));
    await it.link.wait(1_000);
    for (const fd of [1, 2] as const) it.base.started.at(-1)?.say(fd, new Uint8Array(8_000_000));
    await it.link.wait(8_000);
    const took: number[] = [];
    for (let at = 0; at < 4; at += 1) {
      it.say(`{"id":${at},"text":"${'t'.repeat(30_000)}"}\n`);
      let ms = 0;
      for (; ms < 60_000 && !it.lines.some(line => line.startsWith(`{"id":${at},`)); ms += 100) await it.link.wait(100);
      took.push(ms);
    }
    const before = it.shown().length;
    await it.drawing(40_000);
    expect(Math.max(...took)).toBeLessThanOrEqual(6_000);
    expect(it.shown().length - before).toBeGreaterThan(2);
    expect(it.ends()).toBe(0);
  });

  test('beside one that prints without end over 1 MB a second: a second answer comes as soon as the first, and the picture is the newest but a few', async () => {
    const it = await watched(1_000_000);
    it.link.tell(runFrame({ ch: 2, id: 'run0000000000000' }));
    await it.link.wait(1_000);
    it.base.started.at(-1)?.say(1, new Uint8Array(30_000_000));
    await it.link.wait(2_000);
    const took: number[] = [];
    for (let at = 0; at < 2; at += 1) {
      it.say(`{"id":${at},"text":"${'t'.repeat(30_000)}"}\n`);
      let ms = 0;
      for (; ms < 20_000 && !it.lines.some(line => line.startsWith(`{"id":${at},`)); ms += 100) await it.link.wait(100);
      took.push(ms);
    }
    const before = it.shown().length;
    await it.drawing(10_000);
    expect(Math.max(...took)).toBeLessThanOrEqual(1_000);
    expect(it.shown().length - before).toBeGreaterThan(40);
    expect(it.drawn() - (it.shown().at(-1) ?? 0)).toBeLessThan(10);
  });

  test('on a quick link nearly every picture comes, and its last words before its end', async () => {
    const it = await watched(20_000_000);
    await it.drawing(10_000);
    it.say('{"id":7,"ok":true}\n{"last":"half a line"}');
    it.exit(3);
    await it.link.wait(1_000);
    expect(it.shown().length).toBeGreaterThan(80);
    expect(it.lines).toContain('{"id":7,"ok":true}');
    expect(it.heard.at(-1)).toEqual({ t: 'ended', ch: 1, code: 3 });
  });

  test('one that says more than may ever wait is closed by itself, with its reason, and the link stands', async () => {
    const it = await watched(40_000);
    for (let at = 0; at < 50; at += 1) it.say(`{"id":${at},"text":"${'t'.repeat(1024 * 1024)}"}\n`);
    expect(50 * 1024 * 1024).toBeGreaterThan(REST_MAX_CHARS);
    expect(await it.link.until(() => it.heard.some(frame => frame.t === 'ended'), 20_000)).toBe(true);
    expect(it.signals).toEqual(['SIGTERM']);
    expect(it.heard.at(-1)).toMatchObject({ t: 'ended', code: null, sentence: expect.stringContaining('said more') });
    expect(it.ends()).toBe(0);
  });
});
