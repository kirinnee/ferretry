/** Live recovery of one saved stop. Item words never supply a task, amount, member, or launch request. */
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { MoneyRecovery, MoneyRecoveryRun } from '../../../contract/money-recovery.ts';
import { ferretWho } from '../../../contract/ferret-words.ts';
import {
  MONEY_SETTLED_WAIT,
  moneyDayRecovery,
  moneyLeadEndedSentence,
  moneyStopSentence,
} from '../../../contract/money-words.ts';
import type { MoneyService } from './money-service.ts';
import type { MoneyStore, MoneyStop } from './money-store.ts';
import type { RunStore } from './run-store.ts';
import type { RoundBoard } from './ports.ts';

export function moneyRecovery(input: {
  readonly money: Pick<MoneyService, 'snapshot'>;
  readonly store: MoneyStore;
  readonly runs: RunStore;
  readonly board: Pick<RoundBoard, 'facts' | 'hold'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'rosterComplete'>;
}) {
  /** Who can start the rounds again after Go on: a lead that works, one that has ended, one that is gone, or one that could not be read. */
  const leadOf = async (
    lead: string,
  ): Promise<
    | { readonly kind: 'alive' }
    | { readonly kind: 'ended'; readonly id: string; readonly name: string }
    | { readonly kind: 'gone' }
    | { readonly kind: 'unread' }
  > => {
    try {
      const record = await input.ferrets.get(lead as FerretId);
      // No record is `gone` only in a whole roster: while the roster is still loading (or a record is damaged) it is not known.
      if (record === undefined)
        return (await input.ferrets.rosterComplete?.().catch(() => false)) === true
          ? { kind: 'gone' }
          : { kind: 'unread' };
      return record.state === 'stopped'
        ? { kind: 'ended', id: record.id as string, name: record.name }
        : { kind: 'alive' };
    } catch {
      return { kind: 'unread' };
    }
  };
  /** The owner pressed Go on and the board took it (the task is at work, no stop on it, no newer run): the lead is the one to start the rounds. */
  const goneOn = async (
    run: MoneyStop['runs'][number],
    board: { readonly stage?: string; readonly hold?: unknown; readonly lastReason?: string },
  ): Promise<boolean> =>
    (await input.store.run(run.task, run.generation))?.stopKey == null &&
    board.hold === undefined &&
    board.stage === 'work' &&
    board.lastReason?.startsWith('more rounds') === true;
  const settled = async (run: MoneyStop['runs'][number]): Promise<boolean> => {
    const latest = await input.runs.get(run.task);
    if (latest === undefined || latest.generation !== run.generation) return true;
    const board = await input.board.hold(run.task);
    if (
      board === undefined ||
      ['done', 'dropped', 'superseded', 'built', 'proven', 'failed'].includes(board.stage ?? '')
    )
      return true;
    // Answered only while somebody can start the rounds again: a message from Loops never starts a ferret that has ended, so with the
    // lead ended, gone or unreadable the task still waits on the owner, and the page must not say that nothing does.
    return (await goneOn(run, board)) && (await leadOf(latest.lead)).kind === 'alive';
  };
  return {
    pending: async (key: string): Promise<boolean> => {
      try {
        const stop = await input.store.stopSnapshot(key);
        if (stop === undefined) return false;
        // A stop that could not be read is open while a run still carries its key (a run that cannot be named leaves it open).
        if (stop.damaged === true && stop.carriersUnread === true) return true;
        for (const run of stop.runs) if (!(await settled(run))) return true;
        return false;
      } catch {
        return true;
      } // A failed read never throws away the owner's unfinished second step.
    },
    read: async (key: string): Promise<MoneyRecovery> => {
      const stop = await input.store.stopSnapshot(key);
      if (stop === undefined)
        throw new ApiError(
          404,
          'This money stop is no longer available. Its stored words are still readable.',
          'not-found',
        );
      const members = await input.store.members(null, stop.runs);
      const runs = await Promise.all(
        stop.runs.map(async (run): Promise<MoneyRecoveryRun> => {
          const base = {
            ...run,
            title: run.title ?? 'A task',
            sentence: stop.sentence,
            stoppedAt: stop.at,
            ...(stop.usedUsd === undefined ? {} : { usedUsd: stop.usedUsd }),
            ...(stop.limitUsd === undefined ? {} : { limitUsd: stop.limitUsd }),
            members: [],
          };
          try {
            const [latest, board, facts, saved] = await Promise.all([
              input.runs.get(run.task),
              input.board.hold(run.task),
              input.board.facts(run.task),
              input.store.run(run.task, run.generation),
            ]);
            const names = await Promise.all(
              members
                .filter(member => member.task === run.task && member.generation === run.generation && !member.detached)
                .map(async member => ({
                  id: member.id,
                  name: ferretWho(
                    (await input.ferrets.get(member.id as FerretId).catch(() => undefined))?.name,
                    member.id,
                  ),
                })),
            );
            const named = { ...base, title: board?.title ?? facts?.title ?? base.title, members: names };
            if (await settled(run))
              return {
                ...named,
                state: 'answered',
                sentence: 'This stop is answered. Nothing is waiting on you here.',
              };
            if (latest === undefined || board === undefined || facts === undefined)
              return {
                ...named,
                state: 'unreadable',
                sentence: 'This run could not be read. Its work is kept. Try again.',
              };
            if (await goneOn(run, board)) {
              const waiting = await leadOf(latest.lead);
              return {
                ...named,
                state: 'allowed',
                recovery: 'task',
                sentence:
                  waiting.kind === 'ended'
                    ? moneyLeadEndedSentence(waiting.name)
                    : waiting.kind === 'gone'
                      ? 'The ferret that led this task is gone. Give the task to another ferret.'
                      : 'We could not read whether the ferret that leads this task still runs.',
                ...(waiting.kind === 'ended' ? { lead: { id: waiting.id, name: waiting.name, ended: true } } : {}),
                canChangeTask: false,
              };
            }
            const money = await input.money.snapshot(run.task);
            const state =
              saved?.stopKey === stop.key
                ? ('held' as const)
                : saved?.stopKey == null
                  ? ('allowed' as const)
                  : ('answered' as const);
            const currentHold =
              board.hold?.ask.startsWith(`loops.trip:${run.task}:g${run.generation}:`) === true
                ? { ask: board.hold.ask }
                : undefined;
            const hold =
              currentHold !== undefined && ['stalled', 'parked'].includes(board.stage ?? '') ? currentHold : undefined;
            const continuation =
              board.stage === 'stalled' && currentHold !== undefined
                ? { kind: 'hold' as const, ask: currentHold.ask }
                : board.stage === 'work' && board.hold === undefined && facts.specApproved
                  ? { kind: 'start' as const, request: { lead: latest.lead, ...latest.config } }
                  : undefined;
            let sentence = stop.sentence;
            let recovery: MoneyRecoveryRun['recovery'];
            if (continuation === undefined) {
              recovery = facts.specApproved ? 'task' : 'waiting-spec';
              sentence = !facts.specApproved
                ? 'Waiting for a new spec. When it is approved, press Go on here.'
                : `The task is ${board.stage ?? 'not available'}. Leave it stopped.`;
            } else if (
              money.allowAvailable &&
              (stop.because === 'settings' ||
                stop.because === 'record-unread' ||
                stop.because === 'inner-agents' ||
                stop.because === 'agents-unread')
            ) {
              sentence = money.sentence; // what the stop said to do is done
            } else if (!money.allowAvailable) {
              sentence = money.sentence;
              if (money.stopping === true) recovery = 'stopping';
              else if (money.refusal?.kind === 'unknown' && money.refusal.because === 'earlier-conversation') {
                // A settled floor: nothing to read again. The stopped member's last costs close by themselves, and then Go on appears.
                recovery = 'settled';
                // The stop's own words first (whose figure, why), then when Go on comes.
                sentence = `${stop.sentence} ${MONEY_SETTLED_WAIT}`;
              } else if (money.refusal?.kind === 'unknown') {
                recovery = 'unknown';
                // One place for the words of a stop: the item, the message to the lead and this card say the SAME stored sentence, and only
                // the way on is added here. A ferret that left without a figure is never read again: "Read again" would be a lie.
                const now = money.refusal.because === 'cannot-end' ? 'record-unread' : money.refusal.because;
                // The file is broken, not Usage: the settings sentence names the file and the way on, and no Usage is shown.
                if (now === 'settings') sentence = stop.because === 'settings' ? stop.sentence : money.sentence;
                else if (now === 'inner-agents' || now === 'agents-unread' || now === 'record-unread') {
                  // Usage has nothing to show for it: the sentence says the way on by itself. The stop's own words only while they are still
                  // true: the same reason, and every ferret they name is still in this run. Else the words of now, which name the right one.
                  const named = stop.ferrets ?? [];
                  const inRun = (id: string): boolean =>
                    members.some(
                      member =>
                        member.id === id &&
                        member.task === run.task &&
                        member.generation === run.generation &&
                        !member.detached &&
                        (now === 'record-unread' || member.closed !== true),
                    );
                  if (stop.because === now && named.length > 0 && named.every(inRun)) sentence = stop.sentence;
                } else if (money.refusal.because !== 'left-unread')
                  sentence = `${stop.scope === 'unknown' ? stop.sentence : 'We could not read what this task spent.'} Open Usage to see why, then press Read again.`;
              } else if (money.refusal?.kind === 'later') {
                recovery = money.refusal.scope === undefined ? 'count' : 'day';
                const used = money.refusal.usedUsd;
                const limit = money.refusal.limitUsd;
                if (used !== undefined && limit !== undefined && money.refusal.scope !== undefined)
                  sentence = moneyStopSentence(
                    money.refusal.scope,
                    used,
                    limit,
                    money.refusal.setBy,
                    money.refusal.passes,
                    money.refusal.closed,
                  );
                sentence += ` ${moneyDayRecovery(money.refusal.laterAtMs ?? stop.resetsAtMs, stop.timeZone === '' ? undefined : stop.timeZone)}`;
              } else if (money.refusal?.setBy === 'spec') {
                recovery = 'spec';
                const used = money.refusal.usedUsd ?? stop.usedUsd;
                if (used !== undefined)
                  sentence = moneyStopSentence(
                    money.refusal.scope ?? 'run',
                    used,
                    money.refusal.limitUsd ?? money.amountUsd,
                    'spec',
                    money.refusal.passes,
                    money.refusal.closed,
                  );
              }
            }
            // The lead that holds the task: when it has ENDED, Loops' own message to it is never delivered (a message from Loops never
            // starts a stopped ferret), so the card must say who to write to instead of promising that "the lead starts the rounds again".
            const leadRecord = await input.ferrets.get(latest.lead as FerretId).catch(() => undefined);
            const lead =
              leadRecord === undefined
                ? undefined
                : { id: leadRecord.id as string, name: leadRecord.name, ended: leadRecord.state === 'stopped' };
            return {
              ...named,
              ...(lead === undefined ? {} : { lead }),
              ...(recovery === 'count' ? { usedUsd: undefined, limitUsd: undefined } : {}),
              state,
              sentence,
              money,
              ...(recovery === undefined ? {} : { recovery }),
              ...(money.refusal?.usedUsd === undefined ? {} : { usedUsd: money.refusal.usedUsd }),
              ...(money.refusal?.limitUsd === undefined ? {} : { limitUsd: money.refusal.limitUsd }),
              ...(continuation === undefined ? {} : { continuation }),
              ...(hold === undefined ? {} : { hold }),
              canChangeTask: board.stage === 'work' || hold !== undefined,
            };
          } catch {
            return {
              ...base,
              state: 'unreadable',
              sentence: 'This run could not be read. Its work is kept. Try again.',
            };
          }
        }),
      );
      return {
        key: stop.key,
        scope: stop.scope,
        sentence: stop.sentence,
        resetsAtMs: stop.resetsAtMs,
        timeZone: stop.timeZone,
        ...(stop.setBy === undefined ? {} : { setBy: stop.setBy }),
        runs,
      };
    },
  };
}
