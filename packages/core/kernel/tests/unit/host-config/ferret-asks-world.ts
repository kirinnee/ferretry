/** The world both kinds of a ferret's ask are tested in: the real config writer on a disk in memory, and an Asks that keeps what it is told. */
import type {
  Admission,
  ConfigAccessJudgement,
  ConfigAccessVerdict,
  ConfigReturnNote,
} from '../../../contract/bound.ts';
import { ApiError } from '../../../contract/http.ts';
import type { ConfigAskList, ConfigAskTitle } from '../../../contract/kernel.ts';
import type { FerretId } from '../../../contract/ids.ts';
import type { ConfigAskInput, FerretAskView } from '../../../contract/ferret-ask.ts';
import { type ConfigDeclaration, targetOfPath } from '../../../host/config/claims.ts';
import type { HeldRequestAsks, HeldRequestInput } from '../../../host/config/held-requests.ts';
import { ferretAsks } from '../../../host/config/ferret-asks.ts';
import { memoryFerretAsks, type FerretAsksStore } from '../../../host/config/ferret-asks-state.ts';
import { type FerretUndoStore, memoryFerretUndo } from '../../../host/config/ferret-undo-state.ts';
import type { SwitchableManifest } from '../../../host/config/plugin-switch-route.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { PluginsConfig } from '../../../plugin.ts';
import { captureLog, HOME, manualClock } from './support.ts';

export const DISK = `${HOME}/config/plugins.yaml`;
const NOTE = '[ferretry] ';
export const WREN = 'ferret-wren' as FerretId;
export const HERON = 'ferret-heron' as FerretId;
const port = (name: string) => ({ [name]: { name } });
/** `mcp` needs `skills`, `skills` needs `tools` (two steps); `voice` needs `speech`; `streaming` needs a guard to go off with it. */
export const MANIFESTS: readonly SwitchableManifest[] = [
  { id: 'gate', title: 'Gate', core: true },
  { id: 'board', title: 'Board', core: false },
  { id: 'agenda', title: 'Agenda', core: false },
  { id: 'topics', title: 'Topics', core: false },
  { id: 'lessons', title: 'Lessons', core: false },
  { id: 'packs', title: 'Packs', core: false },
  { id: 'tools', title: 'Tools', core: false, provides: port('tools') },
  { id: 'skills', title: 'Skills', core: false, needs: port('tools'), provides: port('skills') },
  { id: 'mcp', title: 'MCP', core: false, needs: port('skills') },
  { id: 'projects', title: 'Projects', core: false, provides: port('projects') },
  { id: 'warden', title: 'Warden', core: false, needs: port('projects') },
  { id: 'access', title: 'Access', core: false },
  { id: 'unsorted', title: 'Unsorted', core: false },
  { id: 'layouts', title: 'Layouts', core: false },
];

/** Every plugin but the core one off by its own line. */
export const ALL_OFF = `work: on\nplugins:\n${MANIFESTS.filter(each => !each.core)
  .map(each => `  ${each.id}: off\n`)
  .join('')}`;

export const MINE = `# mine\n${ALL_OFF}`;

type Judge = (input: ConfigAccessJudgement) => ConfigAccessVerdict;
export const tick = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
};

interface Options {
  readonly text?: string;
  readonly judge?: Judge;
  readonly store?: FerretAsksStore;
  /** What an Undo would put back: given again, a restarted daemon. */
  readonly undoStore?: FerretUndoStore;
  readonly fs?: ReturnType<typeof createMemoryHostFs>;
  readonly nowMs?: number;
  readonly noAsks?: true;
  /** What a person calls a project, and the Git accounts it links; absent: nobody gives it (Projects or Git accounts is off). */
  readonly title?: ConfigAskTitle;
  readonly list?: ConfigAskList;
  /** Which ferrets are helpers; a ferret named nowhere has no role (a reader that cannot say). */
  readonly roles?: Readonly<Record<string, 'lead' | 'helper'>>;
  /** The memory of the computer, as measured; an error: nobody could say. */
  readonly memoryBytes?: number | Error;
  /** More settings files, and what stands in them. */
  readonly defs?: readonly ConfigDeclaration[];
  readonly files?: Readonly<Record<string, string>>;
  /** What the passkey says to the subject of one yes; absent: it is given. */
  readonly passkey?: (subject: string) => ReturnType<NonNullable<Admission['openConfigSetAct']>>;
}

export async function world(options: Options = {}) {
  const fs = options.fs ?? createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    // The daemon's own key is the same after a start (it comes from its identity): so is this one, for a world that is started again.
    etagKey: new Uint8Array(32).fill(9),
    defs: [{ plugin: 'kernel', def: PluginsConfig }, ...(options.defs ?? [])],
  });
  const seed = options.text ?? ALL_OFF;
  // The person's own save, so that the file is in effect as it is written; a broken one only stands on the disk.
  if (options.fs === undefined)
    if (seed.includes('[')) await fs.writeAtomic(DISK, seed, 0o600);
    else
      await files
        .writer()
        .write({ plugin: 'kernel', def: PluginsConfig }, seed, { confirmedLoosening: true, byPerson: true });
  for (const [path, text] of Object.entries(options.files ?? {})) {
    const found = targetOfPath(options.defs ?? [], path);
    if (found === undefined) throw new Error(`no def for ${path}`);
    const wrote = await files.writer().write(found, text, { confirmedLoosening: true, byPerson: true });
    if (wrote.kind !== 'written') throw new Error(`${path}: ${JSON.stringify(wrote)}`);
  }
  await files.reload();
  const running: Record<string, boolean> = Object.fromEntries(MANIFESTS.map(each => [each.id, false]));
  const judged: string[] = [];
  const raised: HeldRequestInput[] = [];
  const ended: string[] = [];
  /** What the security log was told when the daemon put a change back by itself. */
  const returned: ConfigReturnNote[] = [];
  /** How each item was closed: the yes, the no, or by itself. */
  const closed: string[] = [];
  const subjects: string[] = [];
  const told: { ferret: string; text: string; sendId: string }[] = [];
  const dismissed = new Set<string>();
  const standing: Record<string, 'here' | 'away' | 'ended' | 'gone'> = { [WREN]: 'here', [HERON]: 'here' };
  const state = { nowMs: options.nowMs ?? Date.parse('2026-12-29T18:00:00Z'), tellFails: false, changes: 0 };
  const timers = new Set<() => void>();
  /** The timers with the moment they are due: `advance` runs only the due ones, as a clock does. */
  const timed = new Map<() => void, number>();
  const asks: HeldRequestAsks = {
    raiseRequest: async input => {
      raised.push(input);
      return { id: `A${String(raised.length)}` };
    },
    endRequest: async (ref, reason) => {
      ended.push(ref);
      closed.push(reason);
      return { ended: true };
    },
    close: async (ref, input) => {
      ended.push(ref);
      closed.push(input.reason);
    },
    tell: async (ferret, text, sendId) => {
      if (state.tellFails) throw new Error('no pane');
      // Every word to a ferret bears the mark of Ferretry's own notes, so it is never taken for a person's.
      if (!text.startsWith(NOTE)) throw new Error(`not marked as a note: ${text}`);
      if (!told.some(each => each.sendId === sendId)) told.push({ ferret, text: text.slice(NOTE.length), sendId });
      return 'queued';
    },
    find: async query => ({
      rows: query.key !== undefined && dismissed.has(query.key) ? [{ id: 'A1' }] : [],
      next: null,
    }),
    show: async () => undefined,
  };
  const log = captureLog();
  const store = options.store ?? memoryFerretAsks();
  const undoStore = options.undoStore ?? memoryFerretUndo();
  const service = ferretAsks({
    writer: () => files.writer(),
    admission: () =>
      ({
        judgeConfigAccess: (input: ConfigAccessJudgement) => {
          judged.push(input.act);
          return (options.judge ?? (() => ({ allowed: true, mayLoosen: true })))(input);
        },
        configReturned: (note: ConfigReturnNote) => {
          returned.push(note);
        },
        openConfigSetAct: ({ subject }: { subject: string }) => {
          subjects.push(subject);
          return options.passkey?.(subject) ?? { allowed: true, end: () => undefined };
        },
      }) as unknown as Admission,
    home: HOME,
    binary: 'fy',
    manifests: () => MANIFESTS,
    running: id => running[id],
    store,
    undoStore,
    title: () => options.title,
    list: () => options.list,
    asks: () => (options.noAsks === true ? undefined : asks),
    ferrets: () => ({
      callsignOf: ferret => (ferret === WREN ? 'wren' : undefined),
      standingOf: ferret => standing[ferret] ?? 'gone',
      ...(options.roles === undefined ? {} : { roleOf: ferret => options.roles?.[ferret] }),
    }),
    memoryBytes: async () => {
      if (options.memoryBytes instanceof Error) throw options.memoryBytes;
      return options.memoryBytes;
    },
    nowMs: () => state.nowMs,
    after: (ms, fn) => {
      timers.add(fn);
      timed.set(fn, state.nowMs + ms);
      return () => {
        timers.delete(fn);
        timed.delete(fn);
      };
    },
    changed: () => {
      state.changes += 1;
    },
    onFile: listener => files.onStateChange((_plugin, move) => listener(move.path)),
    log,
  });
  const stop = service.start();
  await tick();
  const text = async (): Promise<string> => {
    const read = await files.writer().read({ plugin: 'kernel', def: PluginsConfig });
    return read?.text ?? '';
  };
  return {
    ...service,
    stop,
    fs,
    files,
    running,
    judged,
    returned,
    raised,
    ended,
    closed,
    subjects,
    told,
    dismissed,
    standing,
    state,
    store,
    undoStore,
    log,
    text,
    /** Time passes: only what is due by then happens (the ten seconds of an Undo, not the look of a minute). */
    advance: async (ms: number) => {
      state.nowMs += ms;
      const due = [...timed].filter(([, at]) => at <= state.nowMs).sort((a, b) => a[1] - b[1]);
      for (const [fn] of due) {
        timers.delete(fn);
        timed.delete(fn);
        fn();
      }
      await tick();
    },
    /** Time passes and the look that was planned happens. */
    later: async (ms: number) => {
      state.nowMs += ms;
      const due = [...timers];
      timers.clear();
      timed.clear();
      for (const fn of due) fn();
      await tick();
    },
    list: () => service.list(),
    one: async (): Promise<FerretAskView> => {
      const [first] = await service.list();
      if (first === undefined) throw new Error('nothing is asked');
      return first;
    },
    /** What stands in one settings file. */
    read: async (path: string): Promise<string | undefined> => {
      const found = targetOfPath(options.defs ?? [], path);
      return found === undefined ? undefined : (await files.writer().read(found))?.text;
    },
    /** The person's own save of one, or another ferret's. */
    save: async (path: string, text: string, by: 'person' | 'ferret' = 'person') => {
      const found = targetOfPath(options.defs ?? [], path);
      if (found === undefined) throw new Error(path);
      return await files
        .writer()
        .write(found, text, by === 'person' ? { confirmedLoosening: true, byPerson: true } : { byAgent: true });
    },
    set: async (changes: ConfigAskInput['changes'], ferret: FerretId = WREN) =>
      await service.askSettings({ changes, why: 'The big build needs more room' }, ferret),
    wish: async (ids: string[], to: 'on' | 'off' = 'on', ferret: FerretId = WREN) =>
      await service.ask({ ids, to, why: 'I keep the work of this week in lanes' }, ferret),
  };
}

export const refusal = async (act: () => Promise<unknown>): Promise<ApiError> => {
  try {
    await act();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};
export const say = async (
  w: Awaited<ReturnType<typeof world>>,
  answer: 'yes' | 'no' | 'later',
): Promise<Record<string, unknown>> => {
  const { id, etag } = await w.one();
  const response = await w.answer({ id, etag, answer });
  return { status: response.status, ...(JSON.parse(response.body) as Record<string, unknown>) };
};
