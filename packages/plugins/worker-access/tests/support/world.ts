import type { FerretId, RedactionScope, StateFileDef } from '@ferretry/kernel/contract';
import type {
  CommandWorker,
  RemoteCommandEnd,
  RemoteCommandEvents,
  RemoteCommandSpec,
  RemoteTerminalSpec,
  YesAllows,
} from '@ferretry/plugin-remotes/contract';
import { type CommandLine, EMPTY_LEDGER, type Ledger } from '../../contract/index.ts';
import { CommandLog } from '../../daemon/lib/log.ts';
import type { AskWords, FerretStands, SecurityLine, WorkerAccessPorts } from '../../daemon/lib/ports.ts';
import { Runs } from '../../daemon/lib/runs.ts';
import { WorkerAccess } from '../../daemon/lib/service.ts';

export const OFFICE = 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA';
export const LAB = 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB';
export const PHONE = 'fy_device_id_CCCCCCCCCCCCCCCCCCCCCC';
export const WILLOW = 'mwillow1-0000000a' as FerretId;
export const HELPER = 'mhelper1-0000000b' as FerretId;
export const OTHER = 'mother01-0000000c' as FerretId;
const START = Date.parse('2026-12-19T09:00:00.000Z');
export const proof = { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' };
export const PRESS = 'press00000000001';
export const HOUR = 3_600_000;

export const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
};

const worker = (id: string, name: string, over: Partial<CommandWorker> = {}): CommandWorker => ({
  id,
  name,
  user: 'deploy',
  reaches: 'office network',
  can: ['run'],
  relay: true,
  ...over,
});

/** What the vault would do with one stored value. */
export const SECRET = 'correct-horse-battery';
const scope: RedactionScope = {
  text: text => text.replaceAll(SECRET, '[secret]'),
  secretNamesIn: async bytes => (Buffer.from(bytes).includes(SECRET) ? ['DB_PASSWORD'] : []),
  heldBack: text => {
    for (let size = Math.min(SECRET.length - 1, text.length); size > 0; size -= 1)
      if (text.endsWith(SECRET.slice(0, size))) return size;
    return 0;
  },
  cells: grid => grid,
  lines: lines => lines,
};

/** The service over ports a test can see and turn: two clocks, the workers, the ferrets and everything that was said. */
export function world(ledger: Ledger = EMPTY_LEDGER, asks?: WorkerAccessPorts['asks']) {
  const clock = { wall: START, forward: 0 };
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const linked: CommandWorker[] = [worker(OFFICE, 'office-box'), worker(LAB, 'lab')];
  const comingBack: { id: string; name: string }[] = [];
  /** The name a computer was added under, where it calls itself otherwise now; `undefined`: it was never added. */
  const addedAs: Record<string, string | undefined> = {};
  const sent: {
    worker: string;
    spec: RemoteCommandSpec;
    say: RemoteCommandEvents['output'];
    end: (end: RemoteCommandEnd) => void;
    stopped: number;
  }[] = [];
  const opened: {
    worker: string;
    spec: RemoteTerminalSpec;
    say: RemoteCommandEvents['output'];
    end: (end: RemoteCommandEnd) => void;
    typed: string[];
    sizes: string[];
    stopped: number;
  }[] = [];
  const over: string[] = [];
  const told: { ferret: string; text: string }[] = [];
  const raised: (AskWords & { id: string })[] = [];
  const closed: { ask: string; how: string }[] = [];
  const security: SecurityLine[] = [];
  const lines: Record<string, CommandLine[]> = {};
  const written: Ledger[] = [];
  const warned: string[] = [];
  const parents: Record<string, string> = { [HELPER]: WILLOW };
  const stands: Record<string, FerretStands> = {};
  const names: Record<string, string> = { [WILLOW]: 'willow', [HELPER]: 'fern' };
  const state = {
    yes: { kind: 'ok', leftMs: 4 * HOUR } as Awaited<ReturnType<WorkerAccessPorts['commands']['yes']>>,
    yesWaits: undefined as Promise<void> | undefined,
    reaches: { kind: 'ok' } as Awaited<ReturnType<WorkerAccessPorts['commands']['reaches']>>,
    logFails: false,
    ledgerFails: false,
    /** The devices that are paired; `undefined`: the list can not be read. */
    paired: [PHONE, OFFICE, LAB] as readonly string[] | undefined,
    pairedWaits: undefined as Promise<void> | undefined,
    /** Whose grants the office computer would have heard of the moment anybody could be named. */
    namedFirst: undefined as readonly string[] | undefined,
    /** How often the pages were told that something is new. */
    changes: 0,
    vaultFails: false,
    beforeSend: () => undefined as unknown,
  };
  let grantsOn: (worker: string) => readonly string[] = () => [];
  let workerOver: (worker: string, ferret: string) => void = () => undefined;
  let named = 0;
  const after = (ms: number, run: () => void) => {
    const timer = { at: clock.forward + ms, run, live: true };
    timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  const redaction = async <T>(fn: (given: RedactionScope) => T | Promise<T>): Promise<T> => {
    if (state.vaultFails) throw new Error('the vault is closed');
    return await fn(scope);
  };
  const yeses: unknown[] = [];
  const newLines: unknown[] = [];
  const ports: WorkerAccessPorts = {
    commands: {
      workers: () => linked,
      comingBack: () => comingBack,
      run: (to, spec, events, allowed) => {
        state.beforeSend();
        if (!allowed())
          return { stop: () => undefined, ended: Promise.resolve({ kind: 'refused', sentence: 'Not any more.' }) };
        let end = (_end: RemoteCommandEnd): void => undefined;
        const ended = new Promise<RemoteCommandEnd>(done => {
          end = done;
        });
        const one = { worker: to, spec, say: events.output, end, stopped: 0 };
        sent.push(one);
        return {
          stop: () => {
            one.stopped += 1;
            end({ kind: 'ended', code: null, signal: 'SIGTERM', dropped: 0 });
          },
          ended,
        };
      },
      terminal: (to, spec, events, allowed) => {
        state.beforeSend();
        if (!allowed())
          return {
            stop: () => undefined,
            write: () => undefined,
            resize: () => undefined,
            ended: Promise.resolve({ kind: 'refused', sentence: 'Not any more.' }),
          };
        let end = (_end: RemoteCommandEnd): void => undefined;
        const ended = new Promise<RemoteCommandEnd>(done => {
          end = done;
        });
        const one = {
          worker: to,
          spec,
          say: events.output,
          end,
          typed: [] as string[],
          sizes: [] as string[],
          stopped: 0,
        };
        opened.push(one);
        return {
          stop: () => {
            one.stopped += 1;
            end({ kind: 'ended', code: null, signal: 'SIGHUP', dropped: 0 });
          },
          write: bytes => void one.typed.push(new TextDecoder().decode(bytes)),
          resize: (cols, rows) => void one.sizes.push(`${cols}x${rows}`),
          ended,
        };
      },
      grantsOn: answer => {
        grantsOn = answer;
        state.namedFirst = answer(OFFICE);
        return () => undefined;
      },
      number: async id => {
        const found = linked.find(each => each.id === id);
        return found === undefined
          ? { kind: 'denied', sentence: 'That computer is not connected.' }
          : { kind: 'ok', number: 'number0000000001', name: found.name, user: found.user, reaches: found.reaches };
      },
      yes: async (to, yes) => {
        yeses.push({ to, ...yes });
        await state.yesWaits;
        return state.yes;
      },
      reaches: async (to, change) => {
        newLines.push({ to, ...change });
        return state.reaches;
      },
      over: (to, ferret) => {
        over.push(`${to} ${ferret}`);
        return true;
      },
      onOver: listener => {
        workerOver = listener;
        return () => undefined;
      },
    },
    addedAs: id => (id in addedAs ? addedAs[id] : [...linked, ...comingBack].find(each => each.id === id)?.name),
    nowMs: () => clock.wall,
    forwardMs: () => clock.forward,
    after,
    once: () => {
      named += 1;
      return `once${String(named).padStart(12, '0')}`;
    },
    ferrets: {
      belongs: (holder, runner) => {
        for (let at: string | undefined = runner; at !== undefined; at = parents[at]) if (at === holder) return true;
        return false;
      },
      name: async ferret => names[ferret] ?? 'A ferret',
      stands: async ferret => stands[ferret] ?? 'here',
    },
    asks: asks ?? {
      raise: async words => {
        raised.push({ ...words, id: `A${raised.length + 1}` });
        return `A${raised.length}`;
      },
      close: async (ask, how) => void closed.push({ ask, how }),
      open: async ask => !closed.some(each => each.ask === ask),
      tell: async (ferret, text) => void told.push({ ferret, text }),
    },
    paired: async () => {
      await state.pairedWaits;
      if (state.paired === undefined) throw new Error('the list is damaged');
      return new Set(state.paired);
    },
    ledger: {
      read: async () => ledger,
      write: async next => {
        if (state.ledgerFails) throw new Error('the disk is full');
        written.push(next);
      },
    },
    security: async line => void security.push(line),
    redaction,
    changed: () => {
      state.changes += 1;
    },
    warn: line => void warned.push(line),
  };
  /** Its commands stand under the computer's own name here, its web pages beside them. */
  const at = ({ path }: StateFileDef, name = ''): string => (path.startsWith('pages/') ? `pages/${name}` : name);
  const log = new CommandLog({
    append: async (def: StateFileDef, line: unknown, name?: string) => {
      if (state.logFails) throw new Error('the disk is full');
      const file = lines[at(def, name)] ?? [];
      lines[at(def, name)] = file;
      file.push(line as CommandLine);
      return { offset: file.length * 100, length: 100 };
    },
    async *lines(def: StateFileDef, name?: string) {
      yield* (lines[at(def, name)] ?? []) as never[];
    },
    write: async (def: StateFileDef, next: unknown, name?: string) => {
      lines[at(def, name)] = next as CommandLine[];
    },
  } as never);
  const access = new WorkerAccess(ports, log, new Runs({ after, redaction }));

  /** Moves the clocks and runs what came due, in its order. */
  const pass = async (ms: number, which: 'both' | 'wall' | 'forward' = 'both') => {
    if (which !== 'forward') clock.wall += ms;
    const until = clock.forward + (which === 'wall' ? 0 : ms);
    for (;;) {
      const next = timers.filter(timer => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      next.live = false;
      clock.forward = Math.max(clock.forward, next.at);
      next.run();
      await settle();
    }
    clock.forward = until;
  };
  const host = { kind: 'host' } as const;
  const phone = { kind: 'device', deviceId: PHONE } as const;
  /** A ferret asks and the owner says yes from a phone. */
  const allow = async (
    ferret: FerretId = WILLOW,
    to = 'office-box',
    minutes = 240,
    more: { allows?: YesAllows[] } = {},
  ) => {
    state.yes = { kind: 'ok', leftMs: minutes * 60_000 };
    const asked = await access.ask(ferret, { worker: to, minutes, why: 'Read why the database is slow.' });
    if (asked.kind !== 'asked') throw new Error(JSON.stringify(asked));
    return await access.answer(asked.ask, { say: 'yes', press: PRESS, minutes, proof, ...more }, phone);
  };
  let runs = 0;
  const run = async (ferret: FerretId = WILLOW, over: object = {}) => {
    runs += 1;
    const id = `run${String(runs).padStart(13, '0')}`;
    return { id, answer: await access.run(ferret, { id, worker: 'office-box', argv: ['uname', '-a'], ...over }) };
  };
  return {
    access,
    addedAs,
    allow,
    clock,
    closed,
    comingBack,
    grantsOn: (to: string) => grantsOn(to),
    host,
    lines,
    linked,
    names,
    newLines,
    opened,
    over,
    parents,
    pass,
    phone,
    ports,
    log,
    raised,
    run,
    security,
    sent,
    stands,
    state,
    told,
    warned,
    workerOver: async (to: string, ferret: string) => {
      workerOver(to, ferret);
      await settle();
    },
    written,
    yeses,
  };
}
