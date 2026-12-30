/**
 * UNDO AFTER A YES (docs/config-files.md "A ferret asks for a plugin or a setting"): for {@link UNDO_WINDOW_MS} after the person said yes to a ferret's
 * ask, the daemon keeps what every file touched said before, and one press puts it back.
 *
 * - THE DAEMON OWNS THE DEADLINE AND THE BEFORE-STATE. Both are in `state/kernel/ferret-undo.json`, so a reload of the page changes nothing and a restart
 *   of the daemon finishes what was due. When the window is out the entry is deleted: the old text is nowhere. No route and no log line carries it.
 * - THE PRESS GOES THROUGH THE OWNER'S WRITER, as the yes did: the same judge per file, the version the yes wrote as `ifMatch` (a file the person
 *   changed since is never written, and the words say so), and a way back that LOOSENS takes the passkey, bound to this very press and said before it.
 * - WHAT CAN BLIND THE APP goes back by itself ({@link BLINDING}): a daemon act with no caller, at the deadline, unless the person pressed Keep. It is made
 *   only when the way back narrows or gives no right: the writer is not told it may loosen, so one that would loosen touches nothing and says so. A
 *   page that is closed or dead changes nothing about it. The file goes first, then the line of the security log, then the word to the ferret, then the entry is forgotten: a daemon
 *   that ends anywhere in between ends it at its next start, where a file that already stands as before counts as returned. It leaves a line in the daemon's log and one in the security log (`Admission.configReturned`, `fleet.configured`, `ferret-ask-return`), the ask's id and titles only.
 * - A before-text that looks like a secret, or is too large, is not kept and no Undo is offered. Nothing here reads a secret value.
 * - HONEST ABOUT PLUGINS: only `plugins.yaml` goes back. A switch takes hold at the next restart, so while none happened a put back means nothing ever
 *   ran differently; once one happened, the words say the put back takes a restart too.
 */
import { createHash } from 'node:crypto';
import { rawTextHoldsSecret } from '@ferretry/std/credential-words';
import type { Admission } from '../../contract/bound.ts';
import { ApiError, type ApiResponse, jsonResponse } from '../../contract/http.ts';
import {
  blindingFile,
  type FerretUndoBodySchema,
  type FerretUndoView,
  UNDO_WINDOW_MS,
} from '../../contract/ferret-undo.ts';
import type { FerretAskView } from '../../contract/ferret-ask.ts';
import type { ConfigFilesWriter, ConfigTarget, Log } from '../../contract/ports.ts';
import type { z } from 'zod';
import { currentActor, currentStanding } from '../call-scope.ts';
import { rankOf } from './confirm-set.ts';
import {
  type FerretUndoStore,
  MAX_BEFORE_ALL,
  MAX_BEFORE_FILE,
  MAX_UNDO_ENTRIES,
  NO_FERRET_UNDO,
  type UndoEntry,
  type UndoFile,
} from './ferret-undo-state.ts';
import { PLUGINS_FILE } from './plugin-switch-route.ts';
import type { configAccess } from './routes.ts';

type Body = z.infer<typeof FerretUndoBodySchema>;
type Resolved = ConfigTarget & { readonly path: string };
type Access = ReturnType<typeof configAccess>;

export interface FerretUndoSources {
  readonly store: FerretUndoStore;
  readonly access: Access;
  writer(): ConfigFilesWriter | undefined;
  admission(): Admission | undefined;
  /** Whether the daemon runs a plugin now. */
  running(id: string): boolean | undefined;
  nowMs(): number;
  after(ms: number, fn: () => void): () => void;
  /** The list of what can be taken back moved: every open app reads it again. */
  changed(): void;
  /** The words of how an entry ended by itself, for the card that is still on a screen. */
  ended(id: string, says: string): void;
  /** One word owed to the ferret that asked, once (`sendId` names it): it is told that what it was told was changed has gone back. Absent: none is sent. */
  told?(word: { readonly ferret: string; readonly text: string; readonly sendId: string }): Promise<void>;
  readonly log: Log;
}

/** What the yes touched: one entry per yes. */
interface UndoBegin {
  readonly id: string;
  readonly wish: UndoEntry['wish'];
  /** Titles of what changed (settings files, or plugins in the order of `ids`). */
  readonly names: readonly string[];
  readonly ids: readonly string[];
  readonly to?: 'on' | 'off';
  readonly ferret: string;
  readonly ferretName?: string;
  readonly raisedAt: string;
  readonly files: readonly {
    readonly path: string;
    readonly existed: boolean;
    readonly before: string;
    readonly afterEtag: string;
  }[];
}

/** One entry as the app draws it. */
interface UndoRow {
  readonly entry: UndoEntry;
  readonly etag: string;
  readonly undo: FerretUndoView;
}

export interface FerretUndo {
  /** Keeps what was before. `says` is set when no Undo is offered, and why: nothing is kept then. */
  begin(input: UndoBegin): Promise<{ readonly offered: boolean; readonly says?: string }>;
  rows(): Promise<readonly UndoRow[]>;
  /** The card of an entry that has no ask row and no earlier word of it (the daemon was restarted since). */
  view(row: UndoRow): FerretAskView;
  press(body: Body): Promise<ApiResponse>;
  start(): () => void;
}

/** How long an Undo that takes the passkey stays in time once the passkey is being asked for. */
const HOLD_MS = 60_000;

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

const refuse = (status: number, sentence: string, code: string): never => {
  throw new ApiError(status, sentence, code);
};

const listOf = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;

export function ferretUndo(sources: FerretUndoSources): FerretUndo {
  const { access } = sources;
  let state = NO_FERRET_UNDO;
  let loaded = false;
  let tail: Promise<unknown> = Promise.resolve();
  const timers = new Map<string, () => void>();
  /** The entries an earlier run of the daemon left: it may have ended in the middle of putting one back. */
  const earlier = new Set<string>();
  /**
   * An Undo that takes the passkey is asked for it AFTER the seconds may be out: the first press in time, answered "passkey needed", holds its entry for
   * this version (`HOLD_MS`), so the press that carries the passkey is still a press in time. In memory only: a daemon that stops drops it.
   */
  const held = new Map<string, { readonly etag: string; readonly untilMs: number }>();
  const holdLive = (id: string, etag?: string): boolean => {
    const found = held.get(id);
    return found !== undefined && found.untilMs > sources.nowMs() && (etag === undefined || found.etag === etag);
  };
  /** The ferret hears once what became of what it was told was changed (never a value). */
  const tellFerret = async (word: { ferret: string; text: string } | undefined, id: string): Promise<void> => {
    if (word === undefined || sources.told === undefined) return;
    try {
      await sources.told({ ...word, sendId: `kernel.ferret-ask:${id}:back` });
    } catch {
      sources.log.warn('the ferret could not be told that a change went back');
    }
  };

  const inTurn = async <T>(act: () => Promise<T>): Promise<T> => {
    const before = tail;
    const mine = (async () => {
      await before.catch(() => undefined);
      if (!loaded) {
        loaded = true;
        try {
          state = await sources.store.load();
        } catch {
          // Damaged: nothing can be put back, and nothing was changed by that.
          sources.log.warn('what an Undo would put back could not be read; nothing is kept');
        }
      }
      return await act();
    })();
    tail = mine.catch(() => undefined);
    return await mine;
  };
  const save = async (entries: readonly UndoEntry[]): Promise<void> => {
    const next = { entries: [...entries] };
    await sources.store.save(next);
    state = next;
  };

  const etagOf = (entry: UndoEntry): string =>
    sha(JSON.stringify([entry.id, entry.untilMs, entry.files.map(file => [file.path, file.afterEtag, file.back])]));
  /** Goes back by itself: it can blind the app and the way back narrows. */
  const autoFiles = (entry: UndoEntry): readonly UndoFile[] =>
    entry.files.filter(file => file.blinding && file.back === 'narrows');
  /** What the security log names: the files a settings change touched, the plugin ids of a plugins change. Never a title with words of a ferret in it, never a value. */
  const auditNames = (entry: UndoEntry, files: readonly UndoFile[]): readonly string[] =>
    entry.wish === 'plugins' ? entry.ids : files.map(file => file.path);
  const needsPasskey = (entry: UndoEntry): boolean => entry.files.some(file => file.back === 'loosens');
  /** A plugin change that already took hold (the daemon runs it so now): putting the file back then takes a restart too. */
  const tookHold = (entry: UndoEntry): boolean =>
    entry.wish === 'plugins' && entry.ids.some(id => sources.running(id) === (entry.to === 'on'));

  const wordsOf = (entry: UndoEntry): string => {
    const names = listOf(entry.names);
    const what =
      entry.wish === 'plugins'
        ? tookHold(entry)
          ? `Puts plugins.yaml back. ${names} ${entry.ids.length === 1 ? 'runs' : 'run'} already, so putting the file back takes a restart of the machine too.`
          : `Puts plugins.yaml back. Nothing has ${entry.to === 'on' ? 'started' : 'stopped'} yet, so nothing needs a restart.`
        : `Puts ${names} back as ${entry.names.length === 1 ? 'it' : 'they'} were. What ran meanwhile is not undone.`;
    const passkey = needsPasskey(entry) ? ' It asks for your passkey, because going back allows more.' : '';
    const alone =
      autoFiles(entry).length > 0
        ? ' How the app looks goes back by itself when the time is out, unless you keep it.'
        : needsPasskey(entry) && entry.files.some(file => file.blinding)
          ? ' This will not go back by itself.'
          : '';
    return `${what}${passkey}${alone}`;
  };

  /** What the ferret is told when the person pressed Undo: what is not in effect any more. No value. */
  const putBackWords = (entry: UndoEntry, done: readonly string[]): string => {
    if (entry.wish === 'plugins')
      return tookHold(entry)
        ? `The owner put plugins.yaml back: ${listOf(entry.ids)} ${entry.to === 'on' ? 'keeps running' : 'stays off'} until the next restart of the machine, which the owner decides.`
        : `The owner put it back: ${listOf(entry.ids)} will not be turned ${entry.to ?? 'on'} after all.`;
    return `The owner put it back: ${listOf(done)} ${done.length === 1 ? 'is' : 'are'} as before. What you asked for is not in effect: do not rely on it, and ask again if you still need it.`;
  };
  /** What the ferret is told when the daemon put a change back by itself. */
  const returnedWords = (entry: UndoEntry, done: readonly string[]): string => {
    const seconds = String(UNDO_WINDOW_MS / 1000);
    if (entry.wish === 'plugins')
      return tookHold(entry)
        ? `plugins.yaml went back by itself after ${seconds} seconds: ${listOf(entry.ids)} ${entry.to === 'on' ? 'keeps running' : 'stays off'} until the next restart of the machine, which the owner decides.`
        : `plugins.yaml went back by itself after ${seconds} seconds: ${listOf(entry.ids)} will not be turned ${entry.to ?? 'on'} after all.`;
    return `${listOf(done)} went back by itself after ${seconds} seconds, as before: what you asked for is not in effect. Do not rely on it, and ask again if you still need it.`;
  };

  const viewOfEntry = (entry: UndoEntry): FerretUndoView => ({
    etag: etagOf(entry),
    kind: autoFiles(entry).length > 0 ? 'return' : 'undo',
    leftMs: Math.max(0, entry.untilMs - sources.nowMs()),
    passkey: needsPasskey(entry),
    words: wordsOf(entry),
  });

  const writing = (file: UndoFile, target: Resolved, options: { person: boolean; loosening: boolean }) => {
    const writer = sources.writer() ?? refuse(503, 'this daemon has no settings to change', 'unavailable');
    const flags = {
      ifMatch: file.afterEtag,
      ...(options.person ? { byPerson: true as const } : {}),
      ...(options.loosening ? { confirmedLoosening: true } : {}),
    };
    return file.existed
      ? writer.write(target, file.before, { ...flags, refuseIfHeld: true })
      : writer.remove(target, flags);
  };

  /** The version of a file now; `undefined`: not readable. */
  const etagNow = async (target: Resolved): Promise<string | undefined> => {
    const read = await sources.writer()?.read(target);
    return read === undefined ? undefined : read.exists ? read.etag : '';
  };

  /** The file says what it said before the yes. */
  const standsAsBefore = async (file: UndoFile, target: Resolved): Promise<boolean> => {
    const read = await sources.writer()?.read(target);
    if (read === undefined) return false;
    return file.existed ? read.exists && read.text === file.before : !read.exists;
  };

  const endTimer = (id: string): void => {
    timers.get(id)?.();
    timers.delete(id);
  };

  /**
   * The window is out: what can blind the app goes back by itself, and its line is written. Answers the word owed to the ferret; `undefined` when
   * nothing ended here. The entry stays until {@link end} forgets it.
   */
  const expire = async (id: string): Promise<{ readonly word?: { ferret: string; text: string } } | undefined> => {
    const entry = state.entries.find(each => each.id === id);
    if (entry === undefined) return undefined;
    timers.delete(id);
    // A passkey is being asked for this very Undo: the entry waits for it (and then is over, as ever).
    if (holdLive(id)) {
      plan(entry);
      return undefined;
    }
    held.delete(id);
    const auto = autoFiles(entry);
    const done: string[] = [];
    const left: string[] = [];
    let word: { ferret: string; text: string } | undefined;
    for (const file of [...auto].sort((a, b) => rankOf(b.path) - rankOf(a.path))) {
      const target = access.resolve(file.path);
      let wrote = false;
      try {
        wrote =
          target !== undefined && (await writing(file, target, { person: false, loosening: false })).kind === 'written';
        if (!wrote && target !== undefined && earlier.has(id)) wrote = await standsAsBefore(file, target);
      } catch {
        wrote = false;
      }
      (wrote ? done : left).push(file.path);
    }
    if (auto.length > 0) {
      const titles = listOf(entry.names);
      const says =
        left.length === 0
          ? `${titles} went back by itself after ${String(UNDO_WINDOW_MS / 1000)} seconds, as before.`
          : `${titles}: ${left.join(', ')} could not go back by itself and stands as it is now (it changed since, or going back needs your passkey).`;
      sources.log.info(
        left.length === 0
          ? `a change of ${titles} was put back by itself`
          : `a change of ${titles} could not be put back by itself`,
      );
      sources.ended(id, says);
      if (done.length > 0)
        word = {
          ferret: entry.ferret,
          text: `${returnedWords(entry, done)}${left.length === 0 ? '' : ` Not put back: ${left.join(', ')}, which stands as it is now.`}`,
        };
      // The security log gets its line as for any other change: the ask's id and titles, never a value. A throw changes nothing.
      // It stands before the entry is forgotten: a daemon that ends right here comes by again, and the log keeps one line for an ask.
      try {
        await sources.admission()?.configReturned?.({
          ask: id,
          names: auditNames(entry, auto),
          outcome: left.length === 0 ? 'returned' : 'stayed',
          ...(left.length === 0 ? {} : { stayed: left }),
        });
      } catch {
        sources.log.warn('the return of a change could not be told to the security log');
      }
    }
    sources.changed();
    return word === undefined ? {} : { word };
  };

  /**
   * Ends an entry whose window is out. The word goes between two turns, never inside one: it waits for the asks, and they wait for what is kept here.
   * It carries the ask's own key, so a daemon that ends before the entry is forgotten sends the same word again, not a second one.
   */
  const end = async (id: string): Promise<void> => {
    const ended = await inTurn(async () => await expire(id));
    if (ended === undefined) return;
    await tellFerret(ended.word, id);
    await inTurn(async () => {
      earlier.delete(id);
      await save(state.entries.filter(each => each.id !== id));
    });
  };

  const plan = (entry: UndoEntry): void => {
    endTimer(entry.id);
    timers.set(
      entry.id,
      sources.after(Math.max(0, Math.max(entry.untilMs, held.get(entry.id)?.untilMs ?? 0) - sources.nowMs()), () => {
        void end(entry.id).catch(() => sources.log.warn('an Undo could not be ended'));
      }),
    );
  };

  /** Judges the way back of one file as the writer would at this moment: `loosens` when it would hold a person's write. */
  const backOf = async (
    target: Resolved,
    before: string,
    existed: boolean,
    afterEtag: string,
    blinding: boolean,
  ): Promise<UndoFile['back'] | undefined> => {
    // Taking a new file away goes back to what the program says by itself, which nobody judged: only a look's files are sure to narrow.
    if (!existed) return blinding ? 'narrows' : 'loosens';
    const writer = sources.writer();
    if (writer === undefined) return undefined;
    const judged = await writer.write(target, before, { look: true, byPerson: true, ifMatch: afterEtag });
    if (judged.kind !== 'refused' || judged.reason !== 'would_hold') return undefined;
    return judged.sentences.length === 0 ? 'narrows' : 'loosens';
  };

  /** NEVER throws: the yes that came before it must go on, so any failure here is "no Undo is offered". */
  const begin: FerretUndo['begin'] = async input => {
    try {
      return await keep(input);
    } catch {
      sources.log.warn('what an Undo would put back could not be kept');
      return { offered: false, says: 'No Undo is offered: it could not be kept just now.' };
    }
  };
  const keep: FerretUndo['begin'] = async input =>
    await inTurn(async () => {
      const none = (says: string) => ({ offered: false, says });
      const total = input.files.reduce((sum, file) => sum + file.before.length, 0);
      if (input.files.some(file => file.before.length > MAX_BEFORE_FILE) || total > MAX_BEFORE_ALL)
        return none('No Undo is offered: the files are too long to be kept for it.');
      if (input.files.some(file => rawTextHoldsSecret(file.before)))
        return none('No Undo is offered: a file held something that looks like a key, and that is never kept.');
      const files: UndoFile[] = [];
      for (const file of input.files) {
        const target = access.resolve(file.path);
        // A plugin switch is never put back by itself: it has not started, so nobody was blinded, and a press of Restart may have started it since.
        const blinding = file.path === PLUGINS_FILE ? false : blindingFile(file.path);
        const back =
          target === undefined ? undefined : await backOf(target, file.before, file.existed, file.afterEtag, blinding);
        if (back === undefined) return none('No Undo is offered: the way back could not be judged.');
        files.push({ ...file, blinding, back });
      }
      const entry: UndoEntry = {
        id: input.id,
        untilMs: sources.nowMs() + UNDO_WINDOW_MS,
        wish: input.wish,
        names: [...input.names],
        ids: [...input.ids],
        ...(input.to === undefined ? {} : { to: input.to }),
        ferret: input.ferret,
        ...(input.ferretName === undefined ? {} : { ferretName: input.ferretName }),
        raisedAt: input.raisedAt,
        files,
      };
      // The oldest goes first when too many are kept (each is only seconds old).
      await save([...state.entries.filter(each => each.id !== entry.id), entry].slice(-MAX_UNDO_ENTRIES));
      plan(entry);
      return { offered: true };
    });

  const rows: FerretUndo['rows'] = async () =>
    await inTurn(async () =>
      state.entries
        .filter(entry => entry.untilMs > sources.nowMs() || holdLive(entry.id))
        .map(entry => ({ entry, etag: etagOf(entry), undo: viewOfEntry(entry) })),
    );

  const view: FerretUndo['view'] = ({ entry, etag, undo }) => ({
    id: entry.id,
    etag,
    phase: 'gone',
    ...(entry.wish === 'plugins' && entry.to !== undefined
      ? { to: entry.to, plugins: entry.ids.map((id, at) => ({ id, title: entry.names[at] ?? id })) }
      : { names: [...entry.names] }),
    why: '',
    ferret: entry.ferret,
    ...(entry.ferretName === undefined ? {} : { ferretName: entry.ferretName }),
    raisedAt: entry.raisedAt,
    says: 'Allowed.',
    undo,
  });

  /** The person's press of Undo or Keep. */
  const press: FerretUndo['press'] = async body => {
    let word: { ferret: string; text: string } | undefined;
    try {
      return await pressed(body, found => {
        word = found;
      });
    } finally {
      await tellFerret(word, body.id);
    }
  };
  const pressed = async (body: Body, owe: (word: { ferret: string; text: string }) => void): Promise<ApiResponse> =>
    await inTurn(async () => {
      const entry =
        state.entries.find(
          each => each.id === body.id && (each.untilMs > sources.nowMs() || holdLive(each.id, body.etag)),
        ) ?? refuse(409, `The time to take this back is over (${String(UNDO_WINDOW_MS / 1000)} seconds).`, 'gone');
      // Who may press is who may change these files, as in Settings: the verdict of every file before anything is done.
      const targets = new Map<string, Resolved>();
      for (const file of entry.files) {
        const target =
          access.resolve(file.path) ??
          refuse(503, `this daemon has no ${file.path} to write, so nothing was changed`, 'unavailable');
        const verdict = access.judge(target, 'write');
        if (!verdict.allowed) return verdict.response;
        targets.set(file.path, target);
      }
      if (etagOf(entry) !== body.etag)
        refuse(409, 'This changed since you opened it. Nothing was changed: look at it again.', 'config_conflict');
      if (body.answer === 'keep') {
        endTimer(entry.id);
        held.delete(entry.id);
        await save(state.entries.filter(each => each.id !== entry.id));
        sources.changed();
        return jsonResponse({
          outcome: 'kept',
          restartNeeded: false,
          says: 'Kept as it is.',
          names: auditNames(entry, entry.files),
        });
      }
      // Nothing is written unless every file is still the version the yes wrote: a file changed by hand since is the person's.
      const moved: string[] = [];
      for (const file of entry.files) {
        const target = targets.get(file.path);
        if (target === undefined || (await etagNow(target)) !== file.afterEtag) moved.push(file.path);
      }
      if (moved.length > 0)
        refuse(
          409,
          `${listOf(moved)} changed since, so nothing was put back. What stands now is what you or another change made.`,
          'config_conflict',
        );
      let opened: ReturnType<NonNullable<Admission['openConfigSetAct']>> | undefined;
      if (needsPasskey(entry)) {
        try {
          opened = sources.admission()?.openConfigSetAct?.({
            subject: `ferret-undo:v1:${body.etag}`,
            actor: currentActor(),
            standing: currentStanding(),
          });
        } catch {
          opened = undefined;
        }
        if (opened === undefined)
          return refuse(
            403,
            'this daemon could not check what this caller may do, so nothing was changed',
            'forbidden',
          );
        if (!opened.allowed) {
          // The passkey is asked for now: this Undo is still in time while it is (a minute at most).
          held.set(entry.id, { etag: body.etag, untilMs: sources.nowMs() + HOLD_MS });
          plan(entry);
          return opened.response;
        }
      }
      const done: string[] = [];
      try {
        for (const file of [...entry.files].sort((a, b) => rankOf(b.path) - rankOf(a.path))) {
          const target = targets.get(file.path);
          if (target === undefined) break;
          const wrote = await writing(file, target, { person: true, loosening: file.back === 'loosens' }).catch(
            () => undefined,
          );
          if (wrote?.kind !== 'written') break;
          done.push(file.path);
        }
      } finally {
        if (opened?.allowed) opened.end();
      }
      endTimer(entry.id);
      held.delete(entry.id);
      await save(state.entries.filter(each => each.id !== entry.id));
      sources.changed();
      if (done.length > 0) owe({ ferret: entry.ferret, text: putBackWords(entry, done) });
      if (done.length === 0)
        return refuse(409, 'It could not be put back just now. Nothing was changed.', 'config_conflict');
      const left = entry.files.map(file => file.path).filter(path => !done.includes(path));
      if (left.length > 0)
        return refuse(
          409,
          `Put back: ${listOf(done)}. Not put back: ${listOf(left)}, because it moved at that moment.`,
          'config_conflict',
        );
      sources.log.info(`a change of ${listOf(entry.names)} was put back by the owner`);
      const restart = tookHold(entry);
      return jsonResponse({
        outcome: 'undone',
        restartNeeded: restart,
        names: auditNames(entry, entry.files),
        says: restart
          ? `Put back in plugins.yaml. ${listOf(entry.names)} ${entry.to === 'on' ? 'keeps running' : 'stays off'} until the next restart of the machine, which is yours.`
          : `Put back: ${listOf(entry.names)} as before.`,
      });
    });

  return {
    begin,
    rows,
    view,
    press,
    start: () => {
      void inTurn(async () => {
        // Whatever came due while the daemon was not there is ended now; the rest waits for the seconds it has left.
        const due = state.entries.filter(entry => entry.untilMs <= sources.nowMs());
        for (const entry of state.entries) {
          earlier.add(entry.id);
          if (!due.includes(entry)) plan(entry);
        }
        return due;
      })
        .then(async due => {
          for (const entry of due) await end(entry.id);
        })
        .catch(() => sources.log.warn('what an Undo would put back could not be looked at'));
      return () => {
        for (const cancel of timers.values()) cancel();
        timers.clear();
      };
    },
  };
}
