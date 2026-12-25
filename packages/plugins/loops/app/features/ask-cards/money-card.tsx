/** Money recovery belongs on the stop itself. Results and typed words live above every reread. */
import { Button, useNow } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useRef, useState } from 'react';
import type { MoneyRecovery, MoneyRecoveryRun } from '../../../contract/money-recovery.ts';
import { MoneyRecoverySchema } from '../../../contract/money-recovery.ts';
import {
  specMoneySteps,
  moneyScopeLabel,
  moneyDayRecovery,
  moneyStopSentence,
  moneyLeadEndedSentence,
  MONEY_CHANGE_USUAL,
} from '../../../contract/money-words.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import { knownNotSent, refusalWords } from '../../lib/ask-words.ts';
import { holdRequest, MAX_HOLD_WORDS } from '../../lib/hold-request.ts';
import { continueMoneyRun, moneyPress, type MoneyPress } from '../../lib/money-recovery.ts';
import { leaveMoneyStopped, moneySnoozeAt } from '../../lib/money-snooze.ts';
import { TaskLink } from '../../views/task-link.tsx';
import './ask-cards.css';

type Client = Pick<PluginClient, 'call'>;
interface Outcome {
  readonly kind: 'allowed' | 'half' | 'refused' | 'unknown' | 'done';
  readonly words: string;
}
interface Kept {
  readonly words: string;
  readonly outcome?: Outcome;
  readonly confirming?: boolean;
  readonly busy?: boolean;
  readonly retryCertain?: boolean;
}
const EMPTY: Kept = { words: '' };
/** What an uncertain continuation says was sent (the first words, or none) and what the later words were that were not. */
const sentWords = (sent: string, notSent: string): string => {
  const first = sent.trim();
  const later = notSent.trim();
  return `${first === '' ? 'Sent without words.' : `Sent with your first words: ${first}.`}${later === '' ? '' : ` Not sent: ${later}.`}`;
};
const result = (outcome: Outcome | undefined) =>
  outcome === undefined ? null : (
    <p
      className={
        outcome.kind === 'refused' || outcome.kind === 'unknown' || outcome.kind === 'half'
          ? 'fy-ask-card__refused'
          : 'fy-ask-card__line'
      }
      data-money-outcome={outcome.kind}
      role={outcome.kind === 'done' || outcome.kind === 'allowed' ? 'status' : 'alert'}
    >
      {outcome.words}
    </p>
  );
const taskChoice = async (
  client: Client,
  run: MoneyRecoveryRun,
  choice: 'new-spec' | 'drop',
  words: string,
  id: string,
) => {
  const headers = { 'x-fy-request-id': id };
  if (run.hold !== undefined)
    return await client.call('POST /v1/board/tasks/:taskId/hold', {
      params: { taskId: run.task },
      body: holdRequest(run.hold.ask, choice, words),
      headers,
    });
  if (choice === 'new-spec')
    return await client.call('POST /v1/board/tasks/:taskId/supersede', {
      params: { taskId: run.task },
      body: { words: words.trim() || 'Write a new spec after this money stop.' },
      headers,
    });
  return await client.call('POST /v1/board/tasks/:taskId', {
    params: { taskId: run.task },
    body: { action: 'drop', reason: words.trim() || 'Drop this task after its money stop.' },
    headers,
  });
};

export function MoneyCard({
  client,
  stopKey,
  stored = {},
}: {
  readonly client: Client;
  readonly stopKey: string;
  readonly stored?: { readonly ask?: string; readonly why?: string; readonly context?: string };
}): ReactNode {
  const { state, reload } = useLiveRead(
    async () =>
      MoneyRecoverySchema.parse(
        await client.call('GET /v1/rounds/money-stops/:key', { params: { key: stopKey }, quiet: true }),
      ),
    [client, stopKey],
  );
  const [kept, setKept] = useState<Record<string, Kept>>({});
  const busy = useRef(new Set<string>());
  const presses = useRef(new Map<string, MoneyPress>());
  const lastRead = useRef<MoneyRecovery | undefined>(undefined);
  if (state.kind === 'ready') lastRead.current = state.value;
  const snoozing = useRef(false);
  const snoozePress = useRef<{ id: string; until: number } | undefined>(undefined);
  const [leaving, setLeaving] = useState(false);
  const [left, setLeft] = useState(false);
  const [leaveError, setLeaveError] = useState<string | undefined>(undefined);
  const now = useNow();
  const update = (task: string, part: Partial<Kept>) =>
    setKept(before => ({ ...before, [task]: { ...(before[task] ?? EMPTY), ...part } }));

  const choose = async (
    run: MoneyRecoveryRun,
    choice: 'continue' | 'new-spec' | 'drop' | 'detach',
    member?: string,
  ) => {
    if (busy.current.has(run.task) || snoozing.current) return;
    const held = kept[run.task] ?? EMPTY;
    if (choice === 'drop' && !held.confirming) {
      update(run.task, { confirming: true });
      return;
    }
    busy.current.add(run.task);
    update(run.task, { busy: true, confirming: false, outcome: undefined });
    let press = presses.current.get(run.task);
    try {
      if (choice === 'continue') {
        // A certain refusal saved no continuation. Edited words are a new act; an uncertain arrival keeps the exact old body/id.
        if (
          press !== undefined &&
          held.retryCertain &&
          (JSON.stringify(press.continuation) !== JSON.stringify(run.continuation) ||
            (press.continuation.kind === 'hold' && press.words.trim() !== held.words.trim()))
        ) {
          press = { ...moneyPress(run, held.words), allowed: true };
          presses.current.set(run.task, press);
        }
        if (press === undefined) {
          press = moneyPress(run, held.words);
          presses.current.set(run.task, press);
        }
        if (run.state === 'allowed') press.allowed = true;
        const next = await continueMoneyRun(client, press, () =>
          update(run.task, { outcome: { kind: 'allowed', words: 'The money is allowed. Sending the next step…' } }),
        );
        update(run.task, {
          outcome: {
            kind: 'done',
            words:
              press.continuation.kind === 'hold' && press.words.trim() !== held.words.trim()
                ? sentWords(press.words, held.words)
                : next === 'started'
                  ? 'Sent. The rounds go on.'
                  : run.lead?.ended === true
                    ? `Sent. ${moneyLeadEndedSentence(run.lead.name)}`
                    : 'Sent. The lead starts the rounds again.',
          },
        });
      } else if (choice === 'detach') {
        if (run.money === undefined || member === undefined)
          throw new Error('Read this ferret’s current money choice again.');
        await client.call('POST /v1/rounds/:task/money/detach', {
          params: { task: run.task },
          body: {
            generation: run.money.generation,
            version: run.money.version,
            amountUsd: run.money.amountUsd,
            ferret: member,
          },
          headers: { 'x-fy-request-id': `${crypto.randomUUID()}:detach` },
        });
        update(run.task, {
          outcome: { kind: 'allowed', words: 'The ferret keeps its work and is no longer under this limit.' },
        });
      } else {
        await taskChoice(client, run, choice, held.words, crypto.randomUUID());
        update(run.task, {
          outcome: {
            kind: choice === 'drop' ? 'done' : 'allowed',
            words:
              choice === 'drop'
                ? 'The task is dropped.'
                : 'Asked for a new spec. When it is approved, come back here and press Go on.',
          },
        });
      }
    } catch (failure) {
      const why = refusalWords(failure);
      const reason = failure instanceof Error && failure.message.trim() !== '' ? failure.message.trim() : why;
      const allowed = choice === 'continue' && press?.allowed;
      if (choice === 'continue' && !allowed && knownNotSent(failure)) presses.current.delete(run.task);
      update(run.task, {
        retryCertain: allowed === true && knownNotSent(failure),
        outcome: {
          kind: allowed ? 'half' : knownNotSent(failure) ? 'refused' : 'unknown',
          words: allowed
            ? knownNotSent(failure)
              ? `The money is allowed, but the rounds did not start: ${reason}`
              : `The money is allowed. We do not know if the next step arrived.${press?.words.trim() ? ` Words sent: ${press.words.trim()}` : ''} ${reason}`
            : `${knownNotSent(failure) ? 'Not sent.' : 'We do not know if this arrived.'} ${why}`,
        },
      });
    } finally {
      busy.current.delete(run.task);
      update(run.task, { busy: false });
      reload();
    }
  };

  const until =
    snoozePress.current?.until ??
    moneySnoozeAt(now, lastRead.current?.scope.endsWith('-day') ? lastRead.current.resetsAtMs : undefined);
  const comesBack = `${new Date(until).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, 9:00 AM`;
  const leave = async () => {
    if (stored.ask === undefined || snoozing.current || busy.current.size > 0) return;
    snoozing.current = true;
    setLeaving(true);
    setLeaveError(undefined);
    const press = snoozePress.current ?? { id: crypto.randomUUID(), until };
    snoozePress.current = press;
    try {
      await leaveMoneyStopped(client, stored.ask, press.until, press.id);
      setLeft(true);
    } catch (failure) {
      if (knownNotSent(failure)) snoozePress.current = undefined;
      setLeaveError(
        `${knownNotSent(failure) ? 'Not put away.' : 'We do not know if this was put away.'} ${refusalWords(failure)}`,
      );
    } finally {
      snoozing.current = false;
      setLeaving(false);
    }
  };
  const remaining = lastRead.current?.runs.filter(
    run => run.state !== 'answered' && kept[run.task]?.outcome?.kind !== 'done',
  );
  const hideFooter = remaining?.length === 0 || Object.values(kept).some(value => value.confirming || value.busy);
  const footer =
    stored.ask === undefined || hideFooter ? null : (
      <footer className="fy-money-card__leave">
        {leaveError === undefined ? null : (
          <p className="fy-ask-card__refused" role="alert">
            {leaveError}
          </p>
        )}
        <Button
          data-money-leave=""
          type="button"
          variant="quiet"
          busy={leaving}
          busyLabel="Putting away…"
          disabled={leaving || Object.values(kept).some(value => value.busy)}
          onClick={() => void leave()}
        >
          {remaining !== undefined && remaining.length > 1
            ? `Leave all ${remaining.length} stopped`
            : 'Leave it stopped'}
        </Button>
        <p className="fy-ask-card__line">Nothing starts. This comes back {comesBack}.</p>
      </footer>
    );
  if (left)
    return (
      <section className="kt-panel fy-ask-card fy-money-card" data-ask-card="money">
        <p role="status">
          Nothing started. The loops stay stopped. This comes back {comesBack}; open this item then to go on.
        </p>
      </section>
    );

  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="money" role="status">
        Reading the money stop…
      </p>
    );
  if (state.kind === 'failed')
    return (
      <section
        className="kt-panel fy-ask-card"
        data-ask-card="money"
        data-money-state="unreadable"
        aria-label="Money stop"
      >
        {Object.entries({ why: stored.why, context: stored.context }).map(([field, words]) =>
          typeof words === 'string' && words !== '' ? (
            <p className="fy-ask-card__line fy-money-card__stored" key={field}>
              {words}
            </p>
          ) : null,
        )}
        {Object.entries(kept).map(([task, value]) => (
          <div key={task}>
            {result(value.outcome)}
            {value.words === '' ? null : (
              <p className="fy-ask-card__line">
                Your words for {task}: {value.words}
              </p>
            )}
          </div>
        ))}
        <p className="fy-ask-card__refused" role="alert">
          {state.why}
        </p>
        <Button data-money-reread="" onClick={reload} type="button" variant="secondary">
          Read again
        </Button>
        {footer}
      </section>
    );
  return (
    <MoneyBody
      client={client}
      value={state.value}
      kept={kept}
      update={update}
      choose={choose}
      reload={reload}
      leaving={leaving}
      footer={footer}
    />
  );
}

function MoneyBody({
  client,
  value,
  kept,
  update,
  choose,
  reload,
  leaving,
  footer,
}: {
  readonly client: Client;
  readonly value: MoneyRecovery;
  readonly kept: Readonly<Record<string, Kept>>;
  readonly update: (task: string, part: Partial<Kept>) => void;
  readonly choose: (
    run: MoneyRecoveryRun,
    choice: 'continue' | 'new-spec' | 'drop' | 'detach',
    member?: string,
  ) => Promise<void>;
  readonly reload: () => void;
  readonly leaving: boolean;
  readonly footer: ReactNode;
}): ReactNode {
  const unfinished = value.runs.filter(run => run.state !== 'answered' && kept[run.task]?.outcome?.kind !== 'done');
  const confirming = Object.values(kept).some(held => held.confirming);
  const meanings = new Set<string>();
  return (
    <section className="kt-panel fy-ask-card fy-money-card" data-ask-card="money" aria-label="Money stop">
      {value.runs.length === 0 ? <p className="fy-ask-card__line">Nothing is waiting on you here.</p> : null}
      {value.runs.map(run => {
        const held = kept[run.task] ?? EMPTY;
        const done = run.state === 'answered' || held.outcome?.kind === 'done';
        const money = run.money;
        const go =
          !done &&
          run.continuation !== undefined &&
          run.money?.allowAvailable === true &&
          run.money.leftUsd !== undefined;
        const half = held.outcome?.kind === 'half' || run.state === 'allowed';
        const change = !done && (run.hold !== undefined || run.canChangeTask === true);
        const spec = run.recovery === 'spec';
        const unreadable =
          run.state === 'unreadable' ||
          run.recovery === 'unknown' ||
          run.recovery === 'stopping' ||
          value.scope === 'unknown' ||
          held.outcome?.kind === 'unknown' ||
          (held.outcome?.kind === 'half' && !held.retryCertain);
        const note = !done && (spec || run.continuation?.kind === 'hold');
        const disabled = held.busy || leaving;
        const scope = run.money?.refusal?.scope ?? value.scope;
        if (go)
          meanings.add(
            `${half ? 'Start the rounds again' : 'Go on'}: ${run.continuation?.kind === 'hold' ? (run.lead?.ended === true ? moneyLeadEndedSentence(run.lead.name) : 'the lead starts the rounds again.') : 'the rounds start again.'}`,
          );
        if (change) {
          meanings.add('New spec: the task waits until a new spec is approved.');
          meanings.add('Drop it: closes the task for good. Asks once more.');
        }
        if (held.confirming)
          return (
            <section className="fy-money-card__run" data-money-run={run.task} key={`${run.task}:${run.generation}`}>
              <div className="fy-ask-card__confirm">
                <p className="fy-ask-card__line">Drop “{run.title}” for good?</p>
                <div className="fy-ask-card__actions">
                  <Button
                    data-money-choice="drop-confirm"
                    variant="destructive"
                    type="button"
                    disabled={disabled}
                    onClick={() => void choose(run, 'drop')}
                  >
                    Yes, drop it
                  </Button>
                  <Button
                    variant="quiet"
                    type="button"
                    disabled={disabled}
                    onClick={() => update(run.task, { confirming: false })}
                  >
                    Keep it
                  </Button>
                </div>
              </div>
            </section>
          );
        return (
          <section className="fy-money-card__run" data-money-run={run.task} key={`${run.task}:${run.generation}`}>
            {value.runs.length > 1 ? <h4 className="fy-ask-card__title">{run.title}</h4> : null}
            <div className="fy-money-card__meta">
              <span className="fy-money-card__chip">
                <TaskLink client={client} id={run.task} />
              </span>
              {run.stoppedAt === undefined ? null : (
                <span>
                  stopped {new Date(run.stoppedAt).toLocaleDateString(undefined, { weekday: 'short' })},{' '}
                  {new Date(run.stoppedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </span>
              )}
            </div>
            {done ? (
              held.outcome?.kind === 'done' ? (
                result(held.outcome)
              ) : (
                <p className="fy-ask-card__line">Nothing is waiting on you here.</p>
              )
            ) : (
              <>
                {run.recovery !== 'unknown' &&
                run.recovery !== 'count' &&
                run.recovery !== 'stopping' &&
                run.state !== 'unreadable' &&
                run.usedUsd !== undefined &&
                run.limitUsd !== undefined ? (
                  <>
                    <p className="fy-money-card__amount">
                      ${run.usedUsd.toFixed(2)} of ${run.limitUsd.toFixed(2)}
                    </p>
                    <p className="fy-ask-card__line">
                      {run.recovery === 'day' && scope !== 'unknown'
                        ? moneyStopSentence(
                            scope,
                            run.usedUsd,
                            run.limitUsd,
                            run.money?.refusal?.setBy,
                            run.money?.refusal?.passes,
                          )
                        : moneyScopeLabel(scope, spec ? 'spec' : value.setBy)}
                    </p>
                  </>
                ) : (
                  <p className="fy-ask-card__line">
                    {run.recovery === 'unknown'
                      ? 'We could not read what this task spent, so it stopped. Open Usage to see why, then press Read again.'
                      : run.sentence}
                  </p>
                )}
                {run.lead?.ended === true && run.continuation?.kind === 'hold' ? (
                  <p className="fy-ask-card__line" data-money-lead-ended={run.lead.id}>
                    {moneyLeadEndedSentence(run.lead.name)}
                  </p>
                ) : null}
                {run.recovery === 'day' ? (
                  <p className="fy-ask-card__line">
                    {moneyDayRecovery(run.money?.refusal?.laterAtMs ?? value.resetsAtMs)}
                  </p>
                ) : null}
                {(run.recovery === 'waiting-spec' || run.recovery === 'task') &&
                run.state !== 'unreadable' &&
                run.usedUsd !== undefined &&
                run.limitUsd !== undefined ? (
                  <p className="fy-ask-card__line">{run.sentence}</p>
                ) : null}
                {unreadable ? (
                  <Button
                    className="fy-ask-card__button"
                    data-money-reload=""
                    variant={go ? 'quiet' : 'primary'}
                    type="button"
                    onClick={reload}
                    disabled={disabled}
                  >
                    Read again
                  </Button>
                ) : null}
                {spec ? (
                  <>
                    <ol className="fy-money-card__steps">
                      {specMoneySteps.map(step => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                    <p className="fy-ask-card__line">What this task used today counts toward the new amount.</p>
                  </>
                ) : null}
                {result(held.outcome)}
                {go && money !== undefined && money.leftUsd !== undefined ? (
                  <>
                    <Button
                      className="fy-ask-card__button"
                      data-money-go={run.task}
                      variant="primary"
                      busy={held.busy}
                      busyLabel="Sending…"
                      disabled={disabled}
                      type="button"
                      onClick={() => void choose(run, 'continue')}
                    >
                      {half ? 'Start the rounds again' : `Go on with up to $${money.leftUsd.toFixed(2)} more`}
                    </Button>
                    {!half && money.amountUsd > money.settingUsd ? (
                      <p className="fy-ask-card__line">
                        More than the usual ${money.settingUsd.toFixed(2)}, so your passkey is asked.{' '}
                        {MONEY_CHANGE_USUAL}
                      </p>
                    ) : null}
                    {!half ? <p className="fy-ask-card__line">This also counts toward today's limit.</p> : null}
                  </>
                ) : null}
                {change ? (
                  <div className="fy-ask-card__actions">
                    <Button
                      className="fy-ask-card__button"
                      data-money-choice="new-spec"
                      variant={spec && !go ? 'primary' : 'secondary'}
                      disabled={disabled}
                      type="button"
                      onClick={() => void choose(run, 'new-spec')}
                    >
                      New spec
                    </Button>
                    <Button
                      className="fy-ask-card__button"
                      data-money-choice="drop"
                      variant="destructive-quiet"
                      disabled={disabled}
                      type="button"
                      onClick={() => void choose(run, 'drop')}
                    >
                      Drop it
                    </Button>
                  </div>
                ) : null}
                {note ? (
                  <details className="fy-money-card__note" data-money-note="">
                    <summary>Add a note</summary>
                    <label className="fy-ask-card__label" htmlFor={`money-words-${run.task}`}>
                      {spec ? 'What should the new spec allow? (optional)' : 'Message to the lead (optional)'}
                    </label>
                    <textarea
                      id={`money-words-${run.task}`}
                      data-money-words={run.task}
                      className="fy-ask-card__words"
                      rows={2}
                      maxLength={MAX_HOLD_WORDS}
                      value={held.words}
                      disabled={disabled}
                      onChange={event => update(run.task, { words: event.target.value })}
                    />
                  </details>
                ) : null}
              </>
            )}
            <details className="fy-money-card__folder">
              <summary>
                Work kept: <code>{run.folder.split('/').filter(Boolean).at(-1) ?? run.folder}</code>
              </summary>
              <code>{run.folder}</code>
            </details>
            {!done && run.money !== undefined && run.members.length > 0 ? (
              <details data-money-members="" className="fy-money-card__members">
                <summary>Let one ferret work without this limit</summary>
                <p className="fy-ask-card__line">
                  It keeps its work and is no longer under this limit. Confirm with your passkey.
                </p>
                <ul className="fy-ask-card__list">
                  {run.members.map(member => (
                    <li key={member.id}>
                      <span>{member.name}</span>
                      <Button
                        variant="quiet"
                        type="button"
                        data-money-detach={member.id}
                        disabled={disabled}
                        onClick={() => void choose(run, 'detach', member.id)}
                      >
                        Take out
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        );
      })}
      {unfinished.length > 1 && value.scope.endsWith('-day') ? (
        <p className="fy-ask-card__line">These tasks share today's limit.</p>
      ) : null}
      {unfinished.length > 0 && !confirming && meanings.size > 0 ? (
        <details className="fy-money-card__meanings" data-money-meanings="">
          <summary>What the buttons do</summary>
          {[...meanings].map(line => (
            <p key={line}>{line}</p>
          ))}
        </details>
      ) : null}
      {footer}
    </section>
  );
}
