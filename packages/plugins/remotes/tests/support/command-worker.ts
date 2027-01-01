import type { CommandExit, CommandSpec, CommandStart } from '../../agent/commands/child.ts';
import { CommandServer, type CommandProcesses } from '../../agent/commands/serve.ts';
import type { TerminalSpec } from '../../agent/commands/terminal.ts';
import { allowsKnown, type ByteLink, FrameLink, type YesAllows, type YesKey } from '../../contract/index.ts';
import {
  type CommandHostFrame,
  type CommandWorkerFrame,
  CommandWorkerFrameSchema,
} from '../../contract/command-wire.ts';
import { pipePair } from './pipe-pair.ts';

/** One stream a test writes into. */
function stream() {
  const waiting: Uint8Array[] = [];
  let wake = (): void => undefined;
  let over = false;
  return {
    say: (text: string | Uint8Array) => {
      waiting.push(typeof text === 'string' ? new TextEncoder().encode(text) : text);
      wake();
    },
    end: () => {
      over = true;
      wake();
    },
    async *read(): AsyncGenerator<Uint8Array> {
      for (;;) {
        const next = waiting.shift();
        if (next !== undefined) yield next;
        else if (over) return;
        else
          await new Promise<void>(done => {
            wake = done;
          });
      }
    },
  };
}

/** Processes that exist only on paper, so each rule about them is a row. */
function paperProcesses() {
  const started: {
    spec: CommandSpec;
    say: (fd: 1 | 2, text: string | Uint8Array) => void;
    exit: (exit: CommandExit) => void;
  }[] = [];
  const terminals: {
    spec: TerminalSpec;
    typed: string[];
    sizes: string[];
    hungUp: boolean;
    say: (fd: 1 | 2, text: string | Uint8Array) => void;
    exit: (exit: CommandExit) => void;
  }[] = [];
  const ended: { prefix: string; groups: number[] }[] = [];
  let group = 1_000;
  const state = {
    left: undefined as 'ours' | 'theirs' | undefined,
    endsAll: true,
    refuse: undefined as string | undefined,
    ready: true,
    held: [] as number[],
    /** Runs while a terminal is being opened: after its beginning, before its group is known. */
    between: undefined as (() => void) | undefined,
  };
  const processes: CommandProcesses = {
    start: async (spec): Promise<CommandStart> => {
      if (state.refuse !== undefined) return { ok: false, sentence: state.refuse };
      const [out, err] = [stream(), stream()];
      group += 1;
      let exited = (_exit: CommandExit): void => undefined;
      const exit = new Promise<CommandExit>(done => {
        exited = done;
      });
      started.push({
        spec,
        say: (fd, text) => (fd === 1 ? out : err).say(text),
        exit: how => {
          out.end();
          err.end();
          exited(how);
        },
      });
      return { ok: true, child: { stdout: out.read(), stderr: err.read(), exited: exit, group } };
    },
    open: async spec => {
      if (state.refuse !== undefined) return { ok: false, sentence: state.refuse };
      state.between?.();
      const out = stream();
      group += 1;
      let exited = (_exit: CommandExit): void => undefined;
      const exit = new Promise<CommandExit>(done => {
        exited = done;
      });
      const one = {
        spec,
        typed: [] as string[],
        sizes: [] as string[],
        hungUp: false,
        say: (_fd: 1 | 2, text: string | Uint8Array) => out.say(text),
        exit: (how: CommandExit) => {
          out.end();
          exited(how);
        },
      };
      terminals.push(one);
      started.push({ ...one, spec: { argv: ['shell'], mark: spec.mark } });
      return {
        ok: true,
        child: {
          stdout: out.read(),
          stderr: (async function* () {})(),
          exited: exit,
          group,
          write: bytes => void one.typed.push(new TextDecoder().decode(bytes)),
          resize: (cols, rows) => void one.sizes.push(`${cols}x${rows}`),
          hangUp: () => {
            one.hungUp = true;
          },
        },
      };
    },
    end: async (prefix, groups) => {
      ended.push({ prefix, groups: [...groups] });
      if (state.endsAll)
        for (const one of started) if (one.spec.mark.startsWith(prefix)) one.exit({ code: null, signal: 'SIGTERM' });
      return state.endsAll;
    },
    left: () => state.left,
    forgetEmpty: () => undefined,
    ready: () => state.ready,
    hold: one => void state.held.push(one),
  };
  return { processes, started, terminals, ended, state };
}

const KEY: YesKey = { algorithm: -7, spki: 'key', origin: 'https://app.example' };
export const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  await new Promise(done => setTimeout(done, 0));
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

/** The worker's end of the lane over paper processes, a clock the test moves, and the daemon's end as frames. */
export function commandWorker() {
  const paper = paperProcesses();
  const clock = { forward: 0, wall: 1_000_000 };
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const said: string[] = [];
  const known = { key: true, yes: true };
  const server = new CommandServer({
    processes: paper.processes,
    owner: {
      number: async () => ({
        number: 'number0000000001',
        name: 'office-box',
        user: 'deploy',
        reaches: 'office network',
      }),
      run: async (_press, { allows = ['run'] }) =>
        known.yes
          ? { ok: true, key: KEY, allows: allowsKnown(allows) }
          : { ok: false, sentence: 'This computer did not take that yes.' },
      change: async () => (known.yes ? { ok: true } : { ok: false, sentence: 'This computer did not take that yes.' }),
      stillKnown: () => known.key,
    },
    own: 'own',
    forward: () => clock.forward,
    wall: () => clock.wall,
    after: (delay, run) => {
      const timer = { at: clock.forward + delay, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    say: line => void said.push(line),
  });
  const link = () => {
    const [daemonEnd, workerEnd] = pipePair();
    // A link that takes nothing for a while, as a slow one does.
    const wakes = new Set<() => void>();
    const goes = { shut: false, left: Number.POSITIVE_INFINITY, write: workerEnd.write };
    Object.assign(workerEnd, {
      write: (bytes: Uint8Array) => {
        const taken = goes.shut ? 0 : Math.min(bytes.length, goes.left);
        goes.left -= taken;
        return taken === 0 ? 0 : goes.write(bytes.subarray(0, taken));
      },
      onWritable: (heard: () => void) => {
        wakes.add(heard);
        return () => wakes.delete(heard);
      },
    });
    const hold = (shut: boolean): void => {
      goes.shut = shut;
      if (!shut) for (const wake of [...wakes]) wake();
    };
    /** From now on the link takes so many bytes and no more, until it is told again. */
    const takes = (bytes: number): void => {
      goes.left = bytes;
      hold(false);
    };
    const heard: CommandWorkerFrame[] = [];
    const frames = new FrameLink<CommandWorkerFrame, CommandHostFrame>(daemonEnd, CommandWorkerFrameSchema);
    frames.onFrame(frame => heard.push(frame));
    const stop = server.serve(workerEnd);
    return {
      heard,
      hold,
      takes,
      raw: daemonEnd as ByteLink,
      tell: (frame: CommandHostFrame) => frames.send(frame),
      stop,
    };
  };
  /** Moves both clocks (or one) and lets what was due run. */
  const pass = async (ms: number, which: 'both' | 'wall' = 'both') => {
    if (which === 'both') clock.forward += ms;
    clock.wall += ms;
    for (let round = 0; round < 50; round += 1) {
      const due = timers.filter(timer => timer.live && (timer.at <= clock.forward || which === 'wall'));
      if (due.length === 0 || (which === 'wall' && round > 0)) break;
      for (const timer of due) {
        timer.live = false;
        timer.run();
      }
      await settle();
    }
  };
  return {
    ...paper,
    server,
    clock,
    said,
    known,
    link,
    pass,
    timersLeft: () => timers.filter(timer => timer.live).length,
  };
}

export const PRESS = 'press00000000001';
export const runFrame = (over: Partial<Extract<CommandHostFrame, { t: 'run' }>> = {}): CommandHostFrame => ({
  t: 'run',
  ch: 1,
  id: 'run0000000000001',
  ferret: 'f1',
  argv: ['uname', '-a'],
  ...over,
});
export const yesFrame = (ferret = 'f1', minutes = 60, allows?: YesAllows[]): CommandHostFrame => ({
  t: 'yes',
  press: PRESS,
  ferret,
  minutes,
  why: 'look',
  ...(allows === undefined ? {} : { allows }),
  proof: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' },
});
