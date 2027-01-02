import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { endMarked, forgetEmpty, startCommand, whatIsLeft } from '../../agent/commands/child.ts';
import { kept } from '../../agent/commands/keeper.ts';
import { CommandServer } from '../../agent/commands/serve.ts';
import { startTerminal } from '../../agent/commands/terminal.ts';
import { FrameLink, type YesKey } from '../../contract/index.ts';
import {
  type CommandHostFrame,
  type CommandWorkerFrame,
  CommandWorkerFrameSchema,
} from '../../contract/command-wire.ts';
import { runFrame, yesFrame } from '../support/command-worker.ts';
import { pipePair } from '../support/pipe-pair.ts';
import { until } from '../support/real-worker.ts';

/**
 * WHAT AN END ENDS, with real processes: all of what it is the end of, nothing that was started after it, and no number kept for later. The rows run
 * beside each other, for most of each is the wait for a hard end: every row has a worker and a mark of its own, and nothing is shared.
 */
setDefaultTimeout(30_000);

const KEY: YesKey = { algorithm: -7, spki: 'key', origin: 'https://app.example' };
const GOES = ['sleep', '60'];
/** Slow to stop, as a database or a build is: it does not go at the soft signal. */
const STAYS = ['sh', '-c', 'trap "" TERM; echo up; while :; do sleep 0.2; done'];
const NEXT = ['sh', '-c', 'sleep 1; echo done'];

let round = 0;

function worker(name: string) {
  round += 1;
  const own = `${name}${round}x${process.pid}`;
  const held = new Set<number>();
  const seen: number[] = [];
  const clock = { ahead: 0 };
  const keeper = {
    add: (group: number) => {
      held.add(group);
      seen.push(group);
    },
    drop: (group: number) => void held.delete(group),
    stands: true,
    close: () => undefined,
  };
  const server = new CommandServer({
    processes: kept(
      {
        start: async spec => await startCommand(spec, process.env, '/tmp'),
        open: async spec => await startTerminal(spec, process.env, '/tmp', '/bin/sh'),
        end: endMarked,
        left: whatIsLeft,
        forgetEmpty,
      },
      keeper,
    ),
    owner: { run: async () => ({ ok: true, key: KEY, allows: ['run'] }), stillKnown: () => true } as never,
    own,
    forward: () => performance.now() + clock.ahead,
    wall: Date.now,
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    say: () => undefined,
  });
  const link = () => {
    const [daemonEnd, workerEnd] = pipePair();
    const heard: CommandWorkerFrame[] = [];
    const frames = new FrameLink<CommandWorkerFrame, CommandHostFrame>(daemonEnd, CommandWorkerFrameSchema);
    frames.onFrame(frame => heard.push(frame));
    const stop = server.serve(workerEnd);
    const has = async (t: CommandWorkerFrame['t'], ch?: number) =>
      await until(`${t} ${ch ?? ''}`, () =>
        heard.some(each => each.t === t && (ch === undefined || ('ch' in each && each.ch === ch))),
      );
    return { heard, tell: (frame: CommandHostFrame) => frames.send(frame), stop, has };
  };
  return { server, link, held, seen, clock };
}

const printed = (heard: readonly CommandWorkerFrame[], ch: number): string =>
  heard
    .flatMap(frame => (frame.t === 'out' && frame.ch === ch ? [Buffer.from(frame.b64, 'base64').toString()] : []))
    .join('');

describe('the keeper holds no number of a group that is gone', () => {
  test.concurrent.each(['End', 'its time', 'the link', 'by itself'] as const)('%s', async how => {
    const { server, link, held, seen, clock } = worker('held');
    const one = link();
    one.tell(yesFrame());
    await one.has('granted');
    one.tell(runFrame({ argv: how === 'by itself' ? ['true'] : GOES }));
    await one.has('started');
    expect(seen).toHaveLength(1);
    if (how === 'End') one.tell({ t: 'over', ferret: 'f1' });
    else if (how === 'its time') clock.ahead = 2 * 3_600_000;
    else if (how === 'the link') one.stop();
    await until('the number dropped', () => held.size === 0);
    server.close();
  });
});

describe('an end that still looks for what it ends leaves the next command alone', () => {
  test.concurrent.each([
    ['End and a new yes', GOES],
    ['End and a new yes', STAYS],
    ['a link that broke and came back', GOES],
    ['a link that broke and came back', STAYS],
  ] as const)('%s, after %j', async (how, first) => {
    const { server, link, held } = worker('next');
    const one = link();
    one.tell(yesFrame());
    await one.has('granted');
    one.tell(runFrame({ argv: [...first] }));
    await one.has('started');
    if (first === STAYS) await one.has('out', 1);
    let now = one;
    if (how.startsWith('End')) {
      one.tell({ t: 'over', ferret: 'f1' });
      one.heard.length = 0;
      one.tell(yesFrame());
      await one.has('granted');
    } else {
      one.stop();
      now = link();
    }
    now.tell(runFrame({ ch: 2, id: 'run0000000000002', argv: NEXT }));
    await now.has('ended', 2);
    expect(now.heard.find(frame => frame.t === 'ended' && frame.ch === 2)).toMatchObject({ code: 0, dropped: 0 });
    expect(printed(now.heard, 2)).toBe('done\n');
    // And the one that would not go is gone as well.
    await until('the first one gone', () => held.size === 0);
    server.close();
  });
});
