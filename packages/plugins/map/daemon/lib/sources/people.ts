import type { FerretId } from '@ferretry/kernel/contract';
import { type FerretsApi, type FerretSummary, ferretTurnFile } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { MapLine } from '../line.ts';
import { type MapSource, stepOf } from '../source.ts';
import type { MapTimes } from '../words.ts';

/** A helper that said it was done stands on the map this long. */
const ENDED_SHOWN_MS = 24 * 60 * 60 * 1000;

const clockOf = (times: MapTimes, at: number, now: number): string =>
  times.day(at) === times.day(now) ? times.time(at) : `${times.day(at)} ${times.time(at)}`;

/** Whom the ferret may owe a word: one line a sender. A sender that stopped hears nothing any more, so it is owed nothing. */
export const owedSource = (
  conversation: () => Pick<ConversationApi, 'owedReplies'> | undefined,
  ferrets: Pick<FerretsApi, 'get'>,
  times: MapTimes,
): MapSource => ({
  kind: 'OWED',
  async read({ ferret, own, nowMs }) {
    const read = conversation()?.owedReplies;
    if (read === undefined) return undefined;
    const { owed, since } = await read(ferret, own.ended);
    const senders = await Promise.all(owed.map(async each => await ferrets.get(each.from as FerretId)));
    const lines = owed.flatMap((each, at): readonly MapLine[] => {
      const sender = senders[at];
      if (sender === undefined || sender.state === 'stopped') return [];
      const { oldest, letters, wroteAt } = each;
      const when = clockOf(times, Date.parse(oldest.at), nowMs);
      const count =
        wroteAt === undefined
          ? letters === 1
            ? 'since your last word'
            : `${letters} letters since your last word, oldest`
          : `${letters === 1 ? '' : `${letters} letters, oldest `}before your word of ${clockOf(times, Date.parse(wroteAt), nowMs)}`.trim();
      return [
        {
          key: each.from,
          name: sender.name,
          state: [
            `${count}: ${oldest.kind} ${when} "${oldest.words}"`,
            ...(wroteAt === undefined ? [] : [`was that the answer? \`fy map done ${sender.name}\``]),
          ],
        },
      ];
    });
    return {
      kind: 'OWED',
      lines,
      ...(since === undefined
        ? {}
        : { more: `letters before ${clockOf(times, Date.parse(since), nowMs)} were not looked through` }),
    };
  },
});

const endedCleanly = (helper: FerretSummary): boolean => helper.finishedAt !== undefined;

/**
 * The ferret's own helpers: those that run, those that said done within a day, and those that stopped WITHOUT a done, which stay until the lead takes
 * note of it (`fy map done <name>`). Who ended before is a number.
 */
export const helperSource = (ferrets: Pick<FerretsApi, 'list' | 'children'>): MapSource => ({
  kind: 'HELPER',
  async read({ ferret, own, nowMs }) {
    const helpers = await ferrets.list({ parent: ferret });
    const shown = helpers
      .filter(helper => {
        if (helper.state !== 'stopped') return true;
        const noted = own.ended[helper.id];
        if (noted !== undefined && helper.stateAt <= noted) return false;
        return !endedCleanly(helper) || nowMs - Date.parse(helper.stateAt) < ENDED_SHOWN_MS;
      })
      // What runs stands first, then the newest end.
      .toSorted(
        (one, other) =>
          Number(one.state === 'stopped') - Number(other.state === 'stopped') ||
          other.stateAt.localeCompare(one.stateAt),
      );
    const before = ferrets.children(ferret).length - shown.length;
    return {
      kind: 'HELPER',
      lines: shown.map(helper => {
        const step = stepOf(own, helper.id);
        const waits = helper.waiting?.condition ?? helper.waiting?.peerName;
        return {
          key: helper.id,
          id: helper.name,
          name: helper.title ?? '',
          state: [
            helper.state !== 'stopped'
              ? helper.state === 'idle'
                ? 'at rest'
                : 'works'
              : endedCleanly(helper)
                ? 'done'
                : 'stopped WITHOUT saying done',
          ],
          ...(waits === undefined ? {} : { waits }),
          ...(step === undefined ? {} : { next: step }),
          ...(helper.state === 'stopped' ? { ended: true as const } : {}),
          touched: Date.parse(helper.stateAt),
        };
      }),
      ...(before > 0 ? { more: `${before} ended before that` } : {}),
    };
  },
});

/** Where the work came from: a pointer with its day, for a first message can be days old and replaced since. */
export const assignedSource = (ferrets: Pick<FerretsApi, 'get' | 'turns'>, times: MapTimes): MapSource => ({
  kind: 'ASSIGNED',
  async read({ ferret }) {
    const summary = await ferrets.get(ferret);
    const turns = await ferrets.turns?.(ferret);
    const attachments = await turns?.attachmentsFolder?.();
    if (summary === undefined || turns === undefined || attachments === undefined)
      throw new Error('its folder is not known');
    // Its own session folder holds `attachments` and `turns` side by side.
    const folder = attachments.replace(/\/+[^/]*\/*$/u, '');
    const newest = Math.max(1, ...(await turns.list()).map(({ turn }) => turn));
    return {
      kind: 'ASSIGNED',
      lines: [
        {
          name: `first message, ${times.day(Date.parse(summary.createdAt))}`,
          state: [
            `${folder}/${ferretTurnFile(1)}`,
            ...(newest === 1
              ? []
              : [`later messages may have replaced it, newest message: ${folder}/${ferretTurnFile(newest)}`]),
          ],
        },
      ],
    };
  },
});
