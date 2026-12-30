/**
 * A FERRET ASKS, A PERSON DECIDES (docs/config-files.md "A ferret asks for a plugin or a setting"): plugins to go on or off, or settings to
 * change. One list, one item each, one way to answer.
 *
 * - THE ASK STANDS BESIDE THE FILES. No file is touched before the yes, so a waiting ask never stands in the way of the person's own
 *   changes (a held edit would), and an ask that tightens something waits too (a held edit of that kind would not).
 * - WHAT IS SHOWN IS WHAT IS DONE. The plugins are fixed when the ask is made, with everything that comes along; of settings, every line that
 *   changes is. The card's etag names them AND the version of each file. A yes with another etag changes nothing.
 * - THE YES of plugins IS THE SETTINGS SWITCH (`pluginSwitcher`): the same judge, writer and log line. The yes of settings is one act bound
 *   to this very ask (`openConfigSetAct`), through the owner's writer. A passkey each time, for less as well as for more.
 * - WHO: the ferret comes from its session credential. One open ask per ferret, {@link MAX_OPEN} on the machine, and after a no nobody's
 *   ferret may ask for the same for a day. The person's own switch in Settings is never touched by any of this.
 * - AN ASK LEAVES BY ITSELF when the person made the change by hand, when its ferret has ended or is gone, and when it no longer means what
 *   was shown (another plugin would now come along). The card says why, and a ferret that is still there is told. One that is only away (it is owed its return)
 *   keeps its ask, and what it has to be told waits until it is back: a word now would start it.
 * - A RESTART is the person's press; nothing here restarts anything. An allowed ask stays as a card until the plugins run or it is put off.
 */
import { createHash } from 'node:crypto';
import type { Admission, AgentControlReader } from '../../contract/bound.ts';
import type { ConfigAskList, ConfigAskTitle } from '../../contract/kernel.ts';
import { ApiError, type ApiResponse, jsonResponse } from '../../contract/http.ts';
import type { FerretId } from '../../contract/ids.ts';
import {
  mayAskPlugin,
  OUTSIDE_SETTING,
  projectOfPath,
  FERRET_ASK_KEY_PREFIX,
  FERRET_ASK_WHY_MAX,
  type ConfigAskInput,
  type FerretAskAnswerBodySchema,
  type PluginAskInput,
  type FerretAskView,
  pluginBrings,
  changeWords,
  settingsFileTitle,
} from '../../contract/ferret-ask.ts';
import {
  buildPluginGraph,
  planSwitch,
  type PluginSwitchAnswer,
  simpleModeOf,
  switchedPluginsText,
} from '../../contract/plugin-switch.ts';
import type { ConfigFileRead, ConfigFilesWriter, Log } from '../../contract/ports.ts';
import type { z } from 'zod';
import { hideCredentialValues } from './held-for-agents.ts';
import type { HeldRequestAsks, HeldRequestInput } from './held-requests.ts';
import { HIDDEN_SENTENCE, safeSentence } from './held-requests.ts';
import { currentActor, currentStanding } from '../call-scope.ts';
import { rankOf } from './confirm-set.ts';
import { pathsOf, type PreparedFile, prepareSettings } from './ferret-ask-settings.ts';
import {
  NO_FERRET_ASKS,
  type FerretAskRow,
  type FerretAsksState,
  type FerretAsksStore,
  type PluginsRow,
  type SettingsRow,
} from './ferret-asks-state.ts';
import {
  OTHER_CHANGE_WAITS,
  PLUGINS_FILE,
  type PluginSwitchSources,
  pluginSwitcher,
  type SwitchableManifest,
  titleList,
} from './plugin-switch-route.ts';
import { configAccess } from './routes.ts';
import { ferretUndo } from './ferret-undo.ts';
import type { FerretUndoStore } from './ferret-undo-state.ts';
import type { FerretUndoBodySchema } from '../../contract/ferret-undo.ts';

/** The most asks that may wait on the machine at once, whoever made them. */
export const MAX_OPEN = 10;
/** The most asks kept, the allowed ones that wait for a restart included. */
const MAX_KEPT = 30;
/** After a no, nobody's ferret may ask for the same this long. */
export const REFUSED_FOR_MS = 24 * 60 * 60 * 1000;
/** How often the open asks are looked at while there are any (a ferret that ended, a word still owed). */
export const LOOK_AGAIN_MS = 60_000;
/** A ferret that is not there this long after it was first missed has ended: its ask leaves. */
const AWAY_MS = 45_000;
/** A sentence without its closing stops, to be followed by one of the caller's own. */
const plainEnd = (text: string): string => text.replace(/[.\s]+$/u, '');
/** Whether an ask names the Git accounts of a project: the one setting kept outside a file. */
const carriesList = (changes: readonly { readonly path: string; readonly key: readonly string[] }[]): boolean =>
  changes.some(
    change => projectOfPath(change.path) !== undefined && change.key.length === 1 && change.key[0] === OUTSIDE_SETTING,
  );
const changed = (paths: readonly string[]): string =>
  `${paths.join(', ')} ${paths.length === 1 ? 'is' : 'are'} changed`;
/** One that is owed its return (the computer started again; ferrets come back a few at a time) is waited for this long, and has ended then. */
export const RETURN_MS = 24 * 60 * 60 * 1000;
/** How long an ask that left by itself is still listed, so the card that shows it can say why. */
const GONE_LISTED_MS = 10 * 60_000;
const MAX_GONE = 40;

type AnswerBody = z.infer<typeof FerretAskAnswerBodySchema>;

export interface FerretAsksSources extends PluginSwitchSources {
  store: FerretAsksStore;
  /** What an Undo of a yes would put back, kept for a few seconds. */
  undoStore: FerretUndoStore;
  /** What a person calls a project (`config.ask-title`), and the Git accounts it links (`config.ask-list`); `undefined` while nobody gives it. */
  title?(): ConfigAskTitle | undefined;
  list?(): ConfigAskList | undefined;
  /** Asks as bound now; absent while it is not serving: the card still stands in the app, only no item is made. */
  asks(): HeldRequestAsks | undefined;
  /** Who a ferret is and whether it is still there. */
  ferrets(): Pick<AgentControlReader, 'callsignOf' | 'standingOf'> | undefined;
  /** The memory this computer's ferrets may use, for the limits counted from it; nothing when nobody measured it. */
  memoryBytes(): Promise<number | undefined>;
  nowMs(): number;
  after(ms: number, fn: () => void): () => void;
  /** The asks moved: every open app reads them again. */
  changed(open: number): void;
  /** A settings file moved (its version in effect, or what waits in it). */
  onFile(listener: (path: string) => void): () => void;
  readonly log: Log;
}

export interface FerretAsks {
  /** The ferret the credential named asks. Answers the sentence it is told; a refusal is thrown with its reason. */
  ask(input: PluginAskInput, ferret: FerretId): Promise<string>;
  /** The same for settings. */
  askSettings(input: ConfigAskInput, ferret: FerretId): Promise<string>;
  list(): Promise<readonly FerretAskView[]>;
  /** A person's answer (Gate judges the caller for every file it would change, as a change in Settings is judged). */
  answer(body: AnswerBody): Promise<ApiResponse>;
  /** The person's press of Undo or Keep on a change that was allowed (`ferret-undo.ts`). */
  undo(body: z.infer<typeof FerretUndoBodySchema>): Promise<ApiResponse>;
  start(): () => void;
}

const WHY_NEEDED = 'Say why you need it, in plain words the owner reads.';

/** The ferret's reason as one plain line; refused when it is empty, too long, holds a link or something like a credential. */
export function plainWhy(why: string): string {
  // Pictures and signs go: a reason never carries a mark that looks like one of ours.
  const line = safeSentence(
    why.replaceAll(/[\p{So}\p{Sk}\p{Extended_Pictographic}]/gu, char => (/[\d#*]/u.test(char) ? char : ' ')),
  );
  if (!/\p{L}/u.test(why)) throw new ApiError(400, WHY_NEEDED, 'bad_request');
  // A value after a word like "password" is refused whatever it looks like: here a false alarm costs one other sentence.
  if (line === HIDDEN_SENTENCE || hideCredentialValues(line)?.hidden !== false)
    throw new ApiError(
      400,
      'The reason holds something that looks like a key or a password. Say it without.',
      'bad_request',
    );
  if (/:\/\/|\bwww\.|\]\(/iu.test(line)) throw new ApiError(400, 'Say why without a link.', 'bad_request');
  if (line.length > FERRET_ASK_WHY_MAX)
    throw new ApiError(
      400,
      `The reason is ${String(line.length)} characters; at most ${String(FERRET_ASK_WHY_MAX)}. Say it shorter.`,
      'bad_request',
    );
  return line;
}

const sha = (text: string, length: number): string => createHash('sha256').update(text).digest('hex').slice(0, length);

/** The most an item's title says (the house's rule for every notice: one line of a phone). */
const ITEM_TITLE_LENGTH = 50;

/** The words of an item: a title that fits one line of a phone, whatever is asked for and however it is called. */
const itemWords = (
  row: FerretAskRow,
  names: (ids: readonly string[]) => string,
): { title: string; more: string; what: string } => {
  if (row.wish === 'settings') {
    const files = pathsOf(row.changes);
    // "Hook" is no word for a title (a notice says it plainly), so such a file is counted; the text below names it.
    const named = files.some(path => path.includes('/hooks/')) ? 0 : ITEM_TITLE_LENGTH - 'Change ?'.length;
    return {
      title: `${changeWords(files.map(settingsFileTitle), named)}?`,
      more: '',
      // A project's file is named by a number: the item says a project's settings, and the card says which.
      what: `Changes ${files.map(file => (projectOfPath(file) === undefined ? `\`${file}\`` : "a project's settings")).join(', ')}.`,
    };
  }
  const title = `Turn ${row.to} ${names(row.asked)}?`;
  const more = row.ids.length - row.asked.length;
  return {
    title: title.length <= ITEM_TITLE_LENGTH ? title : `Turn ${row.to} ${String(row.asked.length)} plugins?`,
    more: more === 0 ? '' : ` ${String(more)} more ${more === 1 ? 'goes' : 'go'} with it.`,
    what: `Turns ${row.to}: ${names(row.ids)}.`,
  };
};

/** What the Request of an ask says. `names`: the titles of these plugins, as a list. */
export const ferretAskRequestOf = (row: FerretAskRow, names: (ids: readonly string[]) => string): HeldRequestInput => {
  const words = itemWords(row, names);
  return {
    title: words.title,
    premise: `A ferret asks for it.${words.more}\nNothing changes until you allow it.`,
    // The ferret's own words are NOT here: an item's text is drawn with links and marks, the request draws them as plain text. Nor is a
    // setting's value: the item stays in the agenda after the answer.
    context: `${words.what}\n\nThe request shows what it changes and why the ferret asks. Allow and No act only there; answering this item anywhere else changes nothing.`,
    urgency: 2,
    round: {
      action: {
        type: 'choice',
        options: [
          { id: 'allow', label: 'Allow', detail: 'Make the change.' },
          { id: 'refuse', label: 'Refuse', detail: 'Everything stays as it is.' },
        ],
        recommended: 'refuse',
        why: 'Allow it only if you want it.',
      },
      after: 'Only the request itself makes the change: this answer changes nothing.',
    },
    request: {
      place: 'request',
      cause: 'other',
      kind: 'loosened-limit',
      default: 'wait-for-reset',
      problemKey: `${FERRET_ASK_KEY_PREFIX}${row.id}`,
      yes: ['allow'],
      unlocks: 'Makes the change.',
    },
    raiseKey: `${FERRET_ASK_KEY_PREFIX}${row.id}`,
    waiting: row.ferret,
  };
};

export function ferretAsks(sources: FerretAsksSources): FerretAsks {
  const access = configAccess(sources);
  const switchTo = pluginSwitcher(sources);
  let state: FerretAsksState = NO_FERRET_ASKS;
  let loaded = false;
  let running = false;
  let cancelLook: (() => void) | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  /** Asks that left, kept in memory only: what became of them, for a card that is still on a screen. */
  const gone: { readonly view: FerretAskView; readonly atMs: number }[] = [];
  /** Asks whose ferret was not there, or whose file was busy, at one look: only one that is still so a while later leaves (a restart comes back in between). */
  const missing = new Map<string, number>();

  /** What a yes changed is kept for a few seconds, and goes back by one press (and what can blind the app, by itself). */
  const undoing = ferretUndo({
    store: sources.undoStore,
    access,
    writer: () => sources.writer(),
    admission: () => sources.admission(),
    running: sources.running,
    nowMs: () => sources.nowMs(),
    after: (ms, fn) => sources.after(ms, fn),
    changed: () => sources.changed(openCount()),
    ended: (id, says) => {
      const at = gone.findIndex(each => each.view.id === id);
      const found = gone[at];
      if (found !== undefined) gone[at] = { ...found, view: { ...found.view, says } };
    },
    // The word to the ferret that went back is owed like every other, once (its `sendId`), in a turn of its own.
    told: async word => {
      await inTurn(async () => {
        if (!state.owed.some(other => other.sendId === word.sendId))
          await save({ ...state, owed: [...state.owed, word].slice(-80) });
        await tellOwed();
      });
    },
    log: sources.log,
  });

  /** One thing at a time: an ask, an answer and a look never see each other half done. */
  const inTurn = async <T>(act: () => Promise<T>): Promise<T> => {
    const before = tail;
    const mine = (async () => {
      await before.catch(() => undefined);
      if (!loaded) {
        loaded = true;
        try {
          state = await sources.store.load();
        } catch {
          // Damaged: the asks are gone, nothing was changed, and a ferret asks anew.
          sources.log.warn('what ferrets asked for could not be read; the asks start empty');
        }
      }
      return await act();
    })();
    tail = mine.catch(() => undefined);
    return await mine;
  };

  const save = async (next: FerretAsksState): Promise<void> => {
    await sources.store.save(next);
    state = next;
  };
  const openCount = (): number => state.asks.filter(row => row.phase !== 'restart').length;

  const manifestOf = (id: string): SwitchableManifest | undefined =>
    sources.manifests().find(manifest => manifest.id === id);
  const names = (ids: readonly string[]): string => titleList(sources.manifests(), ids);
  const startsOff = (id: string): boolean => manifestOf(id)?.startsOff === true;

  /** Every plugin that changes with these: what they need (on), or what needs them and runs (off), all the way. */
  const planOf = (asked: readonly string[], to: 'on' | 'off'): readonly string[] | undefined => {
    const manifests = sources.manifests();
    const graph = buildPluginGraph(manifests);
    const ids = [...asked];
    for (const id of ids) {
      const subject = manifests.find(manifest => manifest.id === id);
      if (subject === undefined || subject.core) return undefined;
      const plan = planSwitch({
        subject,
        to,
        graph,
        running: sources.running,
        withDependents: true,
        withNeeds: true,
      });
      if (plan.kind === 'refused') return undefined;
      // The list grows while it is walked: what comes along is asked for what it takes along itself.
      ids.push(...plan.ids.filter(each => !ids.includes(each)));
    }
    return ids;
  };

  const readFile = async (): Promise<ConfigFileRead | undefined> => {
    const target = access.resolve(PLUGINS_FILE);
    return target === undefined ? undefined : await sources.writer()?.read(target);
  };
  /** Whether the version in effect already says so (nothing of it held). */
  const fileSays = (file: ConfigFileRead | undefined, ids: readonly string[], to: 'on' | 'off'): boolean =>
    file?.status.state !== 'held' && switchedPluginsText(file?.text ?? '', ids, to, startsOff).kind === 'same';
  const runsSo = (ids: readonly string[], to: 'on' | 'off'): boolean =>
    ids.every(id => sources.running(id) === (to === 'on'));

  /** What a settings ask makes of the files right now; `undefined` when it can no longer be asked as it was. */
  const settings = {
    writer: () => sources.writer(),
    resolve: (path: string) => access.resolve(path),
    memoryBytes: async () => await sources.memoryBytes(),
    ...(sources.title === undefined ? {} : { title: sources.title }),
    ...(sources.list === undefined ? {} : { list: sources.list }),
  };
  const preparedNow = async (row: SettingsRow): Promise<readonly PreparedFile[] | 'busy' | undefined> => {
    try {
      return await prepareSettings(settings, row.changes);
    } catch (error) {
      // Being written at this moment, or another change waits in one of the files.
      return error instanceof ApiError && error.code === 'config_conflict' ? 'busy' : undefined;
    }
  };
  /** Every line and every loosening of an ask, as one digest: what a person reads. */
  const shownOf = (files: readonly PreparedFile[]): string =>
    // The refs of a list kept outside the file are in it, with what it was: a name that now means another account is another card.
    sha(
      JSON.stringify(
        files.map(file => [file.path, file.isNew, file.note ?? '', file.loosens, file.lines, file.outside ?? null]),
      ),
      40,
    );

  /** What an ask is drawn from and answered against: the files as they are at this moment. */
  interface Now {
    readonly plugins: ConfigFileRead | undefined;
    readonly settings: readonly PreparedFile[];
  }
  const NOTHING: Now = { plugins: undefined, settings: [] };
  const filesOf = (now: Awaited<ReturnType<typeof preparedNow>>): readonly PreparedFile[] =>
    now === undefined || now === 'busy' ? [] : now;
  const nowOf = async (row: FerretAskRow): Promise<Now> =>
    row.wish === 'plugins'
      ? { plugins: await readFile(), settings: [] }
      : { plugins: undefined, settings: filesOf(await preparedNow(row)) };

  const etagOf = (row: FerretAskRow, now: Now): string =>
    sha(
      JSON.stringify([
        row.id,
        row.phase,
        row.why,
        row.wish === 'plugins'
          ? [row.to, row.asked, row.ids, now.plugins?.etag ?? '']
          : [shownOf(now.settings), now.settings.map(file => file.etag)],
      ]),
      32,
    );

  const viewOf = (row: FerretAskRow, now: Now): FerretAskView => ({
    id: row.id,
    etag: etagOf(row, now),
    phase: row.phase === 'restart' ? 'restart' : 'open',
    ...(row.wish === 'plugins'
      ? pluginsView(row)
      : {
          // A project is called by its name and handle (from the file as prepared now), never by its number.
          names:
            now.settings.length > 0
              ? now.settings.map(file => file.title)
              : pathsOf(row.changes).map(settingsFileTitle),
          files: now.settings.map(({ path, title, note, isNew, loosens, lines }) => ({
            ...(note === undefined ? {} : { note }),
            path,
            title,
            isNew,
            loosens: [...loosens],
            lines: lines.map(line => ({ ...line })),
          })),
        }),
    why: row.why,
    ferret: row.ferret,
    ...(row.ferretName === undefined ? {} : { ferretName: row.ferretName }),
    raisedAt: row.raisedAt,
    ...(row.item === undefined ? {} : { ask: row.item }),
  });

  const pluginsView = (row: PluginsRow): Pick<FerretAskView, 'to' | 'plugins'> => {
    const graph = buildPluginGraph(sources.manifests());
    return {
      to: row.to,
      plugins: row.ids.map(id => {
        const from = row.asked.includes(id)
          ? undefined
          : row.ids.find(other =>
              row.to === 'on' ? graph.edges(other).needs.includes(id) : graph.edges(id).needs.includes(other),
            );
        const brings = row.to === 'on' ? pluginBrings(id) : undefined;
        return {
          id,
          title: manifestOf(id)?.title ?? id,
          ...(from === undefined ? {} : { with: manifestOf(from)?.title ?? from }),
          ...(brings === undefined ? {} : { brings }),
        };
      }),
    };
  };

  const asksNow = ():
    | (HeldRequestAsks & Required<Pick<HeldRequestAsks, 'raiseRequest' | 'endRequest'>>)
    | undefined => {
    const asks = sources.asks();
    return asks?.raiseRequest === undefined || asks.endRequest === undefined
      ? undefined
      : (asks as HeldRequestAsks & Required<Pick<HeldRequestAsks, 'raiseRequest' | 'endRequest'>>);
  };

  /** Since when each ferret is away. In memory: after a restart of the daemon it is waited for anew. */
  const awaySince = new Map<string, number>();
  const standingOf = (ferret: string): 'here' | 'away' | 'ended' | 'gone' | undefined => {
    const stands = sources.ferrets()?.standingOf?.(ferret as FerretId);
    if (stands !== 'away') {
      awaySince.delete(ferret);
      return stands;
    }
    const since = awaySince.get(ferret) ?? sources.nowMs();
    awaySince.set(ferret, since);
    return sources.nowMs() - since >= RETURN_MS ? 'ended' : 'away';
  };

  /**
   * Sends every word still owed; one that does not go stays owed for the next look, and so does the word to a ferret that is away. One that has ended is told
   * nothing (a word would start it again).
   */
  const tellOwed = async (): Promise<void> => {
    const left: FerretAsksState['owed'] = [];
    for (const word of state.owed) {
      const stands = standingOf(word.ferret);
      if (stands === 'ended' || stands === 'gone') continue;
      if (stands === 'away') {
        left.push(word);
        continue;
      }
      try {
        const asks = sources.asks();
        if (asks?.tell === undefined) left.push(word);
        // Marked as Ferretry's own note, as every other: it is never taken for a person's words, nor for what a chat is called.
        else await asks.tell(word.ferret, `[ferretry] ${word.text}`, word.sendId);
      } catch {
        left.push(word);
      }
    }
    if (left.length !== state.owed.length) await save({ ...state, owed: left });
  };

  /**
   * Takes an ask off the list: its item ends, its ferret is told once, and a card that still shows it can say `says`. The word is owed in the
   * same save that takes the ask away, so a daemon that dies here has told nobody nothing.
   */
  const leave = async (
    row: FerretAskRow,
    says: string,
    told: string | undefined,
    more: { readonly refused?: FerretAsksState['refused']; readonly ends?: 'approved' | 'refused' } = {},
  ): Promise<void> => {
    const word =
      told === undefined
        ? []
        : [
            {
              ferret: row.ferret,
              text: told,
              sendId: `kernel.ferret-ask:${row.id}:${row.phase === 'restart' ? 'runs' : 'end'}`,
            },
          ];
    await save({
      ...state,
      ...(more.refused === undefined ? {} : { refused: more.refused }),
      asks: state.asks.filter(other => other.id !== row.id),
      owed: [...state.owed, ...word].slice(-80),
    });
    // What it would have changed is not drawn any more, only what became of it.
    const { files: _files, ...view } = viewOf(row, NOTHING);
    gone.unshift({ view: { ...view, phase: 'gone', says }, atMs: sources.nowMs() });
    gone.splice(MAX_GONE);
    missing.delete(row.id);
    await endItem(row, more.ends);
  };

  /** Ends the item: with the yes or the no a person gave, so the chat and the agenda say it, or as one that waits no more. */
  const endItem = async (row: FerretAskRow, said?: 'approved' | 'refused'): Promise<void> => {
    if (row.item === undefined || row.phase === 'restart') return;
    try {
      if (said !== undefined) {
        const asks = sources.asks();
        if (asks?.close !== undefined)
          return await asks.close(row.item, { reason: said }, { requestId: `kernel.ferret-ask.end:${row.id}` });
      }
      await asksNow()?.endRequest(row.item, said === undefined ? 'cleared' : 'resolved', {
        requestId: `kernel.ferret-ask.end:${row.id}`,
      });
    } catch {
      sources.log.warn('the item of an ask could not be ended');
    }
  };

  /** What an ask is about, in the program's words: "Board and Topics", "Limits for ferrets". */
  const about = (row: FerretAskRow): string =>
    row.wish === 'plugins' ? names(row.asked) : pathsOf(row.changes).map(settingsFileTitle).join(', ');

  /** Makes the item of an ask that has none yet. The same raise twice is one item (its key is the ask's). */
  const raiseItem = async (row: FerretAskRow): Promise<void> => {
    const asks = asksNow();
    if (asks === undefined || row.item !== undefined || row.phase !== 'open') return;
    try {
      const raised = await asks.raiseRequest(ferretAskRequestOf(row, names), {
        requestId: `kernel.ferret-ask.raise:${row.id}`,
      });
      await save({
        ...state,
        asks: state.asks.map(other => (other.id === row.id ? { ...other, item: raised.id } : other)),
      });
    } catch {
      sources.log.warn('what a ferret asks for could not be raised as an item');
    }
  };

  /** Whether the person put the ask's item away in the agenda: that is a no. */
  const putAway = async (row: FerretAskRow): Promise<boolean> => {
    if (row.item === undefined) return false;
    try {
      const found = await sources
        .asks()
        ?.find({ key: `${FERRET_ASK_KEY_PREFIX}${row.id}`, state: ['dismissed', 'archived'], limit: 1 });
      return (found?.rows.length ?? 0) > 0;
    } catch {
      return false;
    }
  };

  /** The single wishes of an ask, as a no is remembered: each plugin and its way, each setting that changes (whatever value was wished for it). */
  const wishesOf = (row: FerretAskRow): readonly Pick<FerretAsksState['refused'][number], 'id' | 'to'>[] =>
    row.wish === 'plugins'
      ? row.asked.map(id => ({ id, to: row.to }))
      : row.each.map(id => ({ id, to: 'set' as const }));

  const refusedNow = (row: FerretAskRow): FerretAsksState['refused'] => {
    const now = sources.nowMs();
    const wishes = wishesOf(row);
    const kept = state.refused.filter(
      other => other.untilMs > now && !wishes.some(wish => wish.id === other.id && wish.to === other.to),
    );
    return [...kept, ...wishes.map(wish => ({ ...wish, untilMs: now + REFUSED_FOR_MS }))].slice(-400);
  };
  /** How long, never when: a ferret and its owner may read a clock of two zones. */
  const forWords = (untilMs: number): string => {
    const hours = Math.max(1, Math.ceil((untilMs - sources.nowMs()) / (60 * 60 * 1000)));
    return hours === 1 ? 'hour' : `${hours} hours`;
  };
  const toldNo = (row: FerretAskRow): string =>
    `The owner said no to your ask: ${row.wish === 'plugins' ? `${names(row.asked)} ${row.asked.length === 1 ? 'stays' : 'stay'} ${row.to === 'on' ? 'off' : 'on'}` : `${pathsOf(row.changes).join(', ')} ${pathsOf(row.changes).length === 1 ? 'stays as it is' : 'stay as they are'}`}. Go on without it; do not ask again in the next ${forWords(sources.nowMs() + REFUSED_FOR_MS)}.`;
  const runsWords = (row: PluginsRow): string =>
    `${names(row.asked)} ${row.asked.length === 1 ? 'is' : 'are'} ${row.to} now, as you asked.`;

  /** Looks at every ask: what the file and the daemon say now, and whether its ferret is still there. */
  const look = async (): Promise<void> => {
    const before = JSON.stringify(state.asks);
    const file = state.asks.some(row => row.wish === 'plugins') ? await readFile() : undefined;
    for (const row of [...state.asks]) {
      if (row.wish === 'settings') {
        if (!(await settingsFit(row))) continue;
      } else if (!(await pluginsFit(row, file))) continue;
      const stands = standingOf(row.ferret);
      if (stands === 'ended' || stands === 'gone') {
        const since = missing.get(row.id);
        if (since !== undefined && sources.nowMs() - since >= AWAY_MS) {
          await leave(
            row,
            `The ferret that asked ${stands === 'gone' ? 'is gone' : 'has ended'}. Nothing was changed.`,
            undefined,
          );
          continue;
        }
        if (since === undefined) missing.set(row.id, sources.nowMs());
      } else missing.delete(row.id);
      if (await putAway(row)) {
        await leave(row, 'You put it away. Nothing was changed.', toldNo(row), { refused: refusedNow(row) });
        continue;
      }
      await raiseItem(row);
    }
    await tellOwed();
    if (JSON.stringify(state.asks) !== before) sources.changed(openCount());
  };

  /** Whether a settings ask still waits as it was shown; else it has left, or it is settled after a daemon that died. */
  const settingsFit = async (row: SettingsRow): Promise<boolean> => {
    const now = await preparedNow(row);
    if (now === 'busy') {
      // A write shows itself so for a moment; only a file that still waits at a later look takes the ask away.
      const since = missing.get(row.id);
      if (since === undefined) missing.set(row.id, sources.nowMs());
      else if (sources.nowMs() - since >= AWAY_MS)
        await leave(
          row,
          'Another change of the same settings waits now, so this one was taken back. Nothing was changed.',
          `Another change of ${pathsOf(row.changes).join(', ')} waits for the owner now, so your ask was taken back and nothing was changed. Ask anew when that is decided, if you still need it.`,
        );
      return false;
    }
    if (now?.every(file => file.lines.length === 0) === true) {
      const byYes = row.phase === 'writing';
      await leave(
        row,
        byYes ? 'Allowed.' : 'This change was already made.',
        byYes
          ? `The owner allowed your ask: ${changed(pathsOf(row.changes))} as you asked.`
          : `The owner made the change you asked for: ${pathsOf(row.changes).join(', ')} says so now.`,
      );
      return false;
    }
    if (now === undefined || shownOf(now) !== row.shown) {
      // A daemon that died in the middle of a yes to several files lands here too: what stands is said by the files themselves.
      await leave(
        row,
        row.phase === 'writing'
          ? 'The machine stopped while this was being changed. Look at the settings: a part of it may be done.'
          : 'These settings changed since, so this ask no longer fits. Nothing was changed.',
        row.phase === 'writing'
          ? `The machine stopped while your ask about ${pathsOf(row.changes).join(', ')} was being carried out, so a part of it may be done. Read the files before you ask for what is left.`
          : `Your ask about ${pathsOf(row.changes).join(', ')} no longer fits (the settings changed since), so it was taken back and nothing was changed. Ask anew if you still need it.`,
      );
      return false;
    }
    if (row.phase === 'writing')
      await save({
        ...state,
        asks: state.asks.map(other => (other.id === row.id ? { ...row, phase: 'open' } : other)),
      });
    return true;
  };

  /** The same for plugins. */
  const pluginsFit = async (row: PluginsRow, file: ConfigFileRead | undefined): Promise<boolean> => {
    if (row.phase === 'restart') {
      if (runsSo(row.ids, row.to)) await leave(row, 'It is done.', runsWords(row));
      // Switched back before any restart: there is nothing left to start.
      else if (file?.status.state !== 'invalid' && !fileSays(file, row.ids, row.to))
        await leave(row, 'It was changed back.', undefined);
      return false;
    }
    if (row.phase === 'writing') {
      // The daemon died between the yes and the end of the write: the file says whether the yes happened.
      const done = fileSays(file, row.ids, row.to);
      const next: PluginsRow = { ...row, phase: done ? 'restart' : 'open' };
      await save({ ...state, asks: state.asks.map(other => (other.id === row.id ? next : other)) });
      if (done) await endItem(row, 'approved');
      return false;
    }
    if (fileSays(file, row.ids, row.to)) {
      await leave(
        row,
        'This change was already made.',
        `The owner made the change you asked for: ${names(row.asked)} ${row.asked.length === 1 ? 'is' : 'are'} turned ${row.to}${runsSo(row.ids, row.to) ? '' : ' with the next restart of the machine'}.`,
      );
      return false;
    }
    const now = planOf(row.asked, row.to);
    if (now === undefined || now.length !== row.ids.length || now.some(id => !row.ids.includes(id))) {
      await leave(
        row,
        'The plugins changed since, so this ask no longer fits. Nothing was changed.',
        `Your ask about ${names(row.asked)} no longer fits (the plugins changed since), so it was taken back and nothing was changed. Ask anew if you still need it.`,
      );
      return false;
    }
    return true;
  };

  const lookSoon = (): void => {
    if (!running) return;
    void inTurn(look)
      .catch(() => sources.log.warn('what ferrets asked for could not be looked at'))
      .finally(() => {
        cancelLook?.();
        cancelLook =
          running && (state.asks.length > 0 || state.owed.length > 0)
            ? sources.after(LOOK_AGAIN_MS, lookSoon)
            : undefined;
      });
  };

  const refuse = (status: number, sentence: string, code: string): never => {
    throw new ApiError(status, sentence, code);
  };

  /** Only a lead asks the owner; a helper is sent to its lead. A reader that cannot tell a role lets every ferret ask, as before. */
  const leadsOnly = (ferret: FerretId): void => {
    if (sources.ferrets()?.roleOf?.(ferret) === 'helper')
      refuse(403, 'Only a lead asks the owner: ask your lead.', 'lead_only');
  };

  const common = (ferret: FerretId, why: string) => {
    const raisedAt = new Date(sources.nowMs()).toISOString();
    const ferretName = sources.ferrets()?.callsignOf?.(ferret);
    return {
      id: sha(JSON.stringify([ferret, raisedAt]), 24),
      ferret,
      ...(ferretName === undefined ? {} : { ferretName }),
      why,
      raisedAt,
      phase: 'open' as const,
    };
  };

  /** No flood and no nagging, for every kind of wish: the sentence for the very same open ask again, a refusal, or nothing in its way. */
  const mayStand = (row: FerretAskRow): string | undefined => {
    const wishes = wishesOf(row);
    const wants = (other: FerretAskRow) => (wish: (typeof wishes)[number]) =>
      wishesOf(other).some(each => each.id === wish.id && each.to === wish.to);
    const same = (other: FerretAskRow): boolean =>
      other.wish === 'settings' && row.wish === 'settings'
        ? other.shown === row.shown
        : wishesOf(other).length === wishes.length && wishes.every(wants(other));
    const open = state.asks.filter(other => other.phase !== 'restart');
    const mine = open.find(other => other.ferret === row.ferret);
    if (mine !== undefined)
      return same(mine)
        ? 'You have asked for this already; it waits for the owner. You are told the answer.'
        : refuse(409, `You already wait for an answer about ${about(mine)}: one open ask at a time.`, 'asked_already');
    if (open.some(other => wishes.some(wants(other))))
      refuse(409, 'Another ferret has asked for this already; it waits for the owner.', 'asked_already');
    const now = sources.nowMs();
    const no = state.refused.find(
      other => other.untilMs > now && wishes.some(wish => wish.id === other.id && wish.to === other.to),
    );
    if (no !== undefined)
      refuse(
        409,
        `The owner said no to ${row.wish === 'plugins' ? `turning ${names([no.id])} ${row.to}` : 'a change of this setting'}. No ferret may ask again in the next ${forWords(no.untilMs)}. Go on without it.`,
        'refused_lately',
      );
    if (openCount() >= MAX_OPEN || state.asks.length >= MAX_KEPT)
      refuse(409, 'Too many asks wait for the owner already. Go on without it, or tell your lead.', 'too_many');
    return undefined;
  };

  const put = async (row: FerretAskRow): Promise<void> => {
    await save({ ...state, asks: [...state.asks, row] });
    await raiseItem(row);
    sources.changed(openCount());
    lookSoon();
  };

  const askSettings: FerretAsks['askSettings'] = async (input, ferret) =>
    await inTurn(async () => {
      leadsOnly(ferret);
      const why = plainWhy(input.why);
      const files = await prepareSettings(settings, input.changes);
      const paths = pathsOf(input.changes).join(', ');
      if (files.every(file => file.lines.length === 0)) return `${paths} says so already. Nothing was asked.`;
      const row: SettingsRow = {
        ...common(ferret, why),
        wish: 'settings',
        changes: [...input.changes],
        each: files.flatMap(file => file.lines.map(line => sha(JSON.stringify([file.path, line.key]), 40))),
        shown: shownOf(files),
      };
      const waits = mayStand(row);
      if (waits !== undefined) return waits;
      await put(row);
      return `Asked the owner to change ${paths}. Nothing has changed yet. You are told the answer: go on with what you can do without it, and do not ask again.`;
    });

  const ask: FerretAsks['ask'] = async (input, ferret) =>
    await inTurn(async () => {
      leadsOnly(ferret);
      const asked = [...new Set(input.ids)];
      const why = plainWhy(input.why);
      const { to } = input;
      for (const id of asked) {
        const manifest = manifestOf(id);
        if (manifest === undefined)
          refuse(404, `there is no plugin ${id} (${sources.binary} plugin list shows them)`, 'unknown_plugin');
        else if (manifest.core || !mayAskPlugin(id, to))
          refuse(
            403,
            `${manifest.title} cannot be asked ${to}: only the owner turns it ${to}, in Settings › Plugins.`,
            'not_askable',
          );
      }
      const ids = planOf(asked, to) ?? refuse(400, 'These plugins cannot be switched together.', 'bad_request');
      const along = ids.find(id => !mayAskPlugin(id, to));
      if (along !== undefined)
        refuse(
          403,
          `${names(asked)} takes ${names([along])} along, which only the owner turns ${to}, in Settings › Plugins.`,
          'not_askable',
        );
      const file = await readFile();
      if (file === undefined) refuse(503, 'this daemon has no plugins.yaml to change', 'unavailable');
      if (file?.status.state === 'invalid' || simpleModeOf(file?.text ?? '') === undefined)
        refuse(422, 'plugins.yaml cannot be read as it is, so nothing can be asked; tell the owner', 'config_invalid');
      if (simpleModeOf(file?.text ?? '') === true)
        refuse(409, 'Simple mode is on: only the owner ends it, in Settings › Simple mode.', 'simple_mode');
      if (fileSays(file, ids, to))
        return runsSo(ids, to)
          ? `${names(asked)} ${asked.length === 1 ? 'is' : 'are'} already ${to}. Nothing was asked.`
          : `${names(asked)} ${asked.length === 1 ? 'is' : 'are'} already turned ${to} and wait${asked.length === 1 ? 's' : ''} for the next restart of the machine, which is the owner's. Nothing was asked.`;
      const row: PluginsRow = { ...common(ferret, why), wish: 'plugins', asked, ids: [...ids], to };
      const waits = mayStand(row);
      if (waits !== undefined) return waits;
      await put(row);
      const others = ids.filter(id => !asked.includes(id));
      return `Asked the owner to turn ${names(asked)} ${to}${others.length === 0 ? '' : ` (with ${names(others)})`}. Nothing has changed yet, and it takes a restart of the machine after the yes, which is the owner's too. You are told the answer: go on with what you can do without it, and do not ask again.`;
    });

  const markRow = async (row: FerretAskRow, phase: FerretAskRow['phase']): Promise<void> =>
    await save({ ...state, asks: state.asks.map(other => (other.id === row.id ? { ...other, phase } : other)) });

  /**
   * The yes to settings: ONE passkey, bound to this ask and to the versions of the files it was drawn from, then every file through the owner's
   * writer. All are looked at again before the first is written; a file that moves in the moment between is not written, and what was done is said.
   */
  const allowSettings = async (row: SettingsRow, files: readonly PreparedFile[]): Promise<ApiResponse> => {
    if (files.length === 0 || shownOf(files) !== row.shown)
      return refuse(409, 'These settings changed since this was asked. Nothing was changed.', 'config_conflict');
    const writer: ConfigFilesWriter =
      sources.writer() ?? refuse(503, 'this daemon has no settings to change, so nothing was changed', 'unavailable');
    let opened: ReturnType<NonNullable<Admission['openConfigSetAct']>> | undefined;
    try {
      opened = sources.admission()?.openConfigSetAct?.({
        subject: `ferret-ask:v1:${etagOf(row, { plugins: undefined, settings: files })}`,
        actor: currentActor(),
        standing: currentStanding(),
      });
    } catch {
      opened = undefined;
    }
    if (opened === undefined)
      return refuse(403, 'this daemon could not check what this caller may do, so nothing was changed', 'forbidden');
    if (!opened.allowed) return opened.response;
    const done: string[] = [];
    const wroteEtag = new Map<string, string>();
    /** A project whose file went in but whose Git accounts did not: the file stands changed, the list stands as it was. */
    let listFailed: { readonly file: PreparedFile; readonly sentence: string } | undefined;
    try {
      // Every right is asked before the first write: the settings file's, and for a project's Git accounts the filesystem's too.
      for (const file of files) {
        // The filesystem's configure beside the settings' own: the list a project's ferrets use is written there (and the hook knows no rights).
        const verdict = access.judge(
          file.target,
          'confirm',
          file.outside === undefined ? undefined : { filesystem: true },
        );
        if (!verdict.allowed) return verdict.response;
      }
      if (files.some(file => file.outside !== undefined) && sources.list?.() === undefined)
        return refuse(
          503,
          'Git accounts is off, so a Git account cannot be linked. Nothing was changed.',
          'unavailable',
        );
      await markRow(row, 'writing');
      // The file first, the list (more rights for the project's ferrets) last: nothing more is allowed than the file's part went in.
      for (const file of [...files].sort((a, b) => rankOf(a.path) - rankOf(b.path))) {
        if (file.writes) {
          const wrote = await writer
            .write(file.target, file.text, { ifMatch: file.etag, confirmedLoosening: true, byPerson: true })
            .catch(() => undefined);
          if (wrote?.kind !== 'written') break;
          wroteEtag.set(file.path, wrote.etag);
        }
        if (file.outside !== undefined) {
          const { item, refs, was } = file.outside;
          const result = await (sources.list?.()?.write(item, refs, was) ?? Promise.resolve(undefined)).catch(
            () => undefined,
          );
          if (result?.ok !== true) {
            listFailed = {
              file,
              sentence: plainEnd(safeSentence(result?.sentence ?? 'the Git accounts could not be written just now')),
            };
            break;
          }
        }
        done.push(file.path);
      }
    } finally {
      opened.end();
    }
    if (done.length === 0 && wroteEtag.size === 0) {
      await markRow(row, 'open');
      return refuse(
        409,
        listFailed === undefined
          ? 'The settings could not be written just now. Nothing was changed: look at it again.'
          : `${listFailed.sentence}. Nothing was changed: look at it again.`,
        'config_conflict',
      );
    }
    const left = files.map(file => file.path).filter(path => !done.includes(path) && path !== listFailed?.file.path);
    // A change of Git accounts is not put back by Undo: it goes back only by the person's own hand, and the card says so.
    const kept = files.some(file => file.outside !== undefined)
      ? { says: 'No Undo is offered: a Git account link was part of it, and it goes back only by your own hand.' }
      : await undoing.begin({
          id: row.id,
          wish: 'settings',
          names: done.map(settingsFileTitle),
          ids: [],
          ferret: row.ferret,
          ...(row.ferretName === undefined ? {} : { ferretName: row.ferretName }),
          raisedAt: row.raisedAt,
          files: files
            .filter(file => done.includes(file.path))
            .map(file => ({
              path: file.path,
              existed: !file.isNew,
              before: file.before,
              afterEtag: wroteEtag.get(file.path) ?? '',
            })),
        });
    if (left.length > 0 || listFailed !== undefined) {
      // One yes, two writes, and the second did not go in: each half is said as it stands now.
      const failedList =
        listFailed === undefined
          ? ''
          : ` ${listFailed.file.title}: the settings are changed${listFailed.file.writes ? '' : ' (none was to change)'}, the Git accounts are NOT and stand as they were: ${listFailed.sentence}.`;
      const notChanged = left.length > 0 ? ` Not changed: ${left.join(', ')}, because it moved at that moment.` : '';
      const changedNow = done.length > 0 ? `Changed: ${done.join(', ')}.` : '';
      await leave(
        row,
        `${changedNow}${notChanged}${failedList}`.trim(),
        `The owner allowed your ask, but only a part could be written. ${changedNow}${notChanged}${failedList} Ask again for that part if you still need it.`,
      );
      sources.changed(openCount());
      await tellOwed();
      return refuse(
        409,
        listFailed === undefined
          ? `Only ${done.join(', ')} is changed; ${left.join(', ')} moved at that moment and is as it was.`
          : `${changedNow}${notChanged}${failedList}`.trim(),
        'config_conflict',
      );
    }
    await leave(
      row,
      kept?.says === undefined ? 'Allowed.' : `Allowed. ${kept.says}`,
      `The owner allowed your ask: ${changed(done)} as you asked.`,
      { ends: 'approved' },
    );
    sources.changed(openCount());
    await tellOwed();
    return jsonResponse({ outcome: 'allowed', restartNeeded: false });
  };

  const answer: FerretAsks['answer'] = async body =>
    await inTurn(async () => {
      const found = state.asks.find(each => each.id === body.id);
      // Who may answer is who may change these files: the same judge as Settings, before anything about the ask is said.
      for (const path of found?.wish === 'settings' ? pathsOf(found.changes) : [PLUGINS_FILE]) {
        const target =
          access.resolve(path) ??
          refuse(503, `this daemon has no ${path} to write, so nothing was changed`, 'unavailable');
        // The Git accounts of a project are kept by Git accounts and written by the filesystem's right, not the settings'. A yes that carries them
        // asks that right too, before anything is written; a no, which changes nothing, asks the file's alone.
        const also =
          body.answer === 'yes' && found?.wish === 'settings' && carriesList(found.changes)
            ? { filesystem: true as const }
            : undefined;
        const verdict = access.judge(
          target,
          body.answer === 'yes' && found?.wish === 'plugins' ? 'write' : 'discard',
          also,
        );
        if (!verdict.allowed) return verdict.response;
      }
      const row =
        found ??
        refuse(409, gone.find(each => each.view.id === body.id)?.view.says ?? 'This was decided already.', 'gone');
      const now = await nowOf(row);
      if (body.answer === 'later') {
        if (row.phase !== 'restart') refuse(409, 'This still waits for a yes or a no.', 'bad_request');
        await save({ ...state, asks: state.asks.filter(other => other.id !== row.id) });
        sources.changed(openCount());
        return jsonResponse({ outcome: 'later', restartNeeded: true });
      }
      if (row.phase !== 'open') refuse(409, 'This was decided already.', 'gone');
      if (etagOf(row, now) !== body.etag)
        refuse(
          409,
          `The ${row.wish} changed since you opened this. Nothing was changed: look at it again.`,
          'config_conflict',
        );
      if (body.answer === 'no') {
        await leave(row, 'Refused. Everything stays as it is.', toldNo(row), {
          refused: refusedNow(row),
          ends: 'refused',
        });
        sources.changed(openCount());
        await tellOwed();
        return jsonResponse({ outcome: 'refused', restartNeeded: false });
      }
      if (row.wish === 'settings') return await allowSettings(row, now.settings);
      const file = now.plugins;
      if (file?.status.state === 'held') refuse(409, OTHER_CHANGE_WAITS, 'config_conflict');
      if (simpleModeOf(file?.text ?? '') === true)
        refuse(409, 'Simple mode is on, so this would change nothing. Turn simple mode off first.', 'simple_mode');
      const mark = (phase: FerretAskRow['phase']) => markRow(row, phase);
      await mark('writing');
      let response: ApiResponse;
      try {
        response = await switchTo({
          ids: row.ids,
          to: row.to,
          withDependents: true,
          withNeeds: true,
          asked: { etag: file?.etag ?? '' },
        });
      } catch (error) {
        await mark('open');
        throw error;
      }
      if (response.status !== 200) {
        await mark('open');
        return response;
      }
      const did = JSON.parse(response.body) as PluginSwitchAnswer;
      const allowed = `The owner allowed your ask: ${names(row.asked)} ${row.asked.length === 1 ? 'is' : 'are'} turned ${row.to}`;
      if (did.outcome === 'applied' && did.etag !== undefined)
        await undoing.begin({
          id: row.id,
          wish: 'plugins',
          names: row.ids.map(id => manifestOf(id)?.title ?? id),
          ids: row.ids,
          to: row.to,
          ferret: row.ferret,
          ...(row.ferretName === undefined ? {} : { ferretName: row.ferretName }),
          raisedAt: row.raisedAt,
          files: [
            { path: PLUGINS_FILE, existed: file?.exists === true, before: file?.text ?? '', afterEtag: did.etag },
          ],
        });
      if (did.restartNeeded) {
        await save({
          ...state,
          asks: state.asks.map(other => (other.id === row.id ? { ...other, phase: 'restart' } : other)),
          owed: [
            ...state.owed,
            {
              ferret: row.ferret,
              text: `${allowed}, and it takes hold with the next restart of the machine, which the owner decides. Go on; you are told when it runs.`,
              sendId: `kernel.ferret-ask:${row.id}:end`,
            },
          ].slice(-80),
        });
        await endItem(row, 'approved');
      } else await leave(row, 'Allowed.', `${allowed}.`, { ends: 'approved' });
      sources.changed(openCount());
      await tellOwed();
      return jsonResponse({ outcome: 'allowed', restartNeeded: did.restartNeeded });
    });

  /** Whether this caller may read every file whose lines the ask shows: the same judge as a read of the file in Files. */
  const mayRead = (row: FerretAskRow): boolean =>
    row.wish === 'plugins' ||
    pathsOf(row.changes).every(path => {
      const target = access.resolve(path);
      return target === undefined || access.judge(target, 'read').allowed;
    });

  return {
    ask,
    askSettings,
    answer,
    list: async () =>
      await inTurn(async () => {
        const now = sources.nowMs();
        const rows: FerretAskView[] = [];
        const undoable = await undoing.rows();
        for (const row of state.asks) {
          if (!mayRead(row)) continue;
          const files = await nowOf(row);
          // Nothing to draw: the next look takes it away and says why.
          if (row.wish === 'plugins' || files.settings.some(file => file.lines.length > 0)) {
            const undo = row.phase === 'restart' ? undoable.find(each => each.entry.id === row.id) : undefined;
            rows.push(undo === undefined ? viewOf(row, files) : { ...viewOf(row, files), undo: undo.undo });
          }
        }
        // What was allowed stays on its card for the seconds it can be taken back: the word of it carries the Undo line.
        const word = gone
          .filter(each => now - each.atMs < GONE_LISTED_MS)
          .map(each => {
            const undo = undoable.find(item => item.entry.id === each.view.id);
            return undo === undefined ? each.view : { ...each.view, undo: undo.undo };
          });
        // After a restart of the daemon the earlier word is gone, the seconds still run.
        const bare = undoable
          .filter(
            item => !state.asks.some(row => row.id === item.entry.id) && !word.some(each => each.id === item.entry.id),
          )
          .map(item => undoing.view(item));
        return [...rows, ...word, ...bare];
      }),
    undo: async body => await undoing.press(body),
    start: () => {
      running = true;
      const stopUndo = undoing.start();
      const stop = sources.onFile(path => {
        const moved = (row: FerretAskRow): boolean =>
          row.wish === 'plugins' ? path === PLUGINS_FILE : row.changes.some(change => change.path === path);
        if (state.asks.some(moved)) lookSoon();
      });
      lookSoon();
      return () => {
        running = false;
        stopUndo();
        stop();
        cancelLook?.();
      };
    },
  };
}
