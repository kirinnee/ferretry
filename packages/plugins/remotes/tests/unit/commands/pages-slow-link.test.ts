import { describe, expect, test } from 'bun:test';
import { type PagePorts, PageServer } from '../../../agent/drivers/browser/pages.ts';
import { RemotePages } from '../../../daemon/lib/pages.ts';
import { WorkerRegistry } from '../../../daemon/lib/registry.ts';
import { commandWorker, yesFrame } from '../../support/command-worker.ts';
import { manualClock } from '../../support/far-end.ts';
import { slowSession } from '../../support/slow-session.ts';

/** A PAGE SOMEBODY LOOKS AT OVER A SLOW LINK: the true ends of both sides, and between them every layer that can hold something back. */
const SLOW = 40_000;
const PICTURE_CHARS = 100_000;
const picture = (n: number): string =>
  `${JSON.stringify({ type: 'screencast-frame', pageId: 'p-pg-1', dataBase64: `${n}:${'j'.repeat(PICTURE_CHARS)}` })}\n`;

async function watched(bytesPerSecond: number) {
  const base = commandWorker();
  const link = slowSession(base, bytesPerSecond);
  const waiting: string[] = [];
  let wake = (): void => undefined;
  const say = (text: string): void => {
    waiting.push(text);
    wake();
  };
  const ports: PagePorts = {
    command: () => ['program'],
    start: async () => ({
      group: 77,
      exited: new Promise(() => undefined),
      write: () => undefined,
      output: (async function* () {
        for (;;) {
          const next = waiting.shift();
          if (next !== undefined) yield next;
          else
            await new Promise<void>(done => {
              wake = done;
            });
        }
      })(),
    }),
    folder: async () => '/state/pages/own/1',
    remove: async () => true,
    named: () => false,
    processes: { end: async () => true, hold: () => undefined },
    after: base.after,
    now: () => base.clock.forward,
    say: () => undefined,
  };
  new PageServer(ports, base.server).serve(link.lanes.lane('pages'));
  const registry = new WorkerRegistry();
  const pages = new RemotePages(registry, manualClock());
  let ended = 0;
  registry.admit(
    {
      id: 'w1',
      name: 'office-box',
      capabilities: [],
      commands: { user: 'deploy', reaches: '', can: ['run', 'page'] } as never,
      relay: true,
      linkedAt: '2026-12-19T09:00:00.000Z',
      bytes: link.there.lane('processes'),
      lane: name => link.there.lane(name),
      end: () => {
        ended += 1;
      },
    },
    () => undefined,
  );
  link.tell(yesFrame('f1', 60, ['run', 'terminal', 'page']));
  await link.wait(1_000);
  link.tell({ t: 'open', ch: 1, id: 'term000000000001', ferret: 'f1', cols: 100, rows: 30 });
  await link.wait(1_000);
  let opened: Awaited<ReturnType<RemotePages['open']>> | undefined;
  void pages
    .open('w1', { id: 'page000000000001', ferret: 'f1', view: { width: 900, height: 700 }, prefix: 'p-' }, () => true)
    .then(answer => {
      opened = answer;
    });
  say('{"type":"list","list":"under-a-yes"}\n{"type":"ready"}\n');
  expect(await link.until(() => opened !== undefined, 10_000)).toBe(true);
  if (opened?.ok !== true) throw new Error(opened?.sentence);
  const lines: string[] = [];
  let rest = '';
  void (async () => {
    for await (const chunk of opened.process.output as unknown as AsyncIterable<Uint8Array>) {
      rest += new TextDecoder().decode(chunk);
      const whole = rest.split('\n');
      rest = whole.pop() ?? '';
      lines.push(...whole);
    }
  })();
  let drawn = 0;
  /** So much time, with ten new pictures in each second of it, until it is so. Answers how long it took. */
  const drawing = async (ms: number, so: () => boolean = () => false): Promise<number> => {
    for (let at = 0; at < ms; at += 100) {
      if (so()) return at;
      say(picture(++drawn));
      await link.wait(100);
    }
    return so() ? ms : Number.POSITIVE_INFINITY;
  };
  const typed = (): string =>
    Buffer.concat(
      link.heard.flatMap(frame => (frame.t === 'out' && frame.ch === 1 ? [Buffer.from(frame.b64, 'base64')] : [])),
    ).toString();
  const shown = (): readonly number[] =>
    lines.flatMap(line =>
      line.includes('screencast-frame') ? [Number.parseInt(JSON.parse(line).dataBase64, 10)] : [],
    );
  return { base, link, say, drawing, typed, shown, lines, drawn: () => drawn, ended: () => ended };
}

describe('a page that moves, looked at over 40 KB a second', () => {
  test('for a minute: the link stands, a typed word and an answer come soon, and the picture is a young one', async () => {
    const it = await watched(SLOW);
    await it.drawing(40_000);
    const terminal = it.base.started[0];
    const took: number[] = [];
    for (let at = 0; at < 24; at += 1) {
      const word = `word${at};`;
      terminal?.say(1, word);
      took.push(await it.drawing(10_000, () => it.typed().endsWith(word)));
      await it.drawing(700 + 100 * (at % 7));
    }
    expect(Math.max(...took)).toBeLessThanOrEqual(1_000);
    it.say('{"id":7,"ok":true}\n');
    expect(await it.drawing(10_000, () => it.lines.includes('{"id":7,"ok":true}'))).toBeLessThanOrEqual(6_000);
    await it.drawing(15_000);
    // Ten a second were drawn: what is shown is at most some seconds old, and one after the other.
    const shown = it.shown();
    expect(shown.length).toBeGreaterThan(8);
    expect(it.drawn() - (shown.at(-1) ?? 0)).toBeLessThan(80);
    expect([...shown].sort((a, b) => a - b)).toEqual([...shown]);
    // It stands still: the last picture of all is the one that stays.
    expect(await it.link.until(() => it.shown().at(-1) === it.drawn(), 12_000)).toBe(true);
    expect(it.ended()).toBe(0);
  });

  test('on a quick link every picture or nearly every one comes', async () => {
    const it = await watched(20_000_000);
    await it.drawing(10_000);
    await it.link.wait(1_000);
    expect(it.shown().length).toBeGreaterThan(80);
    expect(it.ended()).toBe(0);
  });
});
