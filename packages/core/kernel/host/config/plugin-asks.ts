/**
 * A FERRET ASKS FOR A PLUGIN, A PERSON DECIDES (docs/config-files.md "A ferret asks for a plugin").
 *
 * - THE ASK STANDS BESIDE THE FILES. `plugins.yaml` is not touched before the yes, so a waiting ask never stands in the way of the person's
 *   own switches (a held edit would), and an ask to turn something OFF waits too (a held edit of that kind would not).
 * - WHAT IS SHOWN IS WHAT IS DONE. The plugins are fixed when the ask is made, with everything that comes along; the card's etag names them
 *   AND the version of the file. A yes with another etag changes nothing.
 * - THE YES IS THE SETTINGS SWITCH (`pluginSwitcher`): the same judge, writer and log line; a passkey each time, off too.
 * - WHO: the ferret comes from its session credential. One open ask per ferret, {@link MAX_OPEN} on the machine, and after a no nobody's
 *   ferret may ask for the same for a day. The person's own switch in Settings is never touched by any of this.
 * - AN ASK LEAVES BY ITSELF when the person made the change by hand, when its ferret has ended or is gone, and when it no longer means what
 *   was shown (another plugin would now come along). The card says why, and a ferret that is still there is told.
 * - A RESTART is the person's press; nothing here restarts anything. An allowed ask stays as a card until the plugins run or it is put off.
 */
import { createHash } from 'node:crypto';
import type { AgentControlReader } from '../../contract/bound.ts';
import { ApiError, type ApiResponse, jsonResponse } from '../../contract/http.ts';
import type { FerretId } from '../../contract/ids.ts';
import {
  mayAskPlugin,
  PLUGIN_ASK_KEY_PREFIX,
  PLUGIN_ASK_WHY_MAX,
  type PluginAskAnswerBodySchema,
  type PluginAskInput,
  type PluginAskView,
  pluginBrings,
} from '../../contract/plugin-ask.ts';
import {
  buildPluginGraph,
  planSwitch,
  type PluginSwitchAnswer,
  simpleModeOf,
  switchedPluginsText,
} from '../../contract/plugin-switch.ts';
import type { ConfigFileRead, Log } from '../../contract/ports.ts';
import type { z } from 'zod';
import type { HeldRequestAsks, HeldRequestInput } from './held-requests.ts';
import { HIDDEN_SENTENCE, safeSentence } from './held-requests.ts';
import { NO_PLUGIN_ASKS, type PluginAskRow, type PluginAsksState, type PluginAsksStore } from './plugin-asks-state.ts';
import {
  OTHER_CHANGE_WAITS,
  PLUGINS_FILE,
  type PluginSwitchSources,
  pluginSwitcher,
  type SwitchableManifest,
  titleList,
} from './plugin-switch-route.ts';
import { configAccess } from './routes.ts';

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
/** How long an ask that left by itself is still listed, so the card that shows it can say why. */
const GONE_LISTED_MS = 10 * 60_000;
const MAX_GONE = 40;

type AnswerBody = z.infer<typeof PluginAskAnswerBodySchema>;

export interface PluginAsksSources extends PluginSwitchSources {
  store: PluginAsksStore;
  /** Asks as bound now; absent while it is not serving: the card still stands in the app, only no item is made. */
  asks(): HeldRequestAsks | undefined;
  /** Who a ferret is and whether it is still there. */
  ferrets(): Pick<AgentControlReader, 'callsignOf' | 'standingOf'> | undefined;
  nowMs(): number;
  after(ms: number, fn: () => void): () => void;
  /** The asks moved: every open app reads them again. */
  changed(open: number): void;
  onPluginsFile(listener: () => void): () => void;
  readonly log: Log;
}

export interface PluginAsks {
  /** The ferret the credential named asks. Answers the sentence it is told; a refusal is thrown with its reason. */
  ask(input: PluginAskInput, ferret: FerretId): Promise<string>;
  list(): Promise<readonly PluginAskView[]>;
  /** A person's answer (Gate judges the caller for `plugins.yaml`, as Settings › Plugins is judged). */
  answer(body: AnswerBody): Promise<ApiResponse>;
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
  if (line === HIDDEN_SENTENCE)
    throw new ApiError(
      400,
      'The reason holds something that looks like a key or a password. Say it without.',
      'bad_request',
    );
  if (/:\/\/|\bwww\.|\]\(/iu.test(line)) throw new ApiError(400, 'Say why without a link.', 'bad_request');
  if (line.length > PLUGIN_ASK_WHY_MAX)
    throw new ApiError(
      400,
      `The reason is ${String(line.length)} characters; at most ${String(PLUGIN_ASK_WHY_MAX)}. Say it shorter.`,
      'bad_request',
    );
  return line;
}

const sha = (text: string, length: number): string => createHash('sha256').update(text).digest('hex').slice(0, length);

export function pluginAsks(sources: PluginAsksSources): PluginAsks {
  const access = configAccess(sources);
  const switchTo = pluginSwitcher(sources);
  let state: PluginAsksState = NO_PLUGIN_ASKS;
  let loaded = false;
  let running = false;
  let cancelLook: (() => void) | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  /** Asks that left, kept in memory only: what became of them, for a card that is still on a screen. */
  const gone: { readonly view: PluginAskView; readonly atMs: number }[] = [];
  /** Ferrets that were not there at one look: only one still away a while later loses its ask (a restart comes back in between). */
  const missing = new Map<string, number>();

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

  const save = async (next: PluginAsksState): Promise<void> => {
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

  const etagOf = (row: PluginAskRow, fileEtag: string): string =>
    sha(JSON.stringify([row.id, row.phase, row.to, row.asked, row.ids, row.why, fileEtag]), 32);

  const viewOf = (row: PluginAskRow, fileEtag: string): PluginAskView => {
    const graph = buildPluginGraph(sources.manifests());
    return {
      id: row.id,
      etag: etagOf(row, fileEtag),
      phase: row.phase === 'restart' ? 'restart' : 'open',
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
      why: row.why,
      ferret: row.ferret,
      ...(row.ferretName === undefined ? {} : { ferretName: row.ferretName }),
      raisedAt: row.raisedAt,
      ...(row.item === undefined ? {} : { ask: row.item }),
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

  /** Sends every word still owed; one that does not go stays owed for the next look. A ferret that has ended is told nothing (a word would start it again). */
  const tellOwed = async (): Promise<void> => {
    const left: PluginAsksState['owed'] = [];
    for (const word of state.owed) {
      const stands = sources.ferrets()?.standingOf?.(word.ferret as FerretId);
      if (stands === 'ended' || stands === 'gone') continue;
      try {
        const asks = sources.asks();
        if (asks?.tell === undefined) left.push(word);
        else await asks.tell(word.ferret, word.text, word.sendId);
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
    row: PluginAskRow,
    says: string,
    told: string | undefined,
    more: Partial<Pick<PluginAsksState, 'refused'>> = {},
  ): Promise<void> => {
    const word =
      told === undefined
        ? []
        : [
            {
              ferret: row.ferret,
              text: told,
              sendId: `kernel.plugin-ask:${row.id}:${row.phase === 'restart' ? 'runs' : 'end'}`,
            },
          ];
    await save({
      ...state,
      ...more,
      asks: state.asks.filter(other => other.id !== row.id),
      owed: [...state.owed, ...word].slice(-80),
    });
    gone.unshift({ view: { ...viewOf(row, ''), phase: 'gone', says }, atMs: sources.nowMs() });
    gone.splice(MAX_GONE);
    await endItem(row, 'cleared');
  };

  const endItem = async (row: PluginAskRow, reason: 'resolved' | 'cleared'): Promise<void> => {
    if (row.item === undefined) return;
    try {
      await asksNow()?.endRequest(row.item, reason, { requestId: `kernel.plugin-ask.end:${row.id}` });
    } catch {
      sources.log.warn('the item of a plugin ask could not be ended');
    }
  };

  const itemOf = (row: PluginAskRow): HeldRequestInput => {
    const title = `Turn ${row.to} ${names(row.asked)}?`;
    const more = row.ids.length - row.asked.length;
    return {
      title: title.length <= 60 ? title : `Turn ${row.to} ${String(row.asked.length)} plugins?`,
      premise: `A ferret asks for it.${more === 0 ? '' : ` ${String(more)} more ${more === 1 ? 'goes' : 'go'} with it.`}\nNothing changes until you allow it.`,
      // The ferret's own words are NOT here: an item's text is drawn with links and marks, the request draws them as plain text.
      context: `Turns ${row.to}: ${names(row.ids)}.\n\nThe request shows what it changes and why the ferret asks. Allow and No act only there; answering this item anywhere else changes nothing.`,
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
        problemKey: `${PLUGIN_ASK_KEY_PREFIX}${row.id}`,
        yes: ['allow'],
        unlocks: 'Makes the change to the plugins.',
      },
      raiseKey: `${PLUGIN_ASK_KEY_PREFIX}${row.id}`,
    };
  };

  /** Makes the item of an ask that has none yet. The same raise twice is one item (its key is the ask's). */
  const raiseItem = async (row: PluginAskRow): Promise<void> => {
    const asks = asksNow();
    if (asks === undefined || row.item !== undefined || row.phase !== 'open') return;
    try {
      const raised = await asks.raiseRequest(itemOf(row), { requestId: `kernel.plugin-ask.raise:${row.id}` });
      await save({
        ...state,
        asks: state.asks.map(other => (other.id === row.id ? { ...other, item: raised.id } : other)),
      });
    } catch {
      sources.log.warn('a plugin ask could not be raised as an item');
    }
  };

  /** Whether the person put the ask's item away in the agenda: that is a no. */
  const putAway = async (row: PluginAskRow): Promise<boolean> => {
    if (row.item === undefined) return false;
    try {
      const found = await sources
        .asks()
        ?.find({ key: `${PLUGIN_ASK_KEY_PREFIX}${row.id}`, state: ['dismissed', 'archived'], limit: 1 });
      return (found?.rows.length ?? 0) > 0;
    } catch {
      return false;
    }
  };

  const refusedNow = (row: PluginAskRow): PluginAsksState['refused'] => {
    const now = sources.nowMs();
    const kept = state.refused.filter(
      other => other.untilMs > now && !(other.to === row.to && row.asked.includes(other.id)),
    );
    return [...kept, ...row.asked.map(id => ({ id, to: row.to, untilMs: now + REFUSED_FOR_MS }))].slice(-400);
  };
  const untilWords = (untilMs: number): string =>
    `${new Date(untilMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const toldNo = (row: PluginAskRow): string =>
    `The owner said no to your ask: ${names(row.asked)} stays ${row.to === 'on' ? 'off' : 'on'}. Go on without it; do not ask again before ${untilWords(sources.nowMs() + REFUSED_FOR_MS)}.`;
  const runsWords = (row: PluginAskRow): string =>
    `${names(row.asked)} ${row.asked.length === 1 ? 'is' : 'are'} ${row.to} now, as you asked.`;

  /** Looks at every ask: what the file and the daemon say now, and whether its ferret is still there. */
  const look = async (): Promise<void> => {
    const before = JSON.stringify(state.asks);
    const file = await readFile();
    for (const row of [...state.asks]) {
      if (row.phase === 'restart') {
        if (runsSo(row.ids, row.to)) await leave(row, 'It is done.', runsWords(row));
        // Switched back before any restart: there is nothing left to start.
        else if (file?.status.state !== 'invalid' && !fileSays(file, row.ids, row.to))
          await leave(row, 'It was changed back.', undefined);
        continue;
      }
      if (row.phase === 'writing') {
        // The daemon died between the yes and the end of the write: the file says whether the yes happened.
        const done = fileSays(file, row.ids, row.to);
        const next: PluginAskRow = { ...row, phase: done ? 'restart' : 'open' };
        await save({ ...state, asks: state.asks.map(other => (other.id === row.id ? next : other)) });
        if (done) await endItem(next, 'resolved');
        continue;
      }
      if (fileSays(file, row.ids, row.to)) {
        await leave(
          row,
          'This change was already made.',
          `The owner made the change you asked for: ${names(row.asked)} ${row.asked.length === 1 ? 'is' : 'are'} turned ${row.to}${runsSo(row.ids, row.to) ? '' : ' with the next restart of the machine'}.`,
        );
        continue;
      }
      const now = planOf(row.asked, row.to);
      if (now === undefined || now.length !== row.ids.length || now.some(id => !row.ids.includes(id))) {
        await leave(
          row,
          'The plugins changed since, so this ask no longer fits. Nothing was changed.',
          `Your ask about ${names(row.asked)} no longer fits (the plugins changed since), so it was taken back and nothing was changed. Ask anew if you still need it.`,
        );
        continue;
      }
      const stands = sources.ferrets()?.standingOf?.(row.ferret as FerretId);
      if (stands === 'ended' || stands === 'gone') {
        const since = missing.get(row.id);
        if (since !== undefined && sources.nowMs() - since >= AWAY_MS) {
          missing.delete(row.id);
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

  const lookSoon = (): void => {
    if (!running) return;
    void inTurn(look)
      .catch(() => sources.log.warn('the plugin asks could not be looked at'))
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

  const ask: PluginAsks['ask'] = async (input, ferret) =>
    await inTurn(async () => {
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
      const same = (row: PluginAskRow): boolean =>
        row.to === to && row.asked.length === asked.length && asked.every(id => row.asked.includes(id));
      const mine = state.asks.find(row => row.ferret === ferret && row.phase !== 'restart');
      if (mine !== undefined)
        return same(mine)
          ? 'You have asked for this already; it waits for the owner. You are told the answer.'
          : refuse(
              409,
              `You already wait for an answer about ${names(mine.asked)}: one open ask at a time.`,
              'asked_already',
            );
      if (state.asks.some(row => row.phase !== 'restart' && row.to === to && asked.some(id => row.asked.includes(id))))
        refuse(409, `Another ferret has asked for this already; it waits for the owner.`, 'asked_already');
      const now = sources.nowMs();
      const no = state.refused.find(row => row.untilMs > now && row.to === to && asked.includes(row.id));
      if (no !== undefined)
        refuse(
          409,
          `The owner said no to turning ${names([no.id])} ${to}. No ferret may ask again before ${untilWords(no.untilMs)}. Go on without it.`,
          'refused_lately',
        );
      if (openCount() >= MAX_OPEN || state.asks.length >= MAX_KEPT)
        refuse(409, 'Too many asks wait for the owner already. Go on without it, or tell your lead.', 'too_many');
      const raisedAt = new Date(now).toISOString();
      const ferretName = sources.ferrets()?.callsignOf?.(ferret);
      const row: PluginAskRow = {
        id: sha(JSON.stringify([ferret, raisedAt, to, asked]), 24),
        ferret,
        ...(ferretName === undefined ? {} : { ferretName }),
        asked,
        ids: [...ids],
        to,
        why,
        raisedAt,
        phase: 'open',
      };
      await save({ ...state, asks: [...state.asks, row] });
      await raiseItem(row);
      sources.changed(openCount());
      lookSoon();
      const others = ids.filter(id => !asked.includes(id));
      return `Asked the owner to turn ${names(asked)} ${to}${others.length === 0 ? '' : ` (with ${names(others)})`}. Nothing has changed yet, and it takes a restart of the machine after the yes, which is the owner's too. You are told the answer: go on with what you can do without it, and do not ask again.`;
    });

  const answer: PluginAsks['answer'] = async body =>
    await inTurn(async () => {
      const target =
        access.resolve(PLUGINS_FILE) ??
        refuse(503, 'this daemon has no plugins.yaml to write, so nothing was changed', 'unavailable');
      // Who may answer is who may change this file: the same judge as Settings, before anything about the ask is said.
      const verdict = access.judge(target, body.answer === 'yes' ? 'write' : 'discard');
      if (!verdict.allowed) return verdict.response;
      const row =
        state.asks.find(each => each.id === body.id) ??
        refuse(409, gone.find(each => each.view.id === body.id)?.view.says ?? 'This was decided already.', 'gone');
      const file = await readFile();
      if (body.answer === 'later') {
        if (row.phase !== 'restart') refuse(409, 'This still waits for a yes or a no.', 'bad_request');
        await save({ ...state, asks: state.asks.filter(other => other.id !== row.id) });
        sources.changed(openCount());
        return jsonResponse({ outcome: 'later', restartNeeded: true });
      }
      if (row.phase !== 'open') refuse(409, 'This was decided already.', 'gone');
      if (etagOf(row, file?.etag ?? '') !== body.etag)
        refuse(
          409,
          'The plugins changed since you opened this. Nothing was changed: look at it again.',
          'config_conflict',
        );
      if (body.answer === 'no') {
        await leave(row, 'Refused. Everything stays as it is.', toldNo(row), { refused: refusedNow(row) });
        sources.changed(openCount());
        await tellOwed();
        return jsonResponse({ outcome: 'refused', restartNeeded: false });
      }
      if (file?.status.state === 'held') refuse(409, OTHER_CHANGE_WAITS, 'config_conflict');
      if (simpleModeOf(file?.text ?? '') === true)
        refuse(409, 'Simple mode is on, so this would change nothing. Turn simple mode off first.', 'simple_mode');
      const mark = async (phase: PluginAskRow['phase']): Promise<void> =>
        await save({ ...state, asks: state.asks.map(other => (other.id === row.id ? { ...other, phase } : other)) });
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
      if (did.restartNeeded) {
        await save({
          ...state,
          asks: state.asks.map(other => (other.id === row.id ? { ...other, phase: 'restart' } : other)),
          owed: [
            ...state.owed,
            {
              ferret: row.ferret,
              text: `${allowed}, and it takes hold with the next restart of the machine, which the owner decides. Go on; you are told when it runs.`,
              sendId: `kernel.plugin-ask:${row.id}:end`,
            },
          ].slice(-80),
        });
        await endItem(row, 'resolved');
      } else await leave(row, 'Allowed.', `${allowed}.`);
      sources.changed(openCount());
      await tellOwed();
      return jsonResponse({ outcome: 'allowed', restartNeeded: did.restartNeeded });
    });

  return {
    ask,
    answer,
    list: async () =>
      await inTurn(async () => {
        const file = await readFile();
        const now = sources.nowMs();
        return [
          ...state.asks.map(row => viewOf(row, file?.etag ?? '')),
          ...gone.filter(each => now - each.atMs < GONE_LISTED_MS).map(each => each.view),
        ];
      }),
    start: () => {
      running = true;
      const stop = sources.onPluginsFile(lookSoon);
      lookSoon();
      return () => {
        running = false;
        stop();
        cancelLook?.();
      };
    },
  };
}
