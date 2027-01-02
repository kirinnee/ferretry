import { describe, expect, test } from 'bun:test';
import { FrameLink, LANES, LINK_CLOSES, type RemoteCommandEnd } from '../../../contract/index.ts';
import {
  COMMAND_OUTPUT_MAX_BYTES,
  type CommandHostFrame,
  CommandHostFrameSchema,
  type CommandWorkerFrame,
  MAX_COMMANDS,
  MAX_TERMINALS,
  TERMINAL_INPUT_MAX_BYTES,
} from '../../../contract/command-wire.ts';
import { RemoteCommands } from '../../../daemon/lib/commands.ts';
import { type LinkClose, type LiveWorker, WorkerRegistry } from '../../../daemon/lib/registry.ts';
import { manualClock, quietLog } from '../../support/far-end.ts';
import { pipePair } from '../../support/pipe-pair.ts';

const OFFER = { user: 'deploy', reaches: 'office network', can: ['run'] as const };

function world(over: Partial<LiveWorker> = {}) {
  const registry = new WorkerRegistry();
  const clock = manualClock();
  const commands = new RemoteCommands(registry, clock, quietLog);
  const ended: LinkClose[] = [];
  const link = (id = 'w1', more: Partial<LiveWorker> = over) => {
    const [daemonEnd, workerEnd] = pipePair();
    const heard: CommandHostFrame[] = [];
    const far = new FrameLink<CommandHostFrame, CommandWorkerFrame>(workerEnd, CommandHostFrameSchema);
    far.onFrame(frame => heard.push(frame));
    registry.admit(
      {
        id,
        name: 'office-box',
        capabilities: [],
        commands: OFFER as never,
        relay: true,
        linkedAt: '2026-12-19T09:00:00.000Z',
        bytes: daemonEnd,
        lane: () => daemonEnd,
        end: close => {
          ended.push(close);
          daemonEnd.close();
        },
        ...more,
      },
      () => undefined,
    );
    return { heard, say: (frame: CommandWorkerFrame) => far.send(frame), raw: workerEnd };
  };
  return { registry, clock, commands, ended, link };
}
const spec = (over: object = {}) => ({ argv: ['uname'], id: 'run0000000000001', ferret: 'f1', ...over });
const start = (commands: RemoteCommands, over: object = {}, allowed = () => true) => {
  const out: string[] = [];
  const command = commands.run(
    'w1',
    spec(over),
    { output: (fd, bytes) => out.push(`${fd}:${Buffer.from(bytes)}`) },
    allowed,
  );
  return { ...command, out };
};
const proof = { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' };

describe('this side of the commands', () => {
  test('a worker whose link ended is said to come back for a while, until it is here again or taken away', () => {
    const { clock, commands, link, registry } = world();
    const names = () => commands.comingBack();
    link();
    expect(names()).toEqual([]);
    registry.end('w1', LINK_CLOSES.badChannel);
    expect(names()).toEqual([{ id: 'w1', name: 'office-box' }]);
    link();
    expect(names()).toEqual([]);
    registry.end('w1', LINK_CLOSES.badChannel);
    clock.fire();
    expect(names()).toEqual([]);
    link();
    registry.end('w1', LINK_CLOSES.revoked);
    commands.forget('w1');
    expect(names()).toEqual([]);
  });

  test('sends the words, gives both streams and the end', async () => {
    const { commands, link } = world();
    const far = link();
    const run = start(commands, { argv: ['sh', '-c', 'x'], dir: 'work' });
    expect(far.heard).toEqual([
      { t: 'run', ch: 1, id: 'run0000000000001', ferret: 'f1', argv: ['sh', '-c', 'x'], dir: 'work' },
    ]);
    far.say({ t: 'started', ch: 1 });
    far.say({ t: 'out', ch: 1, fd: 1, b64: Buffer.from('hi').toString('base64') });
    far.say({ t: 'out', ch: 1, fd: 2, b64: Buffer.from('oh').toString('base64') });
    run.stop();
    expect(far.heard.at(-1)).toEqual({ t: 'stop', ch: 1 });
    far.say({ t: 'ended', ch: 1, code: 3, dropped: 5, left: 'ours' });
    expect(await run.ended).toEqual({ kind: 'ended', code: 3, dropped: 5, left: 'ours' });
    expect(run.out).toEqual(['1:hi', '2:oh']);
  });

  test('sends nothing when the last look says no, to a worker that is away, or one that offered no commands', async () => {
    const { commands, link } = world();
    const far = link();
    expect(await start(commands, {}, () => false).ended).toMatchObject({ kind: 'refused' });
    expect(await start(commands, { argv: ['a\0'] }).ended).toMatchObject({ kind: 'refused' });
    expect(far.heard).toEqual([]);
    expect(await world().commands.run('w1', spec(), { output: () => undefined }, () => true).ended).toEqual({
      kind: 'refused',
      sentence: 'That computer is not connected.',
    });
    const without = world({ commands: undefined as never });
    without.link();
    expect(await start(without.commands).ended).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('"terminal"'),
    });
    expect(without.commands.workers()).toEqual([]);
  });

  test('a link that did not come through the relay is sent no command and not one other word', async () => {
    const direct = world({ relay: false });
    const far = direct.link();
    direct.commands.grantsOn(() => ['f1']);
    expect(await start(direct.commands).ended).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('relay'),
    });
    expect(await direct.commands.number('w1', 'press00000000001')).toMatchObject({ kind: 'away' });
    expect(direct.commands.over('w1', 'f1')).toBe(false);
    expect(far.heard).toEqual([]);
    expect(direct.commands.workers()).toMatchObject([{ id: 'w1', relay: false }]);
  });

  test('the link goes: nothing is told as not run, and nothing is sent again', async () => {
    const { commands, link, registry } = world();
    const far = link();
    const [running, sent] = [start(commands), start(commands, { id: 'run0000000000002' })];
    far.say({ t: 'started', ch: 1 });
    far.raw.close();
    expect(await running.ended).toMatchObject({ kind: 'lost', started: true });
    expect(await sent.ended).toMatchObject({ kind: 'lost', started: false });
    registry.end('w1', LINK_CLOSES.revoked);
    expect(link().heard).toEqual([]);
  });

  test('a worker that does not answer in time: not known, and stopped in case it runs', async () => {
    const { commands, link, clock } = world();
    const far = link();
    const run = start(commands);
    clock.fire();
    expect(await run.ended).toMatchObject({ kind: 'lost', started: false });
    expect(far.heard.at(-1)).toEqual({ t: 'stop', ch: 1 });
  });

  describe('an answer that stands behind what was printed before it', () => {
    /** One command that prints, and ten seconds at a time. */
    const printing = () => {
      const { commands, link, clock } = world({ commands: { ...OFFER, can: ['run', 'terminal'] } as never });
      const far = link();
      start(commands);
      far.say({ t: 'started', ch: 1 });
      const prints = (): void => {
        far.say({ t: 'out', ch: 1, fd: 1, b64: 'aGk=' });
        clock.fire();
      };
      return { clock, commands, far, prints };
    };

    test('is waited for while something comes: the terminal opens, and what was typed before goes in its order', async () => {
      const { commands, far, prints } = printing();
      const terminal = commands.terminal(
        'w1',
        { id: 'term000000000001', ferret: 'f1', cols: 100, rows: 30 },
        { output: () => undefined },
        () => true,
      );
      for (const word of ['one', 'two']) terminal.write(new TextEncoder().encode(word));
      for (let ten = 0; ten < 4; ten += 1) prints();
      expect(far.heard.some(frame => frame.t === 'stop')).toBe(false);
      far.say({ t: 'started', ch: 2 });
      expect(
        far.heard.flatMap(frame => (frame.t === 'in' ? [Buffer.from(frame.b64, 'base64').toString()] : [])),
      ).toEqual(['one', 'two']);
      far.say({ t: 'ended', ch: 2, code: 0, dropped: 0 });
      expect(await terminal.ended).toMatchObject({ kind: 'ended', code: 0 });
    });

    test('is given up ten seconds after the last thing came', async () => {
      const { clock, commands, far, prints } = printing();
      const run = start(commands, { id: 'run0000000000002' });
      prints();
      expect(far.heard.some(frame => frame.t === 'stop')).toBe(false);
      clock.fire();
      expect(await run.ended).toMatchObject({ kind: 'lost', started: false });
      expect(far.heard.at(-1)).toEqual({ t: 'stop', ch: 2 });
    });

    test('is given up after two minutes, whatever still comes', async () => {
      const { commands, far, prints } = printing();
      const run = start(commands, { id: 'run0000000000002' });
      for (let ten = 0; ten < 11; ten += 1) prints();
      expect(far.heard.some(frame => frame.t === 'stop')).toBe(false);
      prints();
      expect(await run.ended).toMatchObject({ kind: 'lost', started: false });
      expect(far.heard.at(-1)).toEqual({ t: 'stop', ch: 2 });
    });

    test('the same for a press of the owner’s, for fifty seconds', async () => {
      const { commands, far, prints } = printing();
      const press = 'press00000000001';
      const yes = commands.yes('w1', { press, ferret: 'f1', minutes: 60, why: 'look', proof });
      for (let ten = 0; ten < 4; ten += 1) prints();
      far.say({ t: 'granted', press, leftMs: 5 });
      expect(await yes).toMatchObject({ kind: 'ok', leftMs: 5 });
      const late = commands.yes('w1', { press, ferret: 'f1', minutes: 60, why: 'look', proof });
      let over = false;
      void late.then(() => {
        over = true;
      });
      for (let ten = 0; ten < 4; ten += 1) prints();
      await Promise.resolve();
      expect(over).toBe(false);
      prints();
      expect(await late).toMatchObject({ kind: 'lost' });
    });
  });

  test.each([
    ['output of a command nobody sent', [{ t: 'out', ch: 9, fd: 1, b64: 'aGk=' }]],
    ['output before the start', [{ t: 'out', ch: 1, fd: 1, b64: 'aGk=' }]],
    [
      'a second start',
      [
        { t: 'started', ch: 1 },
        { t: 'started', ch: 1 },
      ],
    ],
  ] as const)('%s ends the link', async (_name, frames) => {
    const { commands, link, ended } = world();
    const far = link();
    const run = start(commands);
    for (const frame of frames) far.say(frame as CommandWorkerFrame);
    expect(ended[0]).toEqual(LINK_CLOSES.badChannel);
    expect((await run.ended).kind).toBe('lost');
  });

  test('more output than the bound ends the link', async () => {
    const { commands, link, ended } = world();
    const far = link();
    const run = start(commands);
    far.say({ t: 'started', ch: 1 });
    const chunk = Buffer.alloc(32 * 1024).toString('base64');
    for (let sent = 0; sent <= COMMAND_OUTPUT_MAX_BYTES; sent += 32 * 1024)
      far.say({ t: 'out', ch: 1, fd: 1, b64: chunk });
    expect(ended[0]).toEqual(LINK_CLOSES.badChannel);
    expect((await run.ended).kind).toBe('lost');
  });

  test('a ninth command waits for nobody: it is refused here', async () => {
    const { commands, link } = world();
    link();
    const ends: Promise<RemoteCommandEnd>[] = [];
    for (let at = 0; at <= MAX_COMMANDS; at += 1) ends.push(start(commands, { id: `run00000000000${10 + at}` }).ended);
    expect(await ends.at(-1)).toMatchObject({ kind: 'refused' });
  });

  test('names at each new link whose grants run, and hears of one that ended there', () => {
    const { commands, link } = world();
    const grants = { w1: ['f1'] as string[] };
    commands.grantsOn(() => grants.w1);
    const over: string[] = [];
    commands.onOver((worker, ferret) => over.push(`${worker} ${ferret}`));
    const first = link();
    expect(first.heard).toEqual([{ t: 'live', ferrets: ['f1'] }]);
    first.say({ t: 'over', ferret: 'f1' });
    expect(over).toEqual(['w1 f1']);
    first.raw.close();
    grants.w1 = [];
    expect(link().heard).toEqual([{ t: 'live', ferrets: [] }]);
    expect(commands.over('w1', 'f1')).toBe(true);
  });

  test('once nobody answers for the grants any more, a new link is told of none; an older listener takes nothing from a newer one', () => {
    const { commands, link } = world();
    const first = commands.grantsOn(() => ['f1']);
    const second = commands.grantsOn(() => ['f2']);
    first();
    const far = link();
    expect(far.heard).toEqual([{ t: 'live', ferrets: ['f2'] }]);
    far.raw.close();
    second();
    expect(link().heard).toEqual([]);
  });

  test('a press: the number, the yes and the line, each with the worker’s own word', async () => {
    const { commands, link } = world();
    const far = link();
    const press = 'press00000000001';
    const number = commands.number('w1', press);
    far.say({
      t: 'number',
      press,
      number: 'number0000000001',
      name: 'office-box',
      user: 'deploy',
      reaches: 'new words',
    });
    expect(await number).toEqual({
      kind: 'ok',
      number: 'number0000000001',
      name: 'office-box',
      user: 'deploy',
      reaches: 'new words',
    });
    expect(commands.workers()[0]?.reaches).toBe('new words');
    const yes = commands.yes('w1', { press, ferret: 'f1', minutes: 60, why: 'look', proof });
    far.say({ t: 'granted', press, leftMs: 3_600_000 });
    expect(await yes).toEqual({ kind: 'ok', leftMs: 3_600_000 });
    const no = commands.yes('w1', { press, ferret: 'f1', minutes: 60, why: 'look', proof });
    far.say({ t: 'denied', press, sentence: 'Not taken.' });
    expect(await no).toEqual({ kind: 'denied', sentence: 'Not taken.' });
    const line = commands.reaches('w1', { press, next: 'office', proof });
    far.say({ t: 'kept', press });
    expect(await line).toEqual({ kind: 'ok' });
    expect(commands.workers()[0]?.reaches).toBe('office');
  });

  test('what a yes allows goes to the worker as it was signed, and an older worker is sent no such field', () => {
    const { commands, link } = world();
    const far = link();
    const yes = { press: 'press00000000001', ferret: 'f1', minutes: 60, why: 'look', proof };
    void commands.yes('w1', yes);
    expect(far.heard.at(-1)).toEqual({ t: 'yes', ...yes });
    void commands.yes('w1', { ...yes, press: 'press00000000002', allows: ['run', 'terminal'] });
    expect(far.heard.at(-1)).toEqual({ t: 'yes', ...yes, press: 'press00000000002', allows: ['run', 'terminal'] });
  });

  test('a press nobody answers is not known, and an answer of another kind is no yes', async () => {
    const { commands, link, clock } = world();
    const far = link();
    const press = 'press00000000001';
    const late = commands.yes('w1', { press, ferret: 'f1', minutes: 60, why: 'look', proof });
    clock.fire();
    expect(await late).toMatchObject({ kind: 'lost' });
    // It comes after all: nobody waits for it, and it is no fault.
    far.say({ t: 'granted', press, leftMs: 1 });
    const other = commands.yes('w1', { press, ferret: 'f1', minutes: 60, why: 'look', proof });
    far.say({ t: 'kept', press });
    expect(await other).toMatchObject({ kind: 'lost' });
    // Nor is it a number to sign.
    const none = commands.number('w1', press);
    far.say({ t: 'granted', press, leftMs: 1 });
    expect(await none).toMatchObject({ kind: 'lost' });
    const cut = commands.number('w1', press);
    far.raw.close();
    expect(await cut).toMatchObject({ kind: 'lost' });
  });

  test('bytes on the lane of a worker that offered none end its link', () => {
    const { ended, link } = world({ commands: undefined as never });
    link().raw.write(new Uint8Array([1]));
    expect(ended).toEqual([LINK_CLOSES.badChannel]);
  });

  describe('a live terminal', () => {
    const offers = { commands: { ...OFFER, can: ['run', 'terminal'] } as never };
    const open = (commands: RemoteCommands, over: object = {}, allowed = () => true) => {
      const out: string[] = [];
      const terminal = commands.terminal(
        'w1',
        { id: 'term000000000001', ferret: 'f1', cols: 100, rows: 30, ...over },
        { output: (_fd, bytes) => out.push(Buffer.from(bytes).toString()) },
        allowed,
      );
      return { ...terminal, out };
    };

    test('opens it with its size and no program, and what is typed early waits until it has started', async () => {
      const { commands, link } = world(offers);
      const far = link();
      const one = open(commands, { dir: '/srv' });
      one.write(new TextEncoder().encode('ls\r'));
      one.resize(5_000, 0);
      expect(far.heard).toEqual([
        { t: 'open', ch: 1, id: 'term000000000001', ferret: 'f1', cols: 100, rows: 30, dir: '/srv' },
      ]);
      far.say({ t: 'started', ch: 1 });
      one.write(new Uint8Array(TERMINAL_INPUT_MAX_BYTES + 1));
      expect(
        far.heard.slice(1).map(frame => (frame.t === 'in' ? Buffer.from(frame.b64, 'base64').length : frame)),
      ).toEqual([3, { t: 'size', ch: 1, cols: 1_000, rows: 1 }, TERMINAL_INPUT_MAX_BYTES, 1]);
      far.say({ t: 'out', ch: 1, fd: 1, b64: Buffer.from('red').toString('base64') });
      expect(one.out).toEqual(['red']);
      one.stop();
      far.say({ t: 'ended', ch: 1, code: 0, dropped: 0 });
      expect(await one.ended).toEqual({ kind: 'ended', code: 0, dropped: 0 });
      const before = far.heard.length;
      one.write(new Uint8Array([1]));
      one.resize(1, 1);
      expect(far.heard).toHaveLength(before);
    });

    test('an older worker is sent nothing of it, and the link stands', async () => {
      const { commands, ended, link } = world();
      const far = link();
      const one = open(commands);
      one.write(new Uint8Array([1]));
      one.resize(1, 1);
      one.stop();
      expect(await one.ended).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('no terminals yet') });
      expect([far.heard, ended]).toEqual([[], []]);
    });

    test('not when the last look says no, with a folder no frame holds, to a worker that is away, or past the bound', async () => {
      const { commands, link } = world(offers);
      expect(await open(commands).ended).toMatchObject({ kind: 'refused' });
      const far = link();
      expect(await open(commands, {}, () => false).ended).toMatchObject({ kind: 'refused' });
      expect(await open(commands, { dir: 'x'.repeat(2_000) }).ended).toMatchObject({ kind: 'refused' });
      expect(far.heard).toEqual([]);
      for (let each = 0; each < MAX_TERMINALS; each += 1) open(commands);
      expect(await open(commands).ended).toMatchObject({
        kind: 'refused',
        sentence: expect.stringContaining('terminals run there already'),
      });
      // Commands are counted apart.
      start(commands);
      expect(far.heard.at(-1)).toMatchObject({ t: 'run' });
    });

    test('has no end to all it prints, as a command has', () => {
      const { commands, ended, link } = world(offers);
      const far = link();
      const one = open(commands);
      far.say({ t: 'started', ch: 1 });
      const b64 = Buffer.alloc(32 * 1024, 'x').toString('base64');
      for (let sent = 0; sent <= COMMAND_OUTPUT_MAX_BYTES; sent += 32 * 1024) far.say({ t: 'out', ch: 1, fd: 1, b64 });
      expect(one.out.join('').length).toBeGreaterThan(COMMAND_OUTPUT_MAX_BYTES);
      expect(ended).toEqual([]);
    });
  });

  test('each lane has its own number beside the two that stood first', () => {
    expect(LANES).toEqual({ phones: 1, processes: 2, commands: 3, pages: 4 });
  });
});
